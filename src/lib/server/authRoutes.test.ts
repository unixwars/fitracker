import { describe, expect, it, vi } from 'vitest'
import { callback, signout, start, token, type AuthEnv } from './authRoutes'
import { open, seal } from './cookie'

const env: AuthEnv = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'secret', AUTH_COOKIE_KEY: btoa('k'.repeat(32)) }
const ORIGIN = 'https://app.example'
const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const SESSION = '__Host-fitracker_rt'
const STATE = '__Host-fitracker_state'

const json = (body: unknown, status = 200) => Response.json(body, { status })
const google = (res: () => Response) => vi.fn<typeof fetch>(async () => res())
const sent = (g: ReturnType<typeof google>) => new URLSearchParams(String(g.mock.calls[0][1]?.body))
const cookies = (res: Response) => res.headers.getSetCookie()
const sessionSet = (res: Response) => cookies(res).find((c) => c.startsWith(SESSION + '='))
const cleared = `${SESSION}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`

const back = (query: string, cookie = `${STATE}=s1`) => new Request(`${ORIGIN}/api/auth/callback?${query}`, { headers: { Cookie: cookie } })
const post = (path: string, cookie = '', headers: Record<string, string> = {}) =>
  new Request(ORIGIN + '/api/auth/' + path, { method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN, 'X-Requested-With': 'XMLHttpRequest', ...headers } })
const session = async (refresh = 'refresh-1') => `${SESSION}=${await seal(refresh, env.AUTH_COOKIE_KEY)}`
const good = () => json({ access_token: 'at', refresh_token: 'refresh-1', expires_in: 3599, scope: SCOPE })

describe('start', () => {
  it('asks Google for offline access with consent, and a state that matches its cookie', async () => {
    const res = await start(new Request(ORIGIN + '/api/auth/start'), env)
    expect(res.status).toBe(302)
    const url = new URL(res.headers.get('Location')!)
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    const state = url.searchParams.get('state')!
    expect(state.length).toBeGreaterThan(16)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'cid', redirect_uri: ORIGIN + '/api/auth/callback', response_type: 'code', scope: SCOPE,
      access_type: 'offline', prompt: 'consent select_account', state,
    })
    expect(cookies(res)).toEqual([`${STATE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`])
  })
  it('answers 500 when the server is not set up', async () => {
    const res = await start(new Request(ORIGIN + '/api/auth/start'), { ...env, GOOGLE_CLIENT_ID: '' })
    expect(res.status).toBe(500)
    expect(cookies(res)).toEqual([])
  })
})

describe('callback', () => {
  it('exchanges the code and keeps the refresh token only inside the sealed cookie', async () => {
    const g = google(good)
    const res = await callback(back('code=c1&state=s1'), env, g)
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('/')
    expect(String(g.mock.calls[0][0])).toBe('https://oauth2.googleapis.com/token')
    expect(Object.fromEntries(sent(g))).toEqual({ code: 'c1', client_id: 'cid', client_secret: 'secret', redirect_uri: ORIGIN + '/api/auth/callback', grant_type: 'authorization_code' })
    const cookie = sessionSet(res)!
    expect(cookie).toMatch(/; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=34560000$/)
    expect([...res.headers].join()).not.toContain('refresh-1')
    expect(await open(cookie.split(';')[0].slice(SESSION.length + 1), env.AUTH_COOKIE_KEY)).toBe('refresh-1')
    expect(cookies(res)).toContain(`${STATE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`)
  })
  it.each([
    ['a state mismatch', back('code=c1&state=other'), good],
    ['a missing state cookie', back('code=c1&state=s1', ''), good],
    ['no state at all', back('code=c1', ''), good],
    ['an error from Google', back('error=access_denied&state=s1'), good],
    ['no refresh token', back('code=c1&state=s1'), () => json({ access_token: 'at', scope: SCOPE })],
    ['a scope without drive.file', back('code=c1&state=s1'), () => json({ refresh_token: 'refresh-1', scope: 'openid' })],
    ['a Google error', back('code=c1&state=s1'), () => json({ error: 'invalid_grant' }, 400)],
    ['a network failure', back('code=c1&state=s1'), (): Response => { throw new TypeError('offline') }],
  ])('fails and sets no session on %s', async (_name, req, res) => {
    const out = await callback(req.clone(), env, google(res))
    expect(out.headers.get('Location')).toBe('/?signin=failed')
    expect(sessionSet(out)).toBeUndefined()
  })
})

