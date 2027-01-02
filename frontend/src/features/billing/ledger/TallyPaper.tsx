import { Fragment, useMemo, type CSSProperties } from 'react'
import { INK, PAGE, TALLY, fitted, rule, splitRows, stackMargins, tallyCellWidths, tallyColumns, tallyHead, tallyPages, u, type StackLine, type TallyHead } from './paper'
import type { LedgerEntry, LedgerSheet } from './types'

/**
 * The two-sided "Ledger Account" on paper (a distributor's or dealer's account; picture 91): a centred letterhead, then
 * Date | Particulars | Vch Type | Vch No. | Debit | Credit with To/By lines, rules above and below the heading only, and the closing block
 * under the two amount columns. Every page is an A4 sheet drawn at the PDF's own measures: 48 rows on the first page under the picture's
 * letterhead (fewer under a longer one, the PDF takes the letterhead's real height), 58 on the next ones.
 * It adds nothing up and formats nothing: every figure and word is the server's.
 */

const CAP = 0.716
/** "Page N" sits this far under the period line (it is the last line of the stack the letterhead's margins are worked out for). */
const PAGE_LINE = { size: 9, lh: 10.5 }
/** The table starts 0.3 pt above the line box of "Page N" (its first rule is centred 8.5 pt under the "Page N" caps). */
const TABLE_UP = -0.32

const cell = (padL: number, padR: number, size: number, lh: number, align: 'left' | 'right'): CSSProperties => ({
  padding: `0 ${u(padR)} 0 ${u(padL)}`,
  textAlign: align,
  fontSize: u(size),
  lineHeight: u(lh),
  verticalAlign: 'top',
  fontWeight: 400,
  overflowWrap: 'anywhere',
})
// A 9 pt cell shares its 10 pt neighbours' cap line: its line is a little shorter.
const L10 = TALLY.rowPitch
const L9 = 10.79
const DATE = cell(0, 2.6, 9, L9, 'right')
/** The opening row's date is a 10 pt text (the picture's), like the rest of that row. */
const DATE10 = cell(0, 2.6, 10, L10, 'right')
const WORD = cell(2.9, 0, 10, L10, 'left')
const PART = { ...cell(0.8, 0, 10, L10, 'left'), fontWeight: 700 }
const TYPE = { ...cell(0.5, 0, 9, L9, 'left'), fontWeight: 700 }
const NUMBER = cell(0, 2.4, 9, L9, 'right')
const DEBIT = { ...cell(0, 2.4, 10, L10, 'right'), whiteSpace: 'nowrap' as const }
const CREDIT = { ...cell(0, 2.7, 10, L10, 'right'), whiteSpace: 'nowrap' as const }
const bold = (s: CSSProperties): CSSProperties => ({ ...s, fontWeight: 700 })

const line = (size: number, lh: number, mt: number, extra?: CSSProperties): CSSProperties => ({ marginTop: u(mt), fontSize: u(size), lineHeight: u(lh), overflowWrap: 'anywhere', ...extra })

/** The top margin of every block of the letterhead, and of the "Page N" line after it, so each first baseline lands where the PDF has it. */
function headMargins(head: TallyHead): number[] {
  const stack: StackLine[] = head.blocks.map((b) => ({ size: b.size, lh: b.pitch, lines: b.lines.length, baseline: b.cap + CAP * b.size }))
  stack.push({ ...PAGE_LINE, baseline: head.pageCap + CAP * PAGE_LINE.size })
  return stackMargins(stack)
}

/**
 * The letterhead, line for line as the PDF breaks it (a name wraps at 500 pt to three lines, an address to fourteen): the lines are
 * set here, not left to the browser, so the screen counts the same lines the PDF does and the pages split in the same place.
 */
function Letterhead({ head, margins }: { head: TallyHead; margins: number[] }) {
  return (
    <header style={{ paddingLeft: u(TALLY.cx - TALLY.wrapW / 2), paddingRight: u(PAGE.w - TALLY.cx - TALLY.wrapW / 2), textAlign: 'center' }}>
      {head.blocks.map((b, i) => (
        <div
          key={i}
          style={line(b.size, b.pitch, margins[i], {
            fontWeight: b.bold ? 700 : 400,
            whiteSpace: 'pre',
            ...(b.underline ? { textDecoration: 'underline', textDecorationThickness: u(TALLY.ruleThin), textUnderlineOffset: u(2.9), textDecorationSkipInk: 'none' } : null),
          })}
        >
          {b.lines.map((l, j) => (
            <Fragment key={j}>
              {j > 0 && <br />}
              {l || '\u00a0'}
            </Fragment>
          ))}
        </div>
      ))}
    </header>
  )
}

