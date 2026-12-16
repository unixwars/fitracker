import { describe, expect, it } from 'vitest'
import { open, readCookie, seal } from './cookie'

const key = btoa('k'.repeat(32))

describe('sealed cookie', () => {
  it('opens what it sealed, differently each time', async () => {
    const a = await seal('r', key)
    expect(await open(a, key)).toBe('r')
    expect(await seal('r', key)).not.toBe(a)
  })
  it('gives null for anything unreadable', async () => {
    const a = await seal('refresh', key)
    const flipped = (a[20] === 'A' ? 'B' : 'A')
    expect(await open(a.slice(0, 20) + flipped + a.slice(21), key)).toBeNull()
    expect(await open(a, btoa('x'.repeat(32)))).toBeNull()
    expect(await open('', key)).toBeNull()
    expect(await open('%%%', key)).toBeNull()
  })
  it('reads one cookie by exact name', () => {
    const req = new Request('https://a.example/', { headers: { Cookie: 'xa=1; a=2; b=3' } })
    expect(readCookie(req, 'a')).toBe('2')
    expect(readCookie(req, 'c')).toBeNull()
  })
})
