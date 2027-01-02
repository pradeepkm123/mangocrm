import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Boxes, KeyRound, Plus, Receipt, Search, Settings2, UserPlus } from 'lucide-react'
import { ApiError, get, patch, post, qs } from '@/lib/api'
import { fmtDate, toRupees } from '@/lib/utils'
import { CREDIT_DAYS_HINT, REMINDED_PARTNER, creditDaysText } from '@/lib/credit'
import { useAuth } from '@/store/auth'
import { MODES, rupeeInput } from '@/features/billing/kit'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Empty, ErrorState, KV, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { CouponBox, LinesEditor, draftOf, draftTotal, linesOut, linesProblem, portalCatalog, useCouponCheck, type Credit, type Draft, type OrderV, type RetailV, type Transfer } from '@/features/partners/trade'
import { Back, Can, Owed, Row, Table, WarrantyBadge, money, th, usePage, useTab, type List } from '../ui'
import { TransferRows } from './Overview'
import { MyReturns, OrderRows } from './Buying'
import { AddDealerDialog, DealerLoginsDialog, SentRequests } from './DealerAdd'
import { DealerBills, DealerStockDialog, type StockFigures } from './DealerView'
import { Worries } from '../stock-bits'

const fail = (e: unknown) => toast.error((e as Error).message)
type Dealer = {
  id: string; dealer: { id: string; name: string; code: string; status: string | null }; registeredByMe: boolean; active: boolean; endedAt: string | null
  creditDays: number; creditLimit: number; blockOverdue: boolean; credit: Credit
  /** What the dealer holds now (null: no longer this distributor's dealer). */
  stock: StockFigures | null
}
type RetailCustomer = { key: string; name: string; phone: string; email: string; address: string; bills: number; total: number; last: string }

/** A distributor sells to its dealers; a dealer bills its own customers. */
export function TradeSelling() {
  const kind = useAuth((s) => s.profile?.partner?.kind)
  return kind === 'distributor' ? <DistributorSelling /> : <DealerSelling />
}

// ------------------------------------------------------------------ a distributor

const DIST_TABS = ['sales', 'orders', 'returns', 'dealers', 'bills'] as const

function DistributorSelling() {
  const [tab, setTab] = useTab(DIST_TABS, 'sales')
  const [sale, setSale] = useState<{ order?: OrderV } | null>(null)
  return (
    <div className="page-in">
      <PageHeader
        kicker="Distributor portal"
        title="Selling"
        subtitle="Your bills to your dealers, their orders and returns, the credit you give each, their stock and their customers' bills."
        actions={
          <Can perm="selling.manage">
            <Button onClick={() => setSale({})}>
              <Plus className="h-4 w-4" /> New sale
            </Button>
          </Can>
        }
      />
      <Segmented className="mb-4" label="Selling" value={tab} onChange={setTab} options={[{ value: 'sales', label: 'Sales' }, { value: 'orders', label: 'Orders to me' }, { value: 'returns', label: 'Returns to me' }, { value: 'dealers', label: 'My dealers' }, { value: 'bills', label: "Dealers' bills" }]} />
      {tab === 'sales' ? <Sales /> : tab === 'orders' ? <OrdersToMe onBill={(order) => setSale({ order })} /> : tab === 'returns' ? <MyReturns side="to_me" /> : tab === 'dealers' ? <Dealers /> : <DealerBills />}
      <SaleDialog open={!!sale} order={sale?.order} onOpenChange={(o) => !o && setSale(null)} />
    </div>
  )
}

