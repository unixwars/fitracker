# Spike: sign-in redirect in an installed iPhone app

Throwaway. Question: after the trip to Google, do both cookies work inside a home-screen app? No secret and no token are involved.

## Run it

In a terminal inside the devbox (Node is there), from this folder:

```bash
npx --yes wrangler@4 login --device   # once
npx --yes wrangler@4 pages deploy public --project-name fitracker-signin-spike --branch feat/stay-signed-in
npx --yes wrangler@4 pages secret put GOOGLE_CLIENT_ID --project-name fitracker-signin-spike   # paste the client ID
npx --yes wrangler@4 pages deploy public --project-name fitracker-signin-spike --branch feat/stay-signed-in   # picks up the value
```

In Google Cloud, on the OAuth client, add `https://fitracker-signin-spike.pages.dev/api/auth/callback` (use the host Wrangler printed) under *Authorized redirect URIs*. It can take a few minutes to apply.

## On the iPhone

1. Open the site in Safari, then Share, Add to Home Screen.
2. Open it from the icon and tap **Sign in**. Any Google account will do.
3. **Pass:** you land back inside the installed app (no Safari toolbar) showing `installed app: yes`, `state: match` and `cookie: true`.
4. Close the app fully and reopen it. **Pass:** still `cookie: true`.
5. Afterwards delete the icon, and sign that Google account out on a borrowed phone.

Then delete the Pages project and the redirect URI, and run `npx --yes wrangler@4 logout`.

## Result

- 2026-12-16, Chrome on desktop (not an installed app): `state: match`, `cookie: true`.
- iPhone installed app: not run here. The spike is retired; check S7 in `docs/verification-checklist.md` covers it with the real app, before the pull request.
