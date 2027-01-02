import type { InvoiceSheet, SheetImage } from './types'

/*
 * The geometry of the supplier-format tax invoice, and the typesetter that puts a sheet on A4 pages.
 *
 * The numbers are the PDF's: backend billing-plus/pdf-supplier.js (REF and SUPPLIER_LAYOUT), copied here as they are. The reference
 * invoice was measured on a page whose frame is REF_W = 557.5 pt wide; the A4 frame is 539.28 pt wide (28 pt margins), so every measured
 * size is multiplied by S = frame width / REF_W. Sizes in REF are "reference points", `f` are fractions of the frame width.
 *
 * `typeset` draws nothing itself: it turns the server's sheet into pages of primitives (text, rules, pictures) at points from the top left
 * of the frame, the way the PDF builder draws them, and the React paper draws those. It calculates no money: every number it prints
 * came in the sheet (it only writes paise with the Indian grouping). What it does decide is where a line of text breaks and where a page
 * ends, with the same rules as the PDF: the header, the table head and the foot repeat on every page; an item never splits inside a text
 * line; the tax rows and the Grand Total row stay together; the HSN summary flows row by row with its head once; its Total row and the
 * amount in words come after the last row.
 *
 * Where the browser differs from the PDF on purpose: a text that is too long for its box is wrapped (or, a number, drawn smaller), never
 * clipped with "...", and a band grows to hold its text.
 */

export const REF_W = 557.5
export const A4 = { w: 595.28, h: 841.89 }
export const MARGIN = 28
export const FRAME_W = A4.w - 2 * MARGIN
export const FRAME_H = A4.h - 2 * MARGIN
export const S = FRAME_W / REF_W

/** Everything measured on the reference invoice (sizes in REF points, `f` = fractions of the frame width). Same as pdf-supplier.js. */
export const REF = {
  company: { min: 113.3, gstinBase: 14.6, copyBase: 14.6, itcBase: 24.6, titleBase: 39.6, itcCentre: 0.496, titleCentre: 0.4948, underlineGap: 1.2, nameBase: 58.3, nameSize: 19.4, addrGap: 11.3, addrPitch: 11.9, idGap: 11.6, telGap: 10.0, bottomPad: 10.0, addrSize: 9.5, telSize: 9.0, logo: { x: 6, y: 42, w: 68, h: 48 } },
  meta: { h: 71.3, first: 15.9, pitch: 11.9, size: 9.5, left: { l: 0.009, c: 0.1645, v: 0.182 }, right: { l: 0.5007, c: 0.6565, v: 0.676 }, split: 0.4944, timeX: 0.298, grDateX: 0.337 },
  party: { min: 95.0, head: 15.8, pitch: 11.95, bottomPad: 7.5, headSize: 10.3, size: 9.5, wrapW: 0.47, left: { l: 0.009, c: 0.1645, v: 0.182, colon: 0.107 }, right: { l: 0.5007, c: 0.6565, v: 0.676, colon: 0.61 } },
  irn: { h: 23.7, base: 14.2, labelSize: 8.4, valueSize: 8.0 },
  order: { h: 36.5, base: 16.3, pitch: 11.9 },
  head: { h: 34.4, base1: 15.2, base2: 26.9, size: 10.2, ruleShift: -0.4 },
  cols: { sn: 0.0534, desc: 0.3169, hsn: 0.1129, box: 0.1226, qty: 0.0815, unit: 0.0616, disc: 0.055, price: 0.1226, amt: 0.1285 },
  items: { pad: 4.3, pitch: 11.9, end: 7.9, size: 9.5, descPitch: 10, descBase: 9, descSize: 8, descIndent: 12 },
  tax: { first: 16.2, pitch: 11.9, end: 7.9, size: 9.5 },
  gt: { h: 22.9, base: 15.8, size: 10.7, amountSize: 11.3 },
  hsn: { head: 14.6, row: 11.2, clear: 9.6, cont: 14.0, headSize: 8.3, rowSize: 7.7, ruleBelowHead: 2.1, totalRule: 2.5, totalBase: 9.5, totalEnd: 1.5, words: 25, wordsAlone: 16.5, wordsSize: 10.4, freshPad: 4.3 },
  bank: { h: 23.8, base: 15.9, size: 9.5, labelSize: 10.3, valueX: 0.152, pitch: 11.9 },
  foot: { h: 129.3, maxH: 215, title: 12.9, titleSize: 7.3, termsFirst: 13, termsPitch: 11.9, termsSize: 8.1, termsMinSize: 6.2, termsWrap: 0.25, termsLeft: 0.0082, boxes: [0, 0.3143, 0.5378, 1], qrTop: 22.3, qr: 95.5, signRule: 34.1, forFromBottom: 43.9, authFromBottom: 6.8, forSize: 10.7, authSize: 10.4 },
  page: { noSize: 7.8, noBase: 5, contdBase: 17, contdInset: 16 },
  rule: { thin: 0.45, heavy: 0.85 },
} as const

/** The item table's columns in order, as fractions of the frame width: BOX is left out when no line has one (its width joins Description), Disc. is in only when some line has a discount. */
export function columnEdges(box: boolean, disc: boolean) {
  const c = REF.cols
  const out: [string, number][] = [
    ['sn', c.sn],
    ['desc', c.desc + (box ? 0 : c.box) - (disc ? c.disc : 0)],
    ['hsn', c.hsn],
  ]
  if (box) out.push(['box', c.box])
  out.push(['qty', c.qty], ['unit', c.unit])
  if (disc) out.push(['disc', c.disc])
  out.push(['price', c.price], ['amt', c.amt])
  let x = 0
  const edges: Record<string, { x0: number; x1: number }> = {}
  const list = [0]
  for (const [k, v] of out) {
    edges[k] = { x0: x, x1: x + v }
    x += v
    list.push(x)
  }
  return { edges, list }
}

/** The layout of the A4 paper, with the same keys as the PDF's (backend SUPPLIER_LAYOUT; the typesetter measures from the top left of the frame). */
export const SUPPLIER_LAYOUT = {
  refW: REF_W,
  S,
  page: A4,
  frame: { x: MARGIN, y: MARGIN, w: FRAME_W, h: FRAME_H },
  ref: REF,
  bands: {
    company: REF.company.min * S,
    meta: REF.meta.h * S,
    party: REF.party.min * S,
    irn: REF.irn.h * S,
    order: REF.order.h * S,
    head: REF.head.h * S,
    bank: REF.bank.h * S,
    foot: REF.foot.h * S,
  },
  pitch: REF.items.pitch * S,
  /** x on the page of a fraction of the frame width */
  X: (f: number) => MARGIN + f * FRAME_W,
  pt: (v: number) => v * S,
  weights: { thin: REF.rule.thin * S, heavy: REF.rule.heavy * S },
  columns: columnEdges,
}

/* ------------------------------------------------------------------------------------------------------------------------------ */
/* Text                                                                                                                           */
/* ------------------------------------------------------------------------------------------------------------------------------ */

