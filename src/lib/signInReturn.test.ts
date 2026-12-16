import { describe, expect, it } from 'vitest'
import { signInReturn } from './signInReturn'

describe('signInReturn', () => {
  it('reads a failed sign-in and removes only that parameter', () => {
    expect(signInReturn('https://a.example/?signin=failed&x=1#h')).toEqual({ failed: true, cleanUrl: '/?x=1#h' })
  })
  it('ignores other values and other addresses', () => {
    expect(signInReturn('https://a.example/?signin=ok')).toEqual({ failed: false, cleanUrl: '/' })
    expect(signInReturn('https://a.example/?serverauth')).toEqual({ failed: false, cleanUrl: '/?serverauth' })
  })
})
