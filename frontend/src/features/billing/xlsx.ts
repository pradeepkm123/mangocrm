/**
 * Reads the first sheet of an Excel workbook (.xlsx) into CSV text, in the browser, with no library:
 * an .xlsx file is a zip of XML parts. Entries are unzipped with the built-in DecompressionStream
 * and the XML is read with DOMParser. Formulas give their last saved value; formatting is ignored.
 * Old binary .xls files are not supported (they are not zip files) — the caller says so.
 */

type Entry = { method: number; size: number; offset: number }

const u16 = (v: DataView, o: number) => v.getUint16(o, true)
const u32 = (v: DataView, o: number) => v.getUint32(o, true)

function entries(buf: ArrayBuffer): Map<string, Entry> {
  const v = new DataView(buf)
  // End of central directory: the last 0x06054b50 within the final 64 KB
  let eocd = -1
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65_557); i--) {
    if (u32(v, i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('This is not an .xlsx workbook')
  const count = u16(v, eocd + 10)
  let p = u32(v, eocd + 16)
  const dec = new TextDecoder()
  const out = new Map<string, Entry>()
  for (let n = 0; n < count; n++) {
    if (u32(v, p) !== 0x02014b50) throw new Error('The workbook is damaged')
    const method = u16(v, p + 10)
    const size = u32(v, p + 20)
    const nameLen = u16(v, p + 28)
    const extraLen = u16(v, p + 30)
    const commentLen = u16(v, p + 32)
    const local = u32(v, p + 42)
    const name = dec.decode(new Uint8Array(buf, p + 46, nameLen))
    // the data starts after the local header, whose name/extra lengths can differ from the central copy
    const offset = local + 30 + u16(v, local + 26) + u16(v, local + 28)
    out.set(name.replace(/^\/+/, ''), { method, size, offset })
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

async function readEntry(buf: ArrayBuffer, e: Entry): Promise<string> {
  const raw = new Uint8Array(buf, e.offset, e.size)
  if (e.method === 0) return new TextDecoder().decode(raw)
  if (e.method !== 8) throw new Error('This workbook uses a compression the browser cannot open')
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Response(stream).text()
}

const xml = (s: string) => new DOMParser().parseFromString(s, 'application/xml')
const all = (n: Document | Element, tag: string) => Array.from(n.getElementsByTagNameNS('*', tag))
const first = (n: Element, tag: string) => n.getElementsByTagNameNS('*', tag)[0] as Element | undefined

/** "BC12" → 54 (0-based column). */
function colIndex(ref: string) {
  const letters = /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() || ''
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/** A shared or inline string: every <t> except phonetic runs. */
const text = (si: Element) =>
  all(si, 't')
    .filter((t) => t.parentElement?.localName !== 'rPh')
    .map((t) => t.textContent || '')
    .join('')

function cellValue(c: Element, shared: string[]) {
  const t = c.getAttribute('t')
  if (t === 'inlineStr') return first(c, 'is') ? text(first(c, 'is')!) : ''
  const v = first(c, 'v')?.textContent ?? ''
  if (t === 's') return shared[Number(v)] ?? ''
  if (t === 'b') return v === '1' ? 'TRUE' : 'FALSE'
  if (t === 'str' || t === 'e') return v
  if (v !== '' && !Number.isNaN(Number(v))) return String(Number(Number(v).toPrecision(15))) // 0.30000000000000004 → 0.3
  return v
}

const csvCell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)

export async function xlsxToCsv(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer()
  const zip = entries(buf)
  const part = async (name: string) => {
    const e = zip.get(name)
    return e ? readEntry(buf, e) : null
  }
  // the first sheet in the workbook's own order
  let sheetPath = 'xl/worksheets/sheet1.xml'
  const wb = await part('xl/workbook.xml')
  const rels = await part('xl/_rels/workbook.xml.rels')
  if (wb && rels) {
    const sheet = all(xml(wb), 'sheet')[0]
    const rid = sheet?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sheet?.getAttribute('r:id')
    const target = all(xml(rels), 'Relationship').find((r) => r.getAttribute('Id') === rid)?.getAttribute('Target')
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
  }
  const sheetXml = await part(sheetPath)
  if (!sheetXml) throw new Error('The workbook has no sheet to read')
  const sst = await part('xl/sharedStrings.xml')
  const shared = sst ? all(xml(sst), 'si').map(text) : []

  const lines: string[] = []
  for (const row of all(xml(sheetXml), 'row')) {
    const cells: string[] = []
    let next = 0
    for (const c of all(row, 'c')) {
      const ref = c.getAttribute('r')
      const i = ref ? colIndex(ref) : next
      while (cells.length < i) cells.push('')
      cells[i] = cellValue(c, shared)
      next = i + 1
    }
    if (cells.some((x) => x.trim() !== '')) lines.push(cells.map(csvCell).join(','))
  }
  if (!lines.length) throw new Error('The first sheet is empty')
  return lines.join('\n')
}

/**
 * The parts of a zip file (an .xlsx or .docx), each unzipped when asked for; null when it has none
 * by that name. Used by the Price List viewer (features/pricelist/office.ts).
 */
export function openZip(buf: ArrayBuffer) {
  const zip = entries(buf)
  return async (name: string) => {
    const e = zip.get(name)
    return e ? readEntry(buf, e) : null
  }
}