export type FontKey = 'r' | 'b' | 'i' | 'bi'
/** The width of a text in points at a font size; the paper measures with the browser's own font, a test with any table. */
export type Measure = (text: string, size: number, font: FontKey) => number

export interface TextNode {
  k: 'text'
  /** The anchor and the baseline, in points from the top left of the frame. */
  x: number
  y: number
  s: string
  size: number
  f: FontKey
  /** Which side of `x` the text lies: l = starts there, r = ends there, c = centred on it. */
  a: 'l' | 'r' | 'c'
  u?: boolean
}
export interface RuleNode {
  k: 'rule'
  x: number
  y: number
  w: number
  h: number
  dir: 'h' | 'v'
}
export interface ImageNode {
  k: 'img'
  src: string
  x: number
  y: number
  w: number
  h: number
  /** The picture is fitted in the box (contained), this side of it. */
  a: 'l' | 'c' | 'r'
  multiply?: boolean
}
/** The rupee sign, drawn as a vector as the PDF does: x = its left edge, y = the baseline of the text beside it. */
export interface RupeeNode {
  k: 'rupee'
  x: number
  y: number
  size: number
}
export interface GroupNode {
  k: 'group'
  label?: string
  /** Repeated on every page: read once (the copies after the first are hidden from a screen reader). */
  hidden?: boolean
  kids: Node[]
}
export type Node = TextNode | RuleNode | ImageNode | RupeeNode | GroupNode
export interface PageOut {
  n: number
  nodes: Node[]
}

const graphemes = (s: string): string[] => {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s), (x) => x.segment)
  return Array.from(s)
}

/**
 * Breaks `text` into lines no wider than `width` points: at spaces; a word wider than the line is broken by letters. A line break in the
 * text is kept. Blank lines are dropped unless `keepBlank`.
 */
export function wrap(text: string, width: number, size: number, f: FontKey, m: Measure, keepBlank = false): string[] {
  const out: string[] = []
  for (const para of String(text ?? '').replace(/\r/g, '').replace(/\t/g, ' ').split('\n')) {
    let line = ''
    const push = () => {
      const t = line.replace(/ +$/, '')
      if (t || keepBlank) out.push(t)
      line = ''
    }
    // tokens are runs of spaces and runs of letters, so the spaces a text was typed with are kept inside a line (as the PDF keeps them);
    // spaces at the start of a line are dropped
    for (const token of para.match(/ +|[^ ]+/g) ?? []) {
      if (!token.trim()) {
        if (line) line += token
        continue
      }
      if (m(line + token, size, f) <= width) {
        line += token
        continue
      }
      if (line) push()
      if (m(token, size, f) <= width) {
        line = token
        continue
      }
      let piece = ''
      for (const g of graphemes(token)) {
        if (piece && m(piece + g, size, f) > width) {
          out.push(piece)
          piece = g
        } else piece += g
      }
      line = piece
    }
    push()
  }
  return out
}

/** The size to draw `text` at so that it is no wider than `width`: the size asked for, or smaller (not below 55 %). */
export function fitSize(text: string, width: number, size: number, f: FontKey, m: Measure): number {
  const w = m(text, size, f)
  return w <= width || w === 0 ? size : Math.max(size * 0.55, (size * width) / w)
}

/** Paise as rupees with the Indian grouping and two decimals: 1234567 -> '12,345.67'. Whole-number arithmetic, no floating point. */
export function inr(paise: number): string {
  const neg = paise < 0
  const a = Math.abs(Math.round(Number(paise) || 0))
  const r = String(Math.floor(a / 100))
  const grouped = r.length > 3 ? `${r.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${r.slice(-3)}` : r
  return `${neg ? '-' : ''}${grouped}.${String(a % 100).padStart(2, '0')}`
}

/** 8.00, 1,250.50, 2.125: two decimals, a third only when the quantity has one (as the PDF writes it). */
export function qtyText(q: number): string {
  const v = Math.round(Number(q || 0) * 1000)
  if (v % 10 === 0) return inr(v / 10)
  const whole = Math.trunc(v / 1000)
  return `${inr(whole * 100).slice(0, -3)}.${String(Math.abs(v) % 1000).padStart(3, '0')}`
}

const twoDec = (v: number) => Number(v || 0).toFixed(2)

/**
 * A tax row's label is the WHOLE printed text ("Add : CGST @ 9.00 %", "Less : Discount"). The paper prints it as it is, only
 * placing its pieces in the columns of the reference (Add | : | name ... @ | rate | %). Nothing is added and nothing is recalculated;
 * a text that does not have this shape is printed whole from the first column.
 */
export function splitTaxLabel(label: string): { prefix: string; name: string; rate: string } {
  const m = /^\s*(Add|Less)\s*:\s*(.*?)\s*(?:@\s*(-?[\d.,]+)\s*%)?\s*$/s.exec(label)
  if (!m) return { prefix: '', name: label, rate: '' }
  return { prefix: m[1], name: m[2], rate: m[3] ?? '' }
}
const rateText = (r: number) => `${Number(r || 0)}%`

export const imageSrc = (i?: SheetImage | null): string => i?.dataUrl || i?.url || ''

/* ------------------------------------------------------------------------------------------------------------------------------ */
/* Drawing                                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------------------------ */

const RUPEE_W = 0.62

class Out {
  nodes: Node[] = []
  private thin: number
  constructor(thin: number) {
    this.thin = thin
  }
  text(x: number, y: number, s: string, size: number, f: FontKey = 'r', a: 'l' | 'r' | 'c' = 'l', u = false) {
    if (s !== '') this.nodes.push({ k: 'text', x, y, s, size, f, a, u: u || undefined })
  }
  hr(y: number, x1 = 0, x2 = FRAME_W, w = this.thin) {
    this.nodes.push({ k: 'rule', x: x1, y: y - w / 2, w: x2 - x1, h: w, dir: 'h' })
  }
  vr(x: number, y1: number, y2: number, w = this.thin) {
    if (y2 > y1) this.nodes.push({ k: 'rule', x: x - w / 2, y: y1, w, h: y2 - y1, dir: 'v' })
  }
  img(src: string, x: number, y: number, w: number, h: number, a: 'l' | 'c' | 'r' = 'c', multiply = false) {
    if (src && w > 0 && h > 0) this.nodes.push({ k: 'img', src, x, y, w, h, a, multiply: multiply || undefined })
  }
  rupee(x: number, y: number, size: number) {
    this.nodes.push({ k: 'rupee', x, y, size })
  }
  group(label: string, hidden = false) {
    if (!this.nodes.length) return null
    return { k: 'group', label, hidden: hidden || undefined, kids: this.nodes } satisfies GroupNode
  }
}

/** A unit of the body that goes on a page whole: an item (its name lines and the first line of its description) or one more description line. */
type Unit =
  | { kind: 'item'; ln: InvoiceSheet['lines'][number]; nameLines: string[]; boxLines: string[]; text?: string; h: number }
  | { kind: 'desc'; text: string; h: number; plain?: boolean }
  | { kind: 'taxgt'; taxH: number; gtH: number; labels: string[][] }
  | { kind: 'hsnRow'; row: NonNullable<InvoiceSheet['hsn']>['rows'][number]; first: boolean; last: boolean; lines: string[] }
  | { kind: 'hsnEnd' }
  | { kind: 'words' }

