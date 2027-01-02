import { lazy, Suspense, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, FileDown, X } from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { useSession } from '@/features/auth/session'
import { openPdf } from '@/features/billing/kit'
import { Button } from '@/components/ui/button'
import { Field, Input, PasswordInput, Segmented, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, KV, PageHeader, Pagination, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { Back, Row, Table, money, th, usePage, usePortalCan, type List } from './ui'
import { OrderDispatches as Dispatches, type Shipment } from './dispatch'
import { PortalMonths } from './trade/Months'
import { TwoFactorPanel } from '@/features/auth/TwoFactor'

// The ledger paper is a big file: it is loaded when the Ledger page opens, not with the rest of the portal.
const LedgerPanel = lazy(() => import('@/features/billing/ledger/LedgerSheet').then((m) => ({ default: m.LedgerPanel })))

/** The vendor portal's pages. Money from the server is integer paise. */

type Bill = { id: string; number: string; billNo: string; date: string; dueDate: string | null; status: string; total: number; paid: number; balance: number; orderId: string | null; overdue?: boolean }
type Terms = 'credit' | 'advance' | 'on_delivery'
type VendorState = 'sent' | 'accepted' | 'declined' | 'dispatched'
/** Money on an order (backend procure/payments.js): paise; dueOn a YYYY-MM-DD day. */
type OrderMoney = { terms: Terms; creditDays: number; total: number; billed: number; paid: number; advance: number; balance: number; toRecover?: number; notComing?: number; dueOn: string | null; state: 'none' | 'paid' | 'overdue' | 'due' | 'not_due' }
type OrderRow = {
  id: string; number: string; date: string; expectedAt: string | null; status: string; total: number; lines: number; received: 'all' | 'part' | 'none'
  /** The vendor's answer to the order, and how the company pays for it. */
  vendorState: VendorState; terms: Terms; creditDays: number; money?: OrderMoney
}
type Payment = { id: string; amount: number; mode: string; reference: string; paidAt: string; bill: { id: string; number: string; billNo: string } | null }

// Said to the vendor: "you" is the vendor, "we" the company.
const ANSWER: Record<VendorState, [string, Tone]> = { sent: ['Waiting for your answer', 'warn'], accepted: ['You approved', 'ok'], declined: ['You declined', 'bad'], dispatched: ['Dispatched', 'accent'] }
const PAY: Record<OrderMoney['state'], [string, Tone]> = { none: ['', 'neutral'], paid: ['Paid to you', 'ok'], overdue: ['Payment overdue', 'bad'], due: ['Payment due', 'warn'], not_due: ['Not due yet', 'neutral'] }
/** An order's payment as a badge: paid ahead on an order that will be billed no further is to be returned, not "Paid to you" (as the company's screens say "To recover"). */
const PayBadge = ({ m }: { m: OrderMoney }) => ((m.toRecover || 0) > 0 ? <Badge tone="warn">To return</Badge> : m.state !== 'none' ? <Badge tone={PAY[m.state][1]}>{PAY[m.state][0]}</Badge> : null)
const TERMS_SHORT: Record<Terms, string> = { credit: 'Credit', advance: 'Advance', on_delivery: 'On delivery' }
const termsText = (t: Terms, days: number) => (t === 'advance' ? 'Full payment in advance: we pay the whole amount before you dispatch' : t === 'on_delivery' ? 'Full payment on delivery: we pay the whole amount when the goods arrive' : `On credit${days ? `: we pay ${days} days after your bill` : ': we pay by your bill’s pay-by date'}`)
/** The answer matters while goods are still to come, or when it declined. */
const showAnswer = (o: Pick<OrderRow, 'status' | 'vendorState'>) => o.vendorState === 'declined' || o.vendorState === 'dispatched' || o.status === 'open' || o.status === 'partly_received'
export const AnswerBadge = ({ o }: { o: Pick<OrderRow, 'status' | 'vendorState'> }) => (showAnswer(o) ? <Badge tone={ANSWER[o.vendorState][1]}>{ANSWER[o.vendorState][0]}</Badge> : null)
const fail = (e: unknown) => toast.error((e as Error).message)

const ORDER_STATUS: Record<string, [string, Tone]> = {
  open: ['Open', 'info'],
  partly_received: ['Partly received', 'warn'],
  received: ['Received', 'ok'],
  billed: ['Billed', 'ok'],
  cancelled: ['Cancelled', 'neutral'],
}
const BILL_TONE: Record<string, Tone> = { Unpaid: 'warn', 'Partially Paid': 'info', Paid: 'ok', Cancelled: 'neutral' }
export const OrderBadge = ({ s }: { s: string }) => <Badge tone={ORDER_STATUS[s]?.[1] || 'neutral'}>{ORDER_STATUS[s]?.[0] || s}</Badge>
export const BillBadge = ({ b }: { b: Pick<Bill, 'status' | 'overdue'> }) => (b.overdue ? <Badge tone="bad">Overdue</Badge> : <Badge tone={BILL_TONE[b.status] || 'neutral'}>{b.status}</Badge>)

function BillRows({ bills }: { bills: Bill[] }) {
  return (
    <Table
      stack
      head={
        <tr>
          <th className={th}>Bill</th>
          <th className={th}>Date</th>
          <th className={th}>Pay by</th>
          <th className={th}>Status</th>
          <th className={`${th} text-right`}>Total</th>
          <th className={`${th} text-right`}>Balance</th>
        </tr>
      }
    >
      {bills.map((b) => (
        <tr key={b.id} className="border-t border-line hover:bg-hover">
          <td className={th}>
            <Link to={`/portal/bills/${b.id}`} className="font-bold hover:text-accent">
              {b.billNo || b.number}
            </Link>
            {b.billNo && <span className="block text-xs text-faint">{b.number}</span>}
          </td>
          <td className={`${th} text-dim`} data-label="Date">{fmtDate(b.date)}</td>
          <td className={`${th} text-dim`} data-label="Pay by">{fmtDate(b.dueDate)}</td>
          <td className={th} data-label="Status">
            <BillBadge b={b} />
          </td>
          <td className={`${th} text-right tabular-nums`} data-label="Total">{money(b.total)}</td>
          <td className={cn(th, 'text-right tabular-nums', b.balance > 0 && 'font-bold text-warn')} data-label="Balance">{money(b.balance)}</td>
        </tr>
      ))}
    </Table>
  )
}

function OrderRows({ orders }: { orders: OrderRow[] }) {
  return (
    <Table
      min={680}
      stack
      head={
        <tr>
          <th className={th}>Order</th>
          <th className={th}>Date</th>
          <th className={th}>Wanted by</th>
          <th className={th}>Status</th>
          <th className={th}>Payment</th>
          <th className={`${th} text-right`}>Lines</th>
          <th className={`${th} text-right`}>Total</th>
        </tr>
      }
    >
      {orders.map((o) => (
        <tr key={o.id} className="border-t border-line hover:bg-hover">
          <td className={th}>
            <Link to={`/portal/orders/${o.id}`} className="font-bold hover:text-accent">
              {o.number}
            </Link>
          </td>
          <td className={`${th} text-dim`} data-label="Date">{fmtDate(o.date)}</td>
          <td className={`${th} text-dim`} data-label="Wanted by">{o.expectedAt ? fmtDate(o.expectedAt) : '—'}</td>
          <td className={th} data-label="Status">
            <span className="flex flex-wrap gap-1 max-sm:justify-end">
              <OrderBadge s={o.status} />
              <AnswerBadge o={o} />
            </span>
          </td>
          <td className={th} data-label="Payment">
            <span className="flex flex-wrap items-center gap-1 max-sm:justify-end">
              <span className="text-dim">{TERMS_SHORT[o.terms]}</span>
              {o.money && <PayBadge m={o.money} />}
            </span>
          </td>
          <td className={`${th} text-right tabular-nums`} data-label="Lines">{o.lines}</td>
          <td className={`${th} text-right tabular-nums`} data-label="Total">{money(o.total)}</td>
        </tr>
      ))}
    </Table>
  )
}

export function PortalOrders() {
  const { page, setPage } = usePage()
  const q = useQuery({ queryKey: ['portal', 'orders', page], queryFn: () => get<List<OrderRow>>(`/portal/vendor/orders${qs({ page, limit: 25 })}`) })
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Purchase orders" subtitle="What we ordered from you: approve new orders, mark them dispatched, and see what has arrived and what is paid." />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No orders yet" /> : (
        <>
          <OrderRows orders={q.data.items} />
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </div>
  )
}

type OrderView = OrderRow & {
  items: { id: string; name: string; hsn: string; unit: string; qty: number; unitPrice: number; gstRate: number; received: number; dispatched?: number }[]
  totals: { taxable: number; tax: number; grandTotal: number }
  receipts: { id: string; number: string; receivedAt: string; challanNo: string; items: { name: string; qty: number }[] }[]
  bills: Bill[]
  vendorNote: string; acceptedAt: string | null; acceptedByName?: string; declinedAt: string | null
  /** The company's note to the vendor on this order (delivery instructions and the like). */
  note?: string
  shipments: Shipment[]
}

/** After a step on the order: show what the server now has, and refresh the lists and the overview. */
function useOrderStep(id: string) {
  const qc = useQueryClient()
  return (msg: string) => (o: OrderView) => {
    toast.success(msg)
    qc.setQueryData(['portal', 'order', id], o)
    qc.invalidateQueries({ queryKey: ['portal', 'orders'] })
    qc.invalidateQueries({ queryKey: ['portal', 'summary'] })
  }
}

/** A new order: accept it, or decline it with a reason (the order is then cancelled). */
function OrderAnswer({ o, onFail }: { o: OrderView; onFail: (e: unknown) => void }) {
  const step = useOrderStep(o.id)
  const [declining, setDeclining] = useState(false)
  const [reason, setReason] = useState('')
  const accept = useMutation({ mutationFn: () => post<OrderView>(`/portal/vendor/orders/${o.id}/accept`), onSuccess: step(`You approved ${o.number}`), onError: onFail })
  const decline = useMutation({ mutationFn: () => post<OrderView>(`/portal/vendor/orders/${o.id}/decline`, { reason: reason.trim() }), onSuccess: step(`You declined ${o.number}`), onError: onFail })
  if (o.vendorState === 'declined')
    return (
      <Panel title="Your answer" className="mb-4">
        <p className="text-[13.5px] text-bad">You declined this order{o.declinedAt ? ` on ${fmtDate(o.declinedAt)}` : ''}: {o.vendorNote}</p>
      </Panel>
    )
  if (o.status !== 'open' || o.vendorState !== 'sent') return null
  return (
    <Panel title="Your answer" className="mb-4">
      <p className="text-[13.5px] text-dim">
        We sent you this order on {fmtDate(o.date)}{o.expectedAt ? `, wanted by ${fmtDate(o.expectedAt)}` : ''}. {termsText(o.terms, o.creditDays)}. Approve it if you can supply it at this price and on these terms, or decline it and tell us why. Once approved, its price and terms do not change; to change them we make a new order.
      </p>
      {declining ? (
        <form className="mt-3 grid gap-2" onSubmit={(e) => { e.preventDefault(); decline.mutate() }}>
          <Field label="Why can you not take this order?">
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} minLength={3} maxLength={500} required autoFocus />
          </Field>
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant="danger" disabled={reason.trim().length < 3} loading={decline.isPending}>Decline order</Button>
            <Button size="sm" variant="ghost" onClick={() => setDeclining(false)}>Back</Button>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => accept.mutate()} loading={accept.isPending}><Check className="h-4 w-4" /> Approve order</Button>
          <Button variant="secondary" onClick={() => setDeclining(true)} disabled={accept.isPending}><X className="h-4 w-4" /> Decline</Button>
        </div>
      )}
    </Panel>
  )
}

