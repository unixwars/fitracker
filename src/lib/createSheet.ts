import { ApiError } from './errors'
import type { SheetsApi } from './sheets/types'
import type { TemplateSnapshot } from './templateSnapshot'

/** Creates the person's own sheet from the template snapshot served at `url`, and returns its id. */
export async function createFromSnapshot(api: Pick<SheetsApi, 'createSpreadsheet'>, url: string, title: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(url)
  if (!res.ok) throw new ApiError(res.status, 'The template snapshot could not be loaded')
  const { spreadsheet } = (await res.json()) as Partial<TemplateSnapshot>
  if (!Array.isArray(spreadsheet?.sheets)) throw new ApiError(res.status, 'The template snapshot holds no sheets')
  return api.createSpreadsheet({ ...spreadsheet, properties: { ...spreadsheet.properties, title } })
}
