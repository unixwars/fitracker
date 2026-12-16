# Stay Signed In Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sign in once per device and renew Google access for months with no window and no tap.

**Architecture:** Four Cloudflare Pages Functions under `/api/auth/` do the redirect-based code flow and keep the refresh token in an encrypted cookie. A second implementation of the existing `Auth` interface calls them; the build flag `VITE_AUTH_SERVER=1` selects it. Without the flag nothing changes.

**Tech Stack:** Svelte 5, TypeScript, Vite, vite-plugin-pwa, Vitest, Playwright, WebCrypto, Cloudflare Pages Functions.

**Spec:** `docs/designs/specs/2026-12-16-stay-signed-in.md`

## Global Constraints

- No new dependency, dev dependencies included (no `@cloudflare/workers-types`; type the Function context inline).
- Sheet data goes straight from the browser to Google. The server handles sign-in only.
- Scope is `https://www.googleapis.com/auth/drive.file`.
- The client secret and refresh token never reach page code, the repo or logs. All server responses are `Cache-Control: no-store`.
- Without `VITE_AUTH_SERVER=1` the app behaves as today.
- Server sign-in supports an app served at `/` only.
- AGENTS.md: logic in `src/lib` with a `.test.ts` beside it, test first; user text in `messages.ts`; no reformatting; English; no attribution lines in commits.
- Branch `feat/stay-signed-in`; PR into `dev`. Every command runs with a timeout.

## Review Focus

1. First run (no sheet linked), back from Google: tapping "Create" must not send the person to Google again. (Task 4)
2. Signed out, then signing in again: the remembered sign-out must not leave the app signed out after the redirect. (Task 4)
6. Sign out on another device: Sheets answers 401 while a token is still held; the app must renew or show Reconnect. (Task 4)
7. A wrong secret or a missing function: the person must be told, not left with a silently growing queue. (Tasks 2-4)
3. Sign out while a renewal is in flight: the late answer must not sign the app back in, in memory or by re-setting the cookie. (Task 3)
4. Tapping Sign in while offline or on Wi-Fi without internet: no browser error page. (Task 3)
5. Launch with the server down (503) or offline: no Reconnect banner, queued entries kept. (Tasks 3, 4)

## Files

| File | Responsibility |
|---|---|
| `src/lib/server/cookie.ts` | Seal, open and read cookies |
| `src/lib/server/authRoutes.ts` | The four routes as `Request → Response` |
| `functions/api/auth/{start,callback,token,signout}.ts` | One-line Cloudflare wrappers |
| `src/lib/auth.ts` | Adds the shared token holder and `Auth.background` |
| `src/lib/serverAuth.ts` | `Auth` against the server |
| `src/lib/signInReturn.ts` | Reads the `?signin=failed` flag |
| `src/lib/app.svelte.ts`, `src/main.ts`, `src/lib/devFake.ts`, `vite.config.ts` | Wiring |

---

### Task 1: Prove the iPhone redirect (throwaway, needs the user)

Ruled by the user on 2026-12-16: the iPhone test can only happen at a weekend, so Tasks 2-5 are built first. The iPhone pass is required before the pull request.

**Files:**
- Create: `docs/designs/spikes/stay-signed-in/{public/index.html,public/manifest.webmanifest,functions/api/auth/start.ts,functions/api/auth/callback.ts,functions/api/auth/check.ts,README.md}`