const HEAD: CSSProperties = { borderTop: rule(TALLY.ruleThin), borderBottom: rule(TALLY.ruleThin), height: u(11.9) }

function Head() {
  return (
    <thead>
      <tr style={{ height: u(11.9) }}>
        <th scope="col" style={{ ...cell(0, 2.6, 10, L10, 'right'), ...HEAD }}>
          Date
        </th>
        <th scope="col" style={{ ...cell(0, 0, 10, L10, 'left'), ...HEAD }}>
          <span className="sr-only">To or By</span>
        </th>
        <th scope="col" style={{ ...bold(cell(7.6, 0, 10, L10, 'left')), ...HEAD }}>
          Particulars
        </th>
        <th scope="col" style={{ ...cell(1.0, 0, 10, L10, 'left'), ...HEAD }}>
          Vch Type
        </th>
        <th scope="col" style={{ ...cell(0, 2.4, 10, L10, 'right'), ...HEAD }}>
          Vch No.
        </th>
        <th scope="col" style={{ ...bold(cell(0, 2.4, 10, L10, 'right')), ...HEAD }}>
          Debit
        </th>
        <th scope="col" style={{ ...bold(cell(0, 2.7, 10, L10, 'right')), ...HEAD }}>
          Credit
        </th>
      </tr>
    </thead>
  )
}

/** A tally row is one line high, as in the PDF: a long bank name or voucher number gets smaller and then ends in "...", it never wraps. */
const ONE_LINE = { whiteSpace: 'nowrap', overflow: 'hidden' } as const
type Widths = { part: number; type: number; no: number }

function Entry({ e, widths }: { e: LedgerEntry; widths: Widths }) {
  const part = fitted(e.particulars, widths.part, true, 10, 8)
  const type = fitted(e.voucherType, widths.type, true, 9, 7)
  const no = fitted(e.voucherNo, widths.no, false, 9, 7)
  return (
    <tr style={{ height: u(TALLY.rowPitch) }}>
      <td style={DATE}>{e.showDate ? e.dateText : ''}</td>
      <td style={WORD}>{e.side === 'Dr' ? 'To' : 'By'}</td>
      <td style={{ ...PART, ...ONE_LINE, fontSize: u(part.size) }}>{part.text}</td>
      <td style={{ ...TYPE, ...ONE_LINE, fontSize: u(type.size) }}>{type.text}</td>
      <td style={{ ...NUMBER, ...ONE_LINE, fontSize: u(no.size) }}>{no.text}</td>
      <td style={DEBIT}>{e.debit?.text}</td>
      <td style={CREDIT}>{e.credit?.text}</td>
    </tr>
  )
}

const Gap = ({ h }: { h: number }) => (
  <tr aria-hidden style={{ height: u(h) }}>
    <td colSpan={7} style={{ padding: 0 }} />
  </tr>
)

function Opening({ sheet }: { sheet: LedgerSheet }) {
  const o = sheet.twoSided?.opening
  if (!o) return null
  return (
    <tr style={{ height: u(TALLY.openSlot) }}>
      <td style={DATE10}>{sheet.opening.dateText}</td>
      <td style={WORD}>{o.side === 'Dr' ? 'To' : 'By'}</td>
      <td style={bold(cell(13.1, 0, 10, L10, 'left'))}>Opening Balance</td>
      <td style={TYPE} />
      <td style={NUMBER} />
      <td style={bold({ ...DEBIT })}>{o.side === 'Dr' ? o.amount.text : ''}</td>
      <td style={bold({ ...CREDIT })}>{o.side === 'Cr' ? o.amount.text : ''}</td>
    </tr>
  )
}