/** How the goods are coming: one row per dispatch, and the next one with its serials and invoice (./dispatch.tsx). */
function OrderDispatches({ o, onFail }: { o: OrderView; onFail: (e: unknown) => void }) {
  const step = useOrderStep(o.id)
  return <Dispatches o={o} onFail={onFail} onDone={step} />
}

/** How we pay for the order: the terms, what is paid, what is still due and by when. */
function OrderPayment({ o }: { o: OrderView }) {
  const m = o.money
  if (!m) return null
  return (
    <Panel title="Payment" actions={<PayBadge m={m} />}>
      <p className="text-[13px] text-dim">{termsText(o.terms, o.creditDays)}{m.dueOn && m.state !== 'paid' ? ` · due ${fmtDate(m.dueOn)}` : ''}</p>
      <dl className="mt-3 space-y-1.5 text-[13.5px]">
        {/* A cancelled order is worth what was billed on it (nothing, as a rule), not its full value. */}
        <Row k="Order value" v={o.status === 'cancelled' ? m.billed : m.billed > m.total ? m.billed : m.total} />
        <Row k="Billed so far" v={m.billed} />
        <Row k="Paid to you" v={m.paid} />
        <div className="flex justify-between border-t border-line pt-2 font-bold">
          {/* What was paid beyond what the order owes, with nothing more to come on it, is to be returned: not "paid ahead". */}
          <dt>{m.toRecover ? 'To return to us' : m.balance < 0 ? 'Paid ahead' : 'Still to pay you'}</dt>
          <dd className={cn('tabular-nums', m.state === 'overdue' ? 'text-bad' : (m.balance > 0 || !!m.toRecover) && 'text-warn')}>{money(Math.abs(m.balance))}</dd>
        </div>
      </dl>
      {!!m.notComing && o.status !== 'cancelled' && <p className="mt-2 text-xs text-dim">{money(m.notComing)} of this order did not come and is closed as not coming, so we do not owe it.</p>}
      {m.advance > 0 && (m.toRecover ? (
        // Nothing more will be billed on this order (cancelled, or everything came): what was paid ahead beyond its value is to come back.
        <p className="mt-2 text-xs text-dim">We paid {money(m.advance)} ahead. {money(m.toRecover)} of it is more than this order now comes to, so we will ask you to return it or set it against a later bill.</p>
      ) : (
        <p className="mt-2 text-xs text-dim">{money(m.advance)} we paid ahead is held on this order and is set against your bill when we record it.</p>
      ))}
    </Panel>
  )
}