- [ ] **Step 1: Write the spike.** No secret is needed. `start` sets `__Host-spike-state=<random>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600` and redirects to `https://accounts.google.com/o/oauth2/v2/auth` with `client_id` (from `env.GOOGLE_CLIENT_ID`), `redirect_uri=<origin>/api/auth/callback`, `response_type=code`, the `drive.file` scope, `access_type=offline`, `prompt=consent select_account`, `state=<the same random>`. `callback` ignores the code, compares `state` with that cookie, sets `__Host-spike=1; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400` and redirects to `/?state=match` or `/?state=missing`. `check` (POST) answers `{"cookie": true|false}`. The page also shows the `state` result. Responses with cookies are built with `new Response` (`Response.redirect` headers are immutable). The page has a standalone manifest, a "Sign in" link to `start`, and shows the `check` result on load.
- [ ] **Step 2: Commit** `chore: spike for the sign-in redirect on iOS`.
- [ ] **Step 3: Hand the user these steps**, with the exact commands in the README:
  1. From the spike folder: `pnpm dlx wrangler pages deploy public --project-name fitracker-signin-spike --branch main`
  2. `pnpm dlx wrangler pages secret put GOOGLE_CLIENT_ID --project-name fitracker-signin-spike`, then deploy again.
  3. Add `https://fitracker-signin-spike.pages.dev/api/auth/callback` (or the host Wrangler prints) under *Authorized redirect URIs*.
  4. On a borrowed iPhone (sign in with any Google account; no token is requested; delete the home-screen icon and that browser sign-in afterwards): open the site in Safari, Add to Home Screen, open it from the icon, tap Sign in.
  5. **Pass:** you land back inside the installed app (no Safari toolbar), it says state: match and cookie: true, and cookie is still true after closing the app fully and reopening.
- [ ] **Step 4: Record the result** in the README and commit. On failure, stop and return to the spec (approach B2).

### Task 2: Server routes

**Files:**
- Create: `src/lib/server/cookie.ts`, `src/lib/server/authRoutes.ts`, the four files in `functions/api/auth/`
- Modify: `tsconfig.app.json` (add `functions/**/*.ts` to `include`), `.env.example`
- Test: `src/lib/server/cookie.test.ts`, `src/lib/server/authRoutes.test.ts`

**Interfaces — Produces:**
- `seal(text: string, keyB64: string): Promise<string>` (base64url of 12-byte IV + AES-GCM ciphertext; key is 32 bytes, base64)
- `open(sealed: string, keyB64: string): Promise<string | null>` (null for anything unreadable, never throws)
- `readCookie(req: Request, name: string): string | null`
- `type AuthEnv = { GOOGLE_CLIENT_ID: string; GOOGLE_CLIENT_SECRET: string; AUTH_COOKIE_KEY: string }`
- `start(req, env)`, `callback(req, env, fetchImpl = fetch)`, `token(req, env, fetchImpl = fetch)`, `signout(req, env, fetchImpl = fetch)`, each `Promise<Response>`

**Values:**
- Session cookie `__Host-fitracker_rt`: `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=34560000`.
- State cookie `__Host-fitracker_state`: same but `SameSite=Lax; Max-Age=600`.
- Google: `/o/oauth2/v2/auth` as in Task 1 plus `state`; `POST https://oauth2.googleapis.com/token` (form body; `grant_type` `authorization_code` or `refresh_token`); `POST https://oauth2.googleapis.com/revoke` (form `token`).
- `callback` redirects (302) to `/` on success or `/?signin=failed`, clearing the state cookie either way. Build redirects with `new Response` and add cookies with `headers.append` (`Response.redirect` headers are immutable; tests read `getSetCookie()`).
- `POST` guard: `X-Requested-With: XMLHttpRequest` and `Origin` equal to the request URL's origin, else 403.
- `token`: 200 `{ access_token, expires_in }` and the session cookie set again; 401 with the cookie cleared for no/unreadable cookie or `invalid_grant`; 500 with the cookie untouched for a missing env var, `invalid_client` or `unauthorized_client`; 503 with the cookie untouched for every other Google or network failure.
- `signout`: 204, cookie cleared, even if revoking fails. With `?revoke=0` it clears the cookie and does not call Google.

