// The snapshot of the template that Create posts to the Sheets API (docs/designs/specs/2026-12-16-create-sheet-from-snapshot.md).
// Built by scripts/snapshot from a spreadsheets.get of the template. It is committed to a public repo, so it refuses user data.
import { ACCOUNTS, BOOK_VERSION, BUDGETS, CATEGORIES, LEDGER, META_KEY, RATES, REFERENCE, SETTINGS, SNAPSHOTS, VIEW_TABS } from './schema'
import { numToCol } from './sheets/a1'

export const SNAPSHOT_FIELDS = 'properties,developerMetadata,namedRanges,sheets(properties,merges,conditionalFormats,protectedRanges,charts,basicFilter,bandedRanges,developerMetadata,data(startRow,startColumn,rowData(values(userEnteredValue,userEnteredFormat,dataValidation,note,textFormatRuns)),rowMetadata,columnMetadata))'

type Cell = { userEnteredValue?: { formulaValue?: string; boolValue?: boolean; stringValue?: string; numberValue?: number }; note?: string }
type GridData = { startRow?: number; startColumn?: number; rowData?: { values?: Cell[] }[]; rowMetadata?: object[]; columnMetadata?: object[] }
export type Chart = { chartId?: number; spec?: { title?: string; basicChart?: { series?: { series?: unknown }[] }; pieChart?: { series?: unknown } } }
type Sheet = { properties: { title: string }; data?: GridData[]; protectedRanges?: object[]; developerMetadata?: unknown; charts?: Chart[] }
type Metadata = { metadataKey: string; metadataValue?: string; visibility?: string }
export type SpreadsheetBody = { properties: Record<string, unknown>; sheets: Sheet[]; developerMetadata?: Metadata[]; namedRanges?: unknown[] }
export type TemplateSnapshot = { scriptSha256: string; spreadsheet: SpreadsheetBody }

const DATA_TABS: string[] = [LEDGER, SNAPSHOTS, ACCOUNTS, CATEGORIES, BUDGETS, RATES].map((t) => t.tab)
const TABS: string[] = [...DATA_TABS, SETTINGS.tab, ...VIEW_TABS]
const SETTINGS_ROWS = 3
const BASE_CURRENCY = 'EUR'

export async function sha256Hex(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function* cells(sheet: Sheet): Generator<{ row: number; name: string; cell: Cell }> {
  for (const d of sheet.data ?? []) {
    for (const [i, r] of (d.rowData ?? []).entries()) {
      for (const [j, cell] of (r.values ?? []).entries()) {
        const row = (d.startRow ?? 0) + i + 1
        yield { row, name: `${sheet.properties.title}!${numToCol((d.startColumn ?? 0) + j + 1)}${row}`, cell }
      }
    }
  }
}

const holdsSomething = ({ userEnteredValue: v, note }: Cell) => Boolean(note) || (v !== undefined && v.formulaValue === undefined && v.boolValue !== false)

function refuseUserData(sheet: Sheet): void {
  const tab = sheet.properties.title
  if (!TABS.includes(tab)) throw new Error(`Unknown tab: ${tab}`)
  for (const { row, name, cell } of cells(sheet)) {
    const mustBeEmpty = DATA_TABS.includes(tab) ? row > 1 : tab === SETTINGS.tab && row > SETTINGS_ROWS
    if (mustBeEmpty && holdsSomething(cell)) throw new Error(`${name} holds data: empty it in the template`)
    if (name === REFERENCE.base && cell.userEnteredValue?.stringValue !== BASE_CURRENCY) throw new Error(`${name} must be ${BASE_CURRENCY} in the template`)
  }
}

// The API reports no series for charts made with Apps Script's chart builder; recreated, they would have nothing to draw.
function refuseEmptyCharts(sheet: Sheet): void {
  for (const { spec } of sheet.charts ?? []) {
    const drawn = spec?.basicChart ? spec.basicChart.series?.length : spec?.pieChart ? spec.pieChart.series : true
    if (!drawn) throw new Error(`${sheet.properties.title}: the chart "${spec?.title ?? ''}" has no data series: run addCharts on the template`)
  }
}

const withoutMetadata = (items?: object[]) => items?.map((item) => ({ ...item, developerMetadata: undefined }))

function clean(sheet: Sheet): Sheet {
  return {
    ...sheet,
    developerMetadata: undefined,
    data: sheet.data?.map((d) => ({ ...d, rowMetadata: withoutMetadata(d.rowMetadata), columnMetadata: withoutMetadata(d.columnMetadata) })),
    protectedRanges: sheet.protectedRanges?.map((p) => ({ ...p, editors: undefined, requestingUserCanEdit: undefined })),
  }
}

export async function toTemplateSnapshot(read: SpreadsheetBody, script: string): Promise<TemplateSnapshot> {
  const tag = read.developerMetadata?.find((m) => m.metadataKey === META_KEY)
  if (tag?.metadataValue !== String(BOOK_VERSION)) throw new Error(`The template's ${META_KEY} is not ${BOOK_VERSION}`)
  read.sheets.forEach(refuseUserData)
  read.sheets.forEach(refuseEmptyCharts)
  const { locale, timeZone, autoRecalc, spreadsheetTheme } = read.properties
  const spreadsheet: SpreadsheetBody = {
    properties: { locale, timeZone, autoRecalc, spreadsheetTheme },
    namedRanges: read.namedRanges,
    developerMetadata: [{ metadataKey: tag.metadataKey, metadataValue: tag.metadataValue, visibility: tag.visibility, location: { spreadsheet: true } } as Metadata],
    sheets: read.sheets.map(clean),
  }
  // The round trip removes the keys set to undefined above.
  return JSON.parse(JSON.stringify({ scriptSha256: await sha256Hex(script), spreadsheet })) as TemplateSnapshot
}