function Closing({ sheet, afterEntries }: { sheet: LedgerSheet; afterEntries: boolean }) {
  const two = sheet.twoSided
  if (!two) return null
  const top = { borderTop: rule(TALLY.ruleThin) }
  // The rows of the block are a little shorter than a data row (11.26 against 11.53): the rules sit where the measured page has them.
  const short = { lineHeight: u(11.26) }
  const to = two.closingRow?.word === 'To'
  return (
    <>
      <Gap h={afterEntries ? 5.99 : 3.43} />
      {two.closingRow && (
        <>
          <tr style={{ height: u(11.26) }}>
            <td colSpan={5} />
            <td style={{ ...DEBIT, ...short, ...top }}>{two.debitTotal.text}</td>
            <td style={{ ...CREDIT, ...short, ...top }}>{two.creditTotal.text}</td>
          </tr>
          <tr style={{ height: u(11.26) }}>
            <td style={{ ...DATE, ...short }} />
            <td style={{ ...WORD, ...short }}>{two.closingRow.word}</td>
            <td style={{ ...bold(cell(25.3, 0, 10, L10, 'left')), ...short }}>Closing Balance</td>
            <td colSpan={2} />
            <td style={{ ...DEBIT, ...short }}>{to ? two.closingRow.amount.text : ''}</td>
            <td style={{ ...CREDIT, ...short }}>{to ? '' : two.closingRow.amount.text}</td>
          </tr>
        </>
      )}
      <tr style={{ height: u(11.375) }}>
        <td colSpan={5} />
        <td style={{ ...bold(DEBIT), ...top, borderBottom: rule(TALLY.ruleThick), paddingTop: u(0.2), lineHeight: u(11.17) }}>{two.grand.text}</td>
        <td style={{ ...bold(CREDIT), ...top, borderBottom: rule(TALLY.ruleThick), paddingTop: u(0.2), lineHeight: u(11.17) }}>{two.grand.text}</td>
      </tr>
    </>
  )
}

function Page({ sheet, cols, widths, rows, page, pages, head, margins }: { sheet: LedgerSheet; cols: number[]; widths: Widths; rows: LedgerEntry[]; page: number; pages: number; head: TallyHead; margins: number[] }) {
  const first = page === 1
  const last = page === pages
  const blank = sheet.empty
  const hasOpening = first && !blank && !!sheet.twoSided?.opening
  return (
    <section
      aria-label={`Page ${page} of ${pages}`}
      style={{ ...INK, containerType: 'inline-size', position: 'relative', width: '100%', aspectRatio: `${PAGE.w} / ${PAGE.h}`, display: 'flex', flexDirection: 'column', fontSize: u(10), boxShadow: '0 1px 2px rgba(0,0,0,.10), 0 8px 28px rgba(0,0,0,.16)' }}
    >
      <Letterhead head={head} margins={margins} />
      <div style={line(PAGE_LINE.size, PAGE_LINE.lh, margins[margins.length - 1], { textAlign: 'right', paddingLeft: u(TALLY.left), paddingRight: u(TALLY.right + 2.7) })}>Page {page}</div>
      <div style={{ paddingLeft: u(TALLY.left), paddingRight: u(TALLY.right), marginTop: u(TABLE_UP) }}>
        <table style={{ width: u(TALLY.tableWidth), tableLayout: 'fixed', borderCollapse: 'collapse', borderSpacing: 0 }}>
          <caption className="sr-only">
            {sheet.title} of {sheet.party.name}, {sheet.period.label}, page {page} of {pages}
          </caption>
          <colgroup>
            {cols.map((w, i) => (
              <col key={i} style={{ width: u(w) }} />
            ))}
          </colgroup>
          <Head />
          <tbody>
            <Gap h={5.89} />
            {hasOpening && <Opening sheet={sheet} />}
            {blank && (
              <tr style={{ height: u(TALLY.rowPitch) }}>
                <td colSpan={7} style={{ ...cell(TALLY.cols[0] + TALLY.cols[1] + 1.3, 0, 10, L10, 'left') }}>
                  No entries in this period
                </td>
              </tr>
            )}
            {rows.map((e) => (
              <Entry key={e.id} e={e} widths={widths} />
            ))}
            {last && !blank && <Closing sheet={sheet} afterEntries={rows.length > 0 || !hasOpening} />}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export function TallyPaper({ sheet }: { sheet: LedgerSheet }) {
  // The page plan comes from the letterhead's real height, like the PDF's: the first row of page 1 and of a later page.
  const plan = useMemo(() => {
    const first = tallyHead(sheet, true)
    const next = tallyHead(sheet, false)
    const opening = !sheet.empty && !!sheet.twoSided?.opening
    const counts = tallyPages(sheet.entries.length, first.rowTop + (opening ? TALLY.openSlot : 0), next.rowTop)
    return { first, next, firstMargins: headMargins(first), nextMargins: headMargins(next), counts }
  }, [sheet])
  const cols = tallyColumns(sheet)
  const widths = useMemo(() => tallyCellWidths(sheet), [sheet])
  const split = splitRows(sheet.entries, plan.counts)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {split.map((rows, i) => (
        <Page key={i} sheet={sheet} cols={cols} widths={widths} rows={rows} page={i + 1} pages={plan.counts.length} head={i === 0 ? plan.first : plan.next} margins={i === 0 ? plan.firstMargins : plan.nextMargins} />
      ))}
    </div>
  )
}