describe('token', () => {
  it('returns an access token and renews the cookie', async () => {
    const g = google(() => json({ access_token: 'at-2', expires_in: 3599 }))
    const cookie = await session()
    const res = await token(post('token', cookie), env, g)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ access_token: 'at-2', expires_in: 3599 })
    expect(Object.fromEntries(sent(g))).toEqual({ refresh_token: 'refresh-1', client_id: 'cid', client_secret: 'secret', grant_type: 'refresh_token' })
    expect(sessionSet(res)).toBe(`${cookie}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=34560000`)
  })
  it('answers 401 and clears the cookie on no cookie, a tampered one and invalid_grant', async () => {
    const g = google(() => json({ error: 'invalid_grant' }, 400))
    for (const cookie of ['', `${SESSION}=garbage`]) {
      const res = await token(post('token', cookie), env, g)
      expect(res.status).toBe(401)
      expect(cookies(res)).toEqual([cleared])
    }
    expect(g).not.toHaveBeenCalled()
    const res = await token(post('token', await session()), env, g)
    expect(res.status).toBe(401)
    expect(cookies(res)).toEqual([cleared])
  })
  it.each([
    ['a Google 500', 503, () => json({ error: 'backend' }, 500)],
    ['a network failure', 503, (): Response => { throw new TypeError('offline') }],
    ['an answer that is not JSON', 503, () => new Response('<html>')],
    ['invalid_client', 500, () => json({ error: 'invalid_client' }, 401)],
    ['unauthorized_client', 500, () => json({ error: 'unauthorized_client' }, 400)],
  ])('keeps the cookie on %s', async (_name, status, google_) => {
    const res = await token(post('token', await session()), env, google(google_))
    expect(res.status).toBe(status)
    expect(cookies(res)).toEqual([])
  })
  it('answers 500 and keeps the cookie when a secret is missing', async () => {
    const res = await token(post('token', await session()), { ...env, AUTH_COOKIE_KEY: '' }, google(good))
    expect(res.status).toBe(500)
    expect(cookies(res)).toEqual([])
  })
})

describe('signout', () => {
  it('revokes the refresh token and clears the cookie', async () => {
    const g = google(() => new Response(null))
    const res = await signout(post('signout', await session()), env, g)
    expect(res.status).toBe(204)
    expect(String(g.mock.calls[0][0])).toBe('https://oauth2.googleapis.com/revoke')
    expect(sent(g).get('token')).toBe('refresh-1')
    expect(cookies(res)).toEqual([cleared])
  })
  it('still clears the cookie when revoking fails', async () => {
    const res = await signout(post('signout', await session()), env, google(() => { throw new TypeError('offline') }))
    expect(res.status).toBe(204)
    expect(cookies(res)).toEqual([cleared])
  })
  it('with revoke=0 only clears the cookie', async () => {
    const g = google(good)
    const res = await signout(post('signout?revoke=0', await session()), env, g)
    expect(cookies(res)).toEqual([cleared])
    expect(g).not.toHaveBeenCalled()
  })
})

describe('guards', () => {
  it('POST routes refuse a missing header or a foreign origin without calling Google', async () => {
    const g = google(good)
    const cookie = await session()
    for (const handler of [token, signout]) {
      const bad: Record<string, string>[] = [{ 'X-Requested-With': '' }, { Origin: 'https://evil.example' }]
      for (const headers of bad) {
        const res = await handler(post('token', cookie, headers), env, g)
        expect(res.status).toBe(403)
        expect(cookies(res)).toEqual([])
      }
    }
    expect(g).not.toHaveBeenCalled()
  })
  it('no answer is cacheable', async () => {
    const all = await Promise.all([
      start(new Request(ORIGIN + '/api/auth/start'), env),
      callback(back('code=c1&state=s1'), env, google(good)),
      token(post('token'), env, google(good)),
      token(post('token', await session()), env, google(good)),
      token(post('token', '', { Origin: 'https://evil.example' }), env, google(good)),
      signout(post('signout'), env, google(good)),
    ])
    for (const res of all) expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
})
