// The sign-in server (spec 2026-12-16): it handles sign-in only, never sheet data. The refresh token leaves it only
// sealed inside an HttpOnly cookie. Nothing here may log.
import { open, readCookie, seal } from './cookie'

export type AuthEnv = { GOOGLE_CLIENT_ID: string; GOOGLE_CLIENT_SECRET: string; AUTH_COOKIE_KEY: string }

const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const CONSENT_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const SESSION = '__Host-fitracker_rt'
const STATE = '__Host-fitracker_state'
const SESSION_AGE = 34_560_000 // 400 days, the most a browser keeps
const STATE_AGE = 600
const SERVER_FAULTS = ['invalid_client', 'unauthorized_client']

const cookie = (name: string, value: string, sameSite: 'Strict' | 'Lax', maxAge: number) =>
  `${name}=${value}; HttpOnly; Secure; SameSite=${sameSite}; Path=/; Max-Age=${maxAge}`

// Built with `new Response`: the headers of Response.redirect cannot take a Set-Cookie.
function reply(status: number, opts: { body?: unknown; location?: string; cookies?: string[] } = {}): Response {
  const headers = new Headers({ 'Cache-Control': 'no-store' })
  if (opts.location) headers.set('Location', opts.location)
  if (opts.body !== undefined) headers.set('Content-Type', 'application/json')
  for (const c of opts.cookies ?? []) headers.append('Set-Cookie', c)
  return new Response(opts.body === undefined ? null : JSON.stringify(opts.body), { status, headers })
}

const configured = (env: AuthEnv) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.AUTH_COOKIE_KEY)
const redirectUri = (req: Request) => new URL('/api/auth/callback', req.url).href
const clearSession = () => cookie(SESSION, '', 'Strict', 0)
// CSRF guard for the POST routes: a header a cross-site form cannot set, and our own origin.
const ownPost = (req: Request) =>
  req.headers.get('X-Requested-With') === 'XMLHttpRequest' && req.headers.get('Origin') === new URL(req.url).origin

async function google(fetchImpl: typeof fetch, url: string, form: Record<string, string>) {
  const res = await fetchImpl(url, { method: 'POST', body: new URLSearchParams(form) })
  return { ok: res.ok, body: (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string } }
}

export async function start(req: Request, env: AuthEnv): Promise<Response> {
  if (!configured(env)) return reply(500)
  const state = crypto.randomUUID()
  const query = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(req),
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline', // with prompt=consent this returns a refresh token on every sign-in
    prompt: 'consent select_account',
    state,
  })
  return reply(302, { location: `${CONSENT_URL}?${query}`, cookies: [cookie(STATE, state, 'Lax', STATE_AGE)] })
}

export async function callback(req: Request, env: AuthEnv, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const done = (session?: string) =>
    reply(302, { location: session ? '/' : '/?signin=failed', cookies: [cookie(STATE, '', 'Lax', 0), ...(session ? [session] : [])] })
  const params = new URL(req.url).searchParams
  const code = params.get('code')
  const state = readCookie(req, STATE)
  if (!configured(env) || !code || !state || params.get('state') !== state) return done()
  try {
    const { ok, body } = await google(fetchImpl, TOKEN_URL, {
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri(req),
      grant_type: 'authorization_code',
    })
    if (!ok || !body.refresh_token || !body.scope?.split(' ').includes(SCOPE)) return done()
    return done(cookie(SESSION, await seal(body.refresh_token, env.AUTH_COOKIE_KEY), 'Strict', SESSION_AGE))
  } catch {
    return done()
  }
}

export async function token(req: Request, env: AuthEnv, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (!ownPost(req)) return reply(403)
  if (!configured(env)) return reply(500)
  const sealed = readCookie(req, SESSION)
  const refresh = sealed ? await open(sealed, env.AUTH_COOKIE_KEY) : null
  if (!sealed || !refresh) return reply(401, { cookies: [clearSession()] })
  try {
    const { ok, body } = await google(fetchImpl, TOKEN_URL, {
      refresh_token: refresh,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      grant_type: 'refresh_token',
    })
    if (ok && body.access_token) {
      return reply(200, {
        body: { access_token: body.access_token, expires_in: body.expires_in ?? 3600 },
        cookies: [cookie(SESSION, sealed, 'Strict', SESSION_AGE)],
      })
    }
    if (body.error === 'invalid_grant') return reply(401, { cookies: [clearSession()] })
    return reply(SERVER_FAULTS.includes(body.error ?? '') ? 500 : 503)
  } catch {
    return reply(503)
  }
}

export async function signout(req: Request, env: AuthEnv, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (!ownPost(req)) return reply(403)
  const sealed = readCookie(req, SESSION)
  if (sealed && new URL(req.url).searchParams.get('revoke') !== '0') {
    const refresh = await open(sealed, env.AUTH_COOKIE_KEY)
    // Best effort: the cookie is cleared whatever Google answers.
    if (refresh) await fetchImpl(REVOKE_URL, { method: 'POST', body: new URLSearchParams({ token: refresh }) }).catch(() => undefined)
  }
  return reply(204, { cookies: [clearSession()] })
}
