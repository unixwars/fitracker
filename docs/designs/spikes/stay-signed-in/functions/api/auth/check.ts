// Throwaway spike: does a same-origin request from the page carry the cookie?
export const onRequestPost = ({ request }: { request: Request }) =>
  Response.json(
    { cookie: (request.headers.get('Cookie') ?? '').split('; ').includes('__Host-spike=1') },
    { headers: { 'Cache-Control': 'no-store' } },
  )
