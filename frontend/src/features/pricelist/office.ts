import { openZip } from '../billing/xlsx'

/**
 * Reads the price list files the page shows as text: Excel workbooks (.xlsx, every visible sheet),
 * CSV and Word (.docx), in the browser with no library. An .xlsx or .docx file is a zip of XML parts
 * (unzipped by openZip). Numbers, percents and dates are shown the way the workbook formats them;
 * colours, merged cells and pictures are not.
 */

export type Cell = { text: string; num: boolean }
export type Row = { n: number; cells: Cell[] }
export type Sheet = { name: string; rows: Row[]; cols: number; total: number }

/** Rows and columns shown per sheet: enough for a price list, small enough for a phone. */
export const MAX_ROWS = 3000
const MAX_COLS = 60

const xml = (s: string) => new DOMParser().parseFromString(s, 'application/xml')
const all = (n: Document | Element, tag: string) => Array.from(n.getElementsByTagNameNS('*', tag))
const first = (n: Document | Element, tag: string) => n.getElementsByTagNameNS('*', tag)[0] as Element | undefined
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

function colIndex(ref: string) {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() || ''
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/** "A", "B" … "Z", "AA" for a 0-based column. */
export function colName(i: number) {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

const siText = (si: Element) =>
  all(si, 't')
    .filter((t) => t.parentElement?.localName !== 'rPh')
    .map((t) => t.textContent || '')
    .join('')

// Excel's built-in number formats (the ones a price list uses).
const BUILT_IN: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 14: 'dd-mm-yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy',
  18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'dd-mm-yyyy h:mm', 37: '#,##0', 38: '#,##0', 39: '#,##0.00', 40: '#,##0.00',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 49: '@',
}

const plain = (n: number) => String(Number(n.toPrecision(15))) // 0.30000000000000004 → 0.3

function excelDate(n: number, from1904: boolean, day: boolean, time: boolean) {
  const d = new Date(Math.round(n * 864e5) + (from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)))
  if (Number.isNaN(d.getTime())) return plain(n)
  const parts = [
    day && d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
    time && d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }),
  ]
  return parts.filter(Boolean).join(' ')
}

// The words and signs a format puts around the number: "Rs. ", [$₹-4009], \- and so on.
const literal = (s: string) =>
  s
    .replace(/\[\$([^\]-]*)[^\]]*\]/g, '$1')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/"([^"]*)"/g, '$1')
    .replace(/\\(.)/g, '$1')
    .replace(/_.|\*.|[%()]/g, '')
    .replace(/\s+/g, ' ')

