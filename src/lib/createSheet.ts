import { ApiError } from './errors'
import type { SheetsApi } from './sheets/types'
import type { SpreadsheetBody, TemplateSnapshot } from './templateSnapshot'

export const withTitle = (spreadsheet: SpreadsheetBody, title: string): SpreadsheetBody => ({ ...spreadsheet, properties: { ...spreadsheet.properties, title } })

/** Creates the person's own sheet from the template snapshot served at `url`, and returns its id. */
export async function createFromSnapshot(api: Pick<SheetsApi, 'createSpreadsheet'>, url: string, title: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(url, { cache: 'no-cache' }) // some hosts cache files for minutes
  if (!res.ok) throw new ApiError(res.status, 'The template snapshot could not be loaded')
  const { spreadsheet } = (await res.json()) as Partial<TemplateSnapshot>
  if (!Array.isArray(spreadsheet?.sheets)) throw new ApiError(res.status, 'The template snapshot holds no sheets')
  return api.createSpreadsheet(withTitle(spreadsheet, title))
}