- [ ] **Step 1: Write the failing tests**
  - cookie: `open(await seal('r', k), k) === 'r'`; two seals of the same text differ; a flipped character, another key, `''` and `'%%%'` give `null`.
  - routes (Google faked through `fetchImpl`):
    - `start sends offline access, consent and a state that matches its cookie`
    - `callback with a matching state sets a session cookie that does not contain the refresh token` (assert `Location` is `/` and no header contains `'refresh-1'`)
    - `callback fails and sets no session on: state mismatch, missing state cookie, error param, no refresh_token, scope without drive.file, Google error, network throw` (assert `signin=failed`, no `__Host-fitracker_rt=` value)
    - `token returns an access token and renews the cookie`
    - `token answers 401 and clears the cookie on no cookie, a tampered cookie and invalid_grant`
    - `token answers 503 and keeps the cookie on a 500 and a network throw`; `token answers 500 and keeps the cookie on invalid_client and a missing env var` (assert no `Set-Cookie`)
    - `signout?revoke=0 clears the cookie without calling Google`
    - `POST routes refuse a missing header and a foreign Origin without calling Google`
    - `signout revokes, clears the cookie, and still does so when revoking throws`
    - `every response is no-store`
- [ ] **Step 2: Run** `timeout 120 pnpm test src/lib/server` — Expected: FAIL, modules not found.
- [ ] **Step 3: Implement** both modules and the wrappers (`export const onRequestGet = ({ request, env }: { request: Request; env: AuthEnv }) => start(request, env)`; `onRequestPost` for `token` and `signout`). No `console` calls.
- [ ] **Step 4: Add to `.env.example`**, commented as server-side Cloudflare secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `AUTH_COOKIE_KEY` (`openssl rand -base64 32`); and `VITE_AUTH_SERVER=`.
- [ ] **Step 5: Run** `timeout 300 pnpm typecheck && timeout 120 pnpm lint && timeout 120 pnpm test` — Expected: all pass.
- [ ] **Step 6: Commit** `feat: sign-in server routes with the refresh token in an encrypted cookie`.

### Task 3: `Auth` against the server

**Files:**
- Modify: `src/lib/auth.ts`
- Create: `src/lib/serverAuth.ts`, `src/lib/signInReturn.ts`
- Test: `src/lib/serverAuth.test.ts`, `src/lib/signInReturn.test.ts`; `src/lib/auth.test.ts` stays unchanged and green

**Interfaces — Produces:**
- In `auth.ts`: `Auth` gains `background?: { refused(): boolean; broken(): boolean; invalidate(): void }` (present only when renewal needs no tap). `refused()`: the last attempt got 401. `broken()`: it got a 500, 404, 405 or a 200 that is not token JSON. `invalidate()` drops the held token.
- In `auth.ts`: `signIn(beforeLeaving?: () => void)` and `signOut(opts?: { keepGrant?: boolean })`; `createAuth` ignores both arguments.
- In `auth.ts`: `createTokenHolder(now: () => number, store?: TokenStore)` returning `{ keep(token: string, expiresIn: number): void; drop(): string | null; token(): string | null; restore(): Promise<void>; onExpired(fn): void; onExpiring(fn): void }` — the existing timer and storage code moved out of `createAuth`; `drop` clears token, timers and storage and returns what was held.
- `createServerAuth(deps: { fetch: typeof fetch; navigate: (url: string) => void; online: () => boolean; now?: () => number; store?: TokenStore }): Auth & { restore(): Promise<void> }`
- `signInReturn(href: string): { failed: boolean; cleanUrl: string }`

**Behaviour:** `silentSignIn` is `POST /api/auth/token` with `X-Requested-With: XMLHttpRequest`, one request at a time, never throws. `signIn` first probes `fetch('/api/auth/start', { redirect: 'manual' })`; if `online()` is false, the fetch throws or the status is 4xx/5xx, it rejects without navigating. Otherwise it calls `beforeLeaving`, then `navigate('/api/auth/start')`, and returns a promise that never settles (the page is leaving). `signOut` drops the token at once, waits for any renewal in flight to settle (so its `Set-Cookie` cannot land after the clear), then sends `POST /api/auth/signout` (`?revoke=0` with `keepGrant`) with `keepalive: true`, ignoring failure.

