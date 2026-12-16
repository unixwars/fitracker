// The chart definitions of the template script. They cannot be read back from the template: the Sheets API leaves out
// every series whose cells are blank.
export type TemplateChart = { spec: object; position: { overlayPosition: { anchorCell: { sheetId: number } } } }
type Tab = { properties: { title: string; sheetId?: number } }

export function scriptCharts(script: string, tabs: Tab[]): TemplateChart[] {
  const sheetIds = Object.fromEntries(tabs.map((t) => [t.properties.title, t.properties.sheetId ?? 0]))
  return new Function('sheetIds', `${script}\n;return chartRequests(sheetIds)`)(sheetIds) as TemplateChart[]
}
