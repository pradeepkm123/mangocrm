import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { cn, fmtDate, inrShort } from '@/lib/utils'
import { TrendLines } from '@/components/charts'
import { Badge, Panel } from '@/components/ui/misc'
import { money } from './ui'
import { AnswerBadge, BillBadge, OrderBadge } from './pages'
import { LevelBadge, levelText } from './stock-bits'
import type { AgeKey, ClaimsBlock, MoneyBlock, OrdersBlock, SalesBlock, StageKey, StockBlock } from './dashboard-types'

/**
 * The cards of a vendor's overview (dashboard.tsx). Each is one block of GET /portal/vendor/dashboard and ends in a link to its full page.
 * Said to the vendor: "you" is the vendor, "we" the company. A list that can be long scrolls inside its card (a keyboard reaches it),
 * so no card makes its row taller than the others.
 */

const n = (x: number) => x.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const plural = (c: number, one: string, many = `${one}s`) => `${n(c)} ${c === 1 ? one : many}`

/** A day of India time as YYYY-MM-DD; whole days from one such day to another. */
const istDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const dayGap = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5)
const dayText = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' })
const inDays = (d: number) => (d === 0 ? 'today' : d === 1 ? 'tomorrow' : d > 0 ? `in ${d} days` : `${-d} day${d === -1 ? '' : 's'} ago`)
const monthText = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'short', year: 'numeric' })
const monthLong = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' })

// ---------------------------------------------------------------------------------------------------- pieces

const more = '-my-3.5 inline-flex min-h-11 items-center gap-0.5 text-xs font-bold text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'

export function Card({ title, to, link, extra, className, children }: { title: string; to?: string; link?: string; extra?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <Panel
      title={title}
      className={cn('flex min-w-0 flex-col', className)}
      actions={(extra || to) && (
        <span className="flex items-center gap-3">
          {extra}
          {to && <Link to={to} className={more}>{link} <ChevronRight className="h-3.5 w-3.5" aria-hidden /></Link>}
        </span>
      )}
    >
      {children}
    </Panel>
  )
}

/** A long list scrolls in here: the card keeps its height and the keyboard can scroll it. */
function Scroll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="max-h-72 min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
      {children}
    </div>
  )
}

/** The last row's cards: side by side when there are two, and one alone takes the row, its parts set in two columns. */
const lastRow = (alone: boolean) => (alone ? '@min-[980px]:col-span-6' : '@min-[980px]:col-span-3')
const twoUp = '@min-[980px]:grid @min-[980px]:grid-cols-2 @min-[980px]:items-start @min-[980px]:gap-8'

const Quiet =({ children }: { children: ReactNode }) => <p className="py-6 text-center text-[13px] text-dim">{children}</p>
const Lead = ({ children }: { children: ReactNode }) => <p className="mb-2 text-[13px] text-dim">{children}</p>
const list = 'divide-y divide-line'
const rowCls = 'relative flex items-start justify-between gap-3 py-2.5 first:pt-1'
// A record's number opens it from anywhere in its row (`after:` covers the row, which is `relative`): more than 44 px to press.
// A long number with no place to break wraps, so it runs into no amount.
const numCls = 'min-w-0 font-bold [overflow-wrap:anywhere] after:absolute after:inset-0 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded'

/** The one line under a list that holds only the first rows of what its heading counts: how many it shows, and where the rest are. */
function CapNote({ shown, total, page }: { shown: number; total: number; page: string }) {
  return total > shown ? <p className="mt-2 text-xs text-dim">The first {n(shown)} of {n(total)}; the rest are on the {page} page.</p> : null
}