- [ ] **Step 1: Write the failing tests**
  - `a 200 holds the token and saves it with its expiry`
  - `a 401 returns false and refused() is true; a 503 and a network error return false with refused() and broken() false; a 500, a 405 and a non-JSON 200 set broken()`
  - `two calls share one request`
  - `an answer arriving after signOut is ignored` (hold the fetch, `signOut()`, resolve with 200; expect `false` and `token() === null`)
  - `signIn runs beforeLeaving, then navigates to /api/auth/start`
  - `signIn offline, or with a failing probe, rejects, does not navigate and does not run beforeLeaving`
  - `signOut during a renewal posts signout only after the renewal settles`
  - `signOut with keepGrant posts to signout?revoke=0`
  - `signOut posts to /api/auth/signout, clears the store, and does not throw when offline`
  - `signInReturn reads failed, ignores other values, and removes only signin from the URL` (e.g. `https://a.example/?signin=failed&x=1#h` → `'failed'`, `/?x=1#h`)
- [ ] **Step 2: Run** `timeout 120 pnpm test serverAuth signInReturn auth` — Expected: new files FAIL.
- [ ] **Step 3: Implement.** The stale-answer rule is a counter bumped by `signOut` and compared after each await.
- [ ] **Step 4: Run** the same command and `timeout 300 pnpm typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: Auth implementation that renews through the sign-in server`.

### Task 4: App wiring

**Files:**
- Modify: `src/lib/app.svelte.ts`, `src/main.ts`, `src/lib/messages.ts`, `src/lib/devFake.ts`, `vite.config.ts`
- Test: `src/lib/app.test.ts`, `e2e/auth.spec.ts` (new), `e2e/pwa.spec.ts`

**Interfaces — Consumes:** Task 3. **Produces:** `Env.signInFailed?: boolean`; in `messages`: `signInFailed: 'Sign-in did not finish. Try again.'`, `signInNeedsConnection: 'Signing in needs a connection.'`, `signInUnavailable: "Can't reach sign-in. Your entries are kept on this device."`

**Rules when `env.auth.background` is set** (without it every existing path and test stays as is):
- `reconnect`, `link`, `createFromTemplate`: clear the remembered sign-out through `signIn(beforeLeaving)`; a rejected `signIn` shows `signInNeedsConnection` (not `linkFailed`, no cookie help, no unhandled rejection). `link` and `createFromTemplate` with no token first `await silentSignIn()` and call `signIn` only if it returns false.
- `init`: `signInFailed` shows `signInFailed`. If sign-out is remembered and online, call `auth.signOut()` again. Otherwise, with no token, call `trySilent()` **even with no sheet linked**, in place of the `sync()` call. Register `onExpiring` → `trySilent(false, true)`.
- `trySilent`: returns false for `fromGesture`; skips the no-sheet guard; on failure with `refused()`, sets `signedIn = false`, `authExpired = true`, `gestureTried = true`.
- `sync`: with no token and not signed out on purpose, calls `trySilent()` and returns, without setting `authExpired`.
- A Sheets `AuthExpired` (from the replayer or `handleSyncError`): `invalidate()`, then `trySilent()`; at most once until a sync succeeds.
- A failed renewal that is not `refused()`: retry after 30 s, doubling to 10 min, one timer at most, cancelled on success and sign-out. Show `signInUnavailable` at once if `broken()`, else after the third failure; clear it on success.
- The wrong-account path calls `signOut({ keepGrant: true })`, so it does not sign that account out of its other devices.
- `reconnectNeeded` also requires a linked sheet.

- [ ] **Step 1: Write the failing tests** in `app.test.ts`, with a `background` auth stub:
  - `renews at launch without a tap and syncs`
  - `renews at launch with no sheet linked, and Create tapped while that is in flight does not call signIn` (Review Focus 1: hold the renewal, call `createFromTemplate()`, release)
  - `Reconnect after Sign out clears the remembered sign-out before leaving, and the next launch renews` (Review Focus 2)
  - `a remembered sign-out stays signed out, repeats signOut, and never renews`
  - `a refused renewal shows Reconnect when a sheet is linked, and not when none is`
  - `an unavailable server shows no banner and keeps the queued entry; the next sync sends it` (Review Focus 5)
  - `a tap never renews`
  - `expiring renews the token`
  - `signin=failed shows the message`
  - `a Sheets 401 with a token held invalidates and renews once; refused shows Reconnect` (Review Focus 6)
  - `a broken server shows signInUnavailable; an unavailable one only after three tries, with backoff` (Review Focus 7, fake timers)
  - `the wrong-account path signs out with keepGrant`
  - `a rejected signIn shows signInNeedsConnection`
