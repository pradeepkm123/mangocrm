import type { CSSProperties } from 'react'
import { KERN_BOLD, KERN_REGULAR, WIDTH_BOLD, WIDTH_EXTRA, WIDTH_REGULAR } from './metrics'
import type { LedgerEntry, LedgerIdentity, LedgerSheet } from './types'

/**
 * Shared geometry of the two ledger papers. Every number is a measure of the A4 page in points (1 pt = 1/72 inch), the same numbers the
 * PDF is drawn with, so the paper on screen is the PDF scaled to the width it is shown at. Geometry only: no text of any picture is here.
 */
export const PAGE = { w: 595.28, h: 841.89 }

/** A length in points, as a share of the paper's own width (every paper is a container: `container-type: inline-size`). */
export const u = (pt: number) => `calc(100cqw * ${Math.round(pt * 1000) / 1000} / ${PAGE.w})`
/** A rule: at least one device pixel, so it never vanishes on a small screen. */
export const rule = (pt: number) => `max(1px, ${u(pt)}) solid #000`

/** The paper is always white with black ink, whatever the app's theme. */
export const INK: CSSProperties = { background: '#fff', color: '#000', fontFamily: 'Arial, Helvetica, sans-serif', colorScheme: 'light', fontVariantNumeric: 'tabular-nums' }

/** Arial (and Helvetica, and Liberation Sans): ascent .905, descent .212, cap height .716 of the font size. */
const ASC = 0.905
const DESC = 0.212
const CAP = 0.716
/** Where the baseline of a single line falls inside its line box. */
export const baselineIn = (lh: number, size: number) => lh / 2 + ((ASC - DESC) / 2) * size
/** Where the top of a capital letter falls inside its line box. */
export const capIn = (lh: number, size: number) => baselineIn(lh, size) - CAP * size

export interface StackLine {
  size: number
  /** Line height in pt. */
  lh: number
  /** Where the baseline of its first line sits, in pt from the top of the page. */
  baseline: number
  /** How many lines of that height the block has (1 when left out). */
  lines?: number
}
/**
 * The top margin each line of a stack needs so its first baseline lands where the measured page has it. Lines that wrap, and lines that
 * are not there (no e-mail, a longer address), just move what comes after: the layout flows, it is not pinned.
 */
