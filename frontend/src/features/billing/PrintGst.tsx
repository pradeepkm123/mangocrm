import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { inrWords, priceSheetWords } from '@/lib/money'
import { cn } from '@/lib/utils'
import { money } from './kit'
import { billedAddress, companyPan, declarationOf, detailsGrid, num, oneLine, qtyText, slashDate, stateCode, taxByRate, taxSummary, termsOfDelivery } from './gst-print'
import type { BDoc, PrintData } from './types'

/**
 * The "GST format" print design in the browser; the server PDF (pdf-tax-invoice.js, pdf-gst.js) draws the same.
 * Invoices, delivery challans and credit notes print as a boxed tax invoice; quotations and proformas
 * as a price sheet. Boxes with nothing to show stay empty, as on paper.
 */
export type Org = { name: string; address?: string; state?: string; phone?: string; email?: string; gstin?: string; pan?: string }
type Props = { d: BDoc; p?: PrintData; org: Org }

export function PrintGst(props: Props) {
  return props.d.type === 'quotation' || props.d.type === 'proforma' ? <PriceSheet {...props} /> : <TaxInvoice {...props} />
}

/**
 * Soft edges at the sides the sheet can still be scrolled to: each one shows only while there is more that way (the "local" layers cover it at the end).
 */
const SCROLL_EDGES: CSSProperties = {
  background: [
    'linear-gradient(to right, #fff 30%, rgba(255,255,255,0)) 0 0 / 36px 100% no-repeat local',
    'linear-gradient(to left, #fff 30%, rgba(255,255,255,0)) 100% 0 / 36px 100% no-repeat local',
    'radial-gradient(farthest-side at 0 50%, rgba(0,0,0,.32), rgba(0,0,0,0)) 0 0 / 16px 100% no-repeat scroll',
    'radial-gradient(farthest-side at 100% 50%, rgba(0,0,0,.32), rgba(0,0,0,0)) 100% 0 / 16px 100% no-repeat scroll',
  ].join(', '),
}

/**
 * The sheet is a fixed layout (the paper): it is never squeezed below `min` px, and a narrower box scrolls sideways inside itself. The tax invoice
 * keeps its text at about 12 px down to 560 px (its body text is 9.9 pt on a 456.6 pt frame), so a tablet held upright still shows all of it;
 * the price sheet's text is smaller (7 pt on a 540 pt frame) and keeps 720 px.
 */
const Page = ({ children, min = 720 }: { children: ReactNode; min?: number }) => {
  const box = useRef<HTMLDivElement>(null)
  // Whether the sheet is wider than its box (a phone, a tablet held upright): then it says so, with a hint and soft edges.
  const [scrolls, setScrolls] = useState(false)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setScrolls(el.scrollWidth - el.clientWidth > 2)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => ro.disconnect()
  }, [])
  return (
    <article
      className="mx-auto max-w-4xl rounded-panel border border-line bg-white p-3 text-[11px] leading-snug text-black shadow-panel sm:p-6 print:max-w-none print:border-0 print:p-0 print:shadow-none"
      style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}
    >
      {scrolls && (
        <p className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-neutral-700 print:hidden">
          <ArrowLeftRight className="h-4 w-4 shrink-0" aria-hidden /> Scroll sideways to see the whole page. Print and PDF give the paper copy.
        </p>
      )}
      <div
        ref={box}
        className="overflow-x-auto rounded-sm outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)] print:overflow-visible print:bg-none!"
        style={scrolls ? SCROLL_EDGES : undefined}
        // A box that scrolls is a tab stop, so that the arrow keys can move it without a mouse.
        tabIndex={scrolls ? 0 : undefined}
        role={scrolls ? 'region' : undefined}
        aria-label={scrolls ? 'The document, scrolls sideways' : undefined}
      >
        <div className="min-w-(--sheet-min) print:min-w-0" style={{ '--sheet-min': `${min}px` } as CSSProperties}>
          {children}
        </div>
      </div>
    </article>
  )
}

type Party = BDoc['customerSnapshot'] & { shippingAddress?: string }

// ---------------------------------------------------------------------------------------------
// Tax invoice
// ---------------------------------------------------------------------------------------------
/*
 * The boxed tax invoice, drawn like the server PDF (pdf-tax-invoice.js): every size below is in points on the PDF's frame, 456.6 pt wide
 * (the measured sizes of the company's own sample invoice), and is turned into a share of the width the sheet really has (`cqw`, the
 * container round it), so the sheet has the proportions of the paper at every width. The browser shows one long sheet: the page
 * breaks, the repeated header and "continued ..." are the PDF's, which is what the Print button opens.
 */
const TW = 456.6
const tp = (pt: number) => `calc(100cqw * ${pt} / ${TW})`
const rule = (pt = 0.5) => `max(1px, ${tp(pt)}) solid #000`
/** The top of the capitals of a line of text lies this many em above the middle of its line box (Arial, Helvetica). */
const OFF = 0.3695
const capOff = (size: number, lh: number) => lh / 2 - OFF * size

const BOXPAD = 2.6 // between a rule and the text beside it
const GPAD = 3.3 // the same, in the boxes of the details grid
const RPAD = 1.8 // between a number and the rule on its right
const BODY = 9.9 // the body text
const SMALL = 9.07 // the HSN and rate columns
const LABEL = 9 // the labels of the boxes
const LH = 11.07 // between two lines of the items
const COLS = [2.93, 40.39, 10.21, 10.21, 10.21, 4.49, 6.66, 14.92] // the items table, in percent of the frame

/**
 * Whether `text` in regular body type is no wider than a box of the details grid (its text area is 107.3 pt wide). Sizes in points are the
 * same at every zoom, so it is measured at 9.9 px. The PDF leaves out the due date after the days of payment where it does not fit: so does this.
 */
let measurer: CanvasRenderingContext2D | null | undefined
const textWidth = (text: string, size: number, bold = false) => {
  if (measurer === undefined) measurer = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (!measurer) return 0
  measurer.font = `${bold ? '700 ' : ''}${size}px Arial, Helvetica, sans-serif`
  return measurer.measureText(text).width
}
const fitsBox = (text: string, widthPt = 107.3) => textWidth(text, BODY) <= widthPt
/** The largest size, at most `size`, at which `text` fits in `widthPt` (never below `min`), stepped by 0.2 as in the PDF (fitSize). */
const fitSize = (text: string, widthPt: number, size: number, bold = false, min = 6.5) => {
  let z = size
  while (z > min && textWidth(text, z, bold) > widthPt) z = Math.max(min, Math.round((z - 0.2) * 100) / 100)
  return z
}