/** A thin bar: how much of the widest row this row is. */
function Bar({ value, max, className }: { value: number; max: number; className?: string }) {
  return (
    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-s2" aria-hidden>
      <div className={cn('h-full rounded-full', className || 'bg-accent')} style={{ width: `${value > 0 && max > 0 ? Math.max(3, (value / max) * 100) : 0}%` }} />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------- money

/** Billed and paid in each of the last six months, one axis, with the same figures as a table on request. */
export function BilledPaid({ m, today }: { m: MoneyBlock; today: string }) {
  const [table, setTable] = useState(false)
  const rows = m.months.map((r) => ({ month: r.month, billed: r.billed, paid: r.paid }))
  // The month still going on is counted up to today: it is said so wherever a month is named in full.
  const now = today.slice(0, 7)
  const monthFull = (ym: string) => `${monthLong(ym)}${ym === now ? ' (so far)' : ''}`
  const any = rows.some((r) => r.billed || r.paid)
  const total = (k: 'billed' | 'paid') => rows.reduce((a, r) => a + r[k], 0)
  return (
    <Card
      title="Billed and paid, last 6 months"
      to="/portal/bills"
      link="All bills"
      extra={any ? <button type="button" onClick={() => setTable((t) => !t)} className={more}>{table ? 'Show chart' : 'Show as table'}</button> : undefined}
      className="@min-[620px]:col-span-2 @min-[980px]:col-span-4"
    >
      {!any ? (
        <Quiet>Nothing billed or paid in the last 6 months yet.</Quiet>
      ) : table ? (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <caption className="sr-only">Billed and paid in each of the last six months</caption>
            <thead>
              <tr className="text-left text-xs text-faint">
                <th scope="col" className="py-1.5 pr-3 font-bold">Month</th>
                <th scope="col" className="py-1.5 pr-3 text-right font-bold">Billed by you</th>
                <th scope="col" className="py-1.5 text-right font-bold">Paid to you</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.month} className="border-t border-line">
                  <th scope="row" className="py-1.5 pr-3 text-left font-semibold">{monthFull(r.month)}</th>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{money(r.billed)}</td>
                  <td className="py-1.5 text-right tabular-nums">{money(r.paid)}</td>
                </tr>
              ))}
              <tr className="border-t border-line font-bold">
                <th scope="row" className="py-1.5 pr-3 text-left">All six months (the last one so far)</th>
                <td className="py-1.5 pr-3 text-right tabular-nums">{money(total('billed'))}</td>
                <td className="py-1.5 text-right tabular-nums">{money(total('paid'))}</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <TrendLines
          data={rows}
          x="month"
          xLabel={monthText}
          // A month and its year on two lines: six "Sept 2026"s side by side touch each other on a phone.
          xStack
          xTip={monthFull}
          series={[{ key: 'billed', label: 'Billed by you', color: 'var(--series-1)' }, { key: 'paid', label: 'Paid to you', color: 'var(--series-2)' }]}
          format={money}
          axisFormat={inrShort}
          height={230}
          ariaLabel="Line chart: the money you billed and the money we paid you in each of the last six months"
          caption="Billed and paid in each of the last six months"
          // The figures are a table one button away: no keyboard stop inside the picture.
          keyboard={false}
        />
      )}
      {any && <p className="mt-2 text-xs text-faint">Billed is the bills we recorded on the bill’s date, with GST; paid is the money we paid you on the day of the payment. Months are India time, and {monthLong(now)} is not over: it counts up to today.</p>}
      {m.ahead.bills.count > 0 && (
        <p className="mt-1 text-xs text-faint">
          {plural(m.ahead.bills.count, 'bill')} worth {money(m.ahead.bills.amount)} dated {fmtDate(m.ahead.bills.from)} or later {m.ahead.bills.count === 1 ? 'is' : 'are'} not in these months yet; {m.ahead.bills.count === 1 ? 'it is' : 'they are'} already in what we owe you.
        </p>
      )}
    </Card>
  )
}

const AGE: Record<AgeKey, [string, string]> = {
  not_due: ['Not due yet', 'bg-accent'],
  late_1_30: ['1–30 days late', 'bg-warn'],
  late_31_60: ['31–60 days late', 'bg-bad/70'],
  late_over_60: ['Over 60 days late', 'bg-bad'],
}

const sumRow = 'flex items-baseline justify-between gap-3'

