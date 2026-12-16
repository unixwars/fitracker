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
3. Sign out while a renewal is in flight: the late answer must not sign the app back in. (Task 3)
4. Tapping Sign in while offline: no browser error page. (Task 3)
5. Launch with the server down (503) or offline: no Reconnect banner, queued entries kept. (Tasks 3, 4)

## Files

| File | Responsibility |
|---|---|
| `src/lib/server/cookie.ts` | Seal, open and read cookies |
| `src/lib/server/authRoutes.ts` | The four routes as `Request → Response` |
| `functions/api/auth/{start,callback,token,signout}.ts` | One-line Cloudflare wrappers |
| `src/lib/auth.ts` | Adds the shared token holder and `Auth.background` |
| `src/lib/serverAuth.ts` | `Auth` against the server |
| `src/lib/signInReturn.ts` | Reads the `?signin=` flag |
| `src/lib/app.svelte.ts`, `src/main.ts`, `src/lib/devFake.ts`, `vite.config.ts` | Wiring |

---

### Task 1: Prove the iPhone redirect (throwaway, needs the user)

Stop here until the user reports the result. No later task starts before a pass.

**Files:**
- Create: `docs/designs/spikes/stay-signed-in/{public/index.html,public/manifest.webmanifest,functions/api/auth/start.ts,functions/api/auth/callback.ts,functions/api/auth/check.ts,README.md}`

- [ ] **Step 1: Write the spike.** No secret is needed. `start` redirects to `https://accounts.google.com/o/oauth2/v2/auth` with `client_id` (from `env.GOOGLE_CLIENT_ID`), `redirect_uri=<origin>/api/auth/callback`, `response_type=code`, the `drive.file` scope, `access_type=offline`, `prompt=consent select_account`. `callback` ignores the code, sets `__Host-spike=1; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400` and redirects to `/`. `check` (POST) answers `{"cookie": true|false}`. The page has a standalone manifest, a "Sign in" link to `start`, and shows the `check` result on load.
- [ ] **Step 2: Commit** `chore: spike for the sign-in redirect on iOS`.
- [ ] **Step 3: Hand the user these steps**, with the exact commands in the README:
  1. From the spike folder: `pnpm dlx wrangler pages deploy public --project-name fitracker-signin-spike --branch main`
  2. `pnpm dlx wrangler pages secret put GOOGLE_CLIENT_ID --project-name fitracker-signin-spike`, then deploy again.
  3. Add `https://fitracker-signin-spike.pages.dev/api/auth/callback` (or the host Wrangler prints) under *Authorized redirect URIs*.
  4. On the iPhone: open the site in Safari, Add to Home Screen, open it from the icon, tap Sign in.
  5. **Pass:** you land back inside the installed app (no Safari toolbar), it says cookie: true, and still does after closing the app fully and reopening.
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
- `callback` redirects (302) to `/?signin=ok` or `/?signin=failed`, clearing the state cookie either way.
- `POST` guard: `X-Requested-With: XMLHttpRequest` and `Origin` equal to the request URL's origin, else 403.
- `token`: 200 `{ access_token, expires_in }` and the session cookie set again; 401 with the cookie cleared for no/unreadable cookie or `invalid_grant`; 503 with the cookie untouched for every other Google or network failure.
- `signout`: 204, cookie cleared, even if revoking fails.

