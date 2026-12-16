import { describe, expect, it } from 'vitest'
import { createFromSnapshot } from './createSheet'
import { ApiError } from './errors'
import { createFakeSheets } from './sheets/fakeSheets'

const snapshot = { scriptSha256: 'x', spreadsheet: { properties: { locale: 'en_GB' }, sheets: [{ properties: { title: 'Ledger' } }] } }
const serve = (body: string, status = 200) => {
  const urls: string[] = []
  const fetchImpl = (async (url: string) => { urls.push(url); return new Response(body, { status }) }) as unknown as typeof fetch
  return { urls, fetchImpl }
}

describe('createFromSnapshot', () => {
  it('posts the snapshot with the title', async () => {
    const api = createFakeSheets()
    const { urls, fetchImpl } = serve(JSON.stringify(snapshot))
    expect(await createFromSnapshot(api, '/base/template-snapshot.json', 'Fitracker', fetchImpl)).toBe('created-1')
    expect(urls).toEqual(['/base/template-snapshot.json'])
    expect(api.created).toEqual([{ properties: { locale: 'en_GB', title: 'Fitracker' }, sheets: snapshot.spreadsheet.sheets }])
  })
  it('asks the server again instead of using a cached copy', async () => {
    const init: unknown[] = []
    const fetchImpl = (async (_url: string, options: unknown) => { init.push(options); return new Response(JSON.stringify(snapshot)) }) as unknown as typeof fetch
    await createFromSnapshot(createFakeSheets(), '/x', 'F', fetchImpl)
    expect(init).toEqual([{ cache: 'no-cache' }])
  })
  it('fails on a 404 without creating', async () => {
    const api = createFakeSheets()
    await expect(createFromSnapshot(api, '/x', 'F', serve('missing', 404).fetchImpl)).rejects.toBeInstanceOf(ApiError)
    expect(api.created).toEqual([])
  })
  it('fails on an HTML page or a wrong file without creating', async () => {
    const api = createFakeSheets()
    await expect(createFromSnapshot(api, '/x', 'F', serve('<!doctype html>').fetchImpl)).rejects.toThrow()
    await expect(createFromSnapshot(api, '/x', 'F', serve('{}').fetchImpl)).rejects.toBeInstanceOf(ApiError)
    expect(api.created).toEqual([])
  })
})