/** The declaration and the remarks are printed in letters 20 % wider than their height asks for, as on the sample (and in the PDF, DECL_SCALE). */
const WIDE: CSSProperties = { width: `${100 / 1.2}%`, transform: 'scaleX(1.2)', transformOrigin: '0 0' }

type Ln = { k: string; size: number; lh: number; gap?: number; cn?: string; style?: CSSProperties; children: ReactNode }

/**
 * Lines of text placed by their capitals: the first line's capitals `top` points below the top of the block, each line `gap` points
 * below the one before (when it is not the natural distance of the two line boxes), and `bottom` points between the last line's
 * capitals and the bottom of the block. These are the distances the PDF uses. A block with a rule under it (`ruleBelow`, its weight in points)
 * is that much shorter inside: in the PDF a rule lies on the boundary and takes no room, a CSS border does.
 */
function Stack({ top, bottom, lines, style, className, ruleBelow }: { top: number; bottom: number; lines: Ln[]; style?: CSSProperties; className?: string; ruleBelow?: number }) {
  const first = lines[0]
  const last = lines[lines.length - 1]
  const padTop = top - capOff(first.size, first.lh)
  const padBottom = bottom - (last.lh - capOff(last.size, last.lh))
  return (
    <div className={className} style={{ display: 'flow-root', paddingTop: tp(Math.max(0, padTop)), paddingBottom: ruleBelow ? `max(0px, calc(${tp(Math.max(0, padBottom))} - max(1px, ${tp(ruleBelow)})))` : tp(Math.max(0, padBottom)), ...style }}>
      {lines.map((l, i) => {
        const prev = lines[i - 1]
        const natural = prev ? (prev.lh + l.lh) / 2 - OFF * (l.size - prev.size) : 0
        const mt = prev ? (l.gap ?? natural) - natural : Math.min(0, padTop)
        return (
          <p
            key={l.k}
            className={l.cn}
            style={{ marginTop: mt ? tp(mt) : undefined, marginBottom: i === lines.length - 1 && padBottom < 0 ? tp(padBottom) : undefined, fontSize: tp(l.size), lineHeight: tp(l.lh), ...l.style }}
          >
            {l.children}
          </p>
        )
      })}
    </div>
  )
}

/** A line of the items column or of a number cell: `size` text in a LH-high line box. */
const cellStyle = (size: number, first = true): CSSProperties => ({ fontSize: tp(size), lineHeight: tp(LH), paddingTop: first ? tp(8 - capOff(size, LH)) : 0 })

