# Stay signed in (optional sign-in server)

Status: approved 2026-12-16; revised the same day after the plan review.

## Why
Google's browser-only sign-in gives an access token that lasts about an hour and can only be renewed from a tap, with a Google window. Opening the app and adding an entry should not involve Google.

## Goals / non-goals / anti-goals
- Goals: sign in once per device and stay signed in for months; renew with no window and no tap, at launch included.
- Non-goals: proxying or storing sheet data; user accounts or a database of our own; another identity provider; sign-in without a connection.
- Anti-goals: the client secret or refresh token reaching page code, the repo or logs; a deployment without the server breaking.

## Constraints
- Data still goes straight from the browser to Google. The server only handles sign-in.
- Scope stays `drive.file`. No new runtime dependency.
- The OAuth consent screen is *In production* (in *Testing*, refresh tokens expire after 7 days).

## Approaches
- **A. Browser only, better renewal.** Preload Google's script, pass an account hint, renew shortly before expiry. Small, but still an hourly window that a browser may refuse. Rejected by the user.
- **B. Sign-in server that keeps the refresh token in an encrypted cookie (chosen).** Stateless, no storage to run. Costs a secret, a server piece and extra setup for each deployment.

Within B:
- **B1. Full-page redirect to Google (chosen).** Asking for offline access with `prompt=consent` is the documented way to get a refresh token on every sign-in, so a second device works. The page leaves and comes back.
- **B2. Google popup code flow.** Stays on the page, but its settings cannot ask for offline access or force consent, and Google documents a refresh token only on the first authorization.

## Design

### Server
Cloudflare Pages Functions under `/api/auth/`. Each is a thin file in `functions/` over a `Request → Response` function in `src/lib`, with a test beside it.

| Route | Does |
|---|---|
| `GET start` | Sets a short-lived `state` cookie (`SameSite=Lax`) and redirects to Google: `response_type=code`, `drive.file`, `access_type=offline`, `prompt=consent select_account`. |
| `GET callback` | Checks `state`, exchanges the code with the client secret, checks that `drive.file` was granted and a refresh token came back, sets the session cookie, redirects to the app. Any failure redirects to the app with a failure flag and sets no session. |
| `POST token` | Decrypts the cookie, asks Google for an access token, returns it with its lifetime, and renews the cookie's age. |
| `POST signout` | Revokes the refresh token at Google and clears the cookie. Safe to repeat. With `?revoke=0` it only clears the cookie. |

- Session cookie: the refresh token encrypted with AES-GCM (WebCrypto), `HttpOnly; Secure; SameSite=Strict; Path=/`, `__Host-` prefix, max age 400 days.
- `POST` routes require the header `X-Requested-With` and a matching `Origin`.
- All responses are `Cache-Control: no-store`. Tokens and codes are never logged.
- `token` answers 401 and clears the cookie when there is no readable cookie or Google says `invalid_grant`. A Google or network failure answers 503 and keeps the cookie. A server set up wrongly (missing or rejected secret) answers 500 and keeps the cookie.
- Secrets, set in Cloudflare: `GOOGLE_CLIENT_SECRET`, `AUTH_COOKIE_KEY`. The client ID is also needed at run time. Names are listed in `.env.example`.

### App
- A build flag (`VITE_AUTH_SERVER=1`) picks between the new sign-in and today's, both behind the existing `Auth` interface. Without the flag, behaviour is unchanged.
- With the flag:
  - A token is fetched without a tap: at launch, on return to the app, before a sync that has none, and shortly before expiry.
  - The first-tap silent sign-in is not used, and Google's sign-in script is not loaded for sign-in.
  - A 401 shows the Reconnect banner (only when a sheet is linked). A 503 or no connection shows no banner; entries stay queued and the app retries with growing pauses. If it keeps failing, or the server is set up wrongly, the app says it can't reach sign-in.
  - A Google 401 while a token is still held (for example after Sign out on another device) renews it, or shows Reconnect.
  - Sign in and Reconnect navigate to `start`, after checking it answers; without a connection they say so and stay on the app. From the first-run screen, the person taps "Create" or "Link" again after returning.
  - Sign out is remembered as today. If it happens offline, `signout` is called again at the next launch that has a connection. It waits for a renewal in flight, so a late reply cannot restore the cookie.
  - Dropping a token of the wrong Google account uses `?revoke=0`, so that account stays signed in elsewhere.
- The access token is still kept in IndexedDB with its expiry, under the current rule.
- The service worker must not answer `/api/` navigations with `index.html` (`navigateFallbackDenylist`).

### Changes to rules and docs
- `AGENTS.md`: "No backend for data" stays and gains the sign-in server as the one exception. The Auth rule adds that the refresh token exists only in the encrypted cookie.
- `docs/deploy-your-own.md`: optional setup (redirect URI `https://<host>/api/auth/callback`, the two secrets, the flag); remove "the client secret is never used".
- `docs/corner-cases.md`: rewrite the sign-in line.
- This reverses the "no auth broker" decision in `2026-11-10-fitracker-design.md`.

## Tradeoffs accepted
- A stolen session cookie gives long-lived access to the files the app can open, not just one hour.
- Sign out revokes Google's grant, which signs out that person's other devices too.
- Changing `AUTH_COOKIE_KEY` signs everyone out.
- Two sign-in paths to maintain, so that deployments without the server keep working.
- Preview deployments and `pnpm dev` use the old sign-in (each server origin needs its own registered redirect URI).

## Testing
- Unit: each route (state mismatch, missing refresh token or scope, tampered cookie, `invalid_grant`, Google failure, missing header or wrong origin) and the new `Auth` implementation.
- Playwright: `/api/auth/*` stubbed; launch with a session, without one, offline.
- By hand, on a deployed copy: sign in; come back after more than an hour; second device; sign out; **iPhone home-screen app**.

## Risk to check first
The redirect inside an installed iPhone app must return to the app with the cookie usable there. This is untested, including the short-lived `state` cookie that must survive the trip. A throwaway deploy proves both on a borrowed iPhone before the pull request (the app is built first, because the phone is only available at a weekend); if it fails, B2 is reconsidered.

## Left to the builder
Module names, cookie encoding, retry timing, message wording, and whether `wrangler` needs `esbuild` approved to bundle Functions.
