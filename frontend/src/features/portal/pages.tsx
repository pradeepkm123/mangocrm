import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FileDown } from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { useSession } from '@/features/auth/session'
import { openPdf } from '@/features/billing/kit'
import { Button } from '@/components/ui/button'
import { Field, Input, PasswordInput } from '@/components/ui/form'
import { Badge, Empty, ErrorState, KV, PageHeader, Pagination, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { Back, Row, Table, Tile, money, th, usePage, type List } from './ui'

/** The vendor portal's pages. Money from the server is integer paise. */

type Bill = { id: string; number: string; billNo: string; date: string; dueDate: string | null; status: string; total: number; paid: number; balance: number; orderId: string | null; overdue?: boolean }
type OrderRow = { id: string; number: string; date: string; expectedAt: string | null; status: string; total: number; lines: number; received: 'all' | 'part' | 'none' }
type Payment = { id: string; amount: number; mode: string; reference: string; paidAt: string; bill: { id: string; number: string; billNo: string } | null }

const ORDER_STATUS: Record<string, [string, Tone]> = {
  open: ['Open', 'info'],
  partly_received: ['Partly received', 'warn'],
  received: ['Received', 'ok'],
  billed: ['Billed', 'ok'],
  cancelled: ['Cancelled', 'neutral'],
}
const BILL_TONE: Record<string, Tone> = { Unpaid: 'warn', 'Partially Paid': 'info', Paid: 'ok', Cancelled: 'neutral' }
const OrderBadge = ({ s }: { s: string }) => <Badge tone={ORDER_STATUS[s]?.[1] || 'neutral'}>{ORDER_STATUS[s]?.[0] || s}</Badge>
const BillBadge = ({ b }: { b: Pick<Bill, 'status' | 'overdue'> }) => (b.overdue ? <Badge tone="bad">Overdue</Badge> : <Badge tone={BILL_TONE[b.status] || 'neutral'}>{b.status}</Badge>)

function BillRows({ bills }: { bills: Bill[] }) {
  return (
    <Table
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
          <td className={`${th} text-dim`}>{fmtDate(b.date)}</td>
          <td className={`${th} text-dim`}>{fmtDate(b.dueDate)}</td>
          <td className={th}>
            <BillBadge b={b} />
          </td>
          <td className={`${th} text-right tabular-nums`}>{money(b.total)}</td>
          <td className={cn(th, 'text-right tabular-nums', b.balance > 0 && 'font-bold text-warn')}>{money(b.balance)}</td>
        </tr>
      ))}
    </Table>
  )
}

function OrderRows({ orders }: { orders: OrderRow[] }) {
  return (
    <Table
      head={
        <tr>
          <th className={th}>Order</th>
          <th className={th}>Date</th>
          <th className={th}>Wanted by</th>
          <th className={th}>Status</th>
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
          <td className={`${th} text-dim`}>{fmtDate(o.date)}</td>
          <td className={`${th} text-dim`}>{o.expectedAt ? fmtDate(o.expectedAt) : '—'}</td>
          <td className={th}>
            <OrderBadge s={o.status} />
          </td>
          <td className={`${th} text-right tabular-nums`}>{o.lines}</td>
          <td className={`${th} text-right tabular-nums`}>{money(o.total)}</td>
        </tr>
      ))}
    </Table>
  )
}

// ---------------------------------------------------------------------------------------------

type Summary = {
  purchased: number; paid: number; outstanding: number; bills: number; overdue: { count: number; amount: number }; openOrders: number; recentBills: Bill[]; recentOrders: OrderRow[]
  /** The credit this vendor gives the company, as the company recorded it on the vendor. */
  credit?: { days: number; limit: number; available: number | null }
}