/** What is due to you, added up from the bills above: what it brought forward, and the money paid before a bill, taken off. */
function DueToYou({ m, open }: { m: MoneyBlock; open: number }) {
  const r = m.reconcile
  const bills = m.age.reduce((a, x) => a + x.amount, 0)
  return (
    <dl className="mt-3 space-y-1 border-t border-line pt-2 text-[13px]" aria-label="What is due to you, added up">
      {open > 0 && <div className={sumRow}><dt className="text-dim">The unpaid bills above</dt><dd className="tabular-nums">{money(bills)}</dd></div>}
      {r.opening !== 0 && <div className={sumRow}><dt className="text-dim">Brought forward</dt><dd className="tabular-nums">{r.opening > 0 ? money(r.opening) : `− ${money(-r.opening)}`}</dd></div>}
      {r.paidBefore !== 0 && (
        <div className={sumRow}>
          <dt className="min-w-0 text-dim">Paid or credited before a bill<span className="block text-xs text-faint">already taken off what we owe you</span></dt>
          <dd className="shrink-0 tabular-nums">{r.paidBefore > 0 ? `− ${money(r.paidBefore)}` : money(-r.paidBefore)}</dd>
        </div>
      )}
      {r.other !== 0 && <div className={sumRow}><dt className="text-dim">Other</dt><dd className="tabular-nums">{r.other > 0 ? money(r.other) : `− ${money(-r.other)}`}</dd></div>}
      <div className={cn(sumRow, 'border-t border-line pt-1 font-bold')}>
        <dt>Due to you</dt>
        <dd className="tabular-nums">{m.outstanding >= 0 ? money(m.outstanding) : `${money(-m.outstanding)} paid ahead`}</dd>
      </div>
    </dl>
  )
}

/** What we still owe, by how late each bill is. The words and figures say it all: the colour only adds to them. */
export function BillsByAge({ m }: { m: MoneyBlock }) {
  const open = m.age.reduce((a, r) => a + r.count, 0)
  const max = Math.max(0, ...m.age.map((r) => r.amount))
  // Due to you is the bills still open, plus what was brought forward, less what was paid before a bill: added up under them when it is more than the bills.
  const adds = m.reconcile.opening !== 0 || m.reconcile.paidBefore !== 0 || m.reconcile.other !== 0
  return (
    <Card title="Bills by age" to="/portal/bills" link="All bills" className="@min-[980px]:col-span-2">
      {!open && !adds ? (
        <Quiet>No unpaid bills.</Quiet>
      ) : (
        <>
          <Lead>{open ? <>{plural(open, 'unpaid bill')}, counted from each bill’s pay-by date (from the bill’s own date when it has none).</> : 'No unpaid bill.'}</Lead>
          {open > 0 && (
            <ul className="space-y-3">
              {m.age.map((r) => (
                <li key={r.key}>
                  <div className="flex items-baseline justify-between gap-3 text-[13px]">
                    <span className={cn('font-semibold', r.key !== 'not_due' && r.count > 0 && 'text-fg')}>{AGE[r.key][0]}</span>
                    <span className="tabular-nums"><b>{money(r.amount)}</b> <span className="text-dim">· {plural(r.count, 'bill')}</span></span>
                  </div>
                  <Bar value={r.amount} max={max} className={AGE[r.key][1]} />
                </li>
              ))}
            </ul>
          )}
          {adds && <DueToYou m={m} open={open} />}
        </>
      )}
    </Card>
  )
}

/** The bills that fall due in the next 14 days, soonest first. */
export function DueSoon({ m, today }: { m: MoneyBlock; today: string }) {
  const d = m.dueSoon
  return (
    <Card title="Next payments due" to="/portal/bills" link="All bills" className="@min-[980px]:col-span-2">
      {!d.count ? (
        <Quiet>No bill falls due in the next {d.days} days.</Quiet>
      ) : (
        <>
          <Lead><b className="text-fg">{money(d.amount)}</b> on {plural(d.count, 'bill')} in the next {d.days} days.</Lead>
          <Scroll label="Bills falling due in the next 14 days, soonest first">
            <ul className={list}>
              {d.items.map((b) => {
                const day = istDay(b.dueDate)
                return (
                  <li key={b.id} className={rowCls}>
                    <div className="min-w-0">
                      <Link to={`/portal/bills/${b.id}`} className={numCls}>{b.billNo || b.number}</Link>
                      <span className="block text-xs text-dim">Due {dayText(day)}{b.noDueDate ? ' (the bill’s date)' : ''} · {inDays(dayGap(today, day))}</span>
                    </div>
                    <b className="shrink-0 text-[13.5px] tabular-nums">{money(b.balance)}</b>
                  </li>
                )
              })}
            </ul>
          </Scroll>
          <CapNote shown={d.items.length} total={d.count} page="Bills" />
        </>
      )}
      {m.overdue.count > 0 && (
        <p className="mt-2 text-xs text-dim">
          Plus <Link to="/portal/bills?overdue=1" className="font-bold text-bad hover:underline">{plural(m.overdue.count, 'overdue bill')} worth {money(m.overdue.amount)}</Link>, already past the pay-by date.
        </p>
      )}
    </Card>
  )
}

