/** The sign-in server comes back to `/?signin=failed` when it could not sign the person in. */
export function signInReturn(href: string): { failed: boolean; cleanUrl: string } {
  const url = new URL(href)
  const value = url.searchParams.get('signin')
  if (value !== null) url.searchParams.delete('signin')
  return { failed: value === 'failed', cleanUrl: url.pathname + url.search + url.hash }
}