export function PortalHome() {
  const q = useQuery({ queryKey: ['portal', 'summary'], queryFn: () => get<Summary>('/portal/vendor/summary') })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const s = q.data
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Overview" subtitle="Your orders, bills and payments with us, as we have them recorded." />
      <div className={cn('grid grid-cols-2 gap-3', s.credit && (s.credit.days || s.credit.limit) ? 'lg:grid-cols-5' : 'lg:grid-cols-4')}>
        <Tile label="Due to you" value={money(Math.max(0, s.outstanding))} tone={s.outstanding > 0 ? 'warn' : undefined} sub={s.outstanding < 0 ? `Advance with you ${money(-s.outstanding)}` : undefined} />
        <Tile label="Overdue" value={money(s.overdue.amount)} tone={s.overdue.count ? 'bad' : undefined} sub={s.overdue.count ? `${s.overdue.count} bill${s.overdue.count === 1 ? '' : 's'} past the pay-by date` : 'Nothing overdue'} />
        <Tile label="Open orders" value={s.openOrders} />
        <Tile label="Paid to you" value={money(s.paid)} sub={`Billed ${money(s.purchased)} on ${s.bills} bill${s.bills === 1 ? '' : 's'}`} />
        {s.credit && (s.credit.days || s.credit.limit) ? (
          <Tile
            label="Credit you give us"
            value={s.credit.limit ? money(s.credit.limit) : `${s.credit.days} days`}
            tone={s.credit.available !== null && s.credit.available < 0 ? 'bad' : undefined}
            sub={[s.credit.limit && s.credit.days ? `${s.credit.days} days to pay` : '', s.credit.available !== null ? (s.credit.available < 0 ? `${money(-s.credit.available)} over the limit` : `${money(s.credit.available)} still open`) : ''].filter(Boolean).join(' · ') || undefined}
          />
        ) : null}
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Panel title="Latest orders" actions={<Link to="/portal/orders" className="text-xs font-bold text-accent">All orders</Link>}>
          {s.recentOrders.length ? <OrderRows orders={s.recentOrders} /> : <Empty title="No orders yet">Purchase orders we send you show here.</Empty>}
        </Panel>
        <Panel title="Latest bills" actions={<Link to="/portal/bills" className="text-xs font-bold text-accent">All bills</Link>}>
          {s.recentBills.length ? <BillRows bills={s.recentBills} /> : <Empty title="No bills yet">Your bills show here once we record them.</Empty>}
        </Panel>
      </div>
    </div>
  )
}

export function PortalOrders() {
  const { page, setPage } = usePage()
  const q = useQuery({ queryKey: ['portal', 'orders', page], queryFn: () => get<List<OrderRow>>(`/portal/vendor/orders${qs({ page, limit: 25 })}`) })
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Purchase orders" subtitle="What we ordered from you and how much of it has arrived." />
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
  items: { id: string; name: string; hsn: string; unit: string; qty: number; unitPrice: number; gstRate: number; received: number }[]
  totals: { taxable: number; tax: number; grandTotal: number }
  receipts: { id: string; number: string; receivedAt: string; challanNo: string; items: { name: string; qty: number }[] }[]
  bills: Bill[]
}

