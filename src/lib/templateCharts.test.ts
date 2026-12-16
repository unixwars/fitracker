import { describe, expect, it } from 'vitest'
import gs from '../../template/build-template.gs?raw'
import { numToCol } from './sheets/a1'
import { scriptCharts } from './templateCharts'

type Range = { sheetId: number; startRowIndex: number; endRowIndex: number; startColumnIndex: number; endColumnIndex: number }
type Source = { sourceRange: { sources: Range[] } }
/* eslint-disable @typescript-eslint/no-explicit-any */

const TABS = ['Monthly Summary', 'Annual Summary', 'Balances']
const tabs = TABS.map((title, i) => ({ properties: { title, sheetId: i + 1 } }))

// Runs addCharts() with stand-ins for the two Google objects it uses; Balances already holds chart 99.
function addCharts(sheetsService: boolean) {
  const sent: { addChart?: unknown; deleteEmbeddedObject?: unknown }[][] = []
  const sheet = (name: string) => ({ getSheetId: () => TABS.indexOf(name) + 1, getCharts: () => (name === 'Balances' ? [{ getChartId: () => 99 }] : []) })
  const spreadsheetApp = { getActive: () => ({ getSheetByName: sheet, getId: () => 'ID' }), flush: () => undefined }
  const sheets = sheetsService ? { Spreadsheets: { batchUpdate: (body: { requests: (typeof sent)[number] }) => void sent.push(body.requests) } } : undefined
  new Function('SpreadsheetApp', 'Sheets', `${gs}\n;addCharts()`)(spreadsheetApp, sheets)
  return sent
}

// 'Balances!B50:M50' from a grid range.
const a1 = (s: Source) => {
  const r = s.sourceRange.sources[0]
  return `${TABS[r.sheetId - 1]}!${numToCol(r.startColumnIndex + 1)}${r.startRowIndex + 1}:${numToCol(r.endColumnIndex)}${r.endRowIndex}`
}

function charts() {
  const out: Record<string, { domain: string; series: string[]; type: string; at: string }> = {}
  for (const { spec, position } of scriptCharts(gs, tabs) as any[]) {
    const { anchorCell: c } = position.overlayPosition
    const at = `${TABS[c.sheetId - 1]} ${c.rowIndex},${c.columnIndex}`
    const basic = spec.basicChart
    out[`${TABS[c.sheetId - 1]}: ${spec.title}`] = basic
      ? { type: basic.chartType, at, domain: a1(basic.domains[0].domain), series: basic.series.map((s: any) => a1(s.series)) }
      : { type: 'PIE', at, domain: a1(spec.pieChart.domain), series: [a1(spec.pieChart.series)] }
  }
  return out
}

const rows = (tab: string, first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => `${tab}!A${first + i}:M${first + i}`)

describe('template addCharts', () => {
  it('replaces the old charts and adds all seven in one atomic request', () => {
    const sent = addCharts(true)
    expect(sent).toHaveLength(1)
    expect(sent[0].filter((r) => r.deleteEmbeddedObject)).toEqual([{ deleteEmbeddedObject: { objectId: 99 } }])
    expect(sent[0].flatMap((r) => (r.addChart ? [r.addChart] : []))).toEqual(scriptCharts(gs, tabs).map((chart) => ({ chart })))
  })
  it('lists every series of every chart', () => {
    const c = charts()
    expect(c['Monthly Summary: Budget vs actual by category']).toEqual({ type: 'COLUMN', at: 'Monthly Summary 0,8', domain: 'Monthly Summary!A18:A48', series: ['Monthly Summary!B18:B48', 'Monthly Summary!C18:C48'] })
    expect(c['Monthly Summary: Expense proportions']).toEqual({ type: 'PIE', at: 'Monthly Summary 20,8', domain: 'Monthly Summary!A18:A48', series: ['Monthly Summary!C18:C48'] })
    expect(c['Annual Summary: Income vs expenses, savings rate']).toEqual({ type: 'COMBO', at: 'Annual Summary 0,15', domain: 'Annual Summary!A12:A24', series: ['Annual Summary!B12:B24', 'Annual Summary!C12:C24', 'Annual Summary!E12:E24'] })
    expect(c['Annual Summary: Spending by category by month']).toEqual({ type: 'COLUMN', at: 'Annual Summary 20,15', domain: 'Annual Summary!A27:M27', series: rows('Annual Summary', 28, 57) })
    expect(c['Annual Summary: Expense proportions']).toEqual({ type: 'PIE', at: 'Annual Summary 40,15', domain: 'Annual Summary!A27:A57', series: ['Annual Summary!N27:N57'] })
    expect(c['Balances: Net worth by account (base)']).toEqual({ type: 'AREA', at: 'Balances 0,14', domain: 'Balances!A49:M49', series: rows('Balances', 50, 89) })
    expect(c['Balances: Inflows and outflows by account (year in B3)']).toEqual({ type: 'BAR', at: 'Balances 20,14', domain: 'Balances!A92:A132', series: ['Balances!B92:B132', 'Balances!C92:C132'] })
  })
  it('says what to switch on, and changes nothing, without the Sheets service', () => {
    expect(() => addCharts(false)).toThrow('Google Sheets API')
  })
})
