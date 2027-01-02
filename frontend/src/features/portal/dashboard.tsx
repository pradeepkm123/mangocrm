import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, ChevronRight } from 'lucide-react'
import { get } from '@/lib/api'
import { cn, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Empty, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc'
import { CreditMeter } from '../billing/party/VendorCredit'
import { Tile, money, tileFigure, usePortalCan } from './ui'
import { BilledPaid, BillsByAge, ClaimsCard, DueSoon, LatestBills, LatestOrders, MostOrdered, OnTheWay, PaymentsReceived, Pipeline, SalesThrough, StockLow } from './dashboard-cards'
import type { Attention, Dashboard, MoneyBlock, OrdersBlock } from './dashboard-types'

/**
 * A vendor's Overview: what is waiting for it, what the company owes it, its orders and dispatches, its stock, sales-through and claims,
 * all from one reply (GET /portal/vendor/dashboard). The server sends only the blocks the login's role may open, and each ends in a link to
 * its full page. Said to the vendor: "you" is the vendor, "we" the company. Money from the server is integer paise.
 */

const plural = (c: number, one: string, many = `${one}s`) => `${c.toLocaleString('en-IN')} ${c === 1 ? one : many}`

// ---------------------------------------------------------------------------------------------------- needs your attention

type Chip = { text: string; to: string; count?: number }

/** Each thing that waits for this login, in words, with where it is answered (one record opens that record). */
function chipOf(a: Attention): Chip {
  const one = a.count === 1 && a.id ? `/${a.id}` : ''
  switch (a.key) {
    case 'orders': return { count: a.count, text: a.count === 1 ? 'order waiting for your answer' : 'orders waiting for your answer', to: `/portal/orders${one}` }
    case 'credit': return { text: 'We ask for more credit: answer it', to: '/portal/credit' }
    case 'quotes': return { count: a.count, text: a.count === 1 ? 'request for quotation to answer' : 'requests for quotation to answer', to: `/portal/requests${one}` }
    case 'claims': return { count: a.count, text: a.count === 1 ? 'claim waiting for your answer' : 'claims waiting for your answer', to: `/portal/claims${one}` }
    case 'invoices': return { count: a.count, text: a.count === 1 ? 'dispatch sent without an invoice' : 'dispatches sent without an invoice', to: `/portal/orders${one}` }
    case 'messages': return { count: a.count, text: a.count === 1 ? 'unread message' : 'unread messages', to: '/portal/messages' }
  }
}

/** What waits for an answer this login cannot give, in words and counts. */
function othersText(items: Attention[]): string {
  const part = (a: Attention) => {
    switch (a.key) {
      case 'orders': return plural(a.count, 'order')
      case 'credit': return 'a request for more credit'
      case 'quotes': return plural(a.count, 'request for quotation', 'requests for quotation')
      case 'claims': return plural(a.count, 'claim')
      case 'invoices': return plural(a.count, 'dispatch without an invoice', 'dispatches without an invoice')
      case 'messages': return plural(a.count, 'message')
    }
  }
  return items.map(part).join(', ')
}

function NeedsAttention({ items, others }: { items: Attention[]; others: Attention[] }) {
  if (!items.length) {
    return (
      <section aria-label="Needs your attention" className="flex min-h-11 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-panel border border-card-line bg-surface px-4 py-2.5 text-[13.5px] shadow-panel">
        <CheckCircle2 className="h-4.5 w-4.5 shrink-0 text-ok" aria-hidden />
        {/* One paragraph, so that on a phone it reads as a sentence and not as two narrow columns. */}
        <p className="min-w-0 flex-1">
          {others.length ? (
            <>
              <b>Nothing for you to answer.</b> <span className="text-dim">Waiting for someone who can answer: {othersText(others)}.</span>
            </>
          ) : (
            <>
              <b>Nothing is waiting for you.</b> <span className="text-dim">Orders, requests, claims and messages that need your answer show here.</span>
            </>
          )}
        </p>
      </section>
    )
  }
  return (
    <section aria-label="Needs your attention">
      <h2 className="kick mb-2">Needs your attention</h2>
      <ul className="grid grid-cols-1 gap-2 @min-[440px]:grid-cols-2 @min-[980px]:grid-cols-3 @min-[1240px]:grid-cols-6">
        {items.map((a) => {
          const c = chipOf(a)
          return (
            <li key={a.key} className="min-w-0">
              <Link
                to={c.to}
                className="press flex min-h-11 items-center gap-2.5 rounded-xl border border-card-line bg-surface px-3 py-2 text-[13px] font-semibold shadow-panel hover:border-[color-mix(in_srgb,var(--accent)_40%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {c.count !== undefined ? <span className="grid h-7 min-w-7 shrink-0 place-items-center rounded-lg bg-warn-d px-1.5 text-[13px] font-extrabold tabular-nums text-warn">{c.count.toLocaleString('en-IN')}</span> : <span className="h-2 w-2 shrink-0 rounded-full bg-warn" aria-hidden />}
                <span className="min-w-0 flex-1 leading-snug">{c.text}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden />
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

// ---------------------------------------------------------------------------------------------------- the figures

const tileLink = 'press block min-w-0 rounded-panel border border-card-line bg-surface px-4 py-3.5 shadow-panel hover:border-[color-mix(in_srgb,var(--accent)_40%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'

/** The credit this vendor gives the company: its limit, what is left of it, and how much of it is used. */
function CreditTile({ c }: { c: MoneyBlock['credit'] }) {
  // The company's request is answered only by a login that may approve money (the server's strip keeps the same rule).
  const approve = usePortalCan()('money.approve')
  const value = c.limit ? money(c.limit) : c.days ? plural(c.days, 'day') : 'Not set'
  const sub = c.requestWaiting
    ? `We ask for more: ${approve ? 'answer it' : 'waiting for an approver'}`
    : [c.isDefault && c.limit ? 'Starting limit' : '', c.limit && c.days ? `${plural(c.days, 'day')} to pay` : '', c.available !== null ? (c.available < 0 ? `${money(-c.available)} over the limit` : `${money(c.available)} left to use`) : ''].filter(Boolean).join(' · ')
  const tone = c.requestWaiting && approve ? 'text-warn' : c.available !== null && c.available < 0 ? 'text-bad' : ''
  return (
    <Link to="/portal/credit" className={cn(tileLink, '@container')}>
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">Credit you give us</p>
      <p className={cn('mt-1 break-words text-[19px] font-extrabold tabular-nums sm:text-[22px]', tileFigure(value), tone)}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-dim [overflow-wrap:anywhere]">{sub}</p>}
      <CreditMeter c={c} />
    </Link>
  )
}

function Figures({ money: m, orders: o }: { money: MoneyBlock | null; orders: OrdersBlock | null }) {
  const can = usePortalCan()
  const pace = m?.payPace
  const ahead = m?.reconcile.paidBefore || 0
  return (
    <div className="grid grid-cols-2 gap-3 @min-[620px]:grid-cols-3 @min-[980px]:grid-cols-5">
      {m && (
        <>
          <Tile label="Due to you" to="/portal/bills" value={money(Math.max(0, m.outstanding))} tone={m.outstanding > 0 ? 'warn' : undefined} sub={m.outstanding < 0 ? `${money(-m.outstanding)} paid ahead` : m.outstanding === 0 ? 'Nothing owed' : undefined} />
          <Tile label="Overdue" to={m.overdue.count ? '/portal/bills?overdue=1' : '/portal/bills'} value={money(m.overdue.amount)} tone={m.overdue.count ? 'bad' : undefined} sub={m.overdue.count ? `${plural(m.overdue.count, 'bill')} past the pay-by date${ahead > 0 ? ` · not counting the ${money(ahead)} we paid before a bill` : ''}` : 'Nothing overdue'} />
          <Tile label="Billed this month" to="/portal/bills" value={money(m.billedThisMonth.amount)} sub={m.billedThisMonth.count ? `${plural(m.billedThisMonth.count, 'bill')}, with GST` : 'No bill this month yet'} />
          <Tile label="Paid this month" to="/portal/payments" value={money(m.paidThisMonth.amount)} sub={m.paidThisMonth.count ? plural(m.paidThisMonth.count, 'payment') : 'No payment this month yet'} />
          <Tile label="Paid to you" to="/portal/payments" value={money(m.paid)} sub={`Billed ${money(m.purchased)} on ${plural(m.bills, 'bill')}${m.credited > 0 ? ` · ${money(m.credited)} taken off by credit or debit notes` : ''}`} />
          <Tile
            label="Oldest unpaid bill"
            to={m.oldestUnpaid ? `/portal/bills/${m.oldestUnpaid.id}` : '/portal/bills'}
            value={m.oldestUnpaid ? plural(m.oldestUnpaid.days, 'day') : 'None'}
            sub={m.oldestUnpaid ? `${m.oldestUnpaid.billNo || m.oldestUnpaid.number} · ${money(m.oldestUnpaid.balance)} left` : 'No unpaid bill'}
          />
          {pace && <Tile label="We take to pay" to="/portal/payments" value={plural(pace.days, 'day')} sub={pace.capped ? `On average from the bill’s date, over the latest ${plural(pace.bills, 'bill')} paid in full` : `On average from the bill’s date, over ${plural(pace.bills, 'bill')} paid in full in the last year`} />}
        </>
      )}
      {o && (
        <>
          <Tile
            label="Open orders"
            to="/portal/orders"
            value={o.open}
            tone={o.waiting || o.quotes.toQuote ? 'warn' : undefined}
            sub={[o.waiting ? (can('orders.manage') ? `${o.waiting} waiting for your answer` : `${o.waiting} waiting for someone who can answer`) : '', o.quotes.toQuote ? plural(o.quotes.toQuote, 'request') + ' to quote' : ''].filter(Boolean).join(' · ') || undefined}
          />
          <Tile label="On the way to us" to="/portal/orders" value={o.transit.total} tone={o.transit.late ? 'bad' : undefined} sub={o.transit.total ? (o.transit.late ? `${o.transit.late} late` : 'None late') : 'Nothing on the way'} />
        </>
      )}
      {m && (m.credit.days || m.credit.limit || m.credit.requestWaiting) ? <CreditTile c={m.credit} /> : null}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------- the page

function Blocks({ d }: { d: Dashboard }) {
  const { money: m, orders: o, stock: s, claims: c, sales } = d
  const none = !m && !o && !s && !c && !sales
  return (
    <div className="space-y-4">
      <NeedsAttention items={d.attention} others={d.others} />
      {(m || o) && <Figures money={m} orders={o} />}
      {none ? (
        <Empty title="No figures for your role yet">The business administrator can give your role the pages whose figures show here: orders, bills and payments, claims or sales-through.</Empty>
      ) : (
        // No dense packing: a card is drawn where it comes, so a keyboard goes down the page in the order it is seen.
        <div className="grid grid-cols-1 gap-4 @min-[620px]:grid-cols-2 @min-[980px]:grid-cols-6">
          {m && <BilledPaid m={m} today={d.today} />}
          {m && <BillsByAge m={m} />}
          {m && <DueSoon m={m} today={d.today} />}
          {m && <PaymentsReceived m={m} />}
          {m && <LatestBills m={m} />}
          {o && <Pipeline o={o} />}
          {o && <OnTheWay o={o} today={d.today} />}
          {o && <MostOrdered o={o} />}
          {s && <StockLow s={s} />}
          {o && <LatestOrders o={o} />}
          {sales && <SalesThrough s={sales} alone={!c} />}
          {c && <ClaimsCard c={c} alone={!sales} />}
        </div>
      )}
    </div>
  )
}

/** The same layout as the page, as grey blocks: what is shown while the figures come. */
function DashboardSkeleton() {
  const can = usePortalCan()
  const money = can('money.view')
  const orders = can('orders.view')
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading your overview">
      <Skeleton className="h-11" />
      {(money || orders) && (
        <div className="grid grid-cols-2 gap-3 @min-[620px]:grid-cols-3 @min-[980px]:grid-cols-5">
          {Array.from({ length: money ? 10 : 2 }).map((_, i) => <Skeleton key={i} className="h-[5.5rem]" />)}
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 @min-[620px]:grid-cols-2 @min-[980px]:grid-cols-6">
        {money && <Skeleton className="h-80 @min-[620px]:col-span-2 @min-[980px]:col-span-4" />}
        {money && <Skeleton className="h-80 @min-[980px]:col-span-2" />}
        {Array.from({ length: (money ? 3 : 0) + (orders ? 3 : 0) }).map((_, i) => <Skeleton key={i} className="h-80 @min-[980px]:col-span-2" />)}
      </div>
    </div>
  )
}

export function PortalHome() {
  const q = useQuery({ queryKey: ['portal', 'summary', 'dashboard'], queryFn: () => get<Dashboard>('/portal/vendor/dashboard') })
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Overview" subtitle="Your orders, bills and payments with us, as we have them recorded." />
      <div className="@container">
        {/* The error box only when there is nothing to show: figures already here stay, and are said to be old. */}
        {q.error && !q.data ? (
          <ErrorState error={q.error} onRetry={q.refetch} />
        ) : !q.data ? (
          <DashboardSkeleton />
        ) : (
          <>
            <div role="status">
              {q.error && (
                <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-panel border border-card-line bg-warn-d px-4 py-2.5 text-[13.5px]">
                  <p className="min-w-0 flex-1">These figures could not be refreshed. They are as of {fmtDateTime(new Date(q.dataUpdatedAt))}.</p>
                  <Button size="sm" variant="secondary" className="min-h-11" disabled={q.isFetching} onClick={() => void q.refetch()}>Try again</Button>
                </div>
              )}
            </div>
            <Blocks d={q.data} />
          </>
        )}
      </div>
    </div>
  )
}