export function PortalOrder() {
  const { id = '' } = useParams()
  const q = useQuery({ queryKey: ['portal', 'order', id], queryFn: () => get<OrderView>(`/portal/vendor/orders/${id}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const o = q.data
  return (
    <div className="page-in">
      <Back to="/portal/orders">Orders</Back>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-[26px] font-extrabold tracking-tight">{o.number}</h1>
        <OrderBadge s={o.status} />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Order" className="lg:col-span-2">
          <dl className="grid gap-4 sm:grid-cols-3">
            <KV k="Order date" v={fmtDate(o.date)} />
            <KV k="Wanted by" v={o.expectedAt ? fmtDate(o.expectedAt) : ''} />
            <KV k="Lines" v={o.lines} />
          </dl>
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
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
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
        <Panel title="Bills for this order">{o.bills.length ? <BillRows bills={o.bills} /> : <p className="text-[13px] text-dim">No bill recorded for this order yet.</p>}</Panel>
      </div>
    </div>
  )
}

export function PortalBills() {
  const { page, setPage } = usePage()
  const q = useQuery({ queryKey: ['portal', 'bills', page], queryFn: () => get<List<Bill>>(`/portal/vendor/bills${qs({ page, limit: 25 })}`) })
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Bills" subtitle="Your bills as we recorded them, with what is paid and what is still due." />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No bills yet" /> : (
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
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Bill" className="lg:col-span-2">
          <dl className="grid gap-4 sm:grid-cols-3">
            <KV k="Your bill no." v={b.billNo} />
            <KV k="Our reference" v={b.number} />
            <KV k="Bill date" v={fmtDate(b.date)} />
            <KV k="Pay by" v={fmtDate(b.dueDate)} />
            {b.orderId && <KV k="Purchase order" v={<Link className="hover:text-accent" to={`/portal/orders/${b.orderId}`}>Open the order</Link>} />}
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
                <td className={th}>{p.mode}</td>
                <td className={th}>{p.reference || '—'}</td>
                <td className={th}>{p.bill ? <Link className="font-semibold hover:text-accent" to={`/portal/bills/${p.bill.id}`}>{p.bill.billNo ? `Bill ${p.bill.billNo}` : p.bill.number}</Link> : <span className="text-dim">On account</span>}</td>
                <td className={`${th} text-right font-bold tabular-nums`}>{money(p.amount)}</td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </div>
  )
}

type Statement = {
  from: string | null
  to: string
  opening: number
  closing: number
  rows: { date: string; kind: 'purchase' | 'payment'; ref: string; refId: string | null; note: string; debit: number; credit: number; balance: number }[]
  totals: { debit: number; credit: number }
  company: { name: string }
}

export function PortalStatement() {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const q = useQuery({ queryKey: ['portal', 'statement', from, to], queryFn: () => get<Statement>(`/portal/vendor/statement${qs({ from: from || undefined, to: to || undefined })}`) })
  return (
    <div className="page-in">
      <PageHeader
        kicker="Partner portal"
        title="Statement"
        subtitle="Bills add to what is due to you; payments take it down."
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <Field label="From">
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
        }
      />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : (
        <Panel pad={false}>
          <div className="p-4">
            <Table
              min={640}
              head={
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Entry</th>
                  <th className={`${th} text-right`}>Bill</th>
                  <th className={`${th} text-right`}>Payment</th>
                  <th className={`${th} text-right`}>Due to you</th>
                </tr>
              }
            >
              <tr className="border-t border-line bg-s2/50">
                <td className={`${th} text-dim`}>{q.data.from ? fmtDate(q.data.from) : ''}</td>
                <td className={`${th} font-semibold`}>Opening balance</td>
                <td className={th} />
                <td className={th} />
                <td className={`${th} text-right font-semibold tabular-nums`}>{money(q.data.opening)}</td>
              </tr>
              {q.data.rows.map((r, n) => (
                <tr key={n} className="border-t border-line">
                  <td className={`${th} text-dim`}>{fmtDate(r.date)}</td>
                  <td className={th}>
                    {r.kind === 'purchase' && r.refId ? <Link className="font-semibold hover:text-accent" to={`/portal/bills/${r.refId}`}>{r.ref}</Link> : <span className="font-semibold">{r.ref}</span>}
                    {r.note && <span className="block text-xs text-faint">{r.note}</span>}
                  </td>
                  <td className={`${th} text-right tabular-nums`}>{r.debit ? money(r.debit) : ''}</td>
                  <td className={`${th} text-right tabular-nums`}>{r.credit ? money(r.credit) : ''}</td>
                  <td className={`${th} text-right tabular-nums`}>{money(r.balance)}</td>
                </tr>
              ))}
              <tr className="border-t border-line font-extrabold">
                <td className={th} />
                <td className={th}>Closing balance</td>
                <td className={`${th} text-right tabular-nums`}>{money(q.data.totals.debit)}</td>
                <td className={`${th} text-right tabular-nums`}>{money(q.data.totals.credit)}</td>
                <td className={`${th} text-right tabular-nums`}>{money(q.data.closing)}</td>
              </tr>
            </Table>
          </div>
        </Panel>
      )}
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
  const fail = (e: unknown) => toast.error((e as Error).message)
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
      <div className="grid gap-4 lg:grid-cols-2">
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
      </div>
    </div>
  )
}