function TaxInvoice({ d, p, org }: Props) {
  const bos = d.taxMode === 'bos'
  const party = d.customerSnapshot as Party
  const t = d.totals
  const title =
    d.type === 'invoice' ? (bos ? 'Bill of Supply' : party.gstin ? 'Tax Invoice' : 'Invoice') : d.type === 'challan' ? 'Delivery Challan' : 'Credit Note'
  const charges = d.otherCharges?.amount ? d.otherCharges : null
  const bank = p && 'bank' in p ? p.bank : p?.banks?.[0]
  const showSeal = p?.showSeal ?? d.showSeal !== false
  const orgCode = stateCode(org.gstin, org.state)
  const pan = companyPan(org) // the PAN typed in Settings, else the one inside the GSTIN
  // The details grid: what was typed in "Dispatch and reference details", else what the document already knows (see gst-print.ts).
  const grid = detailsGrid(d)
  const delivery = termsOfDelivery(d)
  const extra: [string, number][] = [
    ...(charges ? [[charges.label || 'Other charges', charges.amount] as [string, number]] : []),
    ...(bos ? [] : d.interState ? [['IGST', t.igst] as [string, number]] : [['CGST', t.cgst] as [string, number], ['SGST', t.sgst] as [string, number]]),
    ...(d.extraDiscount ? [['Less : Discount', -d.extraDiscount] as [string, number]] : []),
    ...(t.roundOff ? [['Round Off', t.roundOff] as [string, number]] : []),
  ]
  const units = [...new Set(d.items.map((i) => i.unit || ''))]
  const qtySum = d.items.reduce((a, i) => a + (Number(i.qty) || 0), 0)
  const summary = bos ? [] : taxSummary(d)
  const totalTax = (t.cgst || 0) + (t.sgst || 0) + (t.igst || 0)
  const declaration = (d.terms || '').trim() || declarationOf(d.type)
  const bankRows =
    bank && (bank.accountNo || bank.bankName)
      ? (
          [
            ["A/c Holder's Name", bank.holder],
            ['Bank Name', bank.bankName],
            ['A/c No.', bank.accountNo],
            ['Branch & IFS Code', [bank.branch, bank.ifsc].filter(Boolean).join(' & ')],
          ] as [string, string | undefined][]
        ).filter(([, v]) => v)
      : []
  const lineList = (s?: string) =>
    String(s || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)

  // ----- the header: company, consignee and buyer on the left; the details grid on the right -----
  const companyLines: Ln[] = [
    { k: 'name', size: BODY, lh: 12.24, cn: 'font-bold', children: org.name },
    ...lineList(org.address).map((l, i) => ({ k: `a${i}`, size: BODY, lh: 10.36, children: l })),
    ...(org.gstin ? [{ k: 'gstin', size: BODY, lh: 10.36, children: `GSTIN/UIN: ${org.gstin}` }] : []),
    ...(org.state ? [{ k: 'state', size: BODY, lh: 10.36, children: `State Name :  ${org.state}${orgCode ? `, Code : ${orgCode}` : ''}` }] : []),
    ...(org.phone ? [{ k: 'phone', size: BODY, lh: 10.36, children: `Contact : ${org.phone}` }] : []),
    ...(org.email ? [{ k: 'email', size: BODY, lh: 10.36, children: `E-Mail : ${org.email}` }] : []),
  ]
  const partyLines = (heading: string, address?: string): Ln[] => {
    const rows: Ln[] = [
      { k: 'h', size: LABEL, lh: 11, children: heading },
      { k: 'n', size: BODY, lh: 11.03, gap: 12.7, cn: 'font-bold', children: party.name },
    ]
    const more = [
      ...(party.company && party.company !== party.name ? [party.company] : []),
      ...lineList(address),
      ...(party.phone ? [`mob-${party.phone}`] : []),
    ]
    more.forEach((l, i) => rows.push({ k: `l${i}`, size: BODY, lh: 11.03, gap: i === 0 ? 11.3 : undefined, children: l }))
    const kv = (k: string, label: string, v: string) =>
      rows.push({
        k,
        size: BODY,
        lh: 11.03,
        gap: rows.length === 2 ? 11.3 : undefined,
        cn: 'grid',
        style: { gridTemplateColumns: `${tp(76.3)} ${tp(7)} minmax(0, 1fr)` },
        children: (
          <>
            <span>{label}</span>
            <span>:</span>
            <span className="min-w-0 break-words">{v}</span>
          </>
        ),
      })
    if (party.gstin) kv('gstin', 'GSTIN/UIN', party.gstin)
    if (party.state) kv('state', 'State Name', `${party.state}${stateCode(party.gstin, party.state) ? `, Code : ${stateCode(party.gstin, party.state)}` : ''}`)
    return rows
  }

  return (
    <Page min={560}>
      <div className="mx-auto max-w-[760px] print:max-w-none" style={{ containerType: 'inline-size' }}>
        <h2 className="text-center font-bold" style={{ fontSize: tp(12.15), lineHeight: tp(14), margin: `${tp(6)} 0 ${tp(12.3)}`, position: 'relative', left: tp(-2.4) }}>
          {title}
        </h2>
        <div style={{ border: rule(), color: '#000', fontSize: tp(BODY), lineHeight: tp(LH) }}>
          <div style={{ display: 'grid', gridTemplateColumns: '230.7fr 225.9fr', borderBottom: rule(1.1) }}>
            <div style={{ minWidth: 0, borderRight: rule() }}>
              <div style={{ display: 'flex', borderBottom: rule(), paddingLeft: tp(BOXPAD) }}>
                {p?.logo && <img src={p.logo.url} alt="" style={{ flexShrink: 0, alignSelf: 'flex-start', marginTop: tp(3.5), marginRight: tp(5), maxWidth: tp(56), maxHeight: tp(46), objectFit: 'contain' }} />}
                <Stack top={4.25} bottom={11.08} ruleBelow={0.5} lines={companyLines} className="min-w-0 flex-1 break-words" style={{ paddingRight: tp(BOXPAD) }} />
              </div>
              {(
                [
                  ['Consignee (Ship to)', party.shippingAddress || billedAddress(party).join('\n'), 21.13, true],
                  ['Buyer (Bill to)', billedAddress(party).join('\n'), 22.13, false],
                ] as [string, string | undefined, number, boolean][]
              ).map(([heading, address, bottom, ruled]) => (
                <Stack key={heading} top={1.95} bottom={bottom} ruleBelow={ruled ? 0.5 : 1.1} lines={partyLines(heading, address)} className="break-words" style={{ paddingLeft: tp(BOXPAD), paddingRight: tp(BOXPAD), borderBottom: ruled ? rule() : undefined }} />
              ))}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              {grid.map((row, i) => (
                <div key={i} data-box-row className="grid" style={{ gridTemplateColumns: '112.6fr 113.3fr', minHeight: tp(24.56), borderBottom: rule() }}>
                  {row.map(({ label, value, note }, j) => (
                    <Stack
                      key={j}
                      top={2.3}
                      bottom={value ? 9 : 0}
                      className="min-w-0"
                      style={{ paddingLeft: tp(GPAD), paddingRight: tp(2), borderRight: j === 0 ? rule() : undefined }}
                      lines={[
                        { k: 'l', size: LABEL, lh: 10.5, children: label },
                        ...(value
                          ? [{ k: 'v', size: BODY, lh: LH, gap: 13.2, cn: cn('break-words', i === 0 && 'font-bold'), children: (<>{value}{note && fitsBox(`${value} ${note}`) && <span className="font-normal"> {note}</span>}</>) }]
                          : []),
                      ]}
                    />
                  ))}
                </div>
              ))}
              <div style={{ flex: 1, padding: `0 ${tp(BOXPAD)}`, minHeight: tp(20) }}>
                <Stack
                  top={3}
                  bottom={0}
                  lines={[
                    { k: 'l', size: LABEL, lh: 10.5, children: 'Terms of Delivery' },
                    ...(delivery ? [{ k: 'v', size: BODY, lh: LH, gap: 11.78, cn: 'whitespace-pre-line break-words', children: delivery }] : []),
                  ]}
                />
              </div>
            </div>
          </div>

          <table style={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: 0 }}>
            <colgroup>
              {COLS.map((w, i) => (
                <col key={i} style={{ width: `${w}%` }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {['Sl No.', 'Description of Goods', 'HSN/SAC', 'Quantity', 'Rate', 'per', 'Disc. %', 'Amount'].map((h, i) => (
                  <th
                    key={h}
                    scope="col"
                    className="align-top font-normal"
                    style={{ height: tp(22.8), borderBottom: rule(), borderLeft: i ? rule() : undefined, fontSize: tp(8.7), lineHeight: tp(10), textAlign: i ? 'center' : 'left', padding: i === 0 ? `${tp(2.2 - capOff(8.7, 10))} 0 0 ${tp(2.3)}` : i === 1 ? `${tp(2.2 - capOff(8.7, 10))} ${tp(5.6)} 0 0` : `${tp(2.2 - capOff(8.7, 10))} 0 0` }}
                  >
                    {i === 0 ? (
                      <>
                        Sl<span className="block" style={{ fontSize: tp(7.4), marginTop: tp(0.4) }}>No.</span>
                      </>
                    ) : (
                      h
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.items.map((it, n) => (
                <tr key={n}>
                  <td style={{ ...cellStyle(SMALL, n === 0), textAlign: 'right', paddingRight: tp(RPAD), verticalAlign: 'top' }}>{n + 1}</td>
                  <td style={{ borderLeft: rule(), verticalAlign: 'top', padding: `${tp(n === 0 ? 8 - capOff(BODY, LH) : 0)} ${tp(1)} 0 ${tp(2.1)}` }}>
                    <p className="break-words font-bold" style={{ lineHeight: tp(LH) }}>
                      {it.name}
                    </p>
                    {/* Serial numbers (one to a line), the warranty line ...: italic, indented under the name as on the printed invoice. */}
                    {it.description && (
                      <p className="whitespace-pre-line break-words italic" style={{ fontSize: tp(9), lineHeight: tp(LH), paddingLeft: tp(9.5), marginTop: tp(-OFF * 0.9) }}>
                        {it.description}
                      </p>
                    )}
                  </td>
                  <td style={{ ...cellStyle(SMALL, n === 0), borderLeft: rule(), verticalAlign: 'top', paddingLeft: tp(BOXPAD) }}>{it.hsn}</td>
                  <td className="font-bold" style={{ ...cellStyle(BODY, n === 0), borderLeft: rule(), verticalAlign: 'top', textAlign: 'right', paddingRight: tp(RPAD) }}>
                    {qtyText(it.qty)} {it.unit}
                  </td>
                  <td style={{ ...cellStyle(SMALL, n === 0), borderLeft: rule(), verticalAlign: 'top', textAlign: 'right', paddingRight: tp(RPAD) }}>{num(it.unitPrice)}</td>
                  <td style={{ ...cellStyle(9.7, n === 0), borderLeft: rule(), verticalAlign: 'top', paddingLeft: tp(BOXPAD) }}>{it.unit}</td>
                  <td style={{ ...cellStyle(SMALL, n === 0), borderLeft: rule(), verticalAlign: 'top', textAlign: 'right', paddingRight: tp(RPAD) }}>{it.discountPct ? `${it.discountPct} %` : ''}</td>
                  <td className="font-bold" style={{ ...cellStyle(BODY, n === 0), borderLeft: rule(), verticalAlign: 'top', textAlign: 'right', paddingRight: tp(RPAD) }}>
                    {num(it.taxable ?? it.total)}
                  </td>
                </tr>
              ))}
              {extra.map(([label, v], i) => (
                <tr key={label}>
                  <td />
                  <td className="font-bold italic" style={{ borderLeft: rule(), textAlign: 'right', paddingRight: tp(BOXPAD), paddingTop: i === 0 ? tp(LH) : 0, lineHeight: tp(LH) }}>
                    {label}
                  </td>
                  {[0, 1, 2, 3, 4].map((c) => (
                    <td key={c} style={{ borderLeft: rule() }} />
                  ))}
                  <td className="font-bold" style={{ borderLeft: rule(), textAlign: 'right', paddingRight: tp(RPAD), paddingTop: i === 0 ? tp(LH) : 0, lineHeight: tp(LH) }}>
                    {num(v)}
                  </td>
                </tr>
              ))}
              <tr aria-hidden>
                {COLS.map((_, i) => (
                  <td key={i} style={{ height: tp(22), borderLeft: i ? rule() : undefined }} />
                ))}
              </tr>
              <tr>
                {[
                  { k: 0, size: undefined as number | undefined, style: {} as CSSProperties, children: null as ReactNode },
                  { k: 1, style: { textAlign: 'right', paddingRight: tp(BOXPAD) } as CSSProperties, children: 'Total' },
                  { k: 2, style: {} as CSSProperties, children: null },
                  { k: 3, size: 9.6, style: { textAlign: 'right', paddingRight: tp(BOXPAD), fontSize: tp(9.6), fontWeight: 700 } as CSSProperties, children: units.length === 1 ? `${qtyText(qtySum)} ${units[0]}`.trim() : '' },
                  { k: 4, style: {} as CSSProperties, children: null },
                  { k: 5, style: {} as CSSProperties, children: null },
                  { k: 6, style: {} as CSSProperties, children: null },
                  {
                    k: 7,
                    size: 12,
                    style: { textAlign: 'right', paddingRight: tp(BOXPAD), fontSize: tp(12), fontWeight: 700, whiteSpace: 'nowrap' } as CSSProperties,
                    children: (
                      <>
                        <span aria-hidden style={{ marginRight: tp(3) }}>
                          ₹
                        </span>
                        {num(t.grandTotal)}
                      </>
                    ),
                  },
                ].map((c) => (
                  <td key={c.k} style={{ height: tp(14.6), lineHeight: tp(8), paddingTop: tp(10.6 - 4 - 0.3465 * (c.size ?? BODY)), borderTop: rule(), borderBottom: rule(), borderLeft: c.k ? rule() : undefined, verticalAlign: 'top', ...c.style }}>
                    {c.children}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>

          <div style={{ padding: `0 ${tp(BOXPAD)}` }}>
            <Stack
              top={2.9}
              bottom={11.99}
              ruleBelow={0.5}
              lines={[
                {
                  k: 'l',
                  size: 7.6,
                  lh: 9,
                  cn: 'flex justify-between',
                  children: (
                    <>
                      <span>Amount Chargeable (in words)</span>
                      <span className="italic">E. & O.E</span>
                    </>
                  ),
                },
                { k: 'w', size: BODY, lh: LH, gap: 11.7, cn: 'font-bold', children: inrWords(t.grandTotal) },
              ]}
            />
          </div>

          {summary.length > 0 && <HsnTable rows={summary} inter={d.interState} totalTax={totalTax} />}
          {!bos ? (
            <div className="grid items-baseline" style={{ gridTemplateColumns: `${tp(84)} ${tp(6)} minmax(0, 1fr)`, minHeight: tp(30.1), padding: `${tp(5.3)} ${tp(BOXPAD)} 0` }}>
              <span style={{ fontSize: tp(7.86), whiteSpace: 'nowrap' }}>Tax Amount (in words)</span>
              <span>:</span>
              <b className="min-w-0 break-words">{inrWords(totalTax)}</b>
            </div>
          ) : (
            <div style={{ height: tp(2) }} />
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '228.7fr 227.9fr' }}>
            <div style={{ minWidth: 0, padding: `0 ${tp(BOXPAD)}` }}>
              {pan && (
                <Stack
                  top={3.9}
                  bottom={p?.upi ? 10 : 5}
                  lines={[
                    {
                      k: 'pan',
                      size: 9.05,
                      lh: 10,
                      cn: 'grid',
                      style: { gridTemplateColumns: `${tp(104.3)} ${tp(6.4)} minmax(0, 1fr)` },
                      children: (
                        <>
                          <span>Company&apos;s PAN</span>
                          <span>:</span>
                          <b style={{ fontSize: tp(BODY) }}>{pan}</b>
                        </>
                      ),
                    },
                  ]}
                />
              )}
              {p?.upi && (
                <div className="flex items-center" style={{ gap: tp(6), minHeight: tp(66), paddingTop: pan ? 0 : tp(3.9) }}>
                  <img src={p.upi.qr} alt={`UPI QR code to pay ${money(p.upi.amount)}`} style={{ width: tp(62), height: tp(62) }} />
                  <div style={{ fontSize: tp(8.5), lineHeight: tp(11) }}>
                    <p className="font-bold">Scan to pay with UPI</p>
                    <p>{p.upiId}</p>
                    <p>{money(p.upi.amount)}</p>
                  </div>
                </div>
              )}
              {/* Remarks, then the declaration: small type in tight lines, as on the printed invoice. */}
              <Stack
                top={p?.upi ? 0 : pan ? 5 : 3.9}
                bottom={9.14}
                className="break-words"
                lines={[
                  ...(d.notes ? [{ k: 'note', size: 7.6, lh: 7.64, cn: 'whitespace-pre-line', style: WIDE, children: `Remarks: ${d.notes}` }] : []),
                  { k: 'head', size: 7.6, lh: 7, gap: d.notes ? 10.14 : undefined, cn: 'underline', children: 'Declaration' },
                  { k: 'decl', size: 7.6, lh: 7.64, gap: 7, cn: 'whitespace-pre-line', style: WIDE, children: declaration },
                ]}
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              {bankRows.length > 0 && (
                <Stack
                  top={3.9}
                  bottom={13.4}
                  style={{ paddingLeft: tp(BOXPAD), paddingRight: tp(BOXPAD) }}
                  lines={[
                    { k: 'h', size: LABEL, lh: 10.4, children: "Company's Bank Details" },
                    ...bankRows.map(([k, v], i) => ({
                      k: `b${i}`,
                      size: LABEL,
                      lh: 10.4,
                      gap: i === 0 ? 12 : undefined,
                      cn: 'grid',
                      style: { gridTemplateColumns: `${tp(78)} ${tp(6)} minmax(0, 1fr)` },
                      children: (
                        <>
                          <span>{k}</span>
                          <span>:</span>
                          <b className="min-w-0 break-words">{v}</b>
                        </>
                      ),
                    })),
                  ]}
                />
              )}
              <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', minHeight: tp(43), borderLeft: rule(), borderTop: rule(), padding: `0 ${tp(BOXPAD)}` }}>
                <p className="break-words text-right font-bold" style={{ fontSize: tp(8), lineHeight: tp(9.4), paddingTop: tp(3.6 - capOff(8, 9.4)) }}>
                  for {org.name}
                </p>
                {/* The seal at the left and the signature at the right, as in the PDF; a scan's white background does not hide what is under it. */}
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: tp(6), padding: `${tp(2)} ${tp(8)} ${tp(2)} ${tp(13.4)}` }}>
                  {showSeal && p?.seal ? <img src={p.seal.url} alt="Seal" className="mix-blend-multiply" style={{ width: tp(46), height: tp(46), objectFit: 'contain', objectPosition: 'left' }} /> : <span />}
                  {showSeal && p?.signature && (
                    <img src={p.signature.url} alt="Signature" className="mix-blend-multiply" style={{ width: tp(104), height: tp(40), objectFit: 'contain', objectPosition: 'right', marginLeft: 'auto' }} />
                  )}
                </div>
                <p className="text-right" style={{ fontSize: tp(8), lineHeight: tp(9.4), paddingBottom: tp(1.6) }}>
                  {p?.signName ? `${p.signName} · ` : ''}Authorised Signatory
                </p>
              </div>
            </div>
          </div>
        </div>
        {p?.jurisdiction && (
          <p className="text-center" style={{ fontSize: tp(8.35), lineHeight: tp(10), marginTop: tp(3.9 - capOff(8.35, 10)), position: 'relative', left: tp(-6) }}>
            SUBJECT TO {p.jurisdiction.toUpperCase()} JURISDICTION
          </p>
        )}
        <p
          className="text-center"
          style={{
            fontSize: tp(8.67),
            lineHeight: tp(10),
            marginTop: tp(p?.jurisdiction ? 16.4 - (10 - OFF * (8.67 - 8.35)) : 3.9 - capOff(8.67, 10)),
            position: 'relative',
            left: tp(-3.4),
          }}
        >
          This is a Computer Generated {d.type === 'invoice' ? 'Invoice' : 'Document'}
        </p>
      </div>
    </Page>
  )
}

/** A cell `h` points tall with a rule under it, its one line of capitals `cap` points below the top of the cell (the rule above it, `top`, included). */
const fitLine = (h: number, cap: number, size: number, top = 0): CSSProperties => {
  const lh = Math.max(4, 2 * (h - 0.7 - cap - OFF * size))
  return { height: tp(h), lineHeight: tp(lh), paddingTop: tp(Math.max(0, cap - top + OFF * size - lh / 2)) }
}

function HsnTable({ rows, inter, totalTax }: { rows: ReturnType<typeof taxSummary>; inter: boolean; totalTax: number }) {
  const frac = inter ? [58.9, 11.5, 6.7, 11.4, 11.4] : [40.9, 11.5, 6.7, 11.4, 6.7, 11.4, 11.4]
  const sums = rows.reduce((a, r) => ({ taxable: a.taxable + r.taxable, cgst: a.cgst + r.cgst, sgst: a.sgst + r.sgst, igst: a.igst + r.igst }), {
    taxable: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
  })
  const groups = inter ? ['IGST'] : ['CGST', 'SGST/UTGST']
  // a figure that does not fit its column is printed smaller, as in the PDF (never below 6.5 pt)
  const sizeIn = (col: number | undefined, text: string | undefined, bold: boolean) => (col === undefined || !text ? LABEL : fitSize(text, (frac[col] * TW) / 100 - 2 * BOXPAD, LABEL, bold))
  const body = (h: number, cap: number, first = false, align: 'left' | 'right' | 'center' = 'right', fit?: { col: number; text: string; bold?: boolean }): CSSProperties => ({
    ...fitLine(h, cap, sizeIn(fit?.col, fit?.text, !!fit?.bold)),
    fontSize: tp(sizeIn(fit?.col, fit?.text, !!fit?.bold)),
    borderLeft: first ? undefined : rule(),
    borderBottom: rule(),
    paddingLeft: tp(BOXPAD),
    paddingRight: tp(BOXPAD),
    textAlign: align,
    whiteSpace: 'nowrap',
  })
  // a heading that spans both heading rows: its text sits in a box of its own, so that two lines do not make the row taller
  const tall = (label: string, first = false) => (
    <th rowSpan={2} scope="col" style={{ height: tp(20.3), padding: 0, verticalAlign: 'top', fontWeight: 400, borderTop: rule(), borderBottom: rule(), borderLeft: first ? undefined : rule() }}>
      <div style={{ height: tp(8), overflow: 'visible', textAlign: 'center', whiteSpace: 'pre-line', lineHeight: tp(9.4), paddingTop: tp((label.includes('\n') ? 2.9 : 7.4) - 0.6 - (4.7 - OFF * LABEL)) }}>{label}</div>
    </th>
  )
  const sub = { fontWeight: 400, textAlign: 'center', borderLeft: rule(), borderBottom: rule(), ...fitLine(9.7, 2.0, LABEL) } as CSSProperties
  return (
    <table style={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: 0, fontSize: tp(LABEL) }}>
      <colgroup>
        {frac.map((w, i) => (
          <col key={i} style={{ width: `${w}%` }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {tall('HSN/SAC', true)}
          {tall('Taxable\nValue')}
          {groups.map((g) => (
            <th key={g} colSpan={2} scope="colgroup" style={{ fontWeight: 400, textAlign: 'center', borderTop: rule(), borderLeft: rule(), borderBottom: rule(), ...fitLine(10.6, 2.9, LABEL, 0.7) }}>
              {g}
            </th>
          ))}
          {tall('Total\nTax Amount')}
        </tr>
        <tr>
          {groups.map((g) => (
            <GroupHead key={g} style={sub} />
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td style={body(10.4, 2.6, true, 'left', { col: 0, text: String(r.hsn) })}>{r.hsn}</td>
            <td style={body(10.4, 2.6, false, 'right', { col: 1, text: num(r.taxable) })}>{num(r.taxable)}</td>
            {inter ? (
              <>
                <td style={body(10.4, 2.6, false, 'center')}>{r.rate}%</td>
                <td style={body(10.4, 2.6, false, 'right', { col: 3, text: num(r.igst) })}>{num(r.igst)}</td>
              </>
            ) : (
              <>
                <td style={body(10.4, 2.6, false, 'center')}>{r.rate / 2}%</td>
                <td style={body(10.4, 2.6, false, 'right', { col: 3, text: num(r.cgst) })}>{num(r.cgst)}</td>
                <td style={body(10.4, 2.6, false, 'center')}>{r.rate / 2}%</td>
                <td style={body(10.4, 2.6, false, 'right', { col: 5, text: num(r.sgst) })}>{num(r.sgst)}</td>
              </>
            )}
            <td style={body(10.4, 2.6, false, 'right', { col: frac.length - 1, text: num(r.cgst + r.sgst + r.igst) })}>{num(r.cgst + r.sgst + r.igst)}</td>
          </tr>
        ))}
        <tr className="font-bold">
          <td style={body(11, 2.9, true)}>Total</td>
          <td style={body(11, 2.9, false, 'right', { col: 1, text: num(sums.taxable), bold: true })}>{num(sums.taxable)}</td>
          {inter ? (
            <>
              <td style={body(11, 2.9)} />
              <td style={body(11, 2.9, false, 'right', { col: 3, text: num(sums.igst), bold: true })}>{num(sums.igst)}</td>
            </>
          ) : (
            <>
              <td style={body(11, 2.9)} />
              <td style={body(11, 2.9, false, 'right', { col: 3, text: num(sums.cgst), bold: true })}>{num(sums.cgst)}</td>
              <td style={body(11, 2.9)} />
              <td style={body(11, 2.9, false, 'right', { col: 5, text: num(sums.sgst), bold: true })}>{num(sums.sgst)}</td>
            </>
          )}
          <td style={body(11, 2.9, false, 'right', { col: frac.length - 1, text: num(totalTax), bold: true })}>{num(totalTax)}</td>
        </tr>
      </tbody>
    </table>
  )
}

const GroupHead = ({ style }: { style: CSSProperties }) => (
  <>
    <th scope="col" style={style}>
      Rate
    </th>
    <th scope="col" style={style}>
      Amount
    </th>
  </>
)

// ---------------------------------------------------------------------------------------------
// Price sheet (quotations, proforma invoices)
// ---------------------------------------------------------------------------------------------
/*
 * The company's own proforma on screen: the same sheet as the server PDF (pdf-gst.js priceSheet). One thick frame round everything,
 * rows of regular type with thin rules between them, tall item rows with centred text and the amounts on the right. Every size is in
 * points on a frame 540 pt wide, as in the PDF, and is turned into a share of the width the sheet really has (`cqw` units of the
 * container round it), so the sheet looks the same at every width, like a picture of the paper.
 */
const FRAME_PT = 540
const u = (pt: number) => `calc(100cqw * ${pt} / ${FRAME_PT})`
const RULES = {
  heavy: `max(1px, ${u(0.6)}) solid #000`,
  thin: `max(1px, ${u(0.45)}) solid #808080`,
  hair: `max(1px, ${u(0.4)}) solid #b4b4b4`,
}
type Rule = keyof typeof RULES
type Align = 'left' | 'center' | 'right'
const JUSTIFY = { left: 'flex-start', center: 'center', right: 'flex-end' } as const
const PAD = 1.3 // the room between a rule and the text beside it, in points
const LINE = 9 // the line height of the text, in points

/**
 * A row of the sheet: at least `h` points tall, its text centred up and down, a rule under it (none on the last row: the frame is there).
 * A row shorter than a line of text is as tall as it is on paper: its line is that tight.
 */
function Band({ h, rule, align = 'left', underline, pre, children, style }: { h: number; rule?: Rule; align?: Align; underline?: boolean; pre?: boolean; children: ReactNode; style?: CSSProperties }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: JUSTIFY[align], minHeight: u(h), padding: `0 ${u(PAD)}`, lineHeight: u(Math.min(LINE, h - 1)), borderBottom: rule ? RULES[rule] : undefined, textAlign: align, ...style }}>
      <div className={cn('min-w-0 break-words', underline && 'underline', pre && 'whitespace-pre-line')}>{children}</div>
    </div>
  )
}

type Col = { k: string; w: number; a?: 'right'; pr?: number }

function PriceSheet({ d, p, org }: Props) {
  const isPI = d.type === 'proforma'
  const short = isPI ? 'PI' : 'QUOTATION'
  const bos = d.taxMode === 'bos'
  const party = d.customerSnapshot as Party
  const t = d.totals
  const charges = d.otherCharges?.amount ? d.otherCharges : null
  const bank = p && 'bank' in p ? p.bank : p?.banks?.[0]
  const showSeal = p?.showSeal ?? d.showSeal !== false
  const pan = companyPan(org) // the PAN typed in Settings, else the one inside the GSTIN
  const logo = p?.logo?.url
  const meta: [string, string][] = [
    [`${short} NUMBER`, d.number],
    [`${short} DATE`, slashDate(d.date)],
    ...(d.validUntil ? [['VALID UNTIL', slashDate(d.validUntil)] as [string, string]] : []),
  ]
  const bankLines =
    bank && (bank.accountNo || bank.bankName)
      ? (
          [
            ['Beneficiary bank Account No', bank.accountNo],
            ['Beneficiary bank Name', bank.bankName],
            ['Beneficiary Name', bank.holder],
            ['Beneficiary Bank IFSC code', bank.ifsc],
            ['Beneficiary Branch', bank.branch],
          ] as [string, string | undefined][]
        )
          .filter(([, v]) => v)
          .map(([k, v]) => `${k} : ${v}`)
      : []
  // Bill to: one row to a line of the name and address, as on the company's own sheet; ship to: the name, then the address as a paragraph.
  const billTo = [
    party.name,
    party.company && party.company !== party.name ? party.company : '',
    ...billedAddress(party),
    party.phone ? `MOB : ${party.phone}` : '',
    party.gstin ? `GSTIN : ${party.gstin}` : '',
  ].filter(Boolean)
  const shipTo = [oneLine(party.shippingAddress || billedAddress(party).join('\n')), party.phone && `MOB : ${party.phone}`, party.gstin && `GSTIN : ${party.gstin}`].filter(Boolean).join('  ')
  const disc = d.items.some((i) => i.discountPct)
  const cols: Col[] = [
    { k: 'SNO', w: 7.46 },
    { k: 'DESCRIPTION OF GOODS', w: disc ? 30.88 : 37.88 },
    { k: 'HSN CODE\n/SAC CODE', w: 8.13 },
    { k: 'Quantity', w: 9.23 },
    { k: 'UQC', w: 7.5 },
    ...(disc ? [{ k: 'Disc %', w: 7 }] : []),
    { k: 'Unit price', w: 12.88, a: 'right', pr: 2.4 },
    { k: 'Total', w: 16.92, a: 'right', pr: 3 },
  ]
  const rows: [string, number][] = [
    [bos ? 'SUB TOTAL' : 'TAXABLE', t.taxable - (charges?.amount || 0)], // nothing is taxable on a bill of supply
    ...(charges ? [[(charges.label || 'Other charges').toUpperCase(), charges.amount] as [string, number]] : []),
    ...(bos ? [] : taxByRate(d).map((r) => [`TAX ${r.rate} %`, r.tax] as [string, number])),
    ...(d.extraDiscount ? [['DISCOUNT', -d.extraDiscount] as [string, number]] : []),
    ...(t.roundOff ? [['ROUND OFF', t.roundOff] as [string, number]] : []),
    ['Total Amount', t.grandTotal],
  ]
  const terms = String(d.terms || '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  const seal = showSeal ? p?.seal?.url : undefined
  const sign = showSeal ? p?.signature?.url : undefined
  const cell = (i: number): CSSProperties => ({
    borderLeft: i ? RULES.thin : undefined,
    padding: `${u(4)} ${u(cols[i].pr ?? PAD)} ${u(4)} ${u(PAD)}`,
    textAlign: cols[i].a || 'center',
    overflowWrap: 'anywhere',
  })
  const centred: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: `${u(3)} ${u(PAD)}`, minWidth: 0, overflowWrap: 'anywhere' }

  return (
    <Page>
      <div style={{ containerType: 'inline-size' }}>
        <div style={{ border: `max(2px, ${u(1.2)}) solid #000`, fontSize: u(7), lineHeight: u(LINE), color: '#000' }}>
          {/* The company: name (with the logo), registered office, GST number, and the title of the sheet. */}
          <div style={{ display: 'flex', alignItems: 'center', minHeight: u(logo ? 46 : 24.7), padding: `${u(2.4)} ${u(logo ? 6 : 8)}`, borderBottom: RULES.heavy }}>
            {logo ? <img src={logo} alt="" style={{ width: u(40), height: u(40), objectFit: 'contain', flexShrink: 0 }} /> : null}
            <h2 className="min-w-0 flex-1 break-words text-center font-normal uppercase" style={{ margin: logo ? `0 ${u(14)}` : 0, fontSize: u(13), lineHeight: u(15.6) }}>
              {org.name}
            </h2>
            {logo ? <span aria-hidden style={{ width: u(40), flexShrink: 0 }} /> : null}
          </div>
          {org.address && (
            <Band h={8.8} rule="hair" align="center">
              Reg Off: {oneLine(org.address)}
            </Band>
          )}
          {org.gstin && (
            <Band h={14.6} rule="heavy" align="center">
              GST NO- {org.gstin}
            </Band>
          )}
          <Band h={14.7} rule="heavy" align="center">
            {isPI ? 'PROFORMA INVOICE' : 'QUOTATION'}
          </Band>

          {/* Bill to and ship to on the left; the number, date and bank details on the right. */}
          <div style={{ display: 'grid', gridTemplateColumns: '45.34fr 54.66fr', borderBottom: RULES.heavy }}>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, borderRight: RULES.heavy }}>
              <Band h={8.7} rule="hair" underline>
                Bill To Address:
              </Band>
              {billTo.map((text, i) => (
                <Band key={i} h={12.7} rule={i === billTo.length - 1 ? 'thin' : 'hair'}>
                  {text}
                </Band>
              ))}
              <Band h={10.6} rule="hair" underline>
                Ship To Address/ Delivery Address:
              </Band>
              <Band h={9.4} rule="hair">
                {party.name}
              </Band>
              <div style={{ display: 'flex', flex: 1, alignItems: 'center', padding: `${u(3)} ${u(PAD)}`, minWidth: 0 }}>
                <p className="min-w-0 break-words">{shipTo}</p>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              {meta.map(([k, v]) => (
                <div key={k} style={{ display: 'grid', gridTemplateColumns: '17.36fr 37.3fr', minHeight: u(meta.length > 2 ? 28 : 36), borderBottom: RULES.thin }}>
                  <div style={{ ...centred, borderRight: RULES.heavy }}>{k}</div>
                  <div style={centred}>{v}</div>
                </div>
              ))}
              {bankLines.length > 0 && (
                <>
                  <Band h={12.5} rule="thin" align="center">
                    Bank Details
                  </Band>
                  <div style={{ display: 'flex', flex: 1, flexDirection: 'column', justifyContent: 'center', textAlign: 'center', padding: `${u(11.8)} ${u(PAD)}`, lineHeight: u(9.7) }}>
                    {bankLines.map((l) => (
                      <p key={l} className="break-words">
                        {l}
                      </p>
                    ))}
                  </div>
                </>
              )}
              {p?.upi && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: u(24), minHeight: u(58), borderTop: bankLines.length ? RULES.thin : undefined }}>
                  <img src={p.upi.qr} alt={`UPI QR code to pay ${money(p.upi.amount)}`} style={{ width: u(50), height: u(50) }} />
                  <div>
                    <p>Scan to pay with UPI</p>
                    <p>{p.upiId}</p>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* The items, and under them the taxable value, the tax and the total in the last two columns. */}
          <table style={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse' }}>
            <colgroup>
              {cols.map((c) => (
                <col key={c.k} style={{ width: `${c.w}%` }} />
              ))}
            </colgroup>
            <thead>
              <tr style={{ height: u(38), borderBottom: RULES.thin }}>
                {cols.map((c, i) => (
                  <th key={c.k} scope="col" className="whitespace-pre-line font-normal" style={{ ...cell(i), textAlign: 'center' }}>
                    {c.k}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.items.map((it, n) => (
                <tr key={n} style={{ height: u(28.3), borderBottom: RULES.thin }}>
                  <td style={cell(0)}>{n + 1}</td>
                  <td style={cell(1)}>
                    <p>{it.name}</p>
                    {it.description && (
                      <p className="whitespace-pre-line italic" style={{ fontSize: u(6.5), lineHeight: u(8) }}>
                        {it.description}
                      </p>
                    )}
                  </td>
                  <td style={cell(2)}>{it.hsn}</td>
                  <td style={cell(3)}>{qtyText(it.qty)}</td>
                  <td style={cell(4)}>{(it.unit || '').toUpperCase()}</td>
                  {disc && <td style={cell(5)}>{it.discountPct ? `${it.discountPct}%` : ''}</td>}
                  <td style={cell(cols.length - 2)}>{num(it.unitPrice)}</td>
                  <td style={cell(cols.length - 1)}>{num(it.taxable ?? it.total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              {rows.map(([k, v]) => (
                <tr key={k} style={{ height: u(8.6), lineHeight: u(8.6), borderBottom: RULES.thin }}>
                  <td colSpan={cols.length - 1} style={{ textAlign: 'right', padding: `0 ${u(PAD)}`, overflowWrap: 'anywhere' }}>
                    {k}
                  </td>
                  <td style={{ borderLeft: RULES.thin, textAlign: 'right', padding: `0 ${u(3)} 0 ${u(PAD)}` }}>{num(v)}</td>
                </tr>
              ))}
            </tfoot>
          </table>

          {/* The amount in words, terms, PAN and declaration, each in a row. */}
          <Band h={7.9} rule="thin">
            TOTAL : {priceSheetWords(t.grandTotal)} only
          </Band>
          {terms.map((x, i) => (
            <Band key={i} h={17.2} rule="heavy">
              {x}
            </Band>
          ))}
          {d.notes && (
            <Band h={17.2} rule="heavy" pre>
              Note : {d.notes}
            </Band>
          )}
          {pan && (
            <Band h={17.6} rule="heavy">
              Company&apos;s PAN No: {pan}
            </Band>
          )}
          <Band h={13.2} rule="thin" underline>
            Declaration
          </Band>
          <Band h={23.9} rule="heavy" pre>
            {(p?.declaration || '').trim() || declarationOf(d.type)}
          </Band>

          {/* The signatory: "for <company>", the seal and signature when there are some, "Authorised Signatory", the jurisdiction. */}
          <Band h={7.9} rule="hair" align="right">
            for {org.name}
          </Band>
          {(seal || sign) && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: u(26.7), height: u(42), padding: `0 ${u(PAD + 4)}`, borderBottom: RULES.hair }}>
              {seal && <img src={seal} alt="Seal" style={{ width: u(40), height: u(40), objectFit: 'contain' }} />}
              <div style={{ width: u(120), height: u(32) }}>{sign && <img src={sign} alt="Signature" style={{ width: '100%', height: '100%', objectFit: 'contain', objectPosition: 'right' }} />}</div>
            </div>
          )}
          <Band h={8.4} rule={p?.jurisdiction ? 'heavy' : undefined} align="right">
            {p?.signName ? `${p.signName} · ` : ''}Authorised Signatory
          </Band>
          {p?.jurisdiction && (
            <Band h={8.8} align="center">
              SUBJECT TO {p.jurisdiction.toUpperCase()} JURISDICTION
            </Band>
          )}
        </div>
      </div>
    </Page>
  )
}