- [ ] **Step 1: Write the failing tests**
  - cookie: `open(await seal('r', k), k) === 'r'`; two seals of the same text differ; a flipped character, another key, `''` and `'%%%'` give `null`.
  - routes (Google faked through `fetchImpl`):
    - `start sends offline access, consent and a state that matches its cookie`
    - `callback with a matching state sets a session cookie that does not contain the refresh token` (assert `signin=ok` and the header has no `'refresh-1'`)
    - `callback fails and sets no session on: state mismatch, missing state cookie, error param, no refresh_token, scope without drive.file, Google error, network throw` (assert `signin=failed`, no `__Host-fitracker_rt=` value)
    - `token returns an access token and renews the cookie`
    - `token answers 401 and clears the cookie on no cookie, a tampered cookie and invalid_grant`
    - `token answers 503 and keeps the cookie on a 500, invalid_client and a network throw` (assert no `Set-Cookie`)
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
- In `auth.ts`: `Auth` gains `background?: { refused(): boolean }` (present only when renewal needs no tap; `refused()` is true when the last attempt got 401).
- In `auth.ts`: `createTokenHolder(now: () => number, store?: TokenStore)` returning `{ keep(token: string, expiresIn: number): void; drop(): string | null; token(): string | null; restore(): Promise<void>; onExpired(fn): void; onExpiring(fn): void }` — the existing timer and storage code moved out of `createAuth`; `drop` clears token, timers and storage and returns what was held.
- `createServerAuth(deps: { fetch: typeof fetch; navigate: (url: string) => void; online: () => boolean; now?: () => number; store?: TokenStore }): Auth & { restore(): Promise<void> }`
- `signInReturn(href: string): { result: 'ok' | 'failed' | null; cleanUrl: string }`

**Behaviour:** `silentSignIn` is `POST /api/auth/token` with `X-Requested-With: XMLHttpRequest`, one request at a time, never throws. `signIn` calls `navigate('/api/auth/start')` and returns a promise that never settles (the page is leaving); offline it rejects without navigating. `signOut` drops the token and sends `POST /api/auth/signout` with `keepalive: true`, ignoring failure.

- [ ] **Step 1: Write the failing tests**
  - `a 200 holds the token and saves it with its expiry`
  - `a 401 returns false and refused() is true; a 503, a network error and a non-JSON 200 return false and refused() is false`
  - `two calls share one request`
  - `an answer arriving after signOut is ignored` (hold the fetch, `signOut()`, resolve with 200; expect `false` and `token() === null`)
  - `signIn navigates to /api/auth/start`; `signIn offline rejects and does not navigate`
  - `signOut posts to /api/auth/signout, clears the store, and does not throw when offline`
  - `signInReturn reads ok and failed, ignores other values, and removes only signin from the URL` (e.g. `https://a.example/?signin=ok&x=1#h` → `'ok'`, `/?x=1#h`)
- [ ] **Step 2: Run** `timeout 120 pnpm test serverAuth signInReturn auth` — Expected: new files FAIL.
- [ ] **Step 3: Implement.** The stale-answer rule is a counter bumped by `signOut` and compared after each await.
- [ ] **Step 4: Run** the same command and `timeout 300 pnpm typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: Auth implementation that renews through the sign-in server`.

### Task 4: App wiring

**Files:**
- Modify: `src/lib/app.svelte.ts`, `src/main.ts`, `src/lib/messages.ts`, `src/lib/devFake.ts`, `vite.config.ts`
- Test: `src/lib/app.test.ts`, `e2e/auth.spec.ts` (new), `e2e/pwa.spec.ts`

**Interfaces — Consumes:** Task 3. **Produces:** `Env.signInResult?: 'ok' | 'failed'`; `messages.signInFailed: 'Sign-in did not finish. Try again.'`

**Rules when `env.auth.background` is set** (without it every existing path and test stays as is):
- `init`: `signInResult === 'ok'` clears the remembered sign-out before anything else; `'failed'` shows `signInFailed`. If sign-out is still remembered and online, call `auth.signOut()` again. Otherwise, with no token, call `trySilent()` **even with no sheet linked**, in place of the `sync()` call. Register `onExpiring` → `trySilent(false, true)`.
- `trySilent`: returns false for `fromGesture`; skips the no-sheet guard; on failure with `refused()`, sets `signedIn = false`, `authExpired = true`, `gestureTried = true`.
- `sync`: with no token and not signed out on purpose, calls `trySilent()` and returns, without setting `authExpired`.
- `reconnectNeeded` also requires a linked sheet.