interface PageState {
  n: number
  y: number
  used: boolean
  hasItems: boolean
  rows: { u: Extract<Unit, { kind: 'item' | 'desc' }>; top: number }[]
  taxgt: { endRule: number | null; taxTop: number; taxBottom: number; gtBottom: number; labels: string[][] } | null
  hsnHead: { base: number } | null
  hsnRows: { row: NonNullable<InvoiceSheet['hsn']>['rows'][number]; base: number; lines: string[] }[]
  hsnEnd: { ruleTop: number; totalBase: number; ruleBottom: number; wordsBase: number } | null
  words: { base: number } | null
}

/**
 * One pass of the typesetter. `k` (1 = the picture's sizes) scales the text of the blocks that grow with their text (the company block,
 * the meta grid, the party boxes, the order rows, the bank line, the terms, the seller's name above the signature), so that a sheet
 * whose header and foot are very tall still leaves room for the items.
 */
function typesetPass(sheet: InvoiceSheet, m: Measure, k: number): { pages: PageOut[]; ok: boolean; area: number } {
  const pt = (v: number) => v * S
  const W = FRAME_W
  const fx = (f: number) => f * W
  const thin = pt(REF.rule.thin)
  const heavy = pt(REF.rule.heavy)
  const CX = W / 2

  const seller = sheet.seller
  const meta = sheet.meta
  const totals = sheet.totals
  const taxRows = sheet.taxRows
  const lines = sheet.lines
  const hsn = sheet.hsn && sheet.hsn.rows.length ? sheet.hsn : null
  const sig = sheet.signatory
  const logo = imageSrc(seller.logo)
  const qr = imageSrc(sheet.einvoice?.qr)
  const hasBox = sheet.columns.box
  const hasDisc = sheet.columns.discount
  const { edges: col } = columnEdges(hasBox, hasDisc)
  const size = (refSz: number) => pt(refSz)
  /** Wraps at `widthPts` at a size in REF points. */
  const wrapRef = (s: string, widthPts: number, f: FontKey, refSz: number, keepBlank = false) => wrap(s, widthPts, size(refSz), f, m, keepBlank)
  const widthRef = (s: string, f: FontKey, refSz: number) => m(s, size(refSz), f)

  /* ---- the seller's block: as tall as its text needs, never less than the picture's ---- */
  const C = {
    ...REF.company,
    nameSize: REF.company.nameSize * k,
    addrSize: REF.company.addrSize * k,
    telSize: REF.company.telSize * k,
    addrPitch: REF.company.addrPitch * k,
    addrGap: REF.company.addrGap * k,
    idGap: REF.company.idGap * k,
    telGap: REF.company.telGap * k,
  }
  const idSz = 9.4 * k
  const nameLines = wrapRef(seller.name, (logo ? 0.68 : 0.94) * W, 'b', C.nameSize)
  if (!nameLines.length) nameLines.push('')
  const addrLines = seller.addressLines.flatMap((l) => wrapRef(l, (logo ? 0.66 : 0.68) * W, 'r', C.addrSize))
  const idText = [seller.cin && `CIN : ${seller.cin}`, seller.pan && `PAN : ${seller.pan}`, seller.udyam && `Udyam No.:${seller.udyam}`].filter(Boolean).join(' ; ')
  const idLines = idText ? wrapRef(idText, 0.96 * W, 'r', idSz) : []
  const telText = [seller.phones?.length && `Tel. : ${seller.phones.join(' , ')}`, seller.email && `email : ${seller.email}`].filter(Boolean).join('   ')
  const telLines = telText ? wrapRef(telText, 0.96 * W, 'bi', C.telSize) : []
  const co: { s: string; f: FontKey; sz: number; base: number }[] = []
  let base = C.nameBase
  nameLines.forEach((t, i) => {
    if (i) base += C.nameSize * 1.16
    co.push({ s: t, f: 'b', sz: C.nameSize, base })
  })
  addrLines.forEach((t, i) => {
    base += i ? C.addrPitch : C.addrGap
    co.push({ s: t, f: 'r', sz: C.addrSize, base })
  })
  idLines.forEach((t, i) => {
    base += i ? C.addrPitch : C.idGap
    co.push({ s: t, f: 'r', sz: idSz, base })
  })
  telLines.forEach((t, i) => {
    base += i ? C.addrPitch : C.telGap
    co.push({ s: t, f: 'bi', sz: C.telSize, base })
  })
  const companyH = Math.max(C.min, base + C.bottomPad)

  const MT = { ...REF.meta, size: REF.meta.size * k, pitch: REF.meta.pitch * k }
  /* ---- the meta grid: five rows, a box on each side of the dividing rule; a row takes as many lines as its longer value ---- */
  type MetaCell = { label: string; value: string; extra?: string; extraX?: number }
  const metaLeft: MetaCell[] = [
    { label: meta.numberLabel, value: meta.number },
    { label: 'Dated', value: meta.date, extra: meta.time ? `( ${meta.time} )` : '', extraX: REF.meta.timeX },
    { label: 'Place of Supply', value: meta.placeOfSupply },
    { label: 'Reverse Charge', value: meta.reverseCharge },
    { label: 'GR/RR No.', value: meta.grRrNo, extra: meta.grRrDate ? `/${meta.grRrDate}` : '', extraX: REF.meta.grDateX },
  ]
  const metaRight: MetaCell[] = [
    { label: 'Transport', value: meta.transport },
    { label: 'Vehicle No.', value: meta.vehicleNo },
    { label: 'Station', value: meta.station },
    { label: 'E-Way Bill No.', value: meta.eWayBillNo },
    { label: 'Payment Terms', value: meta.paymentTerms },
  ]
  const metaLay = (cell: MetaCell, side: 'left' | 'right') => {
    const pos = REF.meta[side]
    const avail = ((side === 'right' ? 0.991 : REF.meta.split - 0.006) - pos.v) * W
    const vLines = wrapRef(cell.value, avail, 'r', MT.size)
    if (!vLines.length) vLines.push('')
    let extra: { line: number; x: number } | null = null
    if (cell.extra) {
      const last = vLines.length - 1
      const x = Math.max(fx(cell.extraX ?? 0), fx(pos.v) + widthRef(vLines[last], 'r', MT.size) + pt(10))
      if (x + widthRef(cell.extra, 'r', MT.size) <= fx(side === 'right' ? 0.991 : REF.meta.split)) extra = { line: last, x }
      else {
        vLines.push('')
        extra = { line: vLines.length - 1, x: fx(pos.v) }
      }
    }
    return { vLines, extra }
  }
  const metaL = metaLeft.map((c) => metaLay(c, 'left'))
  const metaR = metaRight.map((c) => metaLay(c, 'right'))
  const metaRowLines = metaL.map((a, i) => Math.max(a.vLines.length, metaR[i].vLines.length))
  const metaLinesTotal = metaRowLines.reduce((a, b) => a + b, 0)
  const metaH = Math.max(REF.meta.h, REF.meta.first + (metaLinesTotal - 1) * MT.pitch + (REF.meta.h - REF.meta.first - 4 * REF.meta.pitch))

  /* ---- the two party boxes: name, address, state, and GSTIN / UIN at the foot ---- */
  const Pp = { ...REF.party, size: REF.party.size * k, pitch: REF.party.pitch * k, headSize: REF.party.headSize * k }
  const partyLines = (p: InvoiceSheet['billedTo']) => {
    const stateLine = p.stateName || p.stateCode ? `State : ${[p.stateName, p.stateCode && `(${p.stateCode})`].filter(Boolean).join(' ')}` : ''
    return [p.name, ...p.addressLines, stateLine].filter((s) => String(s).trim()).flatMap((l) => wrapRef(l, Pp.wrapW * W, 'r', Pp.size))
  }
  const billed = partyLines(sheet.billedTo)
  const shipped = partyLines(sheet.shippedTo)
  const partyN = Math.max(billed.length, shipped.length, 5) + 1
  const partyH = Math.max(Pp.min, Pp.head + partyN * Pp.pitch + Pp.bottomPad)

  /* ---- the optional rows ---- */
  const e = sheet.einvoice
  const hasIrn = !!(e && (e.irn || e.ackNo || e.ackDate))
  const osz = 9.5 * k
  const OP = { ...REF.order, pitch: REF.order.pitch * k }
  const orderRows: { label: string | null; lines: string[] }[] = []
  if (meta.orderNo) orderRows.push({ label: 'Order No.', lines: wrapRef(meta.orderNo, 0.78 * W - fx(0.182), 'r', osz) })
  if (meta.orderDate) orderRows.push({ label: 'Order Date', lines: wrapRef(meta.orderDate, 0.78 * W - fx(0.182), 'r', osz) })
  if (meta.againstNote) orderRows.push({ label: null, lines: wrapRef(meta.againstNote, 0.95 * W, 'r', osz) })
  const hasOrder = orderRows.length > 0
  const orderLineCount = orderRows.reduce((n, r) => n + Math.max(1, r.lines.length), 0)
  const orderH = hasOrder ? Math.max(REF.order.h, REF.order.base + (orderLineCount - 1) * OP.pitch + 8.3) : 0

  /* ---- the foot: bank line and the three boxes, the same on every page ---- */
  const B = { ...REF.bank, size: REF.bank.size * k, pitch: REF.bank.pitch * k }
  const bankLines = sheet.bankLine ? wrapRef(sheet.bankLine, (0.991 - B.valueX) * W, 'r', B.size) : []
  const bankH = bankLines.length ? B.h + (bankLines.length - 1) * B.pitch : 0
  const FT = REF.foot
  const boxes = qr ? [...FT.boxes] : [0, FT.boxes[2], FT.boxes[2], 1]
  const termsRightPad = FT.boxes[1] - FT.termsLeft - FT.termsWrap // the picture wraps 0.25 W inside a box 0.3143 W wide
  const termsWrapW = (boxes[1] - FT.termsLeft - termsRightPad) * W
  const termTexts = [...sheet.terms]
  if (sheet.jurisdiction) termTexts.push(`Subject to '${sheet.jurisdiction}' Jurisdiction only.`)
  let termsSz: number = FT.termsSize * k
  let termLines: string[] = []
  let footH: number = FT.h
  for (;;) {
    termLines = termTexts.flatMap((t) => wrapRef(t, termsWrapW, 'r', termsSz, true))
    while (termLines.length && termLines[termLines.length - 1] === '') termLines.pop()
    const need = FT.title + FT.termsFirst + Math.max(0, termLines.length - 1) * ((FT.termsPitch * termsSz) / FT.termsSize) + 6
    footH = Math.max(FT.h, need)
    if (footH <= FT.maxH * k || termsSz <= FT.termsMinSize * k) break
    termsSz = Math.max(FT.termsMinSize * k, Math.round((termsSz - 0.3 * k) * 100) / 100)
  }
  const signW = FRAME_W - fx(boxes[2]) - pt(5.6) - pt(6)
  const forLines = wrapRef(`For ${sig.forName || seller.name}`, signW, 'b', FT.forSize * k)
  if (!forLines.length) forLines.push('For')
  // Room above the box's foot for the seller's name (lines go upwards from its baseline) and for a signature under it.
  footH = Math.max(footH, FT.forFromBottom + (forLines.length - 1) * 12.4 * k + 12)

  /* ---- y positions that are the same on every page (points from the top of the frame) ---- */
  const yCompanyBottom = pt(companyH)
  const yMetaBottom = yCompanyBottom + pt(metaH)
  const yPartyBottom = yMetaBottom + pt(partyH)
  const yIrnBottom = yPartyBottom + (hasIrn ? pt(REF.irn.h) : 0)
  const yHeadTop = yIrnBottom + (hasOrder ? pt(orderH) : 0)
  const yHeadBottom = yHeadTop + pt(REF.head.h)
  const yFootTop = FRAME_H - pt(bankH + footH)
  const yBoxesTop = yFootTop + pt(bankH)
  const yFootBottom = FRAME_H

  /* ---- the units of the body, in order ---- */
  const IT = REF.items
  const cellPad = { desc: 0.0076, hsn: 0.0067, box: 0.0068, unit: 0.0067 }
  const nameWidth = (col.desc.x1 - col.desc.x0 - 0.0076 - 0.012) * W
  const descWidth = nameWidth - pt(IT.descIndent)
  const boxWidth = hasBox ? (col.box.x1 - col.box.x0 - 0.0068 - 0.006) * W : 0
  const units: Unit[] = []
  lines.forEach((ln) => {
    const allName = wrapRef(ln.name, nameWidth, 'r', IT.size)
    if (!allName.length) allName.push('')
    const nameLines2 = allName.slice(0, 4)
    const nameRest = allName.slice(4)
    let boxLines = hasBox && ln.box ? wrapRef(ln.box, boxWidth, 'r', IT.size) : []
    if (boxLines.length > 4) boxLines = [...boxLines.slice(0, 3), `${boxLines[3]}...`]
    const desc = (ln.description ?? '').split('\n').flatMap((p) => wrapRef(p, descWidth, 'i', IT.descSize))
    const rows = Math.max(nameLines2.length, boxLines.length)
    units.push({ kind: 'item', ln, nameLines: nameLines2, boxLines, text: desc[0], h: pt(rows * IT.pitch + (desc.length ? IT.descPitch : 0)) })
    nameRest.forEach((t) => units.push({ kind: 'desc', text: t, h: pt(IT.pitch), plain: true }))
    desc.slice(1).forEach((t) => units.push({ kind: 'desc', text: t, h: pt(IT.descPitch) }))
  })
  const taxParts = taxRows.map((r) => splitTaxLabel(r.label))
  const taxLabels = taxParts.map((p) => {
    // the name runs from its column up to the "@" column; a whole text with no "Add :" starts at the first column
    const room = ((p.rate ? 0.699 : 0.78) - (p.prefix ? 0.377 : 0.3042) - 0.012) * W
    const l = wrapRef(p.name, room, 'i', IT.size)
    return l.length ? l : ['']
  })
  const taxLineCount = taxLabels.reduce((n, l) => n + l.length, 0)
  const taxH = taxRows.length ? pt(REF.tax.first + taxLineCount * REF.tax.pitch + REF.tax.end) : 0
  units.push({ kind: 'taxgt', taxH, gtH: pt(REF.gt.h), labels: taxLabels })
  if (hsn) {
    // a long name in the HSN column (an other charge is named after itself) wraps inside the column, never over the Tax Rate
    const hsnRoom = (0.087 - 0.009 - 0.006) * W
    hsn.rows.forEach((row, k) => {
      const lines = wrapRef(row.hsn, hsnRoom, 'r', REF.hsn.rowSize)
      units.push({ kind: 'hsnRow', row, first: k === 0, last: k === hsn.rows.length - 1, lines: lines.length ? lines : [''] })
    })
    units.push({ kind: 'hsnEnd' })
  } else units.push({ kind: 'words' })

  const H = REF.hsn
  const wordLines = wrapRef(totals.words, 0.97 * W, 'b', H.wordsSize)
  if (!wordLines.length) wordLines.push('')
  const wordsExtra = (wordLines.length - 1) * pt(12.5)

  /* ---- the flow: each block goes on the first page where it fits above the foot ---- */
  const pages: PageState[] = []
  let overflow = false
  const newPage = (): PageState => {
    const p: PageState = { n: pages.length + 1, y: yHeadBottom, used: false, hasItems: false, rows: [], taxgt: null, hsnHead: null, hsnRows: [], hsnEnd: null, words: null }
    pages.push(p)
    return p
  }
  let pg = newPage()
  for (const u of units) {
    for (;;) {
      const room = yFootTop - pg.y
      const fresh = !pg.used
      const take = (need: number) => {
        const fits = need <= room
        if (!fits && fresh) overflow = true
        return fits || fresh
      }
      if (u.kind === 'item' || u.kind === 'desc') {
        const pad = pg.hasItems ? 0 : pt(IT.pad)
        if (take(pad + u.h + pt(IT.end))) {
          pg.rows.push({ u, top: pg.y + pad })
          pg.y += pad + u.h
          pg.hasItems = true
          pg.used = true
          break
        }
      } else if (u.kind === 'taxgt') {
        const endRule = pg.hasItems ? pt(IT.end) : 0
        if (take(endRule + u.taxH + u.gtH)) {
          const top = pg.y + endRule
          pg.taxgt = { endRule: pg.hasItems ? top : null, taxTop: top, taxBottom: top + u.taxH, gtBottom: top + u.taxH + u.gtH, labels: u.labels }
          pg.y = pg.taxgt.gtBottom
          pg.used = true
          break
        }
      } else if (u.kind === 'hsnRow') {
        const adv = u.first ? pt(H.head + H.row) : fresh ? pt(H.cont) : pt(H.row)
        const more = (u.lines.length - 1) * pt(H.row)
        // the last row stays with the Total row and the words: they are never left alone on a page
        const need = u.last ? adv + more + pt(H.totalRule + H.totalBase + H.words + 3) + wordsExtra : adv + more + pt(H.clear)
        if (take(need)) {
          if (u.first) pg.hsnHead = { base: pg.y + pt(H.head) }
          const rowBase = pg.y + adv
          pg.hsnRows.push({ row: u.row, base: rowBase, lines: u.lines })
          pg.y = rowBase + more
          pg.used = true
          break
        }
      } else if (u.kind === 'hsnEnd') {
        const lastBase = pg.hsnRows.length ? pg.y : pg.y + (fresh ? pt(H.freshPad) : 0)
        const totalBase = lastBase + pt(H.totalRule + H.totalBase)
        const wordsBase = totalBase + pt(H.words)
        if (take(wordsBase + wordsExtra + pt(3) - pg.y)) {
          pg.hsnEnd = { ruleTop: lastBase + pt(H.totalRule), totalBase, ruleBottom: totalBase + pt(H.totalEnd), wordsBase }
          pg.y = wordsBase + wordsExtra + pt(3)
          pg.used = true
          break
        }
      } else if (u.kind === 'words') {
        const off = fresh ? pt(H.cont) : pt(H.wordsAlone)
        if (take(off + wordsExtra + pt(3))) {
          pg.words = { base: pg.y + off }
          pg.y += off + wordsExtra + pt(3)
          pg.used = true
          break
        }
      }
      pg = newPage() // nothing fits here: the block goes to the next page
    }
  }
  const count = pages.length

  /* ------------------------------------------------------------------------------------------------------------------------ */
  /* drawing                                                                                                                  */
  /* ------------------------------------------------------------------------------------------------------------------------ */

  const headerOut = new Out(thin)
  {
    const o = headerOut
    const fz = (refSz: number) => size(refSz)
    // company block
    o.text(fx(0.009), pt(C.gstinBase), 'GSTIN', fz(10.2), 'b')
    o.text(fx(0.081), pt(C.gstinBase), ':', fz(10.2), 'b')
    o.text(fx(0.101), pt(C.gstinBase), seller.gstin, fz(10.2), 'b')
    o.text(W - pt(5), pt(C.copyBase), sheet.copyLabel, fz(9.9), 'i', 'r')
    if (sheet.itcNote) o.text(fx(C.itcCentre), pt(C.itcBase), sheet.itcNote, fz(8.6), 'b', 'c')
    // the title is centred a hair left of the frame's middle, and its underline runs past the text (0.0052 W before it, 0.0127 W after it)
    o.text(fx(C.titleCentre), pt(C.titleBase), sheet.title, fz(11.8), 'b', 'c')
    const titleW = m(sheet.title, fz(11.8), 'b')
    o.hr(pt(C.titleBase + C.underlineGap), fx(C.titleCentre) - titleW / 2 - fx(0.0052), fx(C.titleCentre) + titleW / 2 + fx(0.0127), pt(0.6))
    if (logo) o.img(logo, pt(C.logo.x), pt(C.logo.y), pt(C.logo.w), pt(C.logo.h), 'l', true)
    for (const r of co) o.text(CX, pt(r.base), r.s, fz(r.sz), r.f, 'c')
    o.hr(yCompanyBottom)

    // meta grid
    let mBase = yCompanyBottom + pt(REF.meta.first)
    const metaDraw = (cells: MetaCell[], laid: typeof metaL, side: 'left' | 'right', rowBase: number[]) => {
      const pos = REF.meta[side]
      cells.forEach((cell, k) => {
        const b = rowBase[k]
        o.text(fx(pos.l), b, cell.label, fz(MT.size))
        o.text(fx(pos.c), b, ':', fz(MT.size))
        laid[k].vLines.forEach((t, j) => o.text(fx(pos.v), b + pt(j * MT.pitch), t, fz(MT.size)))
        const ex = laid[k].extra
        if (ex && cell.extra) o.text(ex.x, b + pt(ex.line * MT.pitch), cell.extra, fz(MT.size))
      })
    }
    const rowBase: number[] = []
    metaRowLines.forEach((n) => {
      rowBase.push(mBase)
      mBase += pt(n * MT.pitch)
    })
    metaDraw(metaLeft, metaL, 'left', rowBase)
    metaDraw(metaRight, metaR, 'right', rowBase)
    o.hr(yMetaBottom)
    o.vr(fx(REF.meta.split), yCompanyBottom, yPartyBottom, heavy)

    // billed to / shipped to
    const pTop = yMetaBottom
    const partyDraw = (head: string, p: InvoiceSheet['billedTo'], rows: string[], pos: { l: number; c: number; v: number; colon: number }) => {
      o.text(fx(pos.l), pTop + pt(Pp.head), head, fz(Pp.headSize), 'bi')
      o.text(fx(pos.colon), pTop + pt(Pp.head), ':', fz(Pp.headSize), 'b')
      rows.forEach((t, k) => o.text(fx(pos.l), pTop + pt(Pp.head + (k + 1) * Pp.pitch), t, fz(Pp.size)))
      const gb = yPartyBottom - pt(Pp.bottomPad)
      o.text(fx(pos.l), gb, 'GSTIN / UIN', fz(Pp.size))
      o.text(fx(pos.c), gb, ':', fz(Pp.size))
      o.text(fx(pos.v), gb, p.gstin, fz(Pp.size))
    }
    partyDraw('Billed to', sheet.billedTo, billed, Pp.left)
    partyDraw('Shipped to', sheet.shippedTo, shipped, Pp.right)
    o.hr(yPartyBottom)

    // IRN row
    if (hasIrn && e) {
      const I = REF.irn
      const b = yPartyBottom + pt(I.base)
      const fitTo = (s: string, width: number) => fitSize(s, width, fz(I.valueSize), 'r', m)
      o.text(fx(0.009), b, 'IRN', fz(I.labelSize), 'b')
      o.text(fx(0.0485), b, ':', fz(I.valueSize))
      o.text(fx(0.0606), b, e.irn, fitTo(e.irn, (0.575 - 0.0606) * W))
      o.text(fx(0.585), b, 'Ack.No.', fz(I.labelSize), 'b')
      o.text(fx(0.6565), b, ':', fz(I.valueSize))
      o.text(fx(0.672), b, e.ackNo, fitTo(e.ackNo, (0.795 - 0.672) * W))
      o.text(fx(0.802), b, 'Ack. Date', fz(I.labelSize), 'b')
      o.text(fx(0.889), b, ':', fz(I.valueSize))
      o.text(fx(0.903), b, e.ackDate, fz(I.valueSize))
      o.hr(yIrnBottom)
    }

    // order row
    if (hasOrder) {
      let line = 0
      for (const r of orderRows) {
        r.lines.forEach((t, j) => {
          const b = yIrnBottom + pt(REF.order.base + (line + j) * OP.pitch)
          if (r.label && j === 0) {
            o.text(fx(0.009), b, r.label, fz(osz))
            o.text(fx(0.1645), b, ':', fz(osz))
          }
          o.text(r.label ? fx(0.182) : fx(0.009), b, t, fz(osz))
        })
        line += Math.max(1, r.lines.length)
      }
    }
  }

  const headOut = new Out(thin)
  {
    const o = headOut
    o.hr(yHeadTop + pt(REF.head.ruleShift), 0, W, heavy)
    const hb1 = yHeadTop + pt(REF.head.base1)
    const hb2 = yHeadTop + pt(REF.head.base2)
    const HS = size(REF.head.size)
    const lbl = (s: string, x: number, y: number, a: 'l' | 'r', width: number) => o.text(x, y, s, fitSize(s, width, HS, 'b', m), 'b', a)
    const cw = (k: string) => (col[k].x1 - col[k].x0) * W
    lbl('S.N.', fx(0.012), hb1, 'l', cw('sn'))
    lbl('Description of Goods', fx(col.desc.x0 + 0.0076), hb1, 'l', cw('desc') - fx(0.0076))
    lbl('HSN/SAC', fx(col.hsn.x0 + 0.0067), hb1, 'l', cw('hsn') - fx(0.0067))
    lbl('Code', fx(col.hsn.x0 + 0.0067), hb2, 'l', cw('hsn') - fx(0.0067))
    if (hasBox) lbl('BOX', fx(col.box.x0 + 0.0068), hb1, 'l', cw('box') - fx(0.0068))
    lbl('Qty.', fx(col.qty.x1 - 0.0073), hb1, 'r', cw('qty') - fx(0.0073))
    lbl('Unit', fx(col.unit.x0 + 0.0057), hb1, 'l', cw('unit') - fx(0.0057))
    if (hasDisc) {
      lbl('Disc.', fx(col.disc.x1 - 0.0065), hb1, 'r', cw('disc') - fx(0.0065))
      lbl('%', fx(col.disc.x1 - 0.0065), hb2, 'r', cw('disc') - fx(0.0065))
    }
    lbl('Price', fx(col.price.x1 - 0.0065), hb1, 'r', cw('price') - fx(0.0065))
    // "Amount(" + the rupee sign + ")", its right end 0.014 W inside the frame
    const amR = fx(1 - 0.014)
    const closeW = m(')', HS, 'b')
    const openW = m('Amount(', HS, 'b')
    const rupeeW = RUPEE_W * HS
    const startX = amR - closeW - rupeeW - openW
    o.text(startX, hb1, 'Amount(', HS, 'b')
    o.rupee(startX + openW + pt(0.4), hb1, HS)
    o.text(startX + openW + rupeeW, hb1, ')', HS, 'b')
    o.hr(yHeadBottom)
    const edges = col
    for (const k of Object.keys(edges).slice(1)) o.vr(fx(edges[k].x0), yHeadTop, yHeadBottom)
  }

  const footOut = new Out(thin)
  {
    const o = footOut
    o.hr(yFootTop)
    if (bankLines.length) {
      const b = yFootTop + pt(B.base)
      o.text(fx(0.01), b, 'Bank Details', size(B.labelSize), 'b')
      o.text(fx(0.132), b, ':', size(B.labelSize), 'b')
      bankLines.forEach((t, k) => o.text(fx(B.valueX), b + pt(k * B.pitch), t, size(B.size)))
    }
    o.hr(yBoxesTop)
    const bx = boxes.map((f) => fx(f))
    o.vr(bx[1], yBoxesTop, yFootBottom, heavy)
    if (qr) o.vr(bx[2], yBoxesTop, yFootBottom, heavy)
    o.text(fx(FT.termsLeft), yBoxesTop + pt(FT.title), 'Terms & Conditions', size(FT.titleSize), 'b', 'l', true)
    termLines.forEach((t, k) => o.text(fx(FT.termsLeft), yBoxesTop + pt(FT.title + FT.termsFirst + (k * FT.termsPitch * termsSz) / FT.termsSize), t, size(termsSz)))
    if (qr) {
      o.text((bx[1] + bx[2]) / 2, yBoxesTop + pt(FT.title), 'E-Invoice QR Code', size(FT.titleSize), 'b', 'c')
      const q = pt(FT.qr)
      o.img(qr, (bx[1] + bx[2]) / 2 - q / 2, yBoxesTop + pt(FT.qrTop), q, q, 'c')
    }
    const sx = bx[2]
    o.text(sx + pt(2.3), yBoxesTop + pt(FT.title), "Receiver's Signature", size(FT.titleSize), 'b')
    o.text(fx(0.692), yBoxesTop + pt(FT.title), ':', size(FT.titleSize), 'b')
    o.hr(yBoxesTop + pt(FT.signRule), sx, W)
    const forBase = yFootBottom - pt(FT.forFromBottom)
    const authBase = yFootBottom - pt(FT.authFromBottom)
    const rightEdge = W - pt(5.6)
    forLines.forEach((t, i) => o.text(rightEdge, forBase - (forLines.length - 1 - i) * pt(12.4 * k), t, size(FT.forSize * k), 'b', 'r'))
    o.text(rightEdge, authBase, sig.label, size(FT.authSize), 'b', 'r')
    const signBox = { x: W - pt(5.6 + 106), y: forBase + pt(3.5), w: pt(106), h: authBase - pt(10) - (forBase + pt(3.5)) }
    o.img(imageSrc(sig.sign), signBox.x, signBox.y, signBox.w, signBox.h, 'c', true)
    o.img(imageSrc(sig.seal), signBox.x - pt(40), forBase - pt(34), pt(46), pt(46), 'c', true)
  }

  const bodyOut = (page: PageState) => {
    const items = new Out(thin)
    const rest = new Out(thin)
    const T = REF.tax
    const amountRight = (o: Out, s: string, y: number, f: FontKey = 'r', refSz = 9.5) => o.text(fx(col.amt.x1 - 0.012), y, s, size(refSz), f, 'r')
    const o = items
    // item rows
    for (const { u, top } of page.rows) {
      const base0 = top + pt(IT.pitch)
      if (u.kind === 'item') {
        const ln = u.ln
        const fitCell = (s: string, width: number, f: FontKey = 'r') => fitSize(s, width, size(IT.size), f, m)
        o.text(fx(col.sn.x1 - 0.0124), base0, `${ln.sn}.`, size(IT.size), 'r', 'r')
        u.nameLines.forEach((t, k) => o.text(fx(col.desc.x0 + 0.0076), base0 + pt(k * IT.pitch), t, size(IT.size)))
        if (u.text) o.text(fx(col.desc.x0 + 0.0076) + pt(IT.descIndent), top + pt(u.nameLines.length * IT.pitch + IT.descBase), u.text, size(IT.descSize), 'i')
        const hsnW = (col.hsn.x1 - col.hsn.x0 - cellPad.hsn - 0.004) * W
        o.text(fx(col.hsn.x0 + cellPad.hsn), base0, ln.hsn || '', fitCell(ln.hsn || '', hsnW))
        if (hasBox) u.boxLines.forEach((t, k) => o.text(fx(col.box.x0 + cellPad.box), base0 + pt(k * IT.pitch), t, size(IT.size)))
        const qty = qtyText(ln.qty)
        o.text(fx(col.qty.x1 - 0.0063), base0, qty, fitCell(qty, (col.qty.x1 - col.qty.x0 - 0.0063 - 0.004) * W), 'r', 'r')
        const unitW = (col.unit.x1 - col.unit.x0 - cellPad.unit - 0.004) * W
        o.text(fx(col.unit.x0 + cellPad.unit), base0, ln.unit || '', fitCell(ln.unit || '', unitW))
        if (hasDisc && ln.discountPct) {
          const d = twoDec(ln.discountPct)
          o.text(fx(col.disc.x1 - 0.0065), base0, d, fitCell(d, (col.disc.x1 - col.disc.x0 - 0.0065 - 0.004) * W), 'r', 'r')
        }
        const price = inr(ln.price)
        o.text(fx(col.price.x1 - 0.0065), base0, price, fitCell(price, (col.price.x1 - col.price.x0 - 0.0065 - 0.004) * W), 'r', 'r')
        const amt = inr(ln.amount)
        o.text(fx(col.amt.x1 - 0.012), base0, amt, fitCell(amt, (col.amt.x1 - col.amt.x0 - 0.012 - 0.004) * W), 'r', 'r')
      } else {
        if (u.plain) o.text(fx(col.desc.x0 + 0.0076), top + pt(IT.pitch), u.text, size(IT.size))
        else o.text(fx(col.desc.x0 + 0.0076) + pt(IT.descIndent), top + pt(IT.descBase), u.text, size(IT.descSize), 'i')
      }
    }

    // tax rows and the Grand Total row
    const tg = page.taxgt
    if (tg) {
      const r = rest
      if (tg.endRule !== null) r.hr(tg.endRule)
      if (taxRows.length) {
        let b = tg.taxTop + pt(T.first)
        amountRight(r, inr(sheet.subtotal), b, 'b', 9.8)
        taxRows.forEach((row, ri) => {
          b += pt(T.pitch)
          const p = taxParts[ri]
          if (p.prefix) {
            r.text(fx(0.3042), b, p.prefix, size(IT.size), 'i')
            r.text(fx(0.359), b, ':', size(IT.size), 'i')
          }
          tg.labels[ri].forEach((t, k) => r.text(fx(p.prefix ? 0.377 : 0.3042), b + pt(k * T.pitch), t, size(IT.size), 'i'))
          if (p.rate) {
            r.text(fx(0.699), b, '@', size(IT.size), 'i')
            r.text(fx(0.795), b, p.rate, size(IT.size), 'i', 'r')
            r.text(fx(0.808), b, '%', size(IT.size), 'i')
          }
          // Same rule as the PDF: "(-)" before the amount of a "less" row unless its own label already ends with "(-)".
          amountRight(r, `${row.op === 'less' && !/\(-\)\s*$/.test(String(row.label ?? '')) ? '(-)' : ''}${inr(row.amount)}`, b)
          b += pt((tg.labels[ri].length - 1) * T.pitch)
        })
        r.hr(tg.taxBottom)
      }
      const gb = tg.taxBottom + pt(REF.gt.base)
      const G = REF.gt
      const qtyR = col.qty.x1 - 0.0053
      r.text(fx(qtyR - 0.1), gb, 'Grand Total', size(G.size), 'b', 'r')
      r.text(fx(qtyR), gb, qtyText(totals.qtyTotal), size(G.size), 'b', 'r')
      r.text(fx(col.unit.x0 + 0.0067), gb, totals.qtyUnit || '', size(G.size), 'b')
      r.text(fx(col.amt.x1 - 0.012), gb, inr(totals.grand), size(G.amountSize), 'b', 'r')
      r.hr(tg.gtBottom, fx(qtyR - 0.0804), fx(qtyR))
      r.hr(tg.gtBottom, fx(col.amt.x0), W)
    }

    // HSN summary
    if (hsn) {
      const r = rest
      const igst = hsn.mode !== 'cgst_sgst'
      type HCol = { k: string; l?: number; r?: number; key: 'hsn' | 'rate' | 'taxable' | 'igst' | 'cgst' | 'sgst' | 'totalTax'; lr?: number }
      const cols: HCol[] = igst
        ? [
            { k: 'HSN/SAC', l: 0.009, key: 'hsn' },
            { k: 'Tax Rate', l: 0.087, key: 'rate', lr: 0.089 },
            { k: 'Taxable Amt.', r: 0.252, key: 'taxable' },
            { k: 'IGST Amt.', r: 0.33, key: 'igst' },
            { k: 'Total Tax', r: 0.418, key: 'totalTax' },
          ]
        : [
            { k: 'HSN/SAC', l: 0.009, key: 'hsn' },
            { k: 'Tax Rate', l: 0.087, key: 'rate', lr: 0.089 },
            { k: 'Taxable Amt.', r: 0.252, key: 'taxable' },
            { k: 'CGST Amt.', r: 0.35, key: 'cgst' },
            { k: 'SGST Amt.', r: 0.446, key: 'sgst' },
            { k: 'Total Tax', r: 0.53, key: 'totalTax' },
          ]
      const cell = (c: HCol, rowObj: { hsn?: string; rate?: number } & Record<string, number | string | undefined>) =>
        c.key === 'hsn' ? String(rowObj.hsn ?? '') : c.key === 'rate' ? rateText(Number(rowObj.rate)) : inr(Number(rowObj[c.key]))
      const amountCols = cols.filter((c) => c.r !== undefined)
      // An amount too wide for its column is drawn smaller, so two neighbours never touch.
      const fitCol = (c: HCol, s: string, refSz: number, f: FontKey) => {
        const i = amountCols.indexOf(c)
        const right = fx(c.r ?? 0)
        const leftEdge = i > 0 ? fx(amountCols[i - 1].r ?? 0) + pt(2) : fx(0.18)
        return fitSize(s, right - leftEdge, size(refSz), f, m)
      }
      const lastR = cols[cols.length - 1].r ?? 0
      if (page.hsnHead) {
        const b = page.hsnHead.base
        for (const c of cols) r.text(fx(c.l ?? c.r ?? 0), b, c.k, size(H.headSize), 'b', c.r !== undefined ? 'r' : 'l')
        const under = b + pt(H.ruleBelowHead)
        r.hr(under, fx(0.081), fx((cols[cols.length - 2].r ?? 0) - 0.005))
        const tw = m('Total Tax', size(H.headSize), 'b') / W
        r.hr(under, fx(lastR - tw), fx(lastR))
      }
      for (const { row, base: b, lines } of page.hsnRows) {
        for (const c of cols) {
          if (c.key === 'hsn') {
            lines.forEach((t, k) => r.text(fx(c.l ?? 0), b + k * pt(H.row), t, size(H.rowSize), 'r', 'l'))
            continue
          }
          const s = cell(c, row as never)
          r.text(fx(c.lr ?? c.l ?? c.r ?? 0), b, s, c.r !== undefined ? fitCol(c, s, H.rowSize, 'r') : size(H.rowSize), 'r', c.r !== undefined ? 'r' : 'l')
        }
      }
      if (page.hsnEnd) {
        const en = page.hsnEnd
        r.hr(en.ruleTop, fx(0.009), fx(lastR))
        for (const c of cols) {
          const s = c.key === 'hsn' ? 'Total' : c.key === 'rate' ? '' : inr(Number(hsn.total[c.key]))
          r.text(fx(c.l ?? c.r ?? 0), en.totalBase, s, c.r !== undefined ? fitCol(c, s, H.rowSize, 'b') : size(H.rowSize), 'b', c.r !== undefined ? 'r' : 'l')
        }
        r.hr(en.ruleBottom, fx(0.009), fx(lastR))
        wordLines.forEach((t, k) => r.text(fx(0.009), en.wordsBase + k * pt(12.5), t, size(H.wordsSize), 'b'))
      }
    }
    if (page.words) wordLines.forEach((t, k) => rest.text(fx(0.009), page.words!.base + k * pt(12.5), t, size(H.wordsSize), 'b'))

    // the item table's column rules: from the bottom of the head to where the items end; the Amount rule on through the totals
    let colsEnd = yHeadBottom
    if (page.hasItems) colsEnd = tg ? (tg.endRule ?? yHeadBottom) : yFootTop
    const inner = Object.keys(col).slice(1)
    for (const k of inner) {
      if (k === 'amt') continue
      items.vr(fx(col[k].x0), yHeadBottom, colsEnd)
    }
    items.vr(fx(col.amt.x0), yHeadBottom, tg ? tg.gtBottom : colsEnd)
    return { items, rest }
  }

  const pagesOut = pages.map((page, idx) => {
    const n = page.n
    const { items, rest } = bodyOut(page)
    const out: Node[] = []
    if (n > 1) {
      const o = new Out(thin)
      o.text(fx(0.009), -pt(REF.page.noBase), `Page No. ${n}`, size(REF.page.noSize))
      out.push(...o.nodes)
    }
    const hdr = headerOut.group('Invoice header', n > 1)
    if (hdr) out.push(hdr)
    const hd = headOut.group('Table head', n > 1)
    if (hd) out.push(hd)
    const its = items.group('Items')
    if (its) out.push(its)
    const tot = rest.group('Totals')
    if (tot) out.push(tot)
    const ft = footOut.group('Invoice footer', n > 1)
    if (ft) out.push(ft)
    if (idx < count - 1) {
      const o = new Out(thin)
      o.text(W - pt(REF.page.contdInset), FRAME_H + pt(REF.page.contdBase), `Contd. on Page ${n + 1}`, size(REF.page.noSize), 'r', 'r')
      out.push(...o.nodes)
    }
    return { n, nodes: out }
  })
  // the room the items, the tax block and the HSN summary have on a page: at least what the smallest of them needs, and a few rows besides
  const area = yFootTop - yHeadBottom
  return { pages: pagesOut, ok: !overflow && area >= pt(MIN_AREA), area }
}

/** The least height (reference points) the body of a page should have: about twelve item rows. */
const MIN_AREA = 150
/** Text scales tried, from the picture's sizes down, when the header and the foot leave too little room for the body. */
const SQUEEZE = [1, 0.93, 0.86, 0.8, 0.74, 0.68, 0.62, 0.56]

/** Lays the sheet out on pages. A sheet whose texts are so long that header and foot would leave no room for items is set again with smaller text in those blocks. */
export function typeset(sheet: InvoiceSheet, m: Measure): PageOut[] {
  let last = typesetPass(sheet, m, 1)
  for (let i = 1; !last.ok && i < SQUEEZE.length; i++) last = typesetPass(sheet, m, SQUEEZE[i])
  return last.pages
}
