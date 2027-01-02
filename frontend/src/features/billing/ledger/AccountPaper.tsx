import { Fragment, useMemo, type CSSProperties } from 'react'
import { ACCOUNT, INK, MM, PAGE, accountColumns, accountPlan, fit, splitRows, stackMargins, u, type AccountBlock, type StackLine } from './paper'
import type { LedgerEntry, LedgerSheet } from './types'

/**
 * The boxed "Account Ledger" on paper (a vendor's account with the company; picture 90): the books' owner and its address centred on top,
 * the title, "Account : ...", the period, "Opening Balance : ...", then Date | Type | Vch/Bill No | Account | Debit | Credit | Balance in a
 * ruled table with a totals row, and "Closing Balance : ..." under it. Column widths are the server's (it widens the amount columns for
 * big amounts). Every page is an A4 sheet drawn at the PDF's measures; the letterhead and the text of every cell are broken into lines
 * the way the PDF breaks them (and set here line by line), so the screen and the PDF split the rows over the pages in the same places.
 */

/** The table's first rule is centred on `tableTop`; its box starts half the rule's width above it. */
const TABLE_EDGE = 0.265
const PAD_L = 3.1
const PAD_R = 3.6
const PAD_T = 3.4
const PAD_B = 1.1

/** The top margin of each block of the letterhead, and of the table after it, so each first baseline lands where the PDF has it. */
function headMargins(blocks: AccountBlock[], tableTop: number): number[] {
  const stack: StackLine[] = blocks.map((b) => ({ size: b.size, lh: b.pitch, lines: b.lines.length, baseline: b.baseline }))
  stack.push({ size: 0, lh: 0, baseline: tableTop - TABLE_EDGE })
  return stackMargins(stack)
}

const txt = (size: number, lh: number, mt: number, extra?: CSSProperties): CSSProperties => ({ marginTop: u(mt), fontSize: u(size), lineHeight: u(lh), overflowWrap: 'anywhere', ...extra })

const td = (align: 'left' | 'center' | 'right', extra?: CSSProperties): CSSProperties => ({
  border: 'var(--bw) solid #000',
  // The grid line is at least one device pixel (--bw); the padding under the text gives back what that costs over the measured 0.5 pt, so a row is 14.17 pt at every width.
  padding: `${u(PAD_T)} ${align === 'right' ? u(PAD_R) : align === 'left' ? u(PAD_L) : u(1)} calc(${u(PAD_B + ACCOUNT.ruleW)} - var(--bw)) ${align === 'left' ? u(PAD_L) : u(1)}`,
  textAlign: align,
  fontSize: u(8),
  lineHeight: u(ACCOUNT.lineH),
  verticalAlign: 'top',
  fontWeight: 400,
  overflowWrap: 'anywhere',
  ...extra,
})
const ALIGN = ['center', 'center', 'left', 'left', 'right', 'right', 'right'] as const
const HEADINGS = ['Date', 'Type', 'Vch/Bill No', 'Account', 'Debit(Rs.)', 'Credit(Rs.)', 'Balance(Rs.)']

/** Lines of a text, one under the other (they were broken before, so the browser must not break them again). */
function Lines({ lines }: { lines: string[] }) {
  return (
    <>
      {lines.map((l, j) => (
        <Fragment key={j}>
          {j > 0 && <br />}
          {l || '\u00a0'}
        </Fragment>
      ))}
    </>
  )
}

function Header({ head, margins }: { head: AccountBlock[]; margins: number[] }) {
  return (
    <header style={{ textAlign: 'center', paddingLeft: u(ACCOUNT.margin), paddingRight: u(ACCOUNT.margin) }}>
      {head.map((b, i) => (
        <div key={i} style={txt(b.size, b.pitch, margins[i], { fontWeight: b.bold ? 700 : 400, whiteSpace: 'pre', ...(b.right ? { textAlign: 'right', paddingRight: u(3.4) } : null) })}>
          <Lines lines={b.lines} />
        </div>
      ))}
    </header>
  )
}

function Row({ cells }: { cells: string[][] }) {
  return (
    <tr style={{ height: u(ACCOUNT.rowH) }}>
      {cells.map((lines, i) => (
        <td key={i} style={td(ALIGN[i], { whiteSpace: 'pre' })}>
          <Lines lines={lines} />
        </td>
      ))}
    </tr>
  )
}

