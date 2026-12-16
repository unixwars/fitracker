// Throwaway spike: ignores the code; only reports whether the state cookie came back and sets the session-like cookie.
export const onRequestGet = ({ request }: { request: Request }) => {
  const state = new URL(request.url).searchParams.get('state')
  const cookies = (request.headers.get('Cookie') ?? '').split('; ')
  const match = state !== null && cookies.includes(`__Host-spike-state=${state}`)
  const headers = new Headers({ Location: `/?state=${match ? 'match' : 'missing'}`, 'Cache-Control': 'no-store' })
  headers.append('Set-Cookie', '__Host-spike=1; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400')
  headers.append('Set-Cookie', '__Host-spike-state=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0')
  return new Response(null, { status: 302, headers })
}