/** The latest money we paid you. */
export function PaymentsReceived({ m }: { m: MoneyBlock }) {
  return (
    <Card title="Payments received" to="/portal/payments" link="All payments" className="@min-[980px]:col-span-2">
      {!m.payments.length ? (
        <Quiet>{m.ahead.payments.count ? 'No payment dated up to today yet.' : 'No payment recorded yet.'}</Quiet>
      ) : (
        <Scroll label="The latest payments we made to you, newest first">
          <ul className={list}>
            {m.payments.map((p) => (
              <li key={p.id} className={rowCls}>
                <div className="min-w-0">
                  <b className="block text-[13.5px]">{fmtDate(p.paidAt)}</b>
                  {/* Nothing here is cut off: the reference wraps, and the bill has a line of its own. */}
                  <span className="block text-xs text-dim">{p.mode}{p.reference ? <> · <span className="break-all">{p.reference}</span></> : ''}</span>
                  <span className="block text-xs text-dim [overflow-wrap:anywhere]">
                    {p.bills > 1 || (p.bills === 1 && !p.bill) ? plural(p.bills, 'bill') : p.bill ? <>Bill <Link to={`/portal/bills/${p.bill.id}`} className={cn(numCls, 'font-semibold')}>{p.bill.billNo || p.bill.number}</Link></> : 'On account'}
                    {p.onAccount && p.bills > 0 ? ' · part on account' : ''}
                  </span>
                </div>
                <b className="shrink-0 text-[13.5px] tabular-nums text-ok">{money(p.amount)}</b>
              </li>
            ))}
          </ul>
        </Scroll>
      )}
      {m.paymentsMore && <p className="mt-2 text-xs text-dim">The latest {n(m.payments.length)}; older ones are on the Payments page.</p>}
      {m.ahead.payments.count > 0 && (
        <p className="mt-2 text-xs text-dim">
          {plural(m.ahead.payments.count, 'payment')} of {money(m.ahead.payments.amount)} dated {fmtDate(m.ahead.payments.from)} or later {m.ahead.payments.count === 1 ? 'is' : 'are'} not listed yet, but {m.ahead.payments.count === 1 ? 'is' : 'are'} already taken off what we owe you.
        </p>
      )}
    </Card>
  )
}