export function stackMargins(lines: StackLine[], start = 0): number[] {
  let cursor = start
  return lines.map((l) => {
    const top = l.baseline - baselineIn(l.lh, l.size)
    const margin = top - cursor
    cursor = top + l.lh * (l.lines ?? 1)
    return Math.round(margin * 1000) / 1000
  })
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Tally ("Ledger Account", two-sided)
// ---------------------------------------------------------------------------------------------------------------------------------------

export const TALLY = {
  left: 36.18,
  right: 16.48,
  tableWidth: 542.62,
  /** Date, To/By, Particulars, Vch Type, Vch No., Debit, Credit (pt). */
  cols: [47.62, 19.2, 161.0, 52.0, 107.3, 77.5, 78.0],
  /** The letterhead is centred on x = 304.9 (not on the page), and a line of it is at most this wide before it wraps. */
  cx: 304.9,
  wrapW: 500,
  rowPitch: 11.53,
  rowsFirst: 48,
  rowsNext: 58,
  /** The page bottom and the last row's top allowed on it (page height - 36 - 11.6). */
  bottom: 36,
  /** The opening row has its own slot above the first entry. */
  openSlot: 14.1,
  /** The closing block needs this much under the top of the last row: its final rule (50.9) and a row (11.6). */
  blockNeeds: 62.5,
  ruleThin: 0.48,
  ruleThick: 0.87,
  /** A name is at most this many lines (then "..."), an address at most `maxLines`. */
  nameLines: 3,
  maxLines: 14,
  /** Cap top of the first line of the letterhead, and the gaps (cap top to cap top) the PDF puts between the lines of it and down to the table. */
  firstCap: 39.0,
  gap: { nameLine: 14.1, ownerAddr0: 14.1, ownerAddr: 11.7, email: 11.7, toParty: 18.4, partyLine: 14.1, toTitle: 14.1, titleToAddr: 14.6, partyAddr: 11.6, toPeriod: 22.5, periodToPage: 16.5, pageToRule: 8.5, ruleToHead: 2.3, headToRule: 9.6, ruleToRow: 8.2, contPeriod: 15.3 },
} as const

// ---- wrapping the letterhead the way the PDF does (same width, same rule), so both count the same lines ----------------------------------

/** The character as the PDF prints it: itself, its unaccented letter, or "?" (and nothing for the invisible ones). */
function printed(ch: string): string {
  if (ch >= ' ' && ch <= '~') return ch
  if (WIDTH_EXTRA[ch]) return ch
  if (/[\u0300-\u036f\u200b-\u200f\u2060\ufeff\u00ad]/.test(ch)) return ''
  const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return base.length === 1 && base >= ' ' && base <= '~' ? base : '?'
}

/**
 * The width of `s` in pt in Helvetica (or Helvetica-Bold) at `size`, as the PDF library measures it: the core font's advance widths plus
 * its kerning pairs (`metrics.ts`). The browser's own measure of Arial differs by up to 2 %, enough to break a line elsewhere.
 */
export function widthOf(s: string, bold: boolean, size: number): number {
  const widths = bold ? WIDTH_BOLD : WIDTH_REGULAR
  const kern = bold ? KERN_BOLD : KERN_REGULAR
  let total = 0
  let prev = ''
  let unknownRun = false
  for (const raw of s.replace(/\u20b9/g, 'Rs.').replace(/\t/g, ' ')) {
    const ch = printed(raw)
    if (!ch) continue
    if (ch === '?' && raw !== '?') {
      if (unknownRun) continue // a run of characters the font lacks is one "?"
      unknownRun = true
    } else unknownRun = false
    total += ch >= ' ' && ch <= '~' ? widths[ch.charCodeAt(0) - 32] : (WIDTH_EXTRA[ch]?.[bold ? 'bold' : 'regular'] ?? 0)
    if (prev) total += kern.get(prev + ch) ?? 0
    prev = ch
  }
  return (total * size) / 1000
}

/** The lines `text` makes in `width` pt: a new line where the text has one, else where the next word would not fit (a word wider than the width is broken by letters). At least one line. */
export function wrapLines(text: string, width: number, bold: boolean, size: number): string[] {
  const w = (s: string) => widthOf(s, bold, size)
  const out: string[] = []
  for (const para of String(text ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').split('\n')) {
    let line = ''
    const push = () => {
      out.push(line.replace(/ +$/, ''))
      line = ''
    }
    for (const token of para.match(/ +|[^ ]+/g) ?? []) {
      if (!token.trim()) {
        if (line) line += token
        continue
      }
      if (w(line + token) <= width) {
        line += token
        continue
      }
      if (line) push()
      if (w(token) <= width) {
        line = token
        continue
      }
      let chunk = ''
      for (const ch of token) {
        if (chunk && w(chunk + ch) > width) {
          out.push(chunk)
          chunk = ''
        }
        chunk += ch
      }
      line = chunk
    }
    push()
  }
  return out.length ? out : ['']
}

/** `s` on one line, cut with "..." so that it is at most `width` pt wide in Arial; unchanged when it fits. */
export function fit(s: string, width: number, bold: boolean, size: number): string {
  const text = s.replace(/\s*\n\s*/g, ' ')
  if (widthOf(text, bold, size) <= width) return text
  const dots = '...'
  if (widthOf(dots, bold, size) > width) return ''
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (widthOf(text.slice(0, mid).replace(/ +$/, '') + dots, bold, size) <= width) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, lo).replace(/ +$/, '') + dots
}

/** The lines of a typed text wrapped to `width`, at most `max` (the last ending in "..." when cut), at least one. */
function limitedText(text: string, width: number, bold: boolean, size: number, max: number): string[] {
  const lines = wrapLines(text, width, bold, size)
  return lines.length <= max ? lines : [...lines.slice(0, max - 1), fit(`${lines[max - 1]} ...`, width, bold, size)]
}

/** The lines of a list of address lines (each wrapped, empty ones dropped), at most `max`, the last ending in "..." when cut. */
function limitedLines(lines: string[], width: number, bold: boolean, size: number, max: number): string[] {
  const all = lines.filter((l) => String(l ?? '').trim()).flatMap((l) => wrapLines(l, width, bold, size))
  if (all.length <= max) return all
  return [...all.slice(0, max - 1), fit(`${all[max - 1]} ...`, width, bold, size)]
}

export type HeadKind = 'ownerName' | 'ownerAddr' | 'email' | 'partyName' | 'title' | 'partyAddr' | 'mob' | 'period'
export interface HeadBlock {
  kind: HeadKind
  lines: string[]
  bold: boolean
  size: number
  underline: boolean
  /** Cap top of its first line and the distance from one of its lines to the next (pt from the top of the page). */
  cap: number
  pitch: number
}
export interface TallyHead {
  blocks: HeadBlock[]
  /** Cap top of "Page N", and of the first row under the table's heading. */
  pageCap: number
  rowTop: number
}

const HEAD_LH: Record<number, number> = { 12: 15, 10: 11.7, 9: 10.5 }

/**
 * The letterhead of a page, line by line, where the PDF puts it: the names wrap at 500 pt to 3 lines, an address to 14 lines, and every
 * line more pushes the table down. `first` is page 1; a later page has the two names, the title and the period only.
 */
export function tallyHead(sheet: LedgerSheet, first: boolean): TallyHead {
  const G = TALLY.gap
  const all: { text: string; kind: HeadKind; bold: boolean; size: number; cap: number; underline: boolean }[] = []
  let y: number = TALLY.firstCap
  const put = (text: string, kind: HeadKind, bold: boolean, size: number, gap: number, underline = false) => {
    y = all.length ? y + gap : TALLY.firstCap
    all.push({ text, kind, bold, size, cap: y, underline })
  }
  // a name: at most 3 lines, and at least one (an empty name still takes its line)
  const namesOf = (name: string) => limitedText(name, TALLY.wrapW, true, 12, TALLY.nameLines)
  namesOf(sheet.owner.name).forEach((l, i) => put(l, 'ownerName', true, 12, i ? G.nameLine : 0))
  if (first) {
    const addr = limitedLines(sheet.owner.addressLines, TALLY.wrapW, false, 10, TALLY.maxLines)
    addr.forEach((l, i) => put(l, 'ownerAddr', false, 10, i ? G.ownerAddr : G.ownerAddr0))
    if (sheet.owner.email) put(`E-Mail : ${sheet.owner.email}`, 'email', false, 10, addr.length ? G.email : G.ownerAddr0, true)
  }
  namesOf(sheet.party.name).forEach((l, i) => put(l, 'partyName', true, 12, i ? G.partyLine : first ? G.toParty : G.nameLine))
  put(sheet.title, 'title', false, 10, G.toTitle)
  if (first) {
    const addr = limitedLines(sheet.party.addressLines, TALLY.wrapW, false, 10, TALLY.maxLines)
    addr.forEach((l, i) => put(l, 'partyAddr', false, 10, i ? G.partyAddr : G.titleToAddr))
    const phones = sheet.party.phones.filter(Boolean)
    if (phones.length) put(`MOB : ${phones.join(' / ')}`, 'mob', false, 10, addr.length ? G.partyAddr : G.titleToAddr)
    put(sheet.period.label || '', 'period', false, 9, G.toPeriod)
  } else {
    put(sheet.period.label || '', 'period', false, 9, G.contPeriod)
  }
  // consecutive lines of one kind are one block (a wrapped name, an address of several lines)
  const blocks: HeadBlock[] = []
  for (const l of all) {
    const last = blocks[blocks.length - 1]
    if (last && last.kind === l.kind) {
      if (last.lines.length === 1) last.pitch = l.cap - last.cap
      last.lines.push(l.text)
    } else blocks.push({ kind: l.kind, lines: [l.text], bold: l.bold, size: l.size, underline: l.underline, cap: l.cap, pitch: HEAD_LH[l.size] ?? l.size * 1.2 })
  }
  const pageCap = y + G.periodToPage
  return { blocks, pageCap, rowTop: pageCap + G.pageToRule + G.ruleToHead + G.headToRule + G.ruleToRow }
}

/**
 * How many rows go on each page. `firstTop` is the cap top of the first row of page 1 (under the opening row when there is one) and
 * `nextTop` that of a later page: both come from the letterhead, so a longer letterhead leaves fewer rows on page 1. The closing block
 * never sits alone: when the rows that are left would fit but the block would not, the last two of them move to a new page with it.
 */
export function tallyPages(rows: number, firstTop: number, nextTop: number): number[] {
  const limit = PAGE.h - TALLY.bottom - 11.6
  const room = (top: number, most: number) => Math.min(most, Math.max(0, Math.floor((limit - top) / TALLY.rowPitch + 1e-9) + 1))
  const fitsBlock = (top: number, n: number) => top + (n - 1) * TALLY.rowPitch + TALLY.blockNeeds <= PAGE.h - TALLY.bottom + 1e-9
  const out: number[] = []
  let left = rows
  for (let p = 0; p < 100000; p++) {
    const top = p === 0 ? firstTop : nextTop
    if (fitsBlock(top, left)) return [...out, left]
    const most = room(top, p === 0 ? TALLY.rowsFirst : TALLY.rowsNext)
    if (left <= most) {
      const moved = Math.min(2, left)
      return [...out, left - moved, moved]
    }
    out.push(most)
    left -= most
  }
  return out
}

/** Ink width of an amount in Arial: digits .556, comma and full stop .278 of the font size. */
const amountWidth = (s: string, size: number) => [...s].reduce((w, c) => w + (c === ',' || c === '.' ? 0.278 : 0.556), 0) * size

/**
 * `s` on one line at the largest size from `size` down to `min` (in half points) at which it is at most `width` wide, clipped with "..."
 * only when even `min` is too wide: the PDF's own `fitted` of a tally row. A tally row is one line high, so the screen does what the PDF
 * does with a long bank name or voucher number (it never wraps, the row and the page never grow).
 */
export function fitted(s: string, width: number, bold: boolean, size: number, min: number): { text: string; size: number } {
  const text = String(s ?? '').replace(/\s*\n\s*/g, ' ')
  let sz = size
  while (sz > min && widthOf(text, bold, sz) > width) sz -= 0.5
  return { text: fit(text, width, bold, sz), size: sz }
}

/** What the PDF gives the three text cells of a tally row (pt): Particulars, Vch Type and Vch No. (the last shrinks when the amount columns grow for a big amount). */
export function tallyCellWidths(sheet: LedgerSheet): { part: number; type: number; no: number } {
  const two = sheet.twoSided
  const w = (s: string | undefined, bold = false) => (s ? widthOf(s, bold, 10) : 0)
  let widest = 0
  for (const e of sheet.entries) widest = Math.max(widest, w(e.debit?.text), w(e.credit?.text))
  if (two) widest = Math.max(widest, w(two.opening?.amount.text, true), w(two.debitTotal.text), w(two.creditTotal.text), w(two.closingRow?.amount.text), w(two.grand.text, true))
  const grow = Math.min(Math.max(0, widest + 5.4 - 77.5), 21.6)
  return { part: 160.7, type: 50, no: 420.9 - 2 * grow - (265.0 + 50 + 3) }
}

/** The seven tally columns; when an amount needs more than the Debit/Credit columns give, they widen and Vch No. gives the room. */
export function tallyColumns(sheet: LedgerSheet): number[] {
  const two = sheet.twoSided
  const texts = [...sheet.entries.flatMap((e) => [e.debit?.text, e.credit?.text]), two?.debitTotal.text, two?.creditTotal.text, two?.grand.text, two?.closingRow?.amount.text, two?.opening?.amount.text].filter((t): t is string => !!t)
  const need = Math.ceil(Math.max(0, ...texts.map((t) => amountWidth(t, 10))) + 6)
  const [d, tb, p, ty, no, dr, cr] = TALLY.cols
  if (need <= Math.min(dr, cr)) return [...TALLY.cols]
  const grow = need - Math.min(dr, cr)
  const take = Math.min(grow * 2, no - 64)
  const each = take / 2
  return [d, tb, p, ty, no - take, dr + each, cr + each]
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Account ("Account Ledger", boxed)
// ---------------------------------------------------------------------------------------------------------------------------------------

export const MM = 72 / 25.4
export const ACCOUNT = {
  margin: 31.18,
  /** Date, Type, Vch/Bill No, Account, Debit, Credit, Balance (mm). */
  mm: [20, 17, 29, 59, 21, 21, 21],
  rowH: 14.17,
  tableTop: 132.8,
  /** Baseline of the first text line of a row, from the row's top; later lines of a wrapped cell are 9.2 apart. */
  rowBase: 11.0,
  lineH: 9.2,
  pad: 5,
  bottom: 31.18,
  /** Closing line: its baseline is this far under the table's last rule. */
  closingGap: 18.4,
  ruleW: 0.5,
  /** The caption above the head row of a later page, and the room the totals row plus the closing line need. */
  captionH: 11.3,
} as const

const DEFAULT_MM = [...ACCOUNT.mm]
/** The columns the server decided (it widens the amount columns for big amounts); the default when it sent none or something odd. */
export function accountColumns(sheet: LedgerSheet): number[] {
  const mm = sheet.columns?.mm
  return mm && mm.length === 7 && mm.every((n) => Number.isFinite(n) && n > 5) ? mm : DEFAULT_MM
}

/** A line of the account letterhead may be this wide before it wraps (the page less its margins and 20 pt). */
const ACCOUNT_WRAP = PAGE.w - 2 * ACCOUNT.margin - 20
/** Baseline of the first letterhead line, the gaps (baseline to baseline) down the page as the PDF has them, and the most lines of a name or an address. */
const ACCOUNT_HEAD = {
  firstBase: 40.2,
  gap: { nameLine: 13.6, toAddr: 15.0, addrLine: 11.2, contact: 10.0, toTitle: 16.2, toAccount: 12.1, line: 12.0, toPeriod: 14.2, toOpening: 14.1, toTable: 9.8 },
  lh: { 12: 13.6, 10: 12, 9.5: 11.2, 8.5: 10 } as Record<number, number>,
  nameLines: 3,
  maxLines: 14,
  /** Left and right room inside a cell (the amounts have `inR` on the right). */
  inL: 3.1,
  inR: 3.5,
} as const

export type AccountKind = 'name' | 'addr' | 'contact' | 'title' | 'account' | 'period' | 'opening'
export interface AccountBlock {
  kind: AccountKind
  lines: string[]
  bold: boolean
  size: number
  /** Baseline of its first line and the distance from one of its lines to the next (pt from the top of the page). */
  baseline: number
  pitch: number
  right: boolean
}

/**
 * The letterhead of page 1 of the account paper, line by line, where the PDF puts it: names wrap at the width to three lines, the address
 * to fourteen (then "..."), the contact line is cut to its first line, and every line more pushes the table down. `tableTop` is where the
 * table's first rule stands.
 */
export function accountHead(sheet: LedgerSheet): { blocks: AccountBlock[]; tableTop: number } {
  const H = ACCOUNT_HEAD
  const all: { text: string; kind: AccountKind; bold: boolean; size: number; baseline: number; right: boolean }[] = []
  let y: number = H.firstBase
  const put = (text: string, kind: AccountKind, bold: boolean, size: number, gap: number, right = false) => {
    y = all.length ? y + gap : H.firstBase
    all.push({ text, kind, bold, size, baseline: y, right })
  }
  limitedText(sheet.owner.name, ACCOUNT_WRAP, true, 12, H.nameLines).forEach((l) => put(l, 'name', true, 12, H.gap.nameLine))
  const addr = limitedLines(sheet.owner.addressLines, ACCOUNT_WRAP, false, 9.5, H.maxLines)
  addr.forEach((l, i) => put(l, 'addr', false, 9.5, i ? H.gap.addrLine : H.gap.toAddr))
  const contact = contactLine(sheet.owner)
  if (contact) put(wrapLines(contact, ACCOUNT_WRAP, false, 8.5)[0], 'contact', false, 8.5, addr.length ? H.gap.contact : H.gap.toAddr)
  put(sheet.title, 'title', true, 12, H.gap.toTitle)
  limitedText(`Account : ${sheet.party.name}`, ACCOUNT_WRAP, true, 10, H.nameLines).forEach((l, i) => put(l, 'account', true, 10, i ? H.gap.line : H.gap.toAccount))
  put(sheet.period.label || '', 'period', true, 10, H.gap.toPeriod)
  put(sheet.opening.text || '', 'opening', true, 10, H.gap.toOpening, true)
  const blocks: AccountBlock[] = []
  for (const l of all) {
    const last = blocks[blocks.length - 1]
    if (last && last.kind === l.kind) {
      if (last.lines.length === 1) last.pitch = l.baseline - last.baseline
      last.lines.push(l.text)
    } else blocks.push({ kind: l.kind, lines: [l.text], bold: l.bold, size: l.size, baseline: l.baseline, pitch: H.lh[l.size] ?? l.size * 1.2, right: l.right })
  }
  return { blocks, tableTop: y + H.gap.toTable }
}

/** The lines each of the seven cells of an entry takes (the amounts stay on one line), wrapped the way the PDF wraps them. */
export function accountCells(sheet: LedgerSheet, e: LedgerEntry): string[][] {
  const colW = accountColumns(sheet).map((mm) => mm * MM)
  const cells = [e.dateText, e.voucherType, e.voucherNo, e.particulars, e.debit?.text ?? '', e.credit?.text ?? '', e.balanceText]
  return cells.map((c, i) => {
    if (i >= 4) return [String(c).replace(/\s*\n\s*/g, ' ')]
    const inner = colW[i] - (i < 2 ? 2 : 2 * ACCOUNT_HEAD.inL)
    return wrapLines(c, inner, false, 8)
  })
}

/** The height of a row of an entry from the lines of its cells: one line is a standard row, each more adds 9.2 pt. */
export const accountRowHeight = (cells: string[][]) => {
  const n = Math.max(...cells.map((c) => c.length))
  return n === 1 ? ACCOUNT.rowH : ACCOUNT.lineH * n + ACCOUNT.pad
}

/**
 * How many rows go on each page, from the rows' own heights. `firstTop` and `nextTop` are the top of the first row of page 1 and of a
 * later page; `tail` is what the totals row and the closing line need under the last row. The tail never stands alone: when the last
 * page's rows leave no room for it, its last two rows move to a new page with it.
 */
export function accountPages(heights: number[], firstTop: number, nextTop: number, tail: number): number[] {
  const limit = PAGE.h - ACCOUNT.margin + 1e-9
  const pages: number[][] = [[]]
  let y = firstTop
  heights.forEach((h, i) => {
    let page = pages[pages.length - 1]
    if (y + h > limit && page.length) {
      page = []
      pages.push(page)
      y = nextTop
    }
    page.push(i)
    y += h
  })
  const last = pages[pages.length - 1]
  const top = pages.length === 1 ? firstTop : nextTop
  if (top + last.reduce((s, i) => s + heights[i], 0) + tail > limit && last.length) pages.push(last.splice(Math.max(0, last.length - 2)))
  return pages.map((p) => p.length)
}

/**
 * Where the PDF plans page 1 of the account paper from: the larger of its own letterhead and a count of one line for every typed address
 * line (plus the contact line). The paper on screen plans from the same top, so the pages split in the same place.
 */
export function accountPlanTop(sheet: LedgerSheet, tableTop: number): number {
  const contact = !!contactLine(sheet.owner)
  const typed = sheet.owner.addressLines.filter((l) => String(l ?? '').trim()).length
  const estimate = ACCOUNT.tableTop + Math.max(0, typed - 2) * ACCOUNT_HEAD.gap.addrLine + (contact ? ACCOUNT_HEAD.gap.addrLine : 0)
  return Math.max(tableTop + (contact ? ACCOUNT_HEAD.gap.addrLine - ACCOUNT_HEAD.gap.contact : 0), estimate)
}

/** The pages of an account sheet (rows on each): the plan of the PDF, from the rows' real heights and the letterhead's. */
export function accountPlan(sheet: LedgerSheet): { counts: number[]; head: ReturnType<typeof accountHead>; cells: string[][][] } {
  const head = accountHead(sheet)
  if (sheet.empty) return { counts: [0], head, cells: [] }
  const cells = sheet.entries.map((e) => accountCells(sheet, e))
  const tail = ACCOUNT.rowH + ACCOUNT.closingGap + 10
  const counts = accountPages(cells.map(accountRowHeight), accountPlanTop(sheet, head.tableTop) + ACCOUNT.rowH, ACCOUNT.margin + ACCOUNT.captionH + ACCOUNT.rowH, tail)
  return { counts, head, cells }
}

/** The small line under the vendor's or company's address on the account paper: only the parts that exist. */
export function contactLine(who: LedgerIdentity): string {
  return [who.gstin && `GSTIN ${who.gstin}`, who.phones.length > 0 && `Phone ${who.phones.join(' / ')}`, who.email && `E-mail ${who.email}`].filter(Boolean).join(' . ')
}

/** The entries cut into pages by their counts. */
export function splitRows<T>(items: T[], counts: number[]): T[][] {
  const ends = counts.map((_, i) => counts.slice(0, i + 1).reduce((a, b) => a + b, 0))
  return ends.map((end, i) => items.slice(end - counts[i], end))
}
