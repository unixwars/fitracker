import { describe, expect, it, vi } from 'vitest'
import type { StoredToken, TokenStore } from './auth'
import { createServerAuth } from './serverAuth'

const NOW = Date.parse('2026-12-16T12:00:00Z')
const ok = () => Response.json({ access_token: 'at', expires_in: 3600 })
const status = (s: number) => () => new Response(null, { status: s })
const redirect = () => ({ type: 'opaqueredirect', status: 0 }) as Response

function setup(respond: (url: string) => Response | Promise<Response> = ok, o: { online?: boolean; initial?: StoredToken } = {}) {
  const st = { saved: o.initial as StoredToken | undefined }
  const store: TokenStore = { load: async () => st.saved, save: async (t) => { st.saved = t }, clear: async () => { st.saved = undefined } }
  const fetch = vi.fn<typeof globalThis.fetch>(async (url) => respond(String(url)))
  const navigate = vi.fn()
  const auth = createServerAuth({ fetch, navigate, online: () => o.online ?? true, now: () => NOW, store })
  const urls = () => fetch.mock.calls.map((c) => String(c[0]))
  return { auth, fetch, navigate, st, urls }
}
function held() {
  let release!: (r: Response) => void
  const promise = new Promise<Response>((r) => (release = r))
  return { promise, release }
}
const settle = () => new Promise((r) => setTimeout(r, 0))

describe('renewing', () => {
  it('holds the token of a 200 and saves it with its expiry', async () => {
    const { auth, fetch, st } = setup()
    expect(await auth.silentSignIn()).toBe(true)
    expect(auth.token()).toBe('at')
    expect(st.saved).toEqual({ token: 'at', expiresAt: NOW + 3_540_000 })
    expect(fetch).toHaveBeenCalledWith('/api/auth/token', { method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
  })
  it('says refused on a 401', async () => {
    const { auth } = setup(status(401))
    expect(await auth.silentSignIn()).toBe(false)
    expect(auth.background!.refused()).toBe(true)
    expect(auth.background!.broken()).toBe(false)
  })
  it.each([
    ['a 503', status(503)],
    ['a network error', (): Response => { throw new TypeError('offline') }],
  ])('is neither refused nor broken on %s', async (_name, respond) => {
    const { auth } = setup(respond)
    expect(await auth.silentSignIn()).toBe(false)
    expect(auth.background!.refused()).toBe(false)
    expect(auth.background!.broken()).toBe(false)
  })
  it.each([
    ['a 500', status(500)],
    ['a missing route', status(405)],
    ['a page instead of JSON', () => new Response('<html>')],
    ['JSON without a token', () => Response.json({})],
  ])('says broken on %s', async (_name, respond) => {
    const { auth } = setup(respond)
    expect(await auth.silentSignIn()).toBe(false)
    expect(auth.background!.broken()).toBe(true)
    expect(auth.token()).toBeNull()
  })
  it('runs one request at a time', async () => {
    const h = held()
    const { auth, fetch } = setup(() => h.promise)
    const both = Promise.all([auth.silentSignIn(), auth.silentSignIn()])
    h.release(ok())
    expect(await both).toEqual([true, true])
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('invalidate drops the held and the stored token', async () => {
    const { auth, st } = setup()
    await auth.silentSignIn()
    auth.background!.invalidate()
    expect(auth.token()).toBeNull()
    await settle()
    expect(st.saved).toBeUndefined()
  })
})

describe('signing in', () => {
  it('checks the server answers, runs beforeLeaving, then navigates', async () => {
    const order: string[] = []
    const { auth, fetch, navigate } = setup(redirect)
    navigate.mockImplementation((u: string) => order.push('navigate ' + u))
    void auth.signIn(() => order.push('before'))
    await settle()
    expect(fetch).toHaveBeenCalledWith('/api/auth/start', { redirect: 'manual' })
    expect(order).toEqual(['before', 'navigate /api/auth/start'])
  })
  it.each([
    ['offline', redirect, false],
    ['the server cannot be reached', (): Response => { throw new TypeError('offline') }, true],
    ['the server answers an error', status(500), true],
  ])('rejects and stays when %s', async (_name, respond, online) => {
    const { auth, navigate } = setup(respond, { online })
    const before = vi.fn()
    await expect(auth.signIn(before)).rejects.toThrow()
    expect(navigate).not.toHaveBeenCalled()
    expect(before).not.toHaveBeenCalled()
  })
})

describe('signing out', () => {
  it('drops the token at once and tells the server', async () => {
    const { auth, fetch, st } = setup()
    await auth.silentSignIn()
    auth.signOut()
    expect(auth.token()).toBeNull()
    await settle()
    expect(st.saved).toBeUndefined()
    expect(fetch).toHaveBeenLastCalledWith('/api/auth/signout', { method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' }, keepalive: true })
  })
  it('keeps the grant when asked to', async () => {
    const { auth, urls } = setup()
    auth.signOut({ keepGrant: true })
    await settle()
    expect(urls()).toEqual(['/api/auth/signout?revoke=0'])
  })
  it('ignores a renewal that answers afterwards, and posts signout only after it', async () => {
    const h = held()
    const { auth, urls } = setup((url) => (url === '/api/auth/token' ? h.promise : new Response(null, { status: 204 })))
    const renewal = auth.silentSignIn()
    auth.signOut()
    await settle()
    expect(urls()).toEqual(['/api/auth/token']) // its Set-Cookie must not land after the clear
    h.release(ok())
    expect(await renewal).toBe(false)
    expect(auth.token()).toBeNull()
    await settle()
    expect(urls()).toEqual(['/api/auth/token', '/api/auth/signout'])
  })
  it('does not throw when the server cannot be reached', async () => {
    const { auth } = setup(() => { throw new TypeError('offline') })
    auth.signOut()
    await settle()
  })
})
