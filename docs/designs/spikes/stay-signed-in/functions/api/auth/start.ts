// Throwaway spike: sends the browser to Google with a state cookie, as the real route will.
export const onRequestGet = ({ request, env }: { request: Request; env: { GOOGLE_CLIENT_ID: string } }) => {
  const state = crypto.randomUUID()
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: new URL('/api/auth/callback', request.url).href,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/drive.file',
    access_type: 'offline',
    prompt: 'consent select_account',
    state,
  }).toString()
  return new Response(null, {
    status: 302,
    headers: {
      Location: url.href,
      'Set-Cookie': `__Host-spike-state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`,
      'Cache-Control': 'no-store',
    },
  })
}
