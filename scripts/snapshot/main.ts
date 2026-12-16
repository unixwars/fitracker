// Developer tool: reads the template, saves public/template-snapshot.json. Run: pnpm snapshot (template/README.md).
import script from '../../template/build-template.gs?raw'
import { createAuth, GIS } from '../../src/lib/auth'
import { loadScript } from '../../src/lib/loadScript'
import { pickSheet } from '../../src/lib/picker'
import { createSheetsApi, createSheetsRequest, SHEETS_BASE } from '../../src/lib/sheets/api'
import { withTitle } from '../../src/lib/createSheet'
import { sheetUrl } from '../../src/lib/sheetLinks'
import { SNAPSHOT_FIELDS, toTemplateSnapshot, type SpreadsheetBody } from '../../src/lib/templateSnapshot'

const env = import.meta.env
const auth = createAuth(env.VITE_GOOGLE_CLIENT_ID ?? '')
const request = createSheetsRequest(() => auth.token())
const go = document.getElementById('go') as HTMLButtonElement
const log = (line: string) => { document.getElementById('log')!.textContent += line + '\n' }

// What the API reports for each chart, so a refused template can be told apart from the wrong file.
function logCharts(read: SpreadsheetBody): void {
  for (const sheet of read.sheets) {
    for (const chart of sheet.charts ?? []) {
      const series = chart.spec?.basicChart ? (chart.spec.basicChart.series?.length ?? 0) : chart.spec?.pieChart?.series ? 1 : 0
      log(`  ${sheet.properties.title} / ${chart.spec?.title} (chart ${chart.chartId}): ${series} series`)
    }
  }
}

async function build(): Promise<void> {
  await auth.signIn()
  const token = auth.token()
  if (!token) throw new Error('Not signed in')
  const id = await pickSheet(token, env.VITE_GOOGLE_API_KEY ?? '', env.VITE_GOOGLE_PROJECT_NUMBER ?? '')
  if (!id) return log('Cancelled.')
  log(`Reading the file you picked: ${sheetUrl(id)}`)
  const read = await request<SpreadsheetBody>('GET', `${SHEETS_BASE}/${id}?fields=${encodeURIComponent(SNAPSHOT_FIELDS)}`)
  logCharts(read)
  const snapshot = await toTemplateSnapshot(read, script)
  log('Template read. Creating a test sheet…')
  const body = withTitle(snapshot.spreadsheet, 'Fitracker snapshot test')
  const made = await createSheetsApi(() => auth.token()).createSpreadsheet(body)
  const saved = await fetch('/save', { method: 'POST', body: JSON.stringify(snapshot) })
  if (!saved.ok) throw new Error(`Saving failed: ${saved.status}`)
  log('Saved public/template-snapshot.json.')
  log(`Look over the test sheet (charts, no private text), then delete it:\n${sheetUrl(made)}`)
}

// Loaded now so that the sign-in window opens straight from the click and is not blocked.
void loadScript(GIS).then(() => { go.disabled = false })
go.onclick = () => {
  go.disabled = true
  build().catch((err: unknown) => log(`Failed, nothing saved: ${err instanceof Error ? `${err.name} ${err.message}` : String(err)}`)).finally(() => { go.disabled = false })
}