/** Your latest bills: the bill, its dates, where it stands and what is left on it. */
export function LatestBills({ m }: { m: MoneyBlock }) {
  return (
    <Card title="Latest bills" to="/portal/bills" link="All bills" className="@min-[980px]:col-span-2">
      {!m.recentBills.length ? (
        <Quiet>No bills yet. Your bills show here once we record them.</Quiet>
      ) : (
        <Scroll label="Your latest bills, newest first">
          <ul className={list}>
            {m.recentBills.map((b) => (
              <li key={b.id} className={rowCls}>
                <div className="min-w-0">
                  <Link to={`/portal/bills/${b.id}`} className={numCls}>{b.billNo || b.number}</Link>
                  {/* A date is never cut across two lines: when the row is narrow, the line breaks after the dot. */}
                  <span className="block text-xs text-dim"><span className="whitespace-nowrap">{fmtDate(b.date)}</span>{b.dueDate ? <> · <span className="whitespace-nowrap">pay by {fmtDate(b.dueDate)}</span></> : ''}</span>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  {b.status === 'Cancelled' ? (
                    <span className="text-[13.5px] tabular-nums text-faint line-through">{money(b.total)}</span>
                  ) : b.status === 'Partially Paid' ? (
                    // What is left is on its own line, so the dates beside it are not squeezed into a broken line.
                    <span className="text-right tabular-nums"><b className="block text-[13.5px]">{money(b.balance)}</b> <span className="block text-xs text-dim">left of {money(b.total)}</span></span>
                  ) : (
                    <b className="text-[13.5px] tabular-nums">{money(b.total)}</b>
                  )}
                  <span className="flex flex-wrap justify-end gap-1">
                    {b.overdue && <Badge tone="bad">Overdue</Badge>}
                    <BillBadge b={{ status: b.status, overdue: false }} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Scroll>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------------------------------------------- orders

const STAGE: Record<StageKey, [string, string]> = {
  waiting: ['Waiting for your answer', 'bg-warn'],
  approved: ['You approved, not dispatched', 'bg-accent'],
  part_dispatched: ['Part dispatched', 'bg-accent'],
  on_the_way: ['On the way', 'bg-accent'],
  part_received: ['Part received', 'bg-accent'],
  received: ['All received or closed short', 'bg-ok'],
  billed: ['Billed', 'bg-ok'],
  closed: ['Declined or cancelled', 'bg-faint'],
}

/** Every purchase order we sent you is in one of these places. */
export function Pipeline({ o }: { o: OrdersBlock }) {
  const all = o.pipeline.reduce((a, r) => a + r.count, 0)
  const max = Math.max(0, ...o.pipeline.map((r) => r.count))
  return (
    <Card title="Orders by stage" to="/portal/orders" link="All orders" className="@min-[980px]:col-span-2">
      {!all ? (
        <Quiet>No orders yet. Purchase orders we send you show here.</Quiet>
      ) : (
        <>
          <Lead>{plural(all, 'order')} in all, each in one stage; {o.open} still open. Each is shown at its whole total, with GST.</Lead>
          <ul className="space-y-2.5">
            {o.pipeline.map((r) => (
              <li key={r.key}>
                <div className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className={cn('min-w-0', r.count ? 'font-semibold' : 'text-dim')}>{STAGE[r.key][0]}</span>
                  <span className="shrink-0 tabular-nums"><b>{r.count}</b>{r.count > 0 && <span className="text-dim"> · {money(r.value)}</span>}</span>
                </div>
                <Bar value={r.count} max={max} className={STAGE[r.key][1]} />
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  )
}

/** Dispatches that have not reached us yet, the soonest expected first. */
export function OnTheWay({ o, today }: { o: OrdersBlock; today: string }) {
  const t = o.transit
  return (
    <Card title="On the way to us" to="/portal/orders" link="All orders" className="@min-[980px]:col-span-2">
      {!t.total ? (
        <Quiet>Nothing is on the way: no dispatch of yours is waiting to arrive.</Quiet>
      ) : (
        <>
          <Lead>{plural(t.total, 'dispatch', 'dispatches')} not delivered yet{t.late ? <>, <b className="text-bad">{t.late} late</b></> : ''}.</Lead>
          <Scroll label="Your dispatches that have not arrived, soonest expected first">
            <ul className={list}>
              {t.items.map((x) => (
                <li key={x.shipmentId} className="relative py-2.5 first:pt-1">
                  <div className="flex items-center justify-between gap-3">
                    <Link to={`/portal/orders/${x.orderId}`} className={numCls}>{x.orderNumber}</Link>
                    <Badge tone="info">{x.statusLabel}</Badge>
                  </div>
                  <p className="mt-0.5 break-words text-xs text-dim">{x.carrier}{x.trackingNo ? ` · ${x.trackingNo}` : ''}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-dim">
                    {x.expectedOn ? <>Expected {dayText(x.expectedOn)}</> : 'No expected date'}
                    {x.late && x.expectedOn && <Badge tone="bad">Late by {plural(dayGap(x.expectedOn, today), 'day')}</Badge>}
                    {x.needsInvoice && <Badge tone="warn">No invoice recorded</Badge>}
                  </p>
                </li>
              ))}
            </ul>
          </Scroll>
          <CapNote shown={t.items.length} total={t.total} page="Orders" />
        </>
      )}
    </Card>
  )
}

/** The latest purchase orders. */
export function LatestOrders({ o }: { o: OrdersBlock }) {
  return (
    <Card title="Latest orders" to="/portal/orders" link="All orders" className="@min-[620px]:col-span-2 @min-[980px]:col-span-4">
      {!o.recent.length ? (
        <Quiet>No orders yet. Purchase orders we send you show here.</Quiet>
      ) : (
        <>
          <Lead>Each order at its total, with GST.</Lead>
          <Scroll label="Your latest purchase orders, newest first">
            <ul className={list}>
              {o.recent.map((r) => (
                <li key={r.id} className={rowCls}>
                  <div className="min-w-0">
                    <Link to={`/portal/orders/${r.id}`} className={numCls}>{r.number}</Link>
                    <span className="block text-xs text-dim">{fmtDate(r.date)} · {plural(r.lines, 'line')}{r.expectedAt ? ` · wanted by ${fmtDate(r.expectedAt)}` : ''}</span>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <b className="text-[13.5px] tabular-nums">{money(r.total)}</b>
                    <span className="flex flex-wrap justify-end gap-1">
                      <OrderBadge s={r.status} />
                      <AnswerBadge o={r} />
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </Scroll>
        </>
      )}
    </Card>
  )
}

/** What we order from you most, by the value of the order lines (before GST). */
export function MostOrdered({ o }: { o: OrdersBlock }) {
  const { items, days } = o.topItems
  const max = Math.max(0, ...items.map((r) => r.value))
  return (
    <Card title="Items we order most" to="/portal/orders" link="All orders" className="@min-[980px]:col-span-2">
      {!items.length ? (
        <Quiet>No item ordered in the last {days} days.</Quiet>
      ) : (
        <>
          <Lead>By value before GST, over the last {days} days.</Lead>
          <ul className="space-y-3">
            {items.map((r) => (
              <li key={r.name}>
                <div className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className="min-w-0 truncate font-semibold" title={r.name}>{r.name}</span>
                  <b className="shrink-0 tabular-nums">{money(r.value)}</b>
                </div>
                <p className="text-xs text-dim">{r.unit ? `${n(r.qty)} ${r.unit}` : plural(r.qty, 'unit')} on {plural(r.orders, 'order')}</p>
                <Bar value={r.value} max={max} />
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  )
}

/** The company's stock of your goods that is out or running low (the Stock page's own rule). */
export function StockLow({ s }: { s: StockBlock }) {
  const t = s.totals
  return (
    <Card title="Stock running low" to="/portal/stock" link="All stock" className="@min-[980px]:col-span-2">
      {!t.products ? (
        <Quiet>We hold no stock of your goods yet.</Quiet>
      ) : !s.items.length ? (
        <Quiet>No product of yours is out or running low ({plural(t.products, 'product')} checked).</Quiet>
      ) : (
        <>
          <Lead>
            {t.out > 0 && <b className="text-bad">{t.out} out of stock</b>}{t.out > 0 && t.low > 0 && ', '}{t.low > 0 && <b className="text-warn">{t.low} running low</b>} of {plural(t.products, 'product')}.
          </Lead>
          <Scroll label="Products that are out of stock or running low, the worst first">
            <ul className={list}>
              {s.items.map((x) => (
                <li key={x.productId} className={rowCls}>
                  <div className="min-w-0">
                    <b className="block truncate text-[13.5px]" title={x.name}>{x.name}</b>
                    <span className="block text-xs text-dim">{x.onOrder ? `${n(x.onOrder)} on order` : 'None on order'}{x.lowAt ? ` · low at ${n(x.lowAt)}` : ''}</span>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <b className={cn('text-[13.5px] tabular-nums', levelText(x.level))}>{n(x.available)} {x.unit || ''}</b>
                    <LevelBadge level={x.level} />
                  </div>
                </li>
              ))}
            </ul>
          </Scroll>
          <CapNote shown={s.items.length} total={t.out + t.low} page="Stock" />
        </>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------------------------------------------- other

/** Where the units the company sent on are now, and what moved in the last 30 days. Quantities only. */
export function SalesThrough({ s, alone }: { s: SalesBlock; alone: boolean }) {
  const t = s.totals
  return (
    <Card title="Sales-through" to="/portal/sales-through" link="Sales-through" className={lastRow(alone)}>
      {!t.sent ? (
        <Quiet>No unit of yours has been sent on to a distributor or dealer yet.</Quiet>
      ) : (
        <div className={alone ? twoUp : undefined}>
          <div>
          <dl className="grid grid-cols-2 gap-2">
            {([['Sent on by us', t.sent, ''], ['In the market', t.market, ''], ['Sold to customers', t.sold, 'text-ok'], ['Back with us', t.back, '']] as const).map(([k, v, c]) => (
              <div key={k} className="rounded-xl bg-s2 px-3 py-2">
                <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">{k}</dt>
                <dd className={cn('text-lg font-extrabold tabular-nums', c)}>{n(v)}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[13px] text-dim">
            {s.soldPct !== null && <><b className="text-fg">{s.soldPct}%</b> of what was sent on is sold. </>}
            Last {s.last30.days} days: {n(s.last30.sent)} sent on, {n(s.last30.sold)} sold.
          </p>
          </div>
          {s.top.length > 0 && (
            <div>
              {/* Under the figures it keeps its space; beside them (alone on a wide row) the two start level. */}
              <h4 className={cn('mb-1 mt-3 text-xs font-bold text-faint', alone && '@min-[980px]:mt-0')}>Moving most, last {s.last30.days} days</h4>
              <ul className={list}>
                {s.top.map((x) => (
                  <li key={x.productId || x.name} className="flex items-baseline justify-between gap-3 py-1.5 text-[13px]">
                    <span className="min-w-0 truncate" title={x.name}>{x.name}</span>
                    <span className="shrink-0 tabular-nums text-dim"><b className="text-fg">{n(x.sold)}</b> sold · {n(x.sent)} sent</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}

const KIND = { shortage: 'Did not arrive', damage: 'Arrived damaged' } as const
const CLAIM_STATE = { open: ['Waiting for your answer', 'warn'], acknowledged: ['You agreed', 'info'], disputed: ['You disputed', 'bad'] } as const

/** Claims we raised on your goods that are not settled yet. */
export function ClaimsCard({ c, alone }: { c: ClaimsBlock; alone: boolean }) {
  return (
    <Card title="Claims" to="/portal/claims" link="All claims" className={lastRow(alone)}>
      {!c.open.count ? (
        <Quiet>No open claims: nothing of yours is short or damaged.</Quiet>
      ) : (
        <div className={alone ? twoUp : undefined}>
          <div>
          <Lead><b className="text-fg">{plural(c.open.count, 'open claim')}</b> worth {money(c.open.amount)}.</Lead>
          <dl className="mb-2 grid grid-cols-3 gap-2 text-center">
            {([['To answer', c.toAnswer.count, c.toAnswer.count ? 'text-warn' : ''], ['You agreed', c.agreed.count, ''], ['You disputed', c.disputed.count, c.disputed.count ? 'text-bad' : '']] as const).map(([k, v, cls]) => (
              <div key={k} className="rounded-xl bg-s2 px-2 py-2">
                <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">{k}</dt>
                <dd className={cn('text-lg font-extrabold tabular-nums', cls)}>{v}</dd>
              </div>
            ))}
          </dl>
          </div>
          <div className="min-w-0">
            <Scroll label="Open claims, those waiting for your answer first">
              <ul className={list}>
                {c.items.map((x) => (
                  <li key={x.id} className={rowCls}>
                    <div className="min-w-0">
                      <Link to={`/portal/claims/${x.id}`} className={numCls}>{x.number}</Link>
                      <span className="block text-xs text-dim">{KIND[x.kind]} · {fmtDate(x.createdAt)}</span>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <b className="text-[13.5px] tabular-nums">{money(x.amount)}</b>
                      <Badge tone={CLAIM_STATE[x.state][1]}>{CLAIM_STATE[x.state][0]}</Badge>
                    </div>
                  </li>
                ))}
              </ul>
            </Scroll>
            <CapNote shown={c.items.length} total={c.open.count} page="Claims" />
          </div>
        </div>
      )}
    </Card>
  )
}
