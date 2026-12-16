import { describe, expect, it } from 'vitest'
import { sha256Hex, toTemplateSnapshot, type SpreadsheetBody } from './templateSnapshot'

const versionTag = { metadataId: 7, metadataKey: 'fitracker.schemaVersion', metadataValue: '3', visibility: 'DOCUMENT', location: { locationType: 'SPREADSHEET', spreadsheet: true } }
type Cell = Record<string, unknown>
const tab = (title: string, rows: Cell[][] = [], extra: Record<string, unknown> = {}) =>
  ({ properties: { title }, data: [{ rowData: rows.map((values) => ({ values })) }], ...extra })
const text = (s: string) => ({ userEnteredValue: { stringValue: s } })
const header = [text('h')]

const book = (...sheets: ReturnType<typeof tab>[]): SpreadsheetBody => ({
  properties: { title: 'Private title', locale: 'en_GB', timeZone: 'Europe/Madrid', autoRecalc: 'ON_CHANGE', spreadsheetTheme: { primaryFontFamily: 'Arial' }, defaultFormat: {} },
  developerMetadata: [versionTag],
  sheets,
})
const run = (read: SpreadsheetBody) => toTemplateSnapshot(read, 'abc')

describe('toTemplateSnapshot', () => {
  it('keeps only the settable spreadsheet properties and passes cells through', async () => {
    const ledger = tab('Ledger', [header])
    const out = (await run(book(ledger))).spreadsheet
    expect(out.properties).toEqual({ locale: 'en_GB', timeZone: 'Europe/Madrid', autoRecalc: 'ON_CHANGE', spreadsheetTheme: { primaryFontFamily: 'Arial' } })
    expect(out.sheets[0].data).toEqual(ledger.data)
  })
  it('hashes the script', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect((await run(book(tab('Ledger')))).scriptSha256).toBe(await sha256Hex('abc'))
  })
  it('drops editor addresses', async () => {
    const protectedRanges = [{ protectedRangeId: 1, warningOnly: true, requestingUserCanEdit: true, editors: { users: ['someone@example.test'] } }]
    const out = await run(book(tab('Expenses', [], { protectedRanges })))
    expect(out.spreadsheet.sheets[0].protectedRanges).toEqual([{ protectedRangeId: 1, warningOnly: true }])
    expect(JSON.stringify(out)).not.toContain('@')
  })
  it('output holds exactly one developer metadata entry', async () => {
    const other = { ...versionTag, metadataKey: 'fitracker.icon.account.Mine' }
    const nested = { developerMetadata: [other] }
    const sheet = { properties: { title: 'Ledger' }, developerMetadata: [other], data: [{ rowData: [], rowMetadata: [{ pixelSize: 21, ...nested }], columnMetadata: [{ pixelSize: 100, ...nested }] }] }
    const out = (await run({ ...book(), developerMetadata: [versionTag, other], sheets: [sheet] })).spreadsheet
    expect(out.developerMetadata).toEqual([{ metadataKey: 'fitracker.schemaVersion', metadataValue: '3', visibility: 'DOCUMENT', location: { spreadsheet: true } }])
    expect(JSON.stringify(out.sheets)).not.toContain('metadataKey')
    expect(out.sheets[0].data).toEqual([{ rowData: [], rowMetadata: [{ pixelSize: 21 }], columnMetadata: [{ pixelSize: 100 }] }])
  })
  it('refuses a template with a typed ledger row', async () => {
    await expect(run(book(tab('Ledger', [header, [{}, text('Rent')]])))).rejects.toThrow('Ledger!B2')
  })
  it('counts the rows of a later data block from its start row', async () => {
    const sheet = { properties: { title: 'Rates' }, data: [{ startRow: 4, startColumn: 1, rowData: [{ values: [text('x')] }] }] }
    await expect(run({ ...book(), sheets: [sheet] })).rejects.toThrow('Rates!B5')
  })
  it('refuses a note on a data row', async () => {
    await expect(run(book(tab('Accounts', [header, [{ note: 'IBAN' }]])))).rejects.toThrow('Accounts!A2')
  })
  it('allows the J2 formula and unticked boxes', async () => {
    const rows = [header, [{ userEnteredValue: { formulaValue: '=1' } }, { userEnteredValue: { boolValue: false } }, { userEnteredFormat: {} }]]
    await expect(run(book(tab('Ledger', rows)))).resolves.toBeDefined()
  })
  it('refuses a ticked box in a data tab', async () => {
    await expect(run(book(tab('Categories', [header, [{ userEnteredValue: { boolValue: true } }]])))).rejects.toThrow('Categories!A2')
  })
  it('allows the template Settings and refuses another base currency or extra rows', async () => {
    const settings = (b1: string, ...more: Cell[][]) => tab('Settings', [[text('Base currency'), text(b1)], [], [text('note')], ...more])
    await expect(run(book(settings('EUR')))).resolves.toBeDefined()
    await expect(run(book(settings('GBP')))).rejects.toThrow('Settings!B1')
    await expect(run(book(settings('EUR', [text('mine')])))).rejects.toThrow('Settings!A4')
  })
  it('refuses an unknown tab', async () => {
    await expect(run(book(tab('My notes')))).rejects.toThrow('My notes')
  })
  it('refuses a chart without data series', async () => {
    const chart = (spec: object) => tab('Balances', [], { charts: [{ spec: { title: 'Net worth', ...spec } }] })
    const range = { sourceRange: { sources: [{}] } }
    await expect(run(book(chart({ basicChart: { domains: [{}] } })))).rejects.toThrow('Balances: the chart "Net worth" has no data series')
    await expect(run(book(chart({ basicChart: { series: [] } })))).rejects.toThrow('no data series')
    await expect(run(book(chart({ pieChart: { domain: range } })))).rejects.toThrow('no data series')
    await expect(run(book(chart({ basicChart: { series: [{ series: range }] } })))).resolves.toBeDefined()
    await expect(run(book(chart({ pieChart: { domain: range, series: range } })))).resolves.toBeDefined()
  })
  it('refuses a missing or wrong schema version', async () => {
    await expect(run({ ...book(), developerMetadata: [] })).rejects.toThrow('schemaVersion')
    await expect(run({ ...book(), developerMetadata: [{ ...versionTag, metadataValue: '2' }] })).rejects.toThrow('schemaVersion')
  })
})
