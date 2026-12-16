// Sign-in through the sign-in server (functions/api/auth, spec 2026-12-16): a token is renewed with no window and no tap.
import { createTokenHolder, type Auth, type TokenStore } from './auth'

const HEADERS = { 'X-Requested-With': 'XMLHttpRequest' }
// Statuses that mean the server is set up wrongly (or not there), not that it is briefly unavailable.
const BROKEN = [403, 404, 405, 500]

export type ServerAuthDeps = {
  fetch: typeof fetch
  navigate: (url: string) => void
  online: () => boolean
  now?: () => number
  store?: TokenStore
}

export function createServerAuth(deps: ServerAuthDeps): Auth & { restore(): Promise<void> } {
  const holder = createTokenHolder(deps.now ?? Date.now, deps.store)
  let silent: Promise<boolean> | null = null
  let generation = 0 // bumped by signOut: an answer from before it is ignored
  let refused = false
  let broken = false

  async function renew(): Promise<boolean> {
    const mine = generation
    refused = false
    broken = false
    try {
      const res = await deps.fetch('/api/auth/token', { method: 'POST', headers: HEADERS })
      if (mine !== generation) return false
      if (!res.ok) {
        refused = res.status === 401
        broken = BROKEN.includes(res.status)
        return false
      }
      const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null
      if (mine !== generation) return false
      if (!body?.access_token) {
        broken = true
        return false
      }
      holder.keep(body.access_token, body.expires_in ?? 3600)
      return true
    } catch {
      return false
    }
  }

  return {
    restore: holder.restore,
    token: holder.token,
    onExpired: holder.onExpired,
    onExpiring: holder.onExpiring,
    background: { refused: () => refused, broken: () => broken, invalidate: () => void holder.drop() },
    silentSignIn() {
      return (silent ??= renew().finally(() => { silent = null }))
    },
    // The page leaves for Google, so the promise never settles. It rejects, without leaving, when the server does not
    // answer: a failed navigation would strand an installed app on the browser's error page.
    async signIn(beforeLeaving) {
      if (!deps.online()) throw new Error('offline')
      const probe = await deps.fetch('/api/auth/start', { redirect: 'manual' })
      if (probe.status >= 400) throw new Error(`sign-in server answered ${probe.status}`)
      beforeLeaving?.()
      deps.navigate('/api/auth/start')
      await new Promise<never>(() => undefined)
    },
    signOut(opts) {
      generation++
      holder.drop()
      const pending = silent
      silent = null
      // A renewal in flight sets the cookie again when it answers, so the server is told only after it.
      void Promise.resolve(pending)
        .then(() => deps.fetch('/api/auth/signout' + (opts?.keepGrant ? '?revoke=0' : ''), { method: 'POST', headers: HEADERS, keepalive: true }))
        .catch(() => undefined)
    },
  }
}