function Sales() {
  const { page, setPage } = usePage()
  const [state, setState] = useState('')
  const q = useQuery({ queryKey: ['portal', 'trade', 'sales', state, page], queryFn: () => get<List<Transfer>>(`/portal/trade/sales${qs({ state: state || undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  return (
    <>
      <Segmented className="mb-3" label="Shipment" value={state || 'all'} onChange={(v) => { setState(v === 'all' ? '' : v); setPage(1) }} options={[{ value: 'all', label: 'All' }, { value: 'packed', label: 'To dispatch' }, { value: 'dispatched', label: 'On the way' }, { value: 'received', label: 'Received' }]} />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No sales here">Bill a dealer with New sale.</Empty> : (
        <>
          <TransferRows list={q.data.items} side="sell" base="/portal/selling" />
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </>
  )
}

function OrdersToMe({ onBill }: { onBill: (o: OrderV) => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { page, setPage } = usePage()
  const q = useQuery({ queryKey: ['portal', 'trade', 'orders', 'to_me', page], queryFn: () => get<List<OrderV>>(`/portal/trade/orders${qs({ side: 'to_me', page, limit: 25 })}`), placeholderData: keepPreviousData })
  const decline = useMutation({ mutationFn: ({ o, note }: { o: OrderV; note: string }) => post(`/portal/trade/orders/${o.id}/decline`, { note }), onSuccess: () => { toast.success('Order declined; the dealer is told'); qc.invalidateQueries({ queryKey: ['portal', 'trade'] }) }, onError: fail })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows />
  if (!q.data.items.length) return <Empty title="No orders from your dealers" />
  return (
    <>
      <OrderRows
        list={q.data.items}
        who="buyer"
        actions={(o) =>
          o.state === 'sent' ? (
            <div className="flex justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={async () => { const c = await confirm({ title: `Decline order ${o.number}?`, reason: { label: 'Reason (the dealer sees it)', required: true }, confirm: 'Decline', danger: true }); if (c.ok && c.reason) decline.mutate({ o, note: c.reason }) }}>
                Decline
              </Button>
              <Button size="sm" onClick={() => onBill(o)}>
                <Receipt className="h-4 w-4" /> Bill it
              </Button>
            </div>
          ) : o.transferId ? (
            <Link to={`/portal/selling/${o.transferId}`} className="text-xs font-bold text-accent">
              Open the bill
            </Link>
          ) : null
        }
      />
      <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
    </>
  )
}

/** Order lines as editable drafts, priced from the catalogue (the distributor can change the price). */
async function draftsOfOrder(o: OrderV): Promise<Draft[]> {
  return Promise.all(
    o.lines.map(async (l) => {
      const hit = (await portalCatalog(l.name).catch(() => [])).find((p) => p.id === l.productId)
      return draftOf(hit || { id: l.productId, name: l.name, price: 0, gstRate: 18 }, l.qty)
    }),
  )
}

function CreditNote({ c }: { c: Credit }) {
  return (
    <p className={`rounded-lg px-3 py-2 text-xs ${c.blocked ? 'bg-[color-mix(in_srgb,var(--bad)_10%,transparent)] font-semibold text-bad' : 'bg-s2 text-dim'}`}>
      {c.outstanding < 0 ? `In credit with you by ${money(-c.outstanding)}` : `Owes you ${money(c.outstanding)}`}
      {c.creditLimit ? ` of a ${money(c.creditLimit)} limit` : ' (no limit set)'}
      {c.creditDays ? ` · ${c.creditDays} days to pay` : ''}
      {c.overdue.n ? ` · ${c.overdue.n} overdue (${money(c.overdue.amount)})` : ''}
      {c.why ? `. ${c.why}.` : ''}
    </p>
  )
}

function SaleDialog({ open, order, onOpenChange }: { open: boolean; order?: OrderV; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const dealers = useQuery({ queryKey: ['portal', 'trade', 'dealers'], queryFn: () => get<{ items: Dealer[] }>('/portal/trade/dealers'), enabled: open })
  const [buyer, setBuyer] = useState('')
  const [rows, setRows] = useState<Draft[]>([])
  const [note, setNote] = useState('')
  const [blocked, setBlocked] = useState<string | null>(null)
  const [override, setOverride] = useState(false)
  const [reason, setReason] = useState('')
  // A coupon the company made, once you agreed to it (Rewards › My Coupons); the dealer's order may carry one.
  const coupon = useCouponCheck('/portal/rewards/coupons/check', buyer, linesOut(rows), rows.length > 0 && !linesProblem(rows))
  const { reset: resetCoupon } = coupon
  useEffect(() => {
    if (!open) return
    setBuyer(order?.buyer.id || '')
    setRows([])
    setNote('')
    setBlocked(null)
    setOverride(false)
    setReason('')
    resetCoupon(order?.couponCode || '')
    if (order) void draftsOfOrder(order).then(setRows)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order])
  const active = (dealers.data?.items || []).filter((d) => d.active)
  const link = active.find((d) => d.dealer.id === buyer)
  const problem = !buyer ? 'Choose the dealer' : linesProblem(rows, { stock: true }) || coupon.problem
  const m = useMutation({
    mutationFn: () =>
      post<Transfer>('/portal/trade/sales', {
        buyerId: buyer, lines: linesOut(rows), note: note || undefined, ...(order ? { orderId: order.id } : {}), couponCode: coupon.code,
        ...(override ? { overrideCredit: true, overrideReason: reason || undefined } : {}),
      }),
    onSuccess: (t) => {
      toast.success(`${t.number} billed to ${t.buyer.name}. Dispatch it when it is packed.`)
      qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
      onOpenChange(false)
    },
    onError: (e) => (e instanceof ApiError && e.code === 'CREDIT_LIMIT' ? setBlocked(e.message) : fail(e)),
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-3xl"
      title={order ? `Bill order ${order.number}` : 'New sale to a dealer'}
      description="Billed from your stock at your price. The goods are kept for this sale until you dispatch them."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!!problem || (!!blocked && !override)} loading={m.isPending} onClick={() => m.mutate()}>
            Bill {rows.length ? money(coupon.total ?? draftTotal(rows)) : ''}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Dealer">
          <Select value={buyer} onChange={(e) => { setBuyer(e.target.value); setBlocked(null); setOverride(false) }} disabled={!!order}>
            <option value="">Choose a dealer…</option>
            {active.map((d) => (
              <option key={d.dealer.id} value={d.dealer.id}>
                {d.dealer.name}
              </option>
            ))}
          </Select>
        </Field>
        {link && <CreditNote c={link.credit} />}
        <LinesEditor rows={rows} onChange={(r) => { setRows(r); setBlocked(null) }} search={portalCatalog} stock quote={buyer ? { path: '/portal/pricing/quote', buyerId: buyer } : null} />
        {rows.length > 0 && <CouponBox c={coupon} hint="A company coupon you agreed to in Rewards › My Coupons: its discount comes off the bill before GST." />}
        <Field label="Note (optional)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
        {problem && rows.length > 0 && <p className="text-xs font-semibold text-warn">{problem}</p>}
        {blocked && (
          <div className="rounded-xl border border-[color-mix(in_srgb,var(--bad)_40%,transparent)] p-3">
            <p className="text-[13px] font-semibold text-bad">{blocked}</p>
            <Checkbox className="mt-2" checked={override} onChange={setOverride} label="Sell anyway: I accept the risk" />
            {override && <Input className="mt-2" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Why (kept with the sale)" aria-label="Why you sell beyond the credit terms" />}
          </div>
        )}
      </div>
    </Dialog>
  )
}

function Dealers() {
  const q = useQuery({ queryKey: ['portal', 'trade', 'dealers'], queryFn: () => get<{ items: Dealer[] }>('/portal/trade/dealers') })
  const [edit, setEdit] = useState<Dealer | null>(null)
  const [adding, setAdding] = useState(false)
  const [logins, setLogins] = useState<{ id: string; name: string } | null>(null)
  const [stock, setStock] = useState<{ id: string; name: string } | null>(null)
  const bar = (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <p className="flex-1 text-[13px] text-dim">Each dealer has one distributor. Register new dealers yourself, or ask one with no distributor to join you.</p>
      <Button variant="secondary" onClick={() => setAdding(true)}>
        <UserPlus className="h-4 w-4" /> Add a dealer
      </Button>
    </div>
  )
  const dialogs = (
    <>
      <AddDealerDialog open={adding} onOpenChange={setAdding} />
      <DealerLoginsDialog dealer={logins} onOpenChange={(o) => !o && setLogins(null)} />
      <DealerStockDialog dealer={stock} onOpenChange={(o) => !o && setStock(null)} />
      <TermsDialog d={edit} onOpenChange={(o) => !o && setEdit(null)} />
    </>
  )
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows />
  if (!q.data.items.length)
    return (
      <>
        {bar}
        <Empty title="No dealers yet">Add a dealer, or the company links one to you.</Empty>
        <SentRequests />
        {dialogs}
      </>
    )
  return (
    <>
      {bar}
      <Table
        min={860}
        stack
        head={
          <tr>
            <th className={th}>Dealer</th>
            <th className={`${th} text-right`} title="What it can sell now, of what it holds">Stock (free / held)</th>
            <th className={`${th} text-right`}>Owes you</th>
            <th className={`${th} text-right`}>Overdue</th>
            <th className={`${th} text-right`}>Credit limit</th>
            <th className={`${th} text-right`}>Days</th>
            <th className={th} />
          </tr>
        }
      >
        {q.data.items.map((d) => (
          <tr key={d.id} className="border-t border-line">
            <td className={th}>
              <b>{d.dealer.name}</b> {d.dealer.code && <span className="text-xs font-semibold text-faint">{d.dealer.code}</span>}
              {!d.active && <span className="block text-xs text-faint">No longer your dealer{d.endedAt ? ` since ${fmtDate(d.endedAt)}` : ''}: you can still collect what it owes</span>}
              {d.active && d.registeredByMe && <span className="block text-xs text-dim">Registered by you</span>}
              {d.active && d.blockOverdue && <span className="block text-xs text-dim">Overdue stops new credit</span>}
            </td>
            <td className={`${th} text-right tabular-nums`} data-label="Stock">
              {d.stock && (d.stock.balance > 0 || d.stock.incoming > 0 || d.stock.low > 0 || d.stock.out > 0) ? (
                <>
                  <b>{d.stock.available}</b> <span className="text-dim">/ {d.stock.balance}</span>
                  {d.stock.incoming > 0 && <span className="block text-xs text-dim">{d.stock.incoming} on the way</span>}
                  {(d.stock.low > 0 || d.stock.out > 0) && <span className="mt-0.5 flex justify-end"><Worries low={d.stock.low} out={d.stock.out} /></span>}
                </>
              ) : (
                <span className="text-faint">—</span>
              )}
            </td>
            <td className={`${th} text-right font-bold tabular-nums`} data-label="Owes you"><Owed p={d.credit.outstanding} /></td>
            <td className={`${th} text-right tabular-nums ${d.credit.overdue.n ? 'font-bold text-bad' : 'text-faint'}`} data-label="Overdue">{d.credit.overdue.n ? money(d.credit.overdue.amount) : '—'}</td>
            <td className={`${th} text-right tabular-nums`} data-label="Credit limit">{d.creditLimit ? money(d.creditLimit) : '—'}</td>
            <td className={`${th} text-right tabular-nums`} data-label="Days">{d.creditDays || '—'}</td>
            <td className={`${th} whitespace-nowrap text-right`}>
              {d.active && (
                <Button size="sm" variant="ghost" onClick={() => setStock(d.dealer)}>
                  <Boxes className="h-4 w-4" /> Stock
                </Button>
              )}
              {d.active && d.registeredByMe && (
                <Button size="sm" variant="ghost" onClick={() => setLogins(d.dealer)}>
                  <KeyRound className="h-4 w-4" /> Logins
                </Button>
              )}
              {d.active && (
                <Button size="sm" variant="ghost" onClick={() => setEdit(d)}>
                  <Settings2 className="h-4 w-4" /> Terms
                </Button>
              )}
            </td>
          </tr>
        ))}
      </Table>
      <SentRequests />
      {dialogs}
    </>
  )
}

function TermsDialog({ d, onOpenChange }: { d: Dealer | null; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [v, setV] = useState({ creditDays: '', creditLimit: '', blockOverdue: false, reason: '' })
  useEffect(() => {
    if (d) setV({ creditDays: d.creditDays ? creditDaysText(d.creditDays) : '', creditLimit: d.creditLimit ? toRupees(d.creditLimit) : '', blockOverdue: d.blockOverdue, reason: '' })
  }, [d])
  const m = useMutation({
    mutationFn: () => patch(`/portal/trade/dealers/${d!.id}`, { creditDays: Number(v.creditDays || 0), creditLimit: Number(v.creditLimit || 0), blockOverdue: v.blockOverdue, reason: v.reason.trim() || undefined }),
    onSuccess: () => {
      toast.success('Credit terms saved')
      qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
      onOpenChange(false)
    },
    onError: fail,
  })
  return (
    <Dialog
      open={!!d}
      onOpenChange={onOpenChange}
      title={`Credit for ${d?.dealer.name || ''}`}
      description="New sales beyond these terms ask you to confirm before they are billed."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={m.isPending} onClick={() => m.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Days to pay" hint={`${CREDIT_DAYS_HINT}. Sets each sale's due date`}>
          <Input inputMode="numeric" value={v.creditDays} onChange={(e) => setV({ ...v, creditDays: creditDaysText(e.target.value) })} autoFocus />
        </Field>
        <Field label="Credit limit (₹)" hint="0 = no limit">
          <Input inputMode="decimal" value={v.creditLimit} onChange={(e) => setV({ ...v, creditLimit: rupeeInput(e.target.value) })} />
        </Field>
        <p className="text-xs text-dim sm:col-span-2">{REMINDED_PARTNER}</p>
        <Field className="sm:col-span-2">
          <Checkbox checked={v.blockOverdue} onChange={(blockOverdue) => setV({ ...v, blockOverdue })} label="An overdue sale stops new credit until it is paid" />
        </Field>
        <Field className="sm:col-span-2" label="Why (optional)" hint="Kept with the change in the account's credit history">
          <Input value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} maxLength={300} />
        </Field>
      </div>
    </Dialog>
  )
}

// ------------------------------------------------------------------ a dealer

const DEALER_TABS = ['retail', 'customers'] as const

function DealerSelling() {
  const [tab, setTab] = useTab(DEALER_TABS, 'retail')
  const [adding, setAdding] = useState(false)
  return (
    <div className="page-in">
      <PageHeader
        kicker="Dealer portal"
        title="Selling"
        subtitle="Bills to your customers. A sold unit's warranty starts on the day of the sale."
        actions={
          <Can perm="selling.manage">
            <Button onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" /> New bill
            </Button>
          </Can>
        }
      />
      <Segmented className="mb-4" label="Selling" value={tab} onChange={setTab} options={[{ value: 'retail', label: 'Bills' }, { value: 'customers', label: 'Customers' }]} />
      {tab === 'retail' ? <RetailList /> : <Customers />}
      <RetailDialog open={adding} onOpenChange={setAdding} />
    </div>
  )
}

function RetailList() {
  const { page, setPage } = usePage()
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 300)
    return () => clearTimeout(t)
  }, [q])
  const r = useQuery({ queryKey: ['portal', 'trade', 'retail', dq, page], queryFn: () => get<List<RetailV>>(`/portal/trade/retail${qs({ q: dq || undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  return (
    <>
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
        <Input className="pl-9" value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} placeholder="Search bill no., customer, phone or a serial number" aria-label="Search bills" />
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? <Empty title="No bills here">Bill a customer with New bill.</Empty> : (
        <>
          <Table
            min={620}
            head={
              <tr>
                <th className={th}>Bill</th>
                <th className={th}>Customer</th>
                <th className={th}>Items</th>
                <th className={`${th} text-right`}>Total</th>
                <th className={`${th} text-right`}>Paid</th>
              </tr>
            }
          >
            {r.data.items.map((s) => (
              <tr key={s.id} className="border-t border-line">
                <td className={th}>
                  <Link to={`/portal/selling/retail/${s.id}`} className="font-bold hover:text-accent">
                    {s.number}
                  </Link>
                  <span className="block text-xs text-faint">{fmtDate(s.date)}</span>
                </td>
                <td className={th}>
                  {s.customer.name}
                  {s.customer.phone && <span className="block text-xs text-dim">{s.customer.phone}</span>}
                </td>
                <td className={`${th} text-[12.5px]`}>{s.lines.map((l) => `${l.name} × ${l.qty}`).join(', ')}</td>
                <td className={`${th} text-right tabular-nums`}>{money(s.total)}</td>
                <td className={`${th} text-right tabular-nums ${s.paid < s.total ? 'font-bold text-warn' : 'text-dim'}`}>{money(s.paid)}</td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
        </>
      )}
    </>
  )
}

function RetailDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [c, setC] = useState({ name: '', phone: '', email: '', address: '' })
  const [rows, setRows] = useState<Draft[]>([])
  const [paid, setPaid] = useState('')
  const [mode, setMode] = useState('Cash')
  const [note, setNote] = useState('')
  useEffect(() => {
    if (!open) return
    setC({ name: '', phone: '', email: '', address: '' })
    setRows([])
    setPaid('')
    setMode('Cash')
    setNote('')
  }, [open])
  const total = draftTotal(rows)
  const problem = c.name.trim().length < 2 ? 'Enter the customer name' : linesProblem(rows, { stock: true })
  const m = useMutation({
    mutationFn: () =>
      post<RetailV>('/portal/trade/retail', {
        customer: Object.fromEntries(Object.entries(c).map(([k, x]) => [k, x.trim()]).filter(([, x]) => x)),
        lines: linesOut(rows), ...(paid !== '' ? { paid: Number(paid) } : {}), mode, note: note || undefined,
      }),
    onSuccess: (s) => {
      const started = s.warranties.filter((w) => w.state === 'active').length
      toast.success(`${s.number} saved${started ? `; warranty started on ${started} unit${started === 1 ? '' : 's'}` : ''}`)
      qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
      onOpenChange(false)
    },
    onError: fail,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-3xl"
      title="New bill to a customer"
      description="The goods leave your stock. Give each unit's serial number so its warranty is recorded against this customer."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!!problem} loading={m.isPending} onClick={() => m.mutate()}>
            Save bill {rows.length ? money(total) : ''}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Customer name">
            <Input value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} maxLength={120} autoFocus />
          </Field>
          <Field label="Phone">
            <Input value={c.phone} onChange={(e) => setC({ ...c, phone: e.target.value })} inputMode="tel" maxLength={20} />
          </Field>
          <Field label="Email">
            <Input type="email" value={c.email} onChange={(e) => setC({ ...c, email: e.target.value })} maxLength={160} />
          </Field>
          <Field label="Address">
            <Input value={c.address} onChange={(e) => setC({ ...c, address: e.target.value })} maxLength={300} />
          </Field>
        </div>
        <LinesEditor rows={rows} onChange={setRows} search={portalCatalog} stock />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Paid now (₹)" hint="Empty = paid in full">
            <Input inputMode="decimal" value={paid} onChange={(e) => setPaid(rupeeInput(e.target.value))} placeholder={total ? toRupees(total) : ''} />
          </Field>
          <Field label="Mode">
            <Select value={mode} onChange={(e) => setMode(e.target.value)}>
              {MODES.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </Select>
          </Field>
          <Field label="Note">
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </Field>
        </div>
        {problem && (rows.length > 0 || c.name) && <p className="text-xs font-semibold text-warn">{problem}</p>}
      </div>
    </Dialog>
  )
}

export function TradeRetailPage() {
  const { id = '' } = useParams()
  const q = useQuery({ queryKey: ['portal', 'trade', 'retail', 'one', id], queryFn: () => get<RetailV>(`/portal/trade/retail/${id}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const s = q.data
  return (
    <div className="page-in">
      <Back to="/portal/selling">Selling</Back>
      <h1 className="mb-4 text-[26px] font-extrabold tracking-tight">{s.number}</h1>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="Customer" className="lg:col-span-2">
          <dl className="grid gap-4 sm:grid-cols-3">
            <KV k="Name" v={s.customer.name} />
            <KV k="Phone" v={s.customer.phone} />
            <KV k="Email" v={s.customer.email} />
            <KV k="Address" v={s.customer.address} />
            <KV k="Date" v={fmtDate(s.date)} />
            <KV k="Paid by" v={s.mode} />
          </dl>
        </Panel>
        <Panel title="Amounts">
          <dl className="space-y-1.5 text-[13.5px]">
            <Row k="Taxable value" v={s.taxable} />
            <Row k="GST" v={s.tax} />
            <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold">
              <dt>Total</dt>
              <dd className="tabular-nums">{money(s.total)}</dd>
            </div>
            <Row k="Paid" v={s.paid} />
          </dl>
        </Panel>
      </div>
      <Panel title="Items" className="mt-4">
        <Table
          head={
            <tr>
              <th className={th}>Item</th>
              <th className={`${th} text-right`}>Qty</th>
              <th className={`${th} text-right`}>Rate</th>
              <th className={`${th} text-right`}>Amount</th>
            </tr>
          }
        >
          {/* A bill may have one product on two lines (the API takes them; this page only shows them): keyed by line. */}
          {s.lines.map((l, i) => (
            <tr key={`${l.productId}:${i}`} className="border-t border-line align-top">
              <td className={th}>
                <b>{l.name}</b>
                {l.serials.length > 0 && <span className="mt-1 block font-mono text-[11.5px] text-dim">{l.serials.join(', ')}</span>}
              </td>
              <td className={`${th} text-right tabular-nums`}>{l.qty}</td>
              <td className={`${th} text-right tabular-nums`}>{money(l.rate)}</td>
              <td className={`${th} text-right font-semibold tabular-nums`}>{money(l.total)}</td>
            </tr>
          ))}
        </Table>
      </Panel>
      {s.warranties.length > 0 && (
        <Panel title="Warranty" className="mt-4">
          <ul className="divide-y divide-line">
            {s.warranties.map((w) => (
              <li key={w.serial} className="flex flex-wrap items-center gap-3 py-2.5 text-[13.5px]">
                <span className="font-mono text-[12.5px] font-bold">{w.serial}</span>
                <span className="text-dim">{w.name}</span>
                <span className="ml-auto">
                  <WarrantyBadge w={w} />
                </span>
                {w.startedBy === 'grace' && <span className="w-full text-xs text-dim">Started before the sale, when the grace period ended</span>}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  )
}

function Customers() {
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 300)
    return () => clearTimeout(t)
  }, [q])
  const r = useQuery({ queryKey: ['portal', 'trade', 'customers', dq], queryFn: () => get<{ items: RetailCustomer[] }>(`/portal/trade/customers${qs({ q: dq || undefined })}`), placeholderData: keepPreviousData })
  return (
    <>
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
        <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or phone" aria-label="Search customers" />
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? <Empty title="No customers yet">Customers you bill show here.</Empty> : (
        <Table
          head={
            <tr>
              <th className={th}>Customer</th>
              <th className={th}>Last bill</th>
              <th className={`${th} text-right`}>Bills</th>
              <th className={`${th} text-right`}>Bought</th>
            </tr>
          }
        >
          {r.data.items.map((x) => (
            <tr key={x.key} className="border-t border-line">
              <td className={th}>
                <b>{x.name}</b>
                <span className="block text-xs text-dim">{[x.phone, x.email, x.address].filter(Boolean).join(' · ')}</span>
              </td>
              <td className={`${th} text-dim`}>{fmtDate(x.last)}</td>
              <td className={`${th} text-right tabular-nums`}>{x.bills}</td>
              <td className={`${th} text-right font-semibold tabular-nums`}>{money(x.total)}</td>
            </tr>
          ))}
        </Table>
      )}
    </>
  )
}