export function PortalOrder() {
  const { id = '' } = useParams()
  const can = usePortalCan()
  const q = useQuery({ queryKey: ['portal', 'order', id], queryFn: () => get<OrderView>(`/portal/vendor/orders/${id}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const o = q.data
  // A refused step (someone else answered, or we cancelled it) shows the order as it now stands.
  const onFail = (e: unknown) => { fail(e); void q.refetch() }
  return (
    <div className="page-in">
      <Back to="/portal/orders">Orders</Back>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-[26px] font-extrabold tracking-tight">{o.number}</h1>
        <OrderBadge s={o.status} />
        <AnswerBadge o={o} />
      </div>
      <OrderAnswer o={o} onFail={onFail} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="Order" className="lg:col-span-2">
          <dl className="grid gap-4 sm:grid-cols-3">
            <KV k="Order date" v={fmtDate(o.date)} />
            <KV k="Wanted by" v={o.expectedAt ? fmtDate(o.expectedAt) : ''} />
            <KV k="Lines" v={o.lines} />
            {o.vendorState !== 'sent' && o.vendorState !== 'declined' && o.acceptedAt && <KV k="You approved it" v={`${fmtDate(o.acceptedAt)}${o.acceptedByName ? ` · ${o.acceptedByName}` : ''}`} />}
          </dl>
          {o.note ? <p className="mt-4 text-[13.5px]"><b>Note from us:</b> {o.note}</p> : null}
        </Panel>
        <Panel title="Amounts">
          <dl className="space-y-1.5 text-[13.5px]">
            <Row k="Taxable value" v={o.totals.taxable} />
            <Row k="GST" v={o.totals.tax} />
            <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold">
              <dt>Total</dt>
              <dd className="tabular-nums">{money(o.totals.grandTotal)}</dd>
            </div>
          </dl>
        </Panel>
      </div>
      <Panel title="Items" className="mt-4">
        <Table
          min={640}
          head={
            <tr>
              <th className={th}>Item</th>
              <th className={th}>HSN</th>
              <th className={`${th} text-right`}>Ordered</th>
              <th className={`${th} text-right`}>Received</th>
              <th className={`${th} text-right`}>Rate</th>
              <th className={`${th} text-right`}>GST</th>
            </tr>
          }
        >
          {o.items.map((i) => (
            <tr key={i.id} className="border-t border-line">
              <td className={`${th} font-semibold`}>{i.name}</td>
              <td className={th}>{i.hsn || '—'}</td>
              <td className={`${th} text-right tabular-nums`}>
                {i.qty} {i.unit}
              </td>
              <td className={cn(th, 'text-right tabular-nums', i.received < i.qty && 'text-warn')}>{i.received}</td>
              <td className={`${th} text-right tabular-nums`}>{money(i.unitPrice)}</td>
              <td className={`${th} text-right tabular-nums`}>{i.gstRate}%</td>
            </tr>
          ))}
        </Table>
      </Panel>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <OrderDispatches o={o} onFail={onFail} />
        <OrderPayment o={o} />
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Goods received">
          {o.receipts.length ? (
            <ul className="divide-y divide-line">
              {o.receipts.map((r) => (
                <li key={r.id} className="py-2.5 text-[13.5px]">
                  <b>{r.number}</b>
                  <span className="text-dim"> · {fmtDate(r.receivedAt)}{r.challanNo ? ` · your challan ${r.challanNo}` : ''}</span>
                  <p className="text-xs text-dim">{r.items.map((i) => `${i.name} × ${i.qty}`).join(', ')}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-dim">Nothing received on this order yet.</p>
          )}
        </Panel>
        {/* What was paid and billed on the order is Money: see (the API sends no payment and no bills without it). */}
        {can('money.view') && <Panel title="Bills for this order">{o.bills.length ? <BillRows bills={o.bills} /> : <p className="text-[13px] text-dim">No bill recorded for this order yet.</p>}</Panel>}
      </div>
    </div>
  )
}

export function PortalBills() {
  const { page, setPage } = usePage()
  // ?overdue=1: the overdue ones alone, as the overview counts them (its "overdue bills" links open this).
  const [sp, setSp] = useSearchParams()
  const overdue = sp.get('overdue') === '1'
  const q = useQuery({ queryKey: ['portal', 'bills', page, overdue], queryFn: () => get<List<Bill>>(`/portal/vendor/bills${qs({ page, limit: 25, overdue: overdue ? 1 : undefined })}`) })
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Bills" subtitle="Your bills as we recorded them, with what is paid and what is still due." />
      <Segmented
        className="mb-3"
        label="Show"
        value={overdue ? 'overdue' : 'all'}
        onChange={(v) => setSp(new URLSearchParams(v === 'overdue' ? { overdue: '1' } : {}), { replace: true })}
        options={[{ value: 'all', label: 'All bills' }, { value: 'overdue', label: 'Overdue' }]}
      />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title={overdue ? 'No bill of yours is overdue' : 'No bills yet'} /> : (
        <>
          <BillRows bills={q.data.items} />
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </div>
  )
}

type BillView = Bill & {
  items: { name: string; hsn: string; qty: number; unit: string; unitPrice: number; discountPct: number; gstRate: number; taxable: number; total: number }[]
  totals: { taxable: number; cgst: number; sgst: number; igst: number; roundOff: number; grandTotal: number }
  payments: Payment[]
}

export function PortalBill() {
  const can = usePortalCan()
  const { id = '' } = useParams()
  const q = useQuery({ queryKey: ['portal', 'bill', id], queryFn: () => get<BillView>(`/portal/vendor/bills/${id}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const b = q.data
  return (
    <div className="page-in">
      <Back to="/portal/bills">Bills</Back>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-[26px] font-extrabold tracking-tight">{b.billNo ? `Bill ${b.billNo}` : b.number}</h1>
        <BillBadge b={b} />
        <span className="flex-1" />
        <Button variant="secondary" onClick={() => openPdf(`/portal/vendor/bills/${id}/pdf`)}>
          <FileDown className="h-4 w-4" /> PDF
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="Bill" className="lg:col-span-2">
          <dl className="grid gap-4 sm:grid-cols-3">
            <KV k="Your bill no." v={b.billNo} />
            <KV k="Our reference" v={b.number} />
            <KV k="Bill date" v={fmtDate(b.date)} />
            <KV k="Pay by" v={fmtDate(b.dueDate)} />
            {b.orderId && <KV k="Purchase order" v={can('orders.view') ? <Link className="hover:text-accent" to={`/portal/orders/${b.orderId}`}>Open the order</Link> : 'Raised on an order'} />}
          </dl>
        </Panel>
        <Panel title="Amounts">
          <dl className="space-y-1.5 text-[13.5px]">
            <Row k="Taxable value" v={b.totals.taxable} />
            {b.totals.igst ? <Row k="IGST" v={b.totals.igst} /> : <><Row k="CGST" v={b.totals.cgst} /><Row k="SGST" v={b.totals.sgst} /></>}
            <Row k="Round off" v={b.totals.roundOff} />
            <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold">
              <dt>Total</dt>
              <dd className="tabular-nums">{money(b.totals.grandTotal)}</dd>
            </div>
            <Row k="Paid" v={b.paid} />
            <div className="flex justify-between font-bold">
              <dt>Balance</dt>
              <dd className={cn('tabular-nums', b.balance > 0 && 'text-warn')}>{money(b.balance)}</dd>
            </div>
          </dl>
        </Panel>
      </div>
      <Panel title="Items" className="mt-4">
        <Table
          min={640}
          head={
            <tr>
              <th className={th}>Item</th>
              <th className={th}>HSN</th>
              <th className={`${th} text-right`}>Qty</th>
              <th className={`${th} text-right`}>Rate</th>
              <th className={`${th} text-right`}>Taxable</th>
              <th className={`${th} text-right`}>GST</th>
              <th className={`${th} text-right`}>Amount</th>
            </tr>
          }
        >
          {b.items.map((i, n) => (
            <tr key={n} className="border-t border-line">
              <td className={`${th} font-semibold`}>{i.name}</td>
              <td className={th}>{i.hsn || '—'}</td>
              <td className={`${th} text-right tabular-nums`}>
                {i.qty} {i.unit}
              </td>
              <td className={`${th} text-right tabular-nums`}>{money(i.unitPrice)}</td>
              <td className={`${th} text-right tabular-nums`}>{money(i.taxable)}</td>
              <td className={`${th} text-right tabular-nums`}>{i.gstRate}%</td>
              <td className={`${th} text-right font-semibold tabular-nums`}>{money(i.total)}</td>
            </tr>
          ))}
        </Table>
      </Panel>
      <Panel title="Payments on this bill" className="mt-4">
        {b.payments.length ? (
          <ul className="divide-y divide-line">
            {b.payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[13.5px]">
                <b className="tabular-nums">{money(p.amount)}</b>
                <span className="text-dim">{[p.mode, p.reference, fmtDate(p.paidAt)].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-dim">No payment on this bill yet.</p>
        )}
      </Panel>
    </div>
  )
}

export function PortalPayments() {
  const { page, setPage } = usePage()
  const q = useQuery({ queryKey: ['portal', 'payments', page], queryFn: () => get<List<Payment>>(`/portal/vendor/payments${qs({ page, limit: 25 })}`) })
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Payments" subtitle="Every payment we made to you, newest first." />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No payments yet" /> : (
        <>
          <Table
            stack
            head={
              <tr>
                <th className={th}>Date</th>
                <th className={th}>Mode</th>
                <th className={th}>Reference</th>
                <th className={th}>Against</th>
                <th className={`${th} text-right`}>Amount</th>
              </tr>
            }
          >
            {q.data.items.map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td className={`${th} text-dim`}>{fmtDate(p.paidAt)}</td>
                <td className={th} data-label="Mode">{p.mode}</td>
                <td className={th} data-label="Reference">{p.reference || '—'}</td>
                <td className={th} data-label="Against">{p.bill ? <Link className="font-semibold hover:text-accent" to={`/portal/bills/${p.bill.id}`}>{p.bill.billNo ? `Bill ${p.bill.billNo}` : p.bill.number}</Link> : <span className="text-dim">On account</span>}</td>
                <td className={`${th} text-right font-bold tabular-nums`} data-label="Amount">{money(p.amount)}</td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </div>
  )
}

/**
 * The vendor's ledger (menu "Ledger"): its account with the company as the Account Ledger paper the server makes (always the vendor's own copy:
 * a bill is a debit, a payment a credit), for a financial year, a month, From / To or all time, with Print and Download. Each bill's own page is
 * under Bills; a payment's notes are not printed on a ledger.
 */
export function PortalStatement() {
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Ledger" subtitle="Your account with the company, ready to print. Bills add to what is due to you; payments take it down. Below zero, we have paid ahead." />
      <Suspense fallback={<SkeletonRows />}>
        <LedgerPanel base="/portal/vendor/statement" pdf fileName="Ledger.pdf" />
      </Suspense>
      <p className="mt-3 text-xs text-dim">
        Debit is what you billed us; credit is what we paid or credited you. <b>Dr</b> after a balance means we owe you that amount; <b>Cr</b> means we have paid you ahead. It shows the bills we have recorded: an invoice you made and we have not billed yet is not in it.
      </p>
      <PortalMonths base="/portal/vendor/ledger/months" words={{ owed: 'Due to you' }} title="Month by month" ledger={{ base: '/portal/vendor/statement' }} />
    </div>
  )
}

type Me = { user: { id: string; name: string; email: string; phone: string }; partner: { name: string; kind: string }; company: { name: string } }

export function PortalAccount() {
  const { reloadProfile } = useSession()
  const q = useQuery({ queryKey: ['portal', 'me'], queryFn: () => get<Me>('/portal/me') })
  const [name, setName] = useState<string | null>(null)
  const [phone, setPhone] = useState<string | null>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const save = useMutation({
    mutationFn: () => patch<Me>('/portal/me', { name: name ?? undefined, phone: phone ?? undefined }),
    onSuccess: async () => {
      toast.success('Saved')
      setName(null)
      setPhone(null)
      await q.refetch()
      await reloadProfile()
    },
    onError: fail,
  })
  const pw = useMutation({
    mutationFn: () => post('/auth/change-password', { current, next }),
    onSuccess: () => {
      toast.success('Password changed')
      setCurrent('')
      setNext('')
    },
    onError: fail,
  })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={6} />
  const me = q.data
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Account & password" subtitle={`Your login to the partner portal of ${me.company.name}, for ${me.partner.name}.`} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Your details">
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate()
            }}
          >
            <Field label="Name">
              <Input value={name ?? me.user.name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={100} />
            </Field>
            <Field label="Phone">
              <Input value={phone ?? me.user.phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" maxLength={20} />
            </Field>
            <Field label="Email" hint="Your sign-in name. The company changes it for you if needed.">
              <Input value={me.user.email} disabled />
            </Field>
            <Button type="submit" loading={save.isPending} disabled={name === null && phone === null}>
              Save
            </Button>
          </form>
        </Panel>
        <Panel title="Password">
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              pw.mutate()
            }}
          >
            <Field label="Current password">
              <PasswordInput value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
            </Field>
            <Field label="New password" hint="At least 8 characters, with a letter and a number.">
              <PasswordInput value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required minLength={8} />
            </Field>
            <Button type="submit" loading={pw.isPending}>
              Change password
            </Button>
          </form>
        </Panel>
        <TwoFactorPanel />
      </div>
    </div>
  )
}

