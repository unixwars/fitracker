import { ApiError, AuthExpired, RateLimited } from '../errors'
import type { RenderOption, SheetsApi } from './types'

const BASE = 'https://sheets.googleapis.com/v4/spreadsheets'

function retryAfterMs(header: string | null): number {
  if (!header?.trim()) return 2000
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return seconds * 1000
  const date = Date.parse(header)
  return Number.isNaN(date) ? 2000 : Math.max(0, date - Date.now())
}

async function gzip(text: string): Promise<ArrayBuffer> {
  // Buffered, not streamed: a stream as a request body fails in Safari and Firefox.
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
}

function requester(getToken: () => string | null, fetchImpl: typeof fetch) {
  return async function request<T>(method: 'GET' | 'POST', url: string, body?: unknown, compress = false): Promise<T> {
    const token = getToken()
    if (!token) throw new AuthExpired()
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
    let payload: BodyInit | undefined
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
      payload = JSON.stringify(body)
      if (compress && typeof CompressionStream !== 'undefined') {
        headers['Content-Encoding'] = 'gzip'
        payload = await gzip(payload)
      }
    }
    const res = await fetchImpl(url, { method, headers, body: payload })
    if (res.status === 401) throw new AuthExpired()
    if (res.status === 429) throw new RateLimited(retryAfterMs(res.headers.get('Retry-After')))
    if (!res.ok) throw new ApiError(res.status, (await res.text()).slice(0, 300))
    return (await res.json()) as T
  }
}

/** One authorised Sheets request with the app's error mapping; also used by the snapshot tool (scripts/snapshot). */
export const createSheetsRequest: (getToken: () => string | null, fetchImpl?: typeof fetch) => <T>(method: 'GET' | 'POST', url: string, body?: unknown) => Promise<T> =
  (getToken, fetchImpl = fetch) => requester(getToken, fetchImpl)