- [ ] **Step 2: Run** `timeout 120 pnpm test app.test` — Expected: the new tests FAIL.
- [ ] **Step 3: Implement the rules.**
- [ ] **Step 4: Wire `main.ts`:** `VITE_AUTH_SERVER === '1'` picks `createServerAuth` (same token store), else `createAuth`; take `signInReturn(location.href)`, apply `cleanUrl` with `history.replaceState`, pass `failed`. In `devFake.ts`, `?serverauth` uses `createServerAuth` with the real `fetch` and `location.assign`, sets `fake: false`, and passes `signInFailed`.
- [ ] **Step 5: Add `navigateFallbackDenylist: [/^\/api\//]`** to the workbox options.
- [ ] **Step 6: Write `e2e/auth.spec.ts`** with `test.use({ serviceWorkers: 'block' })` (`page.route` does not see service-worker traffic) and `page.route('**/api/auth/**')`, opening `/?serverauth`:
  - `with a session the app is signed in at launch, no banner` (Settings shows Sign out)
  - `without one, Reconnect goes to /api/auth/start`
  - `server unavailable: no banner`
  - `offline: an added entry stays pending, no banner`
  And in `pwa.spec.ts`: `the service worker leaves /api/ alone` (with the worker active, navigate to `/api/auth/x` and expect `response.fromServiceWorker()` to be `false`).
- [ ] **Step 7: Run** `timeout 300 pnpm typecheck && timeout 120 pnpm lint && timeout 120 pnpm test && timeout 600 pnpm exec playwright test` — Expected: all pass.
- [ ] **Step 8: Commit** `feat: stay signed in through the sign-in server`.

### Task 5: Rules, docs and hand checks

**Files:**
- Modify: `AGENTS.md`, `docs/deploy-your-own.md`, `docs/corner-cases.md`, `docs/verification-checklist.md`, `docs/README.md` (only if it describes sign-in)

- [ ] **Step 1: `AGENTS.md`:** after "No backend for data. Do not add one." add that the optional sign-in server in `functions/` is the one exception and handles sign-in only. In **Auth**, add that with that server the refresh token exists only in its encrypted `HttpOnly` cookie.
- [ ] **Step 2: `deploy-your-own.md`:** add an optional "Stay signed in" section (redirect URI `https://<host>/api/auth/callback`, the three secrets via `wrangler pages secret put`, `VITE_AUTH_SERVER=1` at build, deploy from the repo root so `functions/` is included, root path only, the consent screen must stay *In production* (in *Testing* a session dies after 7 days), preview deploys and `pnpm dev` keep the hourly sign-in). Replace the "client secret is never used" paragraph.
- [ ] **Step 3: Check the bundling note:** run `timeout 180 pnpm dlx wrangler pages functions build --outdir <scratch dir>`; if it needs `esbuild`'s or `workerd`'s build script, say so and correct the existing advice to leave them unapproved.
- [ ] **Step 4: `corner-cases.md`:** rewrite the sign-in line for both modes, including: Sign out ends your other devices' sessions; changing `AUTH_COOKIE_KEY` signs everyone out; a session unused for six months expires; right after the upgrade an old service worker can show the app instead of Google on the first Sign in (reload once).
- [ ] **Step 5: `verification-checklist.md`** — add, each with its pass condition: sign in; reopen after 70 minutes with no window; second device, then the first still renews; sign out, then check the second device; iPhone home-screen app; first run on a new device reaches a linked sheet with one trip to Google; no token or secret in page storage or network responses other than the access token.
- [ ] **Step 6: Run** `timeout 120 pnpm lint && timeout 120 pnpm test` — Expected: pass.
- [ ] **Step 7: Commit** `docs: optional sign-in server`.

After Task 5: whole-branch review by a fresh Opus reviewer (access control, races, data loss), fix test-first, hand the user the checklist, and open the PR into `dev` only once they confirm.