- [ ] **Step 1: Write the failing tests** in `app.test.ts`, with a `background` auth stub:
  - `renews at launch without a tap and syncs`
  - `renews at launch with no sheet linked, so Create does not call signIn` (Review Focus 1: assert `signIn` not called after `createFromTemplate()`)
  - `signin=ok clears a remembered sign-out and renews` (Review Focus 2)
  - `a remembered sign-out without signin=ok stays signed out, repeats signOut, and never renews`
  - `a refused renewal shows Reconnect when a sheet is linked, and not when none is`
  - `an unavailable server shows no banner and keeps the queued entry; the next sync sends it` (Review Focus 5)
  - `a tap never renews`
  - `expiring renews the token`
  - `signin=failed shows the message`
- [ ] **Step 2: Run** `timeout 120 pnpm test app.test` — Expected: the new tests FAIL.
- [ ] **Step 3: Implement the rules.**
- [ ] **Step 4: Wire `main.ts`:** `VITE_AUTH_SERVER === '1'` picks `createServerAuth` (same token store), else `createAuth`; take `signInReturn(location.href)`, apply `cleanUrl` with `history.replaceState`, pass `result`. In `devFake.ts`, `?serverauth` uses `createServerAuth` with the real `fetch` and `location.assign`, sets `fake: false`, and passes `signInResult`.
- [ ] **Step 5: Add `navigateFallbackDenylist: [/^\/api\//]`** to the workbox options.
- [ ] **Step 6: Write `e2e/auth.spec.ts`** with `page.route('**/api/auth/**')`, opening `/?serverauth`:
  - `with a session the app is signed in at launch, no banner` (Settings shows Sign out)
  - `without one, Reconnect goes to /api/auth/start`
  - `server unavailable: no banner`
  - `offline: an added entry stays pending, no banner`
  And in `pwa.spec.ts`: `the service worker leaves /api/ alone` (fetch `/sw.js`, expect it to contain `denylist`).
- [ ] **Step 7: Run** `timeout 300 pnpm typecheck && timeout 120 pnpm lint && timeout 120 pnpm test && timeout 600 pnpm exec playwright test` — Expected: all pass.
- [ ] **Step 8: Commit** `feat: stay signed in through the sign-in server`.

### Task 5: Rules, docs and hand checks

**Files:**
- Modify: `AGENTS.md`, `docs/deploy-your-own.md`, `docs/corner-cases.md`, `docs/verification-checklist.md`, `docs/README.md` (only if it describes sign-in)

- [ ] **Step 1: `AGENTS.md`:** after "No backend for data. Do not add one." add that the optional sign-in server in `functions/` is the one exception and handles sign-in only. In **Auth**, add that with that server the refresh token exists only in its encrypted `HttpOnly` cookie.
- [ ] **Step 2: `deploy-your-own.md`:** add an optional "Stay signed in" section (redirect URI `https://<host>/api/auth/callback`, the three secrets via `wrangler pages secret put`, `VITE_AUTH_SERVER=1` at build, deploy from the repo root so `functions/` is included, root path only, preview deploys and `pnpm dev` keep the hourly sign-in). Replace the "client secret is never used" paragraph.
- [ ] **Step 3: Check the bundling note:** run `timeout 180 pnpm dlx wrangler pages functions build --outdir <scratch dir>`; if it needs `esbuild`'s build script, say so in the section.
- [ ] **Step 4: `corner-cases.md`:** rewrite the sign-in line for both modes, including: Sign out ends your other devices' sessions; changing `AUTH_COOKIE_KEY` signs everyone out; a session unused for six months expires.
- [ ] **Step 5: `verification-checklist.md`** — add, each with its pass condition: sign in; reopen after 70 minutes with no window; second device, then the first still renews; sign out, then check the second device; iPhone home-screen app; first run on a new device reaches a linked sheet with one trip to Google; no token or secret in page storage or network responses other than the access token.
- [ ] **Step 6: Run** `timeout 120 pnpm lint && timeout 120 pnpm test` — Expected: pass.
- [ ] **Step 7: Commit** `docs: optional sign-in server`.

After Task 5: whole-branch review by a fresh Opus reviewer (access control, races, data loss), fix test-first, hand the user the checklist, and open the PR into `dev` only once they confirm.