export function createSheetsApi(getToken: () => string | null, fetchImpl: typeof fetch = fetch): SheetsApi {
  const request = requester(getToken, fetchImpl)

  const lookup = (key: string) => ({ developerMetadataLookup: { metadataKey: key, visibility: 'DOCUMENT', locationType: 'SPREADSHEET' } })
  async function metadataValue(id: string, key: string): Promise<string | null> {
    const r = await request<{ matchedDeveloperMetadata?: { developerMetadata: { metadataValue: string } }[] }>(
      'POST', `${BASE}/${id}/developerMetadata:search`, { dataFilters: [lookup(key)] })
    const hit = r.matchedDeveloperMetadata?.[0]
    return hit ? (hit.developerMetadata.metadataValue ?? '') : null // an empty value may be left out of the JSON: the entry still exists
  }

  async function listMetadata(id: string, prefix: string): Promise<Record<string, string>> {
    const r = await request<{ matchedDeveloperMetadata?: { developerMetadata: { metadataKey: string; metadataValue?: string } }[] }>(
      'POST', `${BASE}/${id}/developerMetadata:search`,
      { dataFilters: [{ developerMetadataLookup: { visibility: 'DOCUMENT', locationType: 'SPREADSHEET' } }] })
    const out: Record<string, string> = {}
    for (const m of r.matchedDeveloperMetadata ?? []) {
      const { metadataKey: k, metadataValue: v } = m.developerMetadata
      if (k.startsWith(prefix) && (v || !(k in out))) out[k] = v ?? '' // if a key has duplicates, a non-empty value wins
    }
    return out
  }

  // DOCUMENT-level developer metadata: update the entry when the key exists, otherwise create it.
  async function setMetadata(id: string, key: string, value: string): Promise<void> {
    const req = (await metadataValue(id, key)) !== null
      ? { updateDeveloperMetadata: { dataFilters: [lookup(key)], developerMetadata: { metadataValue: value }, fields: 'metadataValue' } }
      : { createDeveloperMetadata: { developerMetadata: { metadataKey: key, metadataValue: value, location: { spreadsheet: true }, visibility: 'DOCUMENT' } } }
    await request('POST', `${BASE}/${id}:batchUpdate`, { requests: [req] })
  }

  return {
    async createSpreadsheet(body) {
      const r = await request<{ spreadsheetId?: string }>('POST', BASE, body, true)
      if (!r.spreadsheetId) throw new ApiError(200, 'The create response had no spreadsheet id')
      return r.spreadsheetId
    },
    async batchGet(id, ranges, render: RenderOption = 'UNFORMATTED_VALUE') {
      const q = [...ranges.map((r) => `ranges=${encodeURIComponent(r)}`), 'majorDimension=ROWS', `valueRenderOption=${render}`, 'dateTimeRenderOption=SERIAL_NUMBER']
      const r = await request<{ valueRanges?: { values?: unknown[][] }[] }>('GET', `${BASE}/${id}/values:batchGet?${q.join('&')}`)
      return ranges.map((_, i) => r.valueRanges?.[i]?.values ?? [])
    },
    async valuesBatchUpdate(id, data, input = 'RAW') {
      await request('POST', `${BASE}/${id}/values:batchUpdate`, { valueInputOption: input, data })
    },
    async sheetInfo(id) {
      const meta = await request<{ properties: { title: string }; sheets: { properties: { sheetId: number; title: string } }[] }>(
        'GET', `${BASE}/${id}?fields=properties.title,sheets.properties(sheetId,title)`)
      return { title: meta.properties.title, tabs: Object.fromEntries(meta.sheets.map((x) => [x.properties.title, x.properties.sheetId])) }
    },
    // Grows a tab with appendDimension. (values:append is not used: on the real template it lands one column to the right.)
    // The new rows get the number formats and the data validation of the last existing row, so a date typed or written
    // there looks and is checked like the rest of the column.
    async growTab(id, tab, rows) {
      const meta = await request<{ sheets: { properties: { sheetId: number; title: string; gridProperties: { rowCount: number; columnCount: number } } }[] }>(
        'GET', `${BASE}/${id}?fields=sheets.properties(sheetId,title,gridProperties.rowCount,gridProperties.columnCount)`)
      const sheet = meta.sheets.find((x) => x.properties.title === tab)
      if (!sheet) throw new ApiError(400, `No tab ${tab}`)
      const { sheetId, gridProperties } = sheet.properties
      const missing = rows - gridProperties.rowCount
      if (missing <= 0) return
      const source = { sheetId, startRowIndex: gridProperties.rowCount - 1, endRowIndex: gridProperties.rowCount, startColumnIndex: 0, endColumnIndex: gridProperties.columnCount }
      const destination = { sheetId, startRowIndex: gridProperties.rowCount, endRowIndex: rows, startColumnIndex: 0, endColumnIndex: gridProperties.columnCount }
      await request('POST', `${BASE}/${id}:batchUpdate`, { requests: [
        { appendDimension: { sheetId, dimension: 'ROWS', length: missing } },
        { copyPaste: { source, destination, pasteType: 'PASTE_FORMAT' } },
        { copyPaste: { source, destination, pasteType: 'PASTE_DATA_VALIDATION' } },
      ] })
    },
    // A row written through the values API has the values but not always the look of its neighbours (a Google Sheets Table shows
    // TRUE where the rows above have checkboxes): copy the neighbour's formats and validation (rows are 1-based here).
    async copyRowStyle(id, tab, fromRow, toRow, columns) {
      const meta = await request<{ sheets: { properties: { sheetId: number; title: string } }[] }>('GET', `${BASE}/${id}?fields=sheets.properties(sheetId,title)`)
      const sheet = meta.sheets.find((x) => x.properties.title === tab)
      if (!sheet) throw new ApiError(400, `No tab ${tab}`)
      const { sheetId } = sheet.properties
      const rows = (row: number) => ({ sheetId, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 0, endColumnIndex: columns })
      await request('POST', `${BASE}/${id}:batchUpdate`, { requests: [
        { copyPaste: { source: rows(fromRow), destination: rows(toRow), pasteType: 'PASTE_FORMAT' } },
        { copyPaste: { source: rows(fromRow), destination: rows(toRow), pasteType: 'PASTE_DATA_VALIDATION' } },
      ] })
    },
    async valuesBatchClear(id, ranges) {
      await request('POST', `${BASE}/${id}/values:batchClear`, { ranges })
    },
    setMetadata,
    getMetadata: metadataValue,
    listMetadata,
  }
}