/** A number as its format shows it: dates, times, percents, decimals, thousands and a currency sign. */
function formatNumber(n: number, code: string | undefined, from1904: boolean) {
  if (!code || /^general$/i.test(code) || code === '@') return plain(n)
  const section = code.split(';')[0]
  // The format with its quoted words, [brackets] and escapes blanked out (same length, so positions match).
  const bare = section.replace(/"[^"]*"|\[[^\]]*\]|\\.|_.|\*./g, (m) => ' '.repeat(m.length))
  const time = /[hs]/i.test(bare)
  const day = /[dy]/i.test(bare) || (/m/i.test(bare) && !time)
  if ((day || time) && !/[#?]/.test(bare)) return excelDate(n, from1904, day, time)
  const start = bare.search(/[0#?]/)
  if (start < 0) return plain(n)
  const end = Math.max(bare.lastIndexOf('0'), bare.lastIndexOf('#'), bare.lastIndexOf('?'))
  const decimals = /\.([0#?]+)/.exec(bare)?.[1].length ?? 0
  const percent = bare.includes('%')
  const shown = (percent ? n * 100 : n).toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: bare.includes(',') })
  return `${literal(section.slice(0, start)).trimStart()}${shown}${percent ? '%' : ''}${literal(section.slice(end + 1)).trimEnd()}`
}

/** Every visible sheet of an .xlsx workbook, at most MAX_ROWS non-empty rows each. */
export async function readWorkbook(blob: Blob): Promise<Sheet[]> {
  const part = openZip(await blob.arrayBuffer())
  const wbXml = await part('xl/workbook.xml')
  if (!wbXml) throw new Error('This is not an Excel workbook')
  const wb = xml(wbXml)
  const from1904 = /^(1|true)$/.test(first(wb, 'workbookPr')?.getAttribute('date1904') || '')
  const relsXml = await part('xl/_rels/workbook.xml.rels')
  const targets = new Map(relsXml ? all(xml(relsXml), 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target') || '']) : [])
  const sst = await part('xl/sharedStrings.xml')
  const shared = sst ? all(xml(sst), 'si').map(siText) : []
  // Each cell style's number format.
  const stylesXml = await part('xl/styles.xml')
  const formats: (string | undefined)[] = []
  if (stylesXml) {
    const st = xml(stylesXml)
    const custom = new Map(all(st, 'numFmt').map((f) => [Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') || '']))
    const xfs = first(st, 'cellXfs')
    for (const xf of xfs ? all(xfs, 'xf') : []) {
      const id = Number(xf.getAttribute('numFmtId') || 0)
      formats.push(custom.get(id) ?? BUILT_IN[id])
    }
  }

  const sheets: Sheet[] = []
  const list = all(wb, 'sheet').filter((s) => !/hidden/i.test(s.getAttribute('state') || ''))
  for (const [i, s] of list.entries()) {
    const target = targets.get(s.getAttributeNS(REL, 'id') || s.getAttribute('r:id')) || `worksheets/sheet${i + 1}.xml`
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
    const sheetXml = await part(path)
    if (!sheetXml) continue
    const rows: Row[] = []
    let total = 0
    let cols = 0
    for (const row of all(xml(sheetXml), 'row')) {
      const cells: Cell[] = []
      let next = 0
      for (const c of all(row, 'c')) {
        const ref = c.getAttribute('r')
        const col = ref ? colIndex(ref) : next
        next = col + 1
        if (col >= MAX_COLS) continue
        const t = c.getAttribute('t')
        const v = first(c, 'v')?.textContent ?? ''
        let cell: Cell
        if (t === 's') cell = { text: shared[Number(v)] ?? '', num: false }
        else if (t === 'inlineStr') cell = { text: first(c, 'is') ? siText(first(c, 'is')!) : '', num: false }
        else if (t === 'b') cell = { text: v === '1' ? 'TRUE' : 'FALSE', num: false }
        else if (t === 'str' || t === 'e' || v === '' || Number.isNaN(Number(v))) cell = { text: v, num: false }
        else cell = { text: formatNumber(Number(v), formats[Number(c.getAttribute('s') || 0)], from1904), num: true }
        while (cells.length < col) cells.push({ text: '', num: false })
        cells[col] = cell
      }
      while (cells.length && !cells[cells.length - 1].text.trim()) cells.pop()
      if (!cells.length) continue
      total += 1
      if (rows.length >= MAX_ROWS) continue
      cols = Math.max(cols, cells.length)
      rows.push({ n: Number(row.getAttribute('r')) || rows.length + 1, cells })
    }
    sheets.push({ name: s.getAttribute('name') || `Sheet ${i + 1}`, rows, cols, total })
  }
  if (!sheets.length) throw new Error('The workbook has no sheet to show')
  return sheets
}

/** A CSV file as one sheet. Commas, semicolons or tabs, whichever the first line uses most. */
export async function readCsv(blob: Blob): Promise<Sheet[]> {
  const text = (await blob.text()).replace(/^\uFEFF/, '')
  const nl = text.indexOf('\n')
  const head = nl < 0 ? text : text.slice(0, nl)
  const sep = [',', ';', '\t'].map((s) => [s, head.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0]
  const rows: Row[] = []
  let total = 0
  let cols = 0
  let cells: string[] = []
  let cur = ''
  let quoted = false
  let line = 1
  const endRow = () => {
    cells.push(cur)
    cur = ''
    while (cells.length && !cells[cells.length - 1].trim()) cells.pop()
    if (cells.length) {
      total += 1
      if (rows.length < MAX_ROWS) {
        const shown = cells.slice(0, MAX_COLS)
        cols = Math.max(cols, shown.length)
        rows.push({ n: line, cells: shown.map((t) => ({ text: t, num: /^-?[\d,]*\.?\d+%?$/.test(t.trim()) })) })
      }
    }
    cells = []
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++ }
      else if (ch === '"') quoted = false
      else cur += ch
    } else if (ch === '"' && !cur) quoted = true
    else if (ch === sep) { cells.push(cur); cur = '' }
    else if (ch === '\n') { endRow(); line++ }
    else if (ch !== '\r') cur += ch
  }
  if (cur || cells.length) endRow()
  return [{ name: 'Sheet 1', rows, cols, total }]
}

export type Run = { text: string; bold: boolean }
export type Block = { kind: 'p'; style: 'title' | 'h1' | 'h2' | 'p'; runs: Run[] } | { kind: 'table'; rows: string[][] }

/** A Word (.docx) file's text and tables, in order. `pictures`: it has pictures, which are not shown. */
export async function readDocx(blob: Blob): Promise<{ blocks: Block[]; pictures: boolean }> {
  const part = openZip(await blob.arrayBuffer())
  const docXml = await part('word/document.xml')
  if (!docXml) throw new Error('This is not a Word file')
  const doc = xml(docXml)
  const body = first(doc, 'body')
  const blocks: Block[] = []
  const runText = (r: Element) =>
    Array.from(r.children)
      .map((x) => (x.localName === 't' ? x.textContent || '' : x.localName === 'tab' ? '\t' : x.localName === 'br' || x.localName === 'cr' ? '\n' : ''))
      .join('')
  const bold = (r: Element) => {
    const b = Array.from(r.children).find((x) => x.localName === 'rPr')?.getElementsByTagNameNS('*', 'b')[0]
    return !!b && !/^(0|false|off)$/i.test(b.getAttribute('w:val') || '')
  }
  const paraText = (p: Element) => all(p, 'r').map(runText).join('')
  const walk = (parent: Element) => {
    for (const el of Array.from(parent.children)) {
      if (el.localName === 'p') {
        const runs = all(el, 'r')
          .map((r) => ({ text: runText(r), bold: bold(r) }))
          .filter((r) => r.text)
        const style = first(el, 'pStyle')?.getAttribute('w:val') || ''
        blocks.push({ kind: 'p', style: /^title$/i.test(style) ? 'title' : /^heading ?1$/i.test(style) ? 'h1' : /^heading ?\d$/i.test(style) ? 'h2' : 'p', runs })
      } else if (el.localName === 'tbl') {
        const rows = Array.from(el.children)
          .filter((tr) => tr.localName === 'tr')
          .map((tr) => Array.from(tr.children).filter((tc) => tc.localName === 'tc').map((tc) => all(tc, 'p').map(paraText).join('\n')))
        if (rows.length) blocks.push({ kind: 'table', rows })
      } else if (el.localName === 'sdt' || el.localName === 'sdtContent') walk(el)
    }
  }
  if (body) walk(body)
  // Drop runs of empty paragraphs at the start and end.
  while (blocks[0]?.kind === 'p' && !blocks[0].runs.length) blocks.shift()
  while (blocks.at(-1)?.kind === 'p' && !(blocks.at(-1) as { runs: Run[] }).runs.length) blocks.pop()
  return { blocks, pictures: /<w:drawing|<w:pict/.test(docXml) }
}
