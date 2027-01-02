import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FileDown, Plus, X } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { openPdf } from '@/features/billing/kit'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Pagination, SkeletonRows, type Tone } from '@/components/ui/misc'
import { LinesEditor, linesOut, linesProblem, portalCatalog, type Draft, type OrderV, type ReturnV, type Transfer } from '@/features/partners/trade'
import { Can, Owed, ReturnBadge, Table, TradeOrderBadge, money, th, usePage, useTab, type List } from '../ui'
import { TransferRows } from './Overview'
import { DealerRequests } from './DealerAdd'
import { usePortalCoupons } from './RewardCoupons'

const fail = (e: unknown) => toast.error((e as Error).message)
const TABS = ['purchases', 'orders', 'returns', 'bills', 'suppliers'] as const

type Supplier = {
  id: string; name: string; owed: number; creditLimit: number; creditDays: number; available: number | null; overdue: { count: number; amount: number }
  /** A distributor: its code; whether it is the dealer's assigned one (else one it still owes); how to reach it. */
  code?: string; assigned?: boolean; phone?: string; email?: string; city?: string
  /** The company, for a dealer it has approved no credit for: it pays the full amount. */
  payInFull?: boolean
}
type CompanyBill = { id: string; type: 'invoice' | 'credit_note'; number: string; date: string; dueDate: string | null; status: string; total: number; paid: number; credited: number; balance: number; overdue: boolean; transferId: string | null; creditFor: { kind: 'return' | 'shortage'; number: string } | null }

/** What the partner buys: shipments to it, its orders and returns, the company's bills, and (a dealer) its suppliers. */
export function TradeBuying() {
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const [tab, setTab] = useTab(TABS, 'purchases')
  const shown = tab === 'suppliers' && kind !== 'dealer' ? 'purchases' : tab
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Buying" subtitle="Stock billed to you, what you ordered, what you sent back and the company's bills." />
      <Segmented
        className="mb-4"
        label="Buying"
        value={shown}
        onChange={setTab}
        options={[
          { value: 'purchases', label: 'Purchases' },
          { value: 'orders', label: 'My orders' },
          { value: 'returns', label: 'Returns' },
          { value: 'bills', label: 'Company bills' },
          ...(kind === 'dealer' ? [{ value: 'suppliers' as const, label: 'Suppliers' }] : []),
        ]}
      />
      {shown === 'purchases' ? <Purchases /> : shown === 'orders' ? <MyOrders /> : shown === 'returns' ? <MyReturns side="mine" /> : shown === 'bills' ? <CompanyBills /> : <Suppliers />}
    </div>
  )
}

