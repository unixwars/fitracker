// Runs addCharts() of the template script with stand-ins for the two Google objects it uses, to get its chart
// definitions. They cannot be read back from the template: the Sheets API leaves out every series whose cells are blank.
export type ChartTab = { properties: { title: string; sheetId?: number }; charts?: { chartId?: number }[] }
type Anchor = { overlayPosition: { anchorCell: { sheetId: number } } }
export type ChartRequest = { addChart?: { chart: { spec: object; position: Anchor } }; deleteEmbeddedObject?: { objectId?: number } }

// Returns the requests of each batchUpdate the script sends.
export function runAddCharts(script: string, tabs: ChartTab[], sheetsService = true): ChartRequest[][] {
  const sent: ChartRequest[][] = []
  const sheet = (name: string) => {
    const tab = tabs.find((t) => t.properties.title === name)
    return tab && {
      getSheetId: () => tab.properties.sheetId ?? 0,
      getCharts: () => (tab.charts ?? []).map((c) => ({ getChartId: () => c.chartId })),
    }
  }
  const spreadsheetApp = { getActive: () => ({ getSheetByName: sheet, getId: () => '' }), flush: () => undefined }
  const sheets = sheetsService ? { Spreadsheets: { batchUpdate: (body: { requests: ChartRequest[] }) => void sent.push(body.requests) } } : undefined
  new Function('SpreadsheetApp', 'Sheets', `${script}\n;addCharts()`)(spreadsheetApp, sheets)
  return sent
}