interface PageProps {
  sheet: LedgerSheet
  rows: LedgerEntry[]
  cells: string[][][]
  head: AccountBlock[]
  margins: number[]
  page: number
  pages: number
}

function Page({ sheet, rows, cells, head, margins, page, pages }: PageProps) {
  const first = page === 1
  const last = page === pages
  const mm = accountColumns(sheet)
  const width = mm.reduce((a, b) => a + b, 0) * MM
  return (
    <section
      aria-label={`Page ${page} of ${pages}`}
      style={{ ...INK, containerType: 'inline-size', position: 'relative', width: '100%', aspectRatio: `${PAGE.w} / ${PAGE.h}`, display: 'flex', flexDirection: 'column', fontSize: u(10), boxShadow: '0 1px 2px rgba(0,0,0,.10), 0 8px 28px rgba(0,0,0,.16)' }}
    >
      {first && <Header head={head} margins={margins} />}
      {!first && (
        <div style={txt(8, ACCOUNT.captionH, ACCOUNT.margin, { fontWeight: 700, whiteSpace: 'pre', paddingLeft: u(ACCOUNT.margin), paddingRight: u(ACCOUNT.margin) })}>
          {fit(`${sheet.title} : ${sheet.party.name} (continued)`, PAGE.w - 2 * ACCOUNT.margin, true, 8)}
        </div>
      )}
      <div style={{ marginTop: first ? u(margins[margins.length - 1]) : 0, paddingLeft: u(ACCOUNT.margin), paddingRight: u(ACCOUNT.margin) }}>
        <table style={{ width: u(width), tableLayout: 'fixed', borderCollapse: 'collapse', borderSpacing: 0, margin: '0 auto', '--bw': `max(1px, ${u(ACCOUNT.ruleW)})` } as CSSProperties}>
          <caption className="sr-only">
            {sheet.title} of {sheet.party.name}, {sheet.period.label}, page {page} of {pages}
          </caption>
          <colgroup>
            {mm.map((w, i) => (
              <col key={i} style={{ width: u(w * MM) }} />
            ))}
          </colgroup>
          <thead>
            <tr style={{ height: u(ACCOUNT.rowH) }}>
              {HEADINGS.map((h) => (
                <th key={h} scope="col" style={td('center', { fontWeight: 700 })}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.empty ? (
              <tr style={{ height: u(ACCOUNT.rowH) }}>
                <td colSpan={7} style={td('left')}>
                  No entries in this period
                </td>
              </tr>
            ) : (
              rows.map((e, i) => <Row key={e.id} cells={cells[i]} />)
            )}
            {last && !sheet.empty && (
              <tr style={{ height: u(ACCOUNT.rowH) }}>
                {[0, 1, 2, 3].map((c) => (
                  <td key={c} style={td('left')} />
                ))}
                <td style={td('right', { fontWeight: 700, whiteSpace: 'nowrap' })}>{sheet.totals.debit.text}</td>
                <td style={td('right', { fontWeight: 700, whiteSpace: 'nowrap' })}>{sheet.totals.credit.text}</td>
                <td style={td('right')} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {last && (
        <div style={txt(10, 12, ACCOUNT.closingGap - 9.465 - 0.25, { fontWeight: 700, textAlign: 'right', paddingRight: u(ACCOUNT.margin + 3.4), whiteSpace: 'pre' })}>{sheet.closing.text}</div>
      )}
      {pages > 1 && (
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: u(16), textAlign: 'center', fontSize: u(7), lineHeight: u(8) }}>
          Page {page} of {pages}
        </div>
      )}
    </section>
  )
}

export function AccountPaper({ sheet }: { sheet: LedgerSheet }) {
  // The pages are planned like the PDF plans them: from the letterhead's lines and from the height of every row.
  const plan = useMemo(() => {
    const p = accountPlan(sheet)
    return { ...p, margins: headMargins(p.head.blocks, p.head.tableTop) }
  }, [sheet])
  const rows = splitRows(sheet.empty ? [] : sheet.entries, plan.counts)
  const cells = splitRows(plan.cells, plan.counts)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {rows.map((r, i) => (
        <Page key={i} sheet={sheet} rows={r} cells={cells[i]} head={plan.head.blocks} margins={plan.margins} page={i + 1} pages={plan.counts.length} />
      ))}
    </div>
  )
}