/** A dealer's suppliers: the company, its one distributor (with how to reach it), and requests to join one. */
function Suppliers() {
  const q = useQuery({ queryKey: ['portal', 'trade', 'suppliers'], queryFn: () => get<{ items: Supplier[] }>('/portal/trade/suppliers') })
  const assigned = q.data?.items.find((s) => s.assigned)
  return (
    <>
      <DealerRequests />
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <SkeletonRows />
      ) : (
        <>
          {!assigned && <p className="mb-3 text-[13px] text-dim">You have no distributor: you buy from the company. A distributor can ask you to join it, and the company can assign one.</p>}
          <Table
            min={720}
            head={
              <tr>
                <th className={th}>Supplier</th>
                <th className={th}>Contact</th>
                <th className={`${th} text-right`}>You owe</th>
                <th className={`${th} text-right`}>Credit</th>
              </tr>
            }
          >
            {q.data.items.map((s) => (
              <tr key={s.id} className="border-t border-line">
                <td className={th}>
                  <b>{s.name}</b> {s.code && <span className="text-xs text-faint">{s.code}</span>}
                  <span className="block text-xs text-dim">{s.id === 'company' ? 'The company: you can always buy from it' : s.assigned ? 'Your distributor' : 'Your former distributor: pay what you owe it'}</span>
                </td>
                <td className={`${th} text-[12.5px]`}>
                  {s.phone || s.email ? (
                    <>
                      {s.phone && <a className="block hover:underline" href={`tel:${s.phone}`}>{s.phone}</a>}
                      {s.email && <a className="block text-dim hover:underline" href={`mailto:${s.email}`}>{s.email}</a>}
                      {s.city && <span className="block text-faint">{s.city}</span>}
                    </>
                  ) : (
                    <span className="text-faint">—</span>
                  )}
                </td>
                <td className={`${th} text-right tabular-nums`}>
                  <b className={s.overdue.amount ? 'text-bad' : ''}><Owed p={s.owed} /></b>
                  {s.overdue.amount > 0 && <span className="block text-xs text-bad">{money(s.overdue.amount)} overdue</span>}
                </td>
                <td className={`${th} text-right text-[12.5px] tabular-nums`}>
                  {s.payInFull ? (
                    <>
                      <b>No credit yet</b>
                      <span className="block text-xs text-dim">You pay in full. <Link to="/portal/credit" className="font-bold text-accent">Ask for credit</Link></span>
                    </>
                  ) : s.creditLimit ? `${money(s.creditLimit)} · ${s.creditDays} days` : s.creditDays ? `${s.creditDays} days` : '—'}
                  {s.available != null && <span className="block text-xs text-dim">{money(Math.max(0, s.available))} left</span>}
                </td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </>
  )
}

function Purchases() {
  const { page, setPage } = usePage()
  const [state, setState] = useState('')
  const q = useQuery({ queryKey: ['portal', 'trade', 'purchases', state, page], queryFn: () => get<List<Transfer>>(`/portal/trade/purchases${qs({ state: state || undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  return (
    <>
      <Segmented
        className="mb-3"
        label="Shipment"
        value={state || 'all'}
        onChange={(v) => { setState(v === 'all' ? '' : v); setPage(1) }}
        options={[
          { value: 'all', label: 'All' },
          { value: 'dispatched', label: 'On the way' },
          { value: 'packed', label: 'Being packed' },
          { value: 'received', label: 'Received' },
        ]}
      />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No purchases here" /> : (
        <>
          <TransferRows list={q.data.items} side="buy" base="/portal/buying" />
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </>
  )
}

export function OrderRows({ list, actions, who }: { list: OrderV[]; actions?: (o: OrderV) => React.ReactNode; who: 'seller' | 'buyer' }) {
  return (
    <Table
      min={640}
      head={
        <tr>
          <th className={th}>Order</th>
          <th className={th}>{who === 'seller' ? 'To' : 'From'}</th>
          <th className={th}>Items</th>
          <th className={th}>Status</th>
          <th className={`${th} text-right`} />
        </tr>
      }
    >
      {list.map((o) => (
        <tr key={o.id} className="border-t border-line align-top">
          <td className={th}>
            <b>{o.number}</b>
            <span className="block text-xs text-faint">{fmtDate(o.createdAt)}</span>
          </td>
          <td className={th}>{who === 'seller' ? o.seller.name : o.buyer.name}</td>
          <td className={th}>
            <span className="text-[12.5px]">{o.lines.map((l) => `${l.name} × ${l.qty}`).join(', ')}</span>
            {o.couponCode && <span className="mt-0.5 block text-xs font-semibold text-accent">Coupon {o.couponCode}</span>}
            {o.note && <span className="block text-xs text-dim">“{o.note}”</span>}
            {o.decidedNote && <span className="block text-xs font-semibold text-bad">{o.decidedNote}</span>}
          </td>
          <td className={th}>
            <TradeOrderBadge s={o.state} />
          </td>
          <td className={`${th} text-right`}>{actions?.(o)}</td>
        </tr>
      ))}
    </Table>
  )
}

function MyOrders() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { page, setPage } = usePage()
  const [adding, setAdding] = useState(false)
  const q = useQuery({ queryKey: ['portal', 'trade', 'orders', 'mine', page], queryFn: () => get<List<OrderV>>(`/portal/trade/orders${qs({ side: 'mine', page, limit: 25 })}`), placeholderData: keepPreviousData })
  const cancel = useMutation({ mutationFn: (o: OrderV) => post(`/portal/trade/orders/${o.id}/cancel`), onSuccess: () => { toast.success('Order cancelled'); qc.invalidateQueries({ queryKey: ['portal', 'trade'] }) }, onError: fail })
  return (
    <>
      <Can perm="buying.manage">
        <div className="mb-3 flex justify-end">
          <Button onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> New order
          </Button>
        </div>
      </Can>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No orders yet">Ask for stock with a new order; you are told when it is billed.</Empty> : (
        <>
          <OrderRows
            list={q.data.items}
            who="seller"
            actions={(o) =>
              o.state === 'sent' ? (
                <Button size="sm" variant="ghost" onClick={async () => { if ((await confirm({ title: `Cancel order ${o.number}?`, confirm: 'Cancel order', danger: true })).ok) cancel.mutate(o) }}>
                  <X className="h-4 w-4" /> Cancel
                </Button>
              ) : o.transferId ? (
                <Link to={`/portal/buying/${o.transferId}`} className="text-xs font-bold text-accent">
                  Open the bill
                </Link>
              ) : null
            }
          />
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
      <NewOrderDialog open={adding} onOpenChange={setAdding} />
    </>
  )
}

/** A distributor orders from the company; a dealer from the company or one of its distributors. */
function NewOrderDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const sup = useQuery({ queryKey: ['portal', 'trade', 'suppliers'], queryFn: () => get<{ items: Supplier[] }>('/portal/trade/suppliers'), enabled: open })
  const [seller, setSeller] = useState('company')
  const [rows, setRows] = useState<Draft[]>([])
  const [note, setNote] = useState('')
  const [coupon, setCoupon] = useState('')
  // Coupons it may use (Partner Rewards): with the company, or with its distributor once that agreed.
  const mine = usePortalCoupons(open)
  useEffect(() => {
    if (open) {
      setSeller('company')
      setRows([])
      setNote('')
      setCoupon('')
    }
  }, [open])
  const usable = (mine.data?.coupons || []).filter((c) => c.state === 'active' && !c.lockedTo && (seller === 'company' ? c.withCompany : !!c.withDistributor))
  useEffect(() => {
    if (coupon && !usable.some((c) => c.code === coupon)) setCoupon('')
  }, [seller, coupon, usable])
  // The company and the one assigned distributor (one it bought from before can only be paid).
  const orderable = (sup.data?.items || []).filter((x) => x.id === 'company' || x.assigned !== false)
  const problem = linesProblem(rows, { rates: false, serials: false })
  const m = useMutation({
    mutationFn: () => post<OrderV>('/portal/trade/orders', { ...(seller !== 'company' ? { sellerId: seller } : {}), lines: linesOut(rows, { rates: false, serials: false }), note: note || undefined, ...(coupon ? { couponCode: coupon } : {}) }),
    onSuccess: (o) => {
      toast.success(`Order ${o.number} sent to ${o.seller.name}`)
      qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
      onOpenChange(false)
    },
    onError: fail,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-2xl"
      title="New order"
      description="Ask for stock. Your supplier bills it from its own stock, at its own prices, and you are told."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!!problem} loading={m.isPending} onClick={() => m.mutate()}>
            Send order
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {kind === 'dealer' && orderable.length > 1 && (
          <Field label="Order from">
            <Select value={seller} onChange={(e) => setSeller(e.target.value)}>
              {orderable.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <LinesEditor rows={rows} onChange={setRows} search={portalCatalog} rates={false} serials={false} />
        {usable.length > 0 && (
          <Field label="Coupon (optional)" hint="Your supplier applies it on the bill, where the prices give its discount (before GST).">
            <Select value={coupon} onChange={(e) => setCoupon(e.target.value)}>
              <option value="">No coupon</option>
              {usable.map((c) => (
                <option key={c.id} value={c.code}>
                  {c.code} · {c.offer}{c.minValue ? ` · on ${money(c.minValue)}+` : ''}{c.purchases === 'credit' ? ' · credit purchases only' : c.purchases === 'full' ? ' · paid in full only' : ''}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Note (optional)">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="When you need it, delivery address, anything else" />
        </Field>
        {problem && rows.length > 0 && <p className="text-xs font-semibold text-warn">{problem}</p>}
      </div>
    </Dialog>
  )
}

/** A shortage reported at the receipt (J3), as its buyer or its seller sees it. */
const SHORTAGE: Record<'buyer' | 'seller', Record<string, [string, Tone]>> = {
  buyer: { requested: ['Waiting for the seller', 'info'], accepted: ['Credited', 'ok'], declined: ['Seller says delivered', 'bad'] },
  seller: { requested: ['To decide', 'warn'], accepted: ['Credited', 'ok'], declined: ['Said delivered', 'neutral'] },
}
export const ShortageBadge = ({ s, reader }: { s: string; reader: 'buyer' | 'seller' }) => <Badge tone={SHORTAGE[reader][s]?.[1] || 'neutral'}>{SHORTAGE[reader][s]?.[0] || s}</Badge>

/** Where a return or a shortage stands, for whoever reads it. */
export const ReturnState = ({ r, reader }: { r: { kind?: string; state: string }; reader: 'buyer' | 'seller' }) =>
  r.kind === 'shortage' ? <ShortageBadge s={r.state} reader={reader} /> : <ReturnBadge s={r.state} />

const itemsOf = (r: ReturnV) => {
  const n = r.lines.reduce((a, l) => a + l.qty, 0)
  return `${n} item${n === 1 ? '' : 's'}`
}

/**
 * The seller's two answers to a shortage (J3): credit it (`credit` says what that does for this
 * seller), or say it was delivered, with why, which the buyer sees; the goods then count as received.
 * Units found in the company's stock since (`r.found`, staff only) were not delivered: they are
 * credited either way, and a note of nothing else can only be credited.
 */
export function ShortageDecide({ r, credit, busy, onDecide }: { r: ReturnV; credit: string; busy: boolean; onDecide: (accept: boolean, note?: string) => void }) {
  const confirm = useConfirm()
  const found = r.found || []
  const items = r.lines.reduce((a, l) => a + l.qty, 0)
  const allFound = found.length > 0 && found.length >= items
  const rest = items - found.length
  return (
    <div className="flex justify-end gap-1">
      <Button
        size="sm"
        variant="ghost"
        disabled={busy || allFound}
        title={allFound ? 'Everything on it was found in the company’s stock since it was reported: credit it' : undefined}
        onClick={async () => {
          const c = await confirm({
            title: `Say ${r.number} was delivered?`,
            body: found.length
              ? `${found.join(', ')} ${found.length === 1 ? 'was' : 'were'} found in the company's stock since it was reported, so ${found.length === 1 ? 'it is' : 'they are'} credited, not delivered. The other ${rest} item${rest === 1 ? '' : 's'} go into ${r.buyer.name}'s stock as received and the bill stands for them.`
              : `The ${itemsOf(r)} go into ${r.buyer.name}'s stock as received and the bill stands.`,
            reason: { label: 'Say why: the buyer sees it', required: true },
            confirm: 'It was delivered',
            danger: true,
          })
          if (c.ok && c.reason) onDecide(false, c.reason)
        }}
      >
        It was delivered
      </Button>
      <Button size="sm" loading={busy} onClick={async () => { if ((await confirm({ title: `Credit shortage ${r.number}?`, body: credit, confirm: 'Credit the shortage' })).ok) onDecide(true) }}>
        Credit the shortage
      </Button>
    </div>
  )
}

/** Returns and shortages. `who`: the other side's column, so the reader is the other one. */
export function ReturnRows({ list, actions, who }: { list: ReturnV[]; actions?: (r: ReturnV) => React.ReactNode; who: 'seller' | 'buyer' }) {
  const reader = who === 'seller' ? 'buyer' : 'seller'
  return (
    <>
      <Table
        min={660}
        head={
          <tr>
            <th className={th}>Return</th>
            <th className={th}>{who === 'seller' ? 'To' : 'From'}</th>
            <th className={th}>Items</th>
            <th className={th}>Status</th>
            <th className={`${th} text-right`}>Value</th>
            <th className={`${th} text-right`} />
          </tr>
        }
      >
        {list.map((r) => {
          const short = r.kind === 'shortage'
          // Units a stock audit found in the company's stock before the note was decided: never delivered, so
          // credited, also on a note said delivered (only the rest went into the buyer's stock).
          const found = short ? r.found || [] : []
          const rest = r.lines.reduce((a, l) => a + l.qty, 0) - found.length
          return (
            <tr key={r.id} className="border-t border-line align-top">
              <td className={th}>
                <b>{r.number}</b>
                {short && <Badge tone="warn" className="ml-1.5">Shortage</Badge>}
                <span className="block text-xs text-faint">
                  {fmtDate(r.createdAt)} · {short ? 'short on' : 'against'} {r.transfer.number}
                </span>
              </td>
              <td className={th}>{who === 'seller' ? r.seller.name : r.buyer.name}</td>
              <td className={th}>
                <span className="text-[12.5px]">{r.lines.map((l) => `${l.name} × ${l.qty}`).join(', ')}</span>
                {r.lines.some((l) => l.serials.length) && <span className="block font-mono text-[11px] text-dim">{r.lines.flatMap((l) => l.serials).join(', ')}</span>}
                <span className="block text-xs text-dim">“{r.reason}”</span>
                {short && r.state === 'declined' && r.decidedNote ? (
                  <span className="block text-xs font-semibold text-bad">
                    {reader === 'buyer' ? `${r.seller.name} says it was delivered` : 'Marked delivered'}: “{r.decidedNote}”
                  </span>
                ) : (
                  r.decidedNote && <span className="block text-xs font-semibold">{r.decidedNote}</span>
                )}
              </td>
              <td className={th}>
                <ReturnState r={r} reader={reader} />
                {r.hasCreditNote && <span className="mt-1 block text-xs text-ok">Credit note {r.creditNoteNumber ? `${r.creditNoteNumber} ` : ''}issued</span>}
                {found.length > 0 && (
                  <span className="mt-1 block text-xs text-dim">
                    Found in the company’s stock{r.state === 'requested' ? ' since' : r.state === 'declined' ? ', so credited' : ''}: {found.join(', ')}
                  </span>
                )}
                {short && reader === 'buyer' && r.state === 'requested' && <span className="mt-1 block text-xs text-dim">Kept out of your stock</span>}
                {short && reader === 'buyer' && r.state === 'declined' && (
                  <span className="mt-1 block text-xs text-dim">{found.length ? `The other ${rest} item${rest === 1 ? ' is' : 's are'} now in your stock` : 'Now in your stock'}</span>
                )}
              </td>
              <td className={`${th} text-right tabular-nums`}>{money(r.amount)}</td>
              <td className={`${th} text-right`}>{actions?.(r)}</td>
            </tr>
          )
        })}
      </Table>
      {list.some((r) => r.hasCreditNote && r.kind !== 'shortage') && <p className="mt-2 text-xs text-dim">A credit note works the discount and GST out again on the goods sent back, so it can differ from the value shown by a few paise.</p>}
    </>
  )
}

/** What an empty list of returns says, by whose list it is and the kind asked for (?kind=). */
const NO_NOTES: Record<'mine' | 'to_me', Record<NoteKind, string>> = {
  mine: {
    all: 'Open a purchase you received and choose Return goods. What you report missing when you receive a shipment shows here too.',
    return: 'Open a purchase you received and choose Return goods.',
    shortage: 'What you report missing when you receive a shipment shows here.',
  },
  to_me: {
    all: 'Returns your dealers ask for, and what they report missing when they receive your shipments, show here.',
    return: 'Returns your dealers ask for show here.',
    shortage: 'What your dealers report missing when they receive your shipments shows here.',
  },
}
type NoteKind = 'all' | 'return' | 'shortage'

export function MyReturns({ side }: { side: 'mine' | 'to_me' }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { page, setPage } = usePage()
  // ?kind=return|shortage: returns or shortages only (the overview's tiles open it so); else both.
  const [sp, setSp] = useSearchParams()
  const asked = sp.get('kind')
  const kind: NoteKind = asked === 'return' || asked === 'shortage' ? asked : 'all'
  const setKind = (k: NoteKind) =>
    setSp((s) => {
      if (k === 'all') s.delete('kind')
      else s.set('kind', k)
      s.delete('page')
      return s
    }, { replace: true })
  const q = useQuery({ queryKey: ['portal', 'trade', 'returns', side, kind, page], queryFn: () => get<List<ReturnV>>(`/portal/trade/returns${qs({ side, kind: kind === 'all' ? undefined : kind, page, limit: 25 })}`), placeholderData: keepPreviousData })
  const decide = useMutation({
    mutationFn: ({ r, accept, note }: { r: ReturnV; accept: boolean; note?: string }) => post(`/portal/trade/returns/${r.id}/decide`, { accept, note }),
    onSuccess: (_x, v) => {
      toast.success(
        v.r.kind === 'shortage'
          ? v.accept ? `Shortage ${v.r.number} credited to ${v.r.buyer.name}` : `${v.r.number}: marked delivered, so the goods are in ${v.r.buyer.name}'s stock`
          : v.accept ? 'Return accepted: the goods are back in your stock' : 'Return declined',
      )
      qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
    },
    onError: fail,
  })
  const filter = (
    <Segmented
      className="mb-3"
      label="Kind"
      value={kind}
      onChange={setKind}
      options={[{ value: 'all', label: 'Returns and shortages' }, { value: 'return', label: 'Returns' }, { value: 'shortage', label: 'Shortages' }]}
    />
  )
  if (q.error) return <>{filter}<ErrorState error={q.error} onRetry={q.refetch} /></>
  if (!q.data) return <>{filter}<SkeletonRows /></>
  if (!q.data.items.length) {
    return (
      <>
        {filter}
        <Empty title={kind === 'shortage' ? 'No shortages' : 'No returns'}>{NO_NOTES[side][kind]}</Empty>
      </>
    )
  }
  return (
    <>
      {filter}
      <ReturnRows
        list={q.data.items}
        who={side === 'mine' ? 'seller' : 'buyer'}
        actions={(r) =>
          side === 'to_me' && r.state === 'requested' ? (
            <Can perm="selling.manage">
              {r.kind === 'shortage' ? (
                <ShortageDecide
                  r={r}
                  busy={decide.isPending && decide.variables?.r.id === r.id}
                  credit={`${money(r.amount)} is credited to ${r.buyer.name} on ${r.transfer.number}, off what they owe you. The ${itemsOf(r)} are written off as not delivered: your stock does not change (it left at dispatch), and reward points earned on them are taken back.`}
                  onDecide={(accept, note) => decide.mutate({ r, accept, note })}
                />
              ) : (
                <div className="flex justify-end gap-1">
                  <Button size="sm" variant="ghost" onClick={async () => { const c = await confirm({ title: `Decline return ${r.number}?`, reason: { label: 'Reason (the dealer sees it)', required: true }, confirm: 'Decline', danger: true }); if (c.ok) decide.mutate({ r, accept: false, note: c.reason }) }}>
                    Decline
                  </Button>
                  <Button size="sm" onClick={async () => { if ((await confirm({ title: `Accept return ${r.number}?`, body: `${money(r.amount)} is credited to ${r.buyer.name} and the goods come back into your stock.`, confirm: 'Accept' })).ok) decide.mutate({ r, accept: true }) }}>
                    Accept
                  </Button>
                </div>
              )}
            </Can>
          ) : null
        }
      />
      <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
    </>
  )
}

function CompanyBills() {
  const { page, setPage } = usePage()
  const [open, setOpen] = useState(false)
  const q = useQuery({ queryKey: ['portal', 'trade', 'bills', open, page], queryFn: () => get<List<CompanyBill>>(`/portal/trade/bills${qs({ status: open ? 'open' : undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  return (
    <>
      <Segmented className="mb-3" label="Bills" value={open ? 'open' : 'all'} onChange={(v) => { setOpen(v === 'open'); setPage(1) }} options={[{ value: 'all', label: 'All' }, { value: 'open', label: 'Still to pay' }]} />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No bills here" /> : (
        <>
          <Table
            min={660}
            stack
            head={
              <tr>
                <th className={th}>Bill</th>
                <th className={th}>Date</th>
                <th className={th}>Pay by</th>
                <th className={th}>Status</th>
                <th className={`${th} text-right`}>Total</th>
                <th className={`${th} text-right`}>Balance</th>
                <th className={th} />
              </tr>
            }
          >
            {q.data.items.map((b) => (
              <tr key={b.id} className="border-t border-line">
                <td className={th}>
                  {b.transferId ? <Link to={`/portal/buying/${b.transferId}`} className="font-bold hover:text-accent">{b.number}</Link> : <b>{b.number}</b>}
                  {b.type === 'credit_note' && <span className="block text-xs text-faint">{b.creditFor ? `Credit note · ${b.creditFor.kind === 'shortage' ? 'Shortage' : 'Return'} ${b.creditFor.number}` : 'Credit note'}</span>}
                </td>
                <td className={`${th} text-dim`} data-label="Date">{fmtDate(b.date)}</td>
                <td className={`${th} text-dim`} data-label="Pay by">{b.dueDate ? fmtDate(b.dueDate) : '—'}</td>
                <td className={th} data-label="Status">{b.overdue ? <Badge tone="bad">Overdue</Badge> : <Badge tone={b.status === 'Paid' ? 'ok' : b.status === 'Unpaid' ? 'warn' : 'info'}>{b.status}</Badge>}</td>
                <td className={`${th} text-right tabular-nums`} data-label="Total">{money(b.total)}</td>
                <td className={`${th} text-right tabular-nums ${b.balance > 0 ? 'font-bold text-warn' : ''}`} data-label="Balance">{money(b.balance)}</td>
                <td className={`${th} text-right`}>
                  <div className="flex items-center justify-end gap-1">
                    {/* The company's tax invoice of this bill in the supplier format (the invoice page has its own Print and Download; it needs Money: see, as this list does). */}
                    <Can perm="money.view">
                      <Link to={`/portal/invoice/bill/${b.id}`} aria-label={`Invoice ${b.number}`} className={cn(buttonClass({ variant: 'secondary', size: 'sm' }), 'sm:h-9 lg:h-8')}>
                        Invoice
                      </Link>
                    </Can>
                    <Button size="icon" variant="ghost" aria-label={`PDF of ${b.number}`} onClick={() => openPdf(`/portal/trade/bills/${b.id}/pdf`)}>
                      <FileDown className="h-4 w-4" />
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
          {q.data.items.some((b) => b.creditFor?.kind === 'return') && <p className="mt-2 text-xs text-dim">A credit note works the discount and GST out again on the goods sent back, so it can differ from the value shown by a few paise.</p>}
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </>
  )
}
