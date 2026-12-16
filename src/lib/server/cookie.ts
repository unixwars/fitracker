// Cookies of the sign-in server: AES-GCM sealing and reading (spec 2026-12-16).
const IV_BYTES = 12

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const toBase64Url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const fromBase64Url = (s: string) => fromBase64(s.replaceAll('-', '+').replaceAll('_', '/'))

const importKey = (keyB64: string) => crypto.subtle.importKey('raw', fromBase64(keyB64), 'AES-GCM', false, ['encrypt', 'decrypt'])

export async function seal(text: string, keyB64: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await importKey(keyB64), new TextEncoder().encode(text))
  const out = new Uint8Array(IV_BYTES + data.byteLength)
  out.set(iv)
  out.set(new Uint8Array(data), IV_BYTES)
  return toBase64Url(out)
}

/** Null for anything unreadable; never throws. */
export async function open(sealed: string, keyB64: string): Promise<string | null> {
  try {
    const bytes = fromBase64Url(sealed)
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, IV_BYTES) }, await importKey(keyB64), bytes.slice(IV_BYTES))
    return new TextDecoder().decode(data)
  } catch {
    return null
  }
}

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get('Cookie') ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
  return null
}
