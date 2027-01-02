import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ClipboardList, FileQuestion, FileText, IndianRupee, PackageCheck, PackageOpen, Plus, Printer, Receipt, Send, ShoppingCart, Trash2, TriangleAlert } from 'lucide-react'
import { get, post } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { creditDaysText } from '@/lib/credit'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { money, openPdf, refreshBilling } from '../kit'
import { ProductAdder } from '../editor/ProductAdder'
import { heldNote, isHeld, pickLabel, usePickVendors } from '../vendor/types'
import { CreditRoom } from '../vendor/CreditRoom'
import { useCreditGate } from '../vendor/creditGate'
import { AskQuotesDialog, QuotesView } from './QuotesView'
import { ShipmentCard, type Shipment } from '@/features/portal/dispatch'
import { Table } from '@/features/portal/ui'
import { ProofFields, emptyProof, proofBody, useProofRule, type Proof } from '../../payproof/ProofFields'
import { ReceiptsView, ReceiveForm } from './Receipts'
import { ClaimsView } from './Claims'
import { OrderJourney } from './OrderJourney'
import { PaymentChoice } from './PaymentChoice'

/**
 * Buying: what to reorder, purchase requests (asked → approved → ordered), and purchase orders with
 * their goods receipts (stock comes in) and the vendor's bill (an ordinary purchase in Purchases).
 * Every figure here is read from the documents (backend modules/procure).
 */
type Line = { productId?: string; name: string; unit?: string; qty: number; note?: string }
type Req = { id: string; number: string; items: Line[]; reason?: string; neededBy?: string; status: 'pending' | 'approved' | 'rejected' | 'ordered' | 'cancelled'; source: 'person' | 'rule'; requestedBy?: string; requestedByName?: string; decidedByName?: string; decisionNote?: string; vendorId?: string; orderId?: string | null; createdAt: string }
/** `notComing`: of what is missing, what is closed with the vendor as not coming; `toCome`: what is still expected (backend procure/service.js orderView). */
type OLine = { id: string; productId?: string; name: string; unit?: string; qty: number; unitPrice: number; gstRate: number; warrantyMonths?: number; received: number; billed?: number; notComing?: number; toCome?: number }
type Terms = 'credit' | 'advance' | 'on_delivery'
type VendorState = 'sent' | 'accepted' | 'declined' | 'dispatched'
/** Money on an order (backend procure/payments.js): paise; dueOn a YYYY-MM-DD day. */
/** `payable`: what this reader may pay of the balance (someone held to a branch: not another branch's bills). `toRecover`: paid beyond what the order owes once nothing more will be billed on it (the vendor owes it back). */
type OrderMoney = { terms: Terms; creditDays: number; total: number; billed: number; paid: number; advance: number; balance: number; payable?: number; notComing?: number; toRecover?: number; dueOn: string | null; state: 'none' | 'paid' | 'overdue' | 'due' | 'not_due' }
/** Order against the vendor's dispatches and invoices, the goods received and the bills (backend procure/dispatch.js matchOf). */
type Match = {
  lines: { lineId: string; name: string; unit: string; ordered: number; dispatched: number; received: number; billed: number; inTransit: number }[]
  amounts: { ordered: number; dispatched: number; invoiced: number; billed: number }; issues: string[]; ok: boolean
}
type OpenInvoice = { id: string; number: string; date: string | null; amount: number | null }
/** A bill of the order; one filed under another branch than the reader's is only said to be there (backend procure/service.js orderView). */
type OrderBill = { id: string; number: string; status: string; grandTotal: number; balance: number; otherBranch?: false } | { id: null; otherBranch: true }
type Order = {
  id: string; number: string; date: string; expectedAt?: string; vendorId: string; vendorSnapshot?: { name?: string; company?: string }; items: OLine[]; status: 'open' | 'partly_received' | 'received' | 'billed' | 'cancelled'
  totals: { taxable: number; tax: number; grandTotal: number }; requests?: { id: string; number: string; status: string }[]; receipts?: { id: string; number: string; receivedAt: string; receivedByName?: string; challanNo?: string; inspection?: boolean; state?: 'inspecting' | 'done'; missing?: number; unexpected?: number }[]; bills?: OrderBill[]
  terms: Terms; creditDays: number; vendorState: VendorState; vendorNote: string; acceptedAt: string | null; acceptedByName?: string; declinedAt: string | null; notes?: string; shipments: Shipment[]; money?: OrderMoney
  /** Null until the vendor lists what it sends or gives an invoice. */
  match?: Match | null
  /** The vendor's invoices on this order with no bill yet: the bill starts from one. */
  openInvoices?: OpenInvoice[]
  /** Only on the order just made: it took the company to 80% of the vendor's credit limit (an order past the limit is refused, not made). */
  creditAlert?: { limit: number; before: number; after: number; usedPct: number | null; over: number; near: boolean }
}
/** The order took the company to 80% of the vendor's credit limit: said once it is made. */
const warnCredit = (o: Order) => {
  if (o.creditAlert) toast.warning(`${o.creditAlert.usedPct ?? ''}% of ${o.vendorSnapshot?.name || 'the vendor'}'s credit limit is used`, { description: `${money(o.creditAlert.after)} owed and ordered on credit against ${money(o.creditAlert.limit)}: ${money(Math.max(0, o.creditAlert.limit - o.creditAlert.after))} left. Pay a bill, or ask them for a higher limit (Vendors › the vendor › Ask for more credit).`, duration: 12000 })
}
type Reorder = { productId: string; name: string; unit?: string; stock: number; lowStockAt: number; onOrder: number; onOrderIn: string[]; suggest: number; vendorId: string | null; vendorName: string | null; cost: number }

const REQ_TONE: Record<Req['status'], Tone> = { pending: 'warn', approved: 'info', rejected: 'bad', ordered: 'ok', cancelled: 'neutral' }
const REQ_LABEL: Record<Req['status'], string> = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Not approved', ordered: 'Ordered', cancelled: 'Cancelled' }
const PO_TONE: Record<Order['status'], Tone> = { open: 'info', partly_received: 'warn', received: 'accent', billed: 'ok', cancelled: 'neutral' }
const PO_LABEL: Record<Order['status'], string> = { open: 'Ordered', partly_received: 'Part received', received: 'Received', billed: 'Billed', cancelled: 'Cancelled' }
// The vendor's answer is what the buyer waits for: approved reads as done (green), not as one more grey status.
const VENDOR_TONE: Record<VendorState, Tone> = { sent: 'warn', accepted: 'ok', declined: 'bad', dispatched: 'accent' }
const VENDOR_LABEL: Record<VendorState, string> = { sent: 'Waiting for vendor to approve', accepted: 'Approved by vendor', declined: 'Vendor declined', dispatched: 'Dispatched' }
const MONEY_TONE: Record<OrderMoney['state'], Tone> = { none: 'neutral', paid: 'ok', overdue: 'bad', due: 'warn', not_due: 'neutral' }
const MONEY_LABEL: Record<OrderMoney['state'], string> = { none: '', paid: 'Paid', overdue: 'Payment overdue', due: 'Payment due', not_due: 'Not due yet' }
/** An order's money as a badge: paid ahead on an order that will be billed no further is to recover, not "Paid". */
function MoneyBadge({ m }: { m: OrderMoney }) {
  if ((m.toRecover || 0) > 0) return <Badge tone="warn">To recover</Badge>
  return m.state === 'none' ? null : <Badge tone={MONEY_TONE[m.state]}>{MONEY_LABEL[m.state]}</Badge>
}
const termsText = (t: Terms, days: number) => (t === 'advance' ? 'Advance: paid in full before dispatch' : t === 'on_delivery' ? 'On delivery: paid in full when it arrives' : `Credit${days ? `: ${days} days after the bill` : ''}`)
/** The vendor's answer matters while goods are still to come (or it declined). */
const showVendor = (o: Order) => o.vendorState === 'declined' || o.vendorState === 'dispatched' || o.status === 'open' || o.status === 'partly_received'
const lineText = (items: Line[]) => items.map((i) => `${i.qty} ${i.unit || ''} ${i.name}`.replace(/\s+/g, ' ')).join(', ')

type View = 'reorder' | 'requests' | 'quotes' | 'orders' | 'receipts' | 'claims'
/** The view a link asks for (?po=, ?pr=, ?rfq=, ?grn=, ?claim=, ?view=orders, quotes, receipts or claims), if any. */
const viewOf = (sp: URLSearchParams): View | null => (sp.get('po') || sp.get('view') === 'orders' ? 'orders' : sp.get('claim') || sp.get('view') === 'claims' ? 'claims' : sp.get('grn') || sp.get('view') === 'receipts' ? 'receipts' : sp.get('rfq') || sp.get('view') === 'quotes' ? 'quotes' : sp.get('pr') ? 'requests' : null)

export default function BuyingTab() {
  const can = useCan()
  const [sp] = useSearchParams()
  const { key: at } = useLocation()
  const [view, setView] = useState<View>(viewOf(sp) || 'reorder')
  // A link followed while this tab is open (a notification, "Open the order", a step of an order's
  // journey) switches the view; each navigation has its own key, so a link to the address already
  // shown (after picking another view by hand) still does.
  const asked = viewOf(sp)
  const [seen, setSeen] = useState(at)
  if (at !== seen) { setSeen(at); if (asked) setView(asked) }
  return (
    <div className="space-y-3">
      <Segmented
        label="Buying"
        value={view}
        onChange={setView}
        options={[
          { value: 'reorder', label: 'Reorder' },
          { value: 'requests', label: 'Purchase requests' },
          { value: 'quotes', label: 'Quotes', disabled: !can('purchases.view') },
          { value: 'orders', label: 'Purchase orders', disabled: !can('purchases.view') },
          { value: 'receipts', label: 'Goods receipts', disabled: !can('purchases.view') && !can('inventory.view') },
          { value: 'claims', label: 'Claims', disabled: !can('purchases.view') },
        ]}
      />
      {view === 'reorder' ? <ReorderView /> : view === 'requests' ? <RequestsView focus={sp.get('pr')} /> : view === 'quotes' ? <QuotesView focus={sp.get('rfq')} /> : view === 'receipts' ? <ReceiptsView focus={sp.get('grn')} /> : view === 'claims' ? <ClaimsView focus={sp.get('claim')} /> : <OrdersView focus={sp.get('po')} newFor={sp.get('new')} />}
    </div>
  )
}

function ReorderView() {
  const list = useQuery({ queryKey: ['procure', 'reorder'], queryFn: () => get<Reorder[]>('/procure/reorder') })
  const [ask, setAsk] = useState<Line[] | null>(null)
  if (list.error) return <ErrorState error={list.error} onRetry={list.refetch} />
  if (!list.data) return <SkeletonRows rows={4} />
  const todo = list.data.filter((r) => r.suggest > 0)
  return (
    <Panel
      title="Running low"
      pad={false}
      actions={todo.length > 0 ? <Button size="sm" onClick={() => setAsk(todo.map((r) => ({ productId: r.productId, name: r.name, unit: r.unit, qty: r.suggest })))}><ShoppingCart className="h-4 w-4" /> Ask to buy all ({todo.length})</Button> : undefined}
    >
      {list.data.length ? (
        <ul className="divide-y divide-line" aria-label="Products running low">
          {list.data.map((r) => (
            <li key={r.productId} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <b className="text-[14px]">{r.name}</b>
                <span className="block text-[12.5px] text-dim">
                  {r.stock} {r.unit} in stock · low at {r.lowStockAt}{r.vendorName ? ` · usually from ${r.vendorName}` : ''}
                  {r.onOrder > 0 && ` · ${r.onOrder} already asked for or on order (${r.onOrderIn.join(', ')})`}
                </span>
              </div>
              {r.suggest > 0 ? (
                <Button size="sm" variant="secondary" onClick={() => setAsk([{ productId: r.productId, name: r.name, unit: r.unit, qty: r.suggest }])} aria-label={`Ask to buy ${r.suggest} ${r.name}`}>Ask for {r.suggest}</Button>
              ) : (
                <Badge tone="ok">Covered</Badge>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="Nothing is running low" icon={<PackageCheck className="h-6 w-6" />}>Products at or below their low-stock level show here, with what is already on order.</Empty>
      )}
      <RequestDialog lines={ask} onClose={() => setAsk(null)} />
    </Panel>
  )
}

/** Raise a purchase request (lines prefilled from the reorder list, or typed). */
function RequestDialog({ lines, onClose }: { lines: Line[] | null; onClose: () => void }) {
  const qc = useQueryClient()
  const can = useCan()
  // The Super Admin approves their own requests: with a vendor chosen, it can go straight to that vendor for a quote.
  const direct = can('settings.manage') && can('purchases.create')
  const vendors = usePickVendors(Boolean(lines) && can('vendors.view'))
  const [items, setItems] = useState<Line[]>([])
  const [reason, setReason] = useState('')
  const [neededBy, setNeededBy] = useState('')
  const [vendorId, setVendorId] = useState('')
  const [send, setSend] = useState(true)
  useEffect(() => { if (lines) { setItems(lines.length ? lines : [{ name: '', qty: 1 }]); setReason(''); setNeededBy(''); setVendorId(''); setSend(true) } }, [lines])
  const chosen = vendors.data?.data.find((v) => v.id === vendorId)
  const toVendor = direct && Boolean(vendorId) && send && !isHeld(chosen)
  const m = useMutation({
    mutationFn: () => post<Req & { quote?: { number: string; vendorName: string; told?: number } }>('/procure/requests', { items: items.filter((i) => i.qty > 0 && (i.productId || i.name.trim())).map((i) => ({ productId: i.productId, name: i.productId ? undefined : i.name.trim(), qty: i.qty, note: i.note || undefined })), reason: reason.trim() || undefined, neededBy: neededBy || undefined, vendorId: vendorId || undefined, askVendor: toVendor || undefined }),
    onSuccess: (r) => {
      if (r.quote) toast.success(`${r.number} sent to ${r.quote.vendorName} for a quote (${r.quote.number})`, { description: r.quote.told ? 'They see it in their partner portal.' : `${r.quote.vendorName} has no portal login: send it by phone or email too.` })
      else toast.success(`${r.number} sent for approval`)
      qc.invalidateQueries({ queryKey: ['procure'] })
      onClose()
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open={Boolean(lines)}
      onOpenChange={(o) => !o && onClose()}
      title="Purchase request"
      description={toVendor ? 'It is approved and sent to the vendor, who answers with a quote in its partner portal.' : 'A buyer approves it before anything is ordered.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={m.isPending} onClick={() => m.mutate()}>{toVendor ? <><Send className="h-4 w-4" /> Send to vendor</> : 'Send for approval'}</Button></>}
    >
      <div className="grid gap-3">
        {items.map((it, i) => (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_88px_36px] items-end gap-2">
            <Field label={i === 0 ? 'Item' : undefined}>
              <Input value={it.name} disabled={Boolean(it.productId)} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} aria-label={`Item ${i + 1}`} placeholder="What is needed" />
            </Field>
            <Field label={i === 0 ? 'Qty' : undefined}>
              <Input type="number" min={0} value={it.qty} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value) } : x)))} aria-label={`Quantity of ${it.name || `item ${i + 1}`}`} />
            </Field>
            <Button size="icon" variant="ghost" aria-label={`Remove ${it.name || `item ${i + 1}`}`} disabled={items.length <= 1} onClick={() => setItems(items.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
          </div>
        ))}
        <Button size="sm" variant="secondary" className="w-fit" onClick={() => setItems([...items, { name: '', qty: 1 }])}>Add a line</Button>
        {vendors.data && (
          <Field label="Vendor (optional)">
            <Select value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
              <option value="">No vendor yet</option>
              {vendors.data.data.map((v) => <option key={v.id} value={v.id}>{pickLabel(v)}</option>)}
            </Select>
          </Field>
        )}
        {chosen && isHeld(chosen) && <p className="-mt-1 text-xs text-warn">{heldNote(chosen)}</p>}
        {direct && vendorId && !isHeld(chosen) && <Checkbox checked={send} onChange={setSend} label="Send it to this vendor for a quote now" />}
        <Field label="Needed by (optional)"><Input type="date" value={neededBy} onChange={(e) => setNeededBy(e.target.value)} /></Field>
        <Field label="Why (optional)"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} /></Field>
      </div>
    </Dialog>
  )
}

function RequestsView({ focus }: { focus: string | null }) {
  const can = useCan()
  const me = useAuth((s) => s.profile?.user.id)
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['procure', 'requests'], queryFn: () => get<Req[]>('/procure/requests') })
  const [asking, setAsking] = useState(false)
  const [ordering, setOrdering] = useState<Req | null>(null)
  const [quoting, setQuoting] = useState<Req | null>(null)
  const [declining, setDeclining] = useState<Req | null>(null)
  const [note, setNote] = useState('')
  const decide = useMutation({
    mutationFn: ({ r, approve }: { r: Req; approve: boolean }) => post<Req>(`/procure/requests/${r.id}/decide`, { approve, note: note.trim() || undefined }),
    onSuccess: (r) => { toast.success(r.status === 'approved' ? `${r.number} approved` : `${r.number} not approved`); setDeclining(null); setNote(''); qc.invalidateQueries({ queryKey: ['procure'] }) },
    onError: errMsg,
  })
  const cancel = useMutation({ mutationFn: (r: Req) => post<Req>(`/procure/requests/${r.id}/cancel`), onSuccess: () => qc.invalidateQueries({ queryKey: ['procure'] }), onError: errMsg })
  // A link to one request (?pr=, from an order's journey) brings it into view, marked.
  const focused = useRef<HTMLLIElement>(null)
  const loaded = Boolean(list.data)
  useEffect(() => { if (loaded && focus) focused.current?.scrollIntoView({ block: 'center' }) }, [loaded, focus])
  if (list.error) return <ErrorState error={list.error} onRetry={list.refetch} />
  if (!list.data) return <SkeletonRows rows={4} />
  const canAsk = ['purchases.create', 'materials.use', 'inventory.adjust'].some(can)
  return (
    <Panel title="Purchase requests" pad={false} actions={canAsk ? <Button size="sm" onClick={() => setAsking(true)}><ClipboardList className="h-4 w-4" /> New request</Button> : undefined}>
      {list.data.length ? (
        <ul className="divide-y divide-line" aria-label="Purchase requests">
          {list.data.map((r) => {
            const mine = r.requestedBy === me
            return (
              <li key={r.id} ref={focus === r.id ? focused : undefined} aria-current={focus === r.id ? 'true' : undefined} className={`flex flex-wrap items-start gap-3 px-5 py-3 ${focus === r.id ? 'bg-tint' : ''}`}>
                <div className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2"><b className="text-[14px]">{r.number}</b><Badge tone={REQ_TONE[r.status]}>{REQ_LABEL[r.status]}</Badge>{r.source === 'rule' && <Badge tone="accent">Mango rule</Badge>}</span>
                  <span className="mt-0.5 block text-[13px]">{lineText(r.items)}</span>
                  <span className="block text-[12px] text-dim">{[r.requestedByName && `Asked by ${r.requestedByName}`, fmtDate(r.createdAt), r.neededBy && `needed by ${fmtDate(r.neededBy)}`, r.reason, r.decidedByName && `${r.status === 'rejected' ? 'Not approved' : 'Approved'} by ${r.decidedByName}${r.decisionNote ? `: ${r.decisionNote}` : ''}`].filter(Boolean).join(' · ')}</span>
                </div>
                <span className="flex flex-wrap gap-2">
                  {r.status === 'pending' && can('purchases.edit') && (!mine || can('settings.manage')) && (
                    <>
                      <Button size="sm" loading={decide.isPending && decide.variables?.r.id === r.id && decide.variables.approve} onClick={() => decide.mutate({ r, approve: true })}>Approve</Button>
                      <Button size="sm" variant="secondary" onClick={() => { setNote(''); setDeclining(r) }}>Don’t approve</Button>
                    </>
                  )}
                  {r.status === 'approved' && can('purchases.create') && <Button size="sm" variant="secondary" onClick={() => setQuoting(r)}><FileQuestion className="h-4 w-4" /> Ask for quotes</Button>}
                  {r.status === 'approved' && can('purchases.create') && <Button size="sm" onClick={() => setOrdering(r)}><ShoppingCart className="h-4 w-4" /> Order</Button>}
                  {['pending', 'approved'].includes(r.status) && (mine || can('purchases.edit')) && <Button size="sm" variant="ghost" onClick={() => cancel.mutate(r)}>Cancel</Button>}
                </span>
              </li>
            )
          })}
        </ul>
      ) : (
        <Empty title="No purchase requests yet" icon={<ClipboardList className="h-6 w-6" />}>Ask for goods here or from the reorder list; a buyer approves them.</Empty>
      )}
      <RequestDialog lines={asking ? [] : null} onClose={() => setAsking(false)} />
      <OrderDialog from={ordering} onClose={() => setOrdering(null)} />
      <AskQuotesDialog open={Boolean(quoting)} from={quoting ? { id: quoting.id, number: quoting.number, neededBy: quoting.neededBy } : null} onClose={() => setQuoting(null)} />
      <Dialog
        open={Boolean(declining)}
        onOpenChange={(o) => !o && setDeclining(null)}
        title={`Don’t approve ${declining?.number || ''}`}
        footer={<><Button variant="secondary" onClick={() => setDeclining(null)}>Cancel</Button><Button disabled={!note.trim()} loading={decide.isPending} onClick={() => declining && decide.mutate({ r: declining, approve: false })}>Don’t approve</Button></>}
      >
        <Field label="Why"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} autoFocus /></Field>
      </Dialog>
    </Panel>
  )
}

/**
 * An order line's boxes: stacked in two columns on a phone (the item's name on its own row, every line
 * labelled), one row on a wider screen with the labels over the first line only (the columns line up).
 * The GST box is as wide as its rate is read in.
 */
const LINE_COLS = 'grid-cols-2 sm:grid-cols-[minmax(0,1fr)_64px_92px_84px_72px]'
const LINE_COLS_REMOVE = 'grid-cols-2 sm:grid-cols-[minmax(0,1fr)_64px_92px_84px_72px_36px]'
const lineBox = (i: number, wide?: boolean) => cn(i > 0 && 'sm:[&>label]:hidden', wide && 'col-span-2 sm:col-span-1')
const lineRow = (i: number, cols: string) => cn('grid items-end gap-2', i > 0 && 'max-sm:border-t max-sm:border-line max-sm:pt-2', cols)
const GST_RATES = [0, 5, 12, 18, 28]

/** A purchase order to a vendor for an approved request: the vendor, and the price of each line. */
function OrderDialog({ from, onClose }: { from: Req | null; onClose: () => void }) {
  const qc = useQueryClient()
  const vendors = usePickVendors(Boolean(from), from?.vendorId)
  const [vendorId, setVendorId] = useState('')
  const [expectedAt, setExpectedAt] = useState('')
  const [terms, setTerms] = useState<Terms>('credit')
  const [days, setDays] = useState('')
  const [lines, setLines] = useState<{ productId?: string; name: string; qty: number; price: string; gstRate: number; warranty: string }[]>([])
  useEffect(() => {
    if (from) { setVendorId(from.vendorId || ''); setExpectedAt(''); setTerms('credit'); setDays(''); setLines(from.items.map((i) => ({ productId: i.productId, name: i.name, qty: i.qty, price: '', gstRate: 18, warranty: '' }))) }
  }, [from])
  const vendor = (vendors.data?.data || []).find((v) => v.id === vendorId)
  const gate = useCreditGate()
  const askTotal = lines.reduce((a, l) => { const t = Math.round(l.qty * Number(l.price || 0) * 100); return a + t + Math.round((t * l.gstRate) / 100) }, 0)
  const m = useMutation({
    mutationFn: () => post<Order>('/procure/orders', { vendorId, requestIds: [from!.id], terms, creditDays: terms === 'credit' && days !== '' ? Number(days) : undefined, expectedAt: expectedAt || undefined, items: lines.map((l) => ({ productId: l.productId, name: l.productId ? undefined : l.name, qty: l.qty, unitPrice: Number(l.price || 0), gstRate: l.gstRate, warrantyMonths: l.warranty === '' ? undefined : Number(l.warranty) })) }),
    onSuccess: (o) => { toast.success(`${o.number} made`, { description: `${money(o.totals.grandTotal)} to ${o.vendorSnapshot?.name || 'the vendor'}` }); warnCredit(o); qc.invalidateQueries({ queryKey: ['procure'] }); onClose() },
    onError: gate.onError,
  })
  return (
    <Dialog
      open={Boolean(from)}
      onOpenChange={(o) => !o && onClose()}
      title={`Order for ${from?.number || ''}`}
      description="The agreed price of each line, before GST."
      className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!vendorId || isHeld(vendor)} loading={m.isPending} onClick={() => m.mutate()}>Make the order</Button></>}
    >
      <div className="grid gap-3">
        <Field label="Vendor">
          <Select value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">Choose a vendor</option>
            {(vendors.data?.data || []).map((v) => <option key={v.id} value={v.id} disabled={isHeld(v) && v.id !== vendorId}>{pickLabel(v)}</option>)}
          </Select>
        </Field>
        {isHeld(vendor) && <p className="-mt-1 text-xs text-warn">{heldNote(vendor)} Choose another vendor.</p>}
        {lines.map((l, i) => (
          <div key={i} className={lineRow(i, LINE_COLS)}>
            <Field label="Item" className={lineBox(i, true)}><Input value={l.name} disabled title={l.name} aria-label={`Item ${i + 1}`} /></Field>
            <Field label="Qty" className={lineBox(i)}><Input type="number" min={0} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value) } : x)))} aria-label={`Quantity of ${l.name}`} /></Field>
            <Field label="Price ₹" className={lineBox(i)}><Input inputMode="decimal" value={l.price} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, price: e.target.value.replace(/[^0-9.]/g, '') } : x)))} aria-label={`Price of ${l.name}`} /></Field>
            <Field label="GST %" className={lineBox(i)}>
              <Select className="pl-2.5 pr-6" value={l.gstRate} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, gstRate: Number(e.target.value) } : x)))} aria-label={`GST of ${l.name}`}>
                {GST_RATES.map((g) => <option key={g} value={g}>{g}</option>)}
              </Select>
            </Field>
            <Field label="Warranty mo" className={lineBox(i)}><Input inputMode="numeric" value={l.warranty} placeholder={vendor?.warrantyMonths != null ? String(vendor.warrantyMonths) : '—'} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, warranty: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) } : x)))} aria-label={`The vendor's warranty on ${l.name}, in months`} /></Field>
          </div>
        ))}
        <PaymentChoice terms={terms} onTerms={setTerms} days={days} onDays={setDays} vendorName={vendor?.name || ''} vendorDays={vendor?.creditDays} />
        <CreditRoom vendorId={vendorId} terms={terms} adding={askTotal} gate={gate} onPayInFull={() => setTerms('advance')} />
        <p className="text-xs text-dim">Warranty: the vendor's warranty on each line, in months from the day the goods arrive. Leave it blank to use the vendor's {vendor?.warrantyMonths != null ? `${vendor.warrantyMonths} months` : '(none set)'}.</p>
        <Field label="Expected by (optional)"><Input type="date" value={expectedAt} onChange={(e) => setExpectedAt(e.target.value)} /></Field>
      </div>
    </Dialog>
  )
}

function OrdersView({ focus, newFor }: { focus: string | null; newFor: string | null }) {
  const can = useCan()
  const list = useQuery({ queryKey: ['procure', 'orders'], queryFn: () => get<Order[]>('/procure/orders') })
  const [open, setOpen] = useState<string | null>(focus)
  // A vendor's page asks for an order to that vendor (?new=): the New purchase order form opens with it chosen.
  const [sp, setSp] = useSearchParams()
  const [making, setMaking] = useState(Boolean(newFor))
  const [startWith, setStartWith] = useState<string | null>(newFor)
  const [seenNew, setSeenNew] = useState(newFor)
  if (newFor !== seenNew) { setSeenNew(newFor); if (newFor) { setStartWith(newFor); setMaking(true) } }
  // A link to one order (?po=: a notice of the vendor's answer, a step of a journey) followed while this list is open brings that order up,
  // also when it is the address already shown (each navigation has its own key).
  const { key: at } = useLocation()
  const [seenAt, setSeenAt] = useState(at)
  if (at !== seenAt) { setSeenAt(at); if (focus) setOpen(focus) }
  const closeNew = () => { setMaking(false); if (sp.has('new')) { const next = new URLSearchParams(sp); next.delete('new'); setSp(next, { replace: true }) } }
  // Straight to a vendor, without a request to approve: for the Super Admin (who approves their own requests).
  const direct = can('purchases.create') && can('settings.manage')
  if (list.error) return <ErrorState error={list.error} onRetry={list.refetch} />
  if (!list.data) return <SkeletonRows rows={4} />
  return (
    <Panel title="Purchase orders" pad={false} actions={direct ? <Button size="sm" onClick={() => setMaking(true)}><Plus className="h-4 w-4" /> New purchase order</Button> : undefined}>
      {list.data.length ? (
        <ul className="divide-y divide-line" aria-label="Purchase orders">
          {list.data.map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => setOpen(o.id)} className="flex w-full flex-wrap items-center gap-3 px-5 py-3 text-left hover:bg-hover" aria-label={`Open ${o.number}`}>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <b className="text-[14px]">{o.number}</b>
                    <Badge tone={PO_TONE[o.status]}>{PO_LABEL[o.status]}</Badge>
                    {showVendor(o) && <Badge tone={VENDOR_TONE[o.vendorState]}>{VENDOR_LABEL[o.vendorState]}</Badge>}
                    {o.money && <MoneyBadge m={o.money} />}
                  </span>
                  <span className="block text-[12.5px] text-dim">
                    {o.vendorSnapshot?.name}{o.vendorSnapshot?.company && o.vendorSnapshot.company !== o.vendorSnapshot.name ? ` (${o.vendorSnapshot.company})` : ''} · {fmtDate(o.date)}{o.acceptedAt && o.vendorState !== 'sent' && o.vendorState !== 'declined' ? ` · approved ${fmtDate(o.acceptedAt)}${o.acceptedByName ? ` by ${o.acceptedByName}` : ''}` : ''}{o.expectedAt ? ` · expected ${fmtDate(o.expectedAt)}` : ''} · {o.items.length} line{o.items.length === 1 ? '' : 's'} · {termsText(o.terms, o.creditDays).split(':')[0]}
                  </span>
                </span>
                <span className="text-right">
                  <b className="block tabular-nums">{money(o.totals.grandTotal)}</b>
                  {o.money && o.money.balance > 0 && o.money.paid > 0 && <span className="block text-xs text-dim">{money(o.money.balance)} to pay</span>}
                  {!!o.money?.toRecover && <span className="block text-xs text-dim">{money(o.money.toRecover)} to recover</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No purchase orders yet" icon={<PackageOpen className="h-6 w-6" />}>{direct ? 'Send one to a vendor with New purchase order, or order an approved purchase request.' : 'Approved purchase requests are ordered from here.'}</Empty>
      )}
      <OrderSheet id={open} onClose={() => setOpen(null)} />
      <NewOrderDialog open={making} vendorId={startWith} onClose={closeNew} onMade={(id) => { closeNew(); setOpen(id) }} />
    </Panel>
  )
}

type DraftLine = { productId?: string; name: string; unit?: string; qty: string; price: string; gstRate: number; warranty: string }

/** A purchase order straight to a vendor: products, prices, when it is wanted and how it is paid. */
function NewOrderDialog({ open, vendorId: startVendor = null, onClose, onMade }: { open: boolean; vendorId?: string | null; onClose: () => void; onMade: (id: string) => void }) {
  const qc = useQueryClient()
  const vendors = usePickVendors(open, startVendor)
  const [vendorId, setVendorId] = useState('')
  const [terms, setTerms] = useState<Terms>('credit')
  const [days, setDays] = useState('')
  const [expectedAt, setExpectedAt] = useState('')
  const [notes, setNotes] = useState('')
  const [lines, setLines] = useState<DraftLine[]>([])
  const seeded = useRef(false)
  useEffect(() => { seeded.current = false; if (open) { setVendorId(startVendor || ''); setTerms('credit'); setDays(''); setExpectedAt(''); setNotes(''); setLines([]) } }, [open, startVendor])
  // A vendor chosen for it (from its own page): its credit days, once its details have loaded.
  useEffect(() => {
    const v = startVendor && open && !seeded.current ? vendors.data?.data.find((x) => x.id === startVendor) : undefined
    if (v) { seeded.current = true; setDays(creditDaysText(v.creditDays || '')) }
  }, [open, startVendor, vendors.data])
  const vendor = vendors.data?.data.find((v) => v.id === vendorId)
  const pickVendor = (id: string) => {
    setVendorId(id)
    const v = vendors.data?.data.find((x) => x.id === id)
    setDays(creditDaysText(v?.creditDays || ''))
  }
  const set = (i: number, patch: Partial<DraftLine>) => setLines(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const good = lines.filter((l) => Number(l.qty) > 0 && l.name.trim())
  // A line typed in, not picked from the search: the order takes it, but what arrives on it never reaches any product's stock.
  const unlinked = good.filter((l) => !l.productId)
  const total = good.reduce((a, l) => { const t = Math.round(Number(l.qty) * Number(l.price || 0) * 100); return a + t + Math.round((t * l.gstRate) / 100) }, 0)
  const gate = useCreditGate()
  const m = useMutation({
    mutationFn: () => post<Order>('/procure/orders', {
      vendorId, terms, creditDays: terms === 'credit' && days !== '' ? Number(days) : undefined, expectedAt: expectedAt || undefined, notes: notes.trim() || undefined,
      items: good.map((l) => ({ productId: l.productId, name: l.productId ? undefined : l.name.trim(), qty: Number(l.qty), unitPrice: Number(l.price || 0), gstRate: l.gstRate, warrantyMonths: l.warranty === '' ? undefined : Number(l.warranty) })),
    }),
    onSuccess: (o) => { toast.success(`${o.number} sent to ${o.vendorSnapshot?.name || 'the vendor'}`, { description: `${money(o.totals.grandTotal)} with GST` }); warnCredit(o); qc.invalidateQueries({ queryKey: ['procure'] }); onMade(o.id) },
    onError: gate.onError,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="New purchase order"
      description="It goes to the vendor at once: they see it in their partner portal, approve it (or decline it) and tell you when it is dispatched."
      className="max-w-3xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!vendorId || !good.length || isHeld(vendor)} loading={m.isPending} onClick={() => m.mutate()}><Send className="h-4 w-4" /> Send to vendor</Button></>}
    >
      <div className="grid gap-3">
        <Field label="Vendor">
          <Select value={vendorId} onChange={(e) => pickVendor(e.target.value)}>
            <option value="">Choose a vendor</option>
            {(vendors.data?.data || []).map((v) => <option key={v.id} value={v.id} disabled={isHeld(v)}>{pickLabel(v)}</option>)}
          </Select>
        </Field>
        {isHeld(vendor) && <p className="-mt-1 text-xs text-warn">{heldNote(vendor)}</p>}
        {vendor && <p className="-mt-1 text-xs text-dim">{[vendor.gstin && `GSTIN ${vendor.gstin}`, vendor.phone, vendor.creditDays ? `Gives ${vendor.creditDays} days credit` : 'No credit days set', (vendor.balance || 0) > 0 ? `${money(vendor.balance)} owed now` : ''].filter(Boolean).join(' · ')}</p>}
        <div className="grid gap-2">
          <b className="text-[13px]">Items</b>
          {lines.map((l, i) => (
            <div key={i} className={lineRow(i, LINE_COLS_REMOVE)}>
              <Field label="Item" className={lineBox(i, true)}><Input value={l.name} disabled={Boolean(l.productId)} title={l.name} onChange={(e) => set(i, { name: e.target.value })} aria-label={`Item ${i + 1}`} /></Field>
              <Field label="Qty" className={lineBox(i)}><Input type="number" min={0} value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} aria-label={`Quantity of ${l.name}`} /></Field>
              <Field label="Price ₹" className={lineBox(i)}><Input inputMode="decimal" value={l.price} onChange={(e) => set(i, { price: e.target.value.replace(/[^0-9.]/g, '') })} aria-label={`Price of ${l.name}`} /></Field>
              <Field label="GST %" className={lineBox(i)}>
                <Select className="pl-2.5 pr-6" value={l.gstRate} onChange={(e) => set(i, { gstRate: Number(e.target.value) })} aria-label={`GST of ${l.name}`}>
                  {GST_RATES.map((g) => <option key={g} value={g}>{g}</option>)}
                </Select>
              </Field>
              <Field label="Warranty mo" className={lineBox(i)}><Input inputMode="numeric" value={l.warranty} placeholder={vendor?.warrantyMonths != null ? String(vendor.warrantyMonths) : '—'} onChange={(e) => set(i, { warranty: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) })} aria-label={`The vendor's warranty on ${l.name}, in months`} /></Field>
              <Button size="icon" variant="ghost" className="col-span-2 justify-self-end sm:col-span-1 sm:justify-self-auto" aria-label={`Remove ${l.name}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
          <ProductAdder
            bos={false}
            into="order"
            price="cost"
            // Added after a barcode lookup: onto the lines as they are then, not as they were when Enter was pressed.
            onAdd={(p, qty) => setLines((ls) => [...ls, { productId: p.id, name: p.name, unit: p.unit, qty: qty || '1', price: p.purchasePrice ? String(p.purchasePrice / 100) : '', gstRate: p.gstRate ?? 18, warranty: '' }])}
            onAddText={(name, qty) => setLines((ls) => [...ls, { name, qty: qty || '1', price: '', gstRate: 18, warranty: '' }])}
          />
          {unlinked.length > 0 && (
            <p role="status" className="text-xs text-warn">
              {unlinked.length === 1 ? `“${unlinked[0].name.trim()}” is not linked to a product: what arrives on it` : `${unlinked.length} lines are not linked to a product: what arrives on them`} does not go into stock. For goods, remove the line, search the product above and pick it from the list.
            </p>
          )}
          <p className="text-xs text-dim">Search a product so the goods go into its stock when they arrive. Typed text becomes a line with no product. Warranty: the vendor's, in months from the day the goods arrive; blank uses the vendor's {vendor?.warrantyMonths != null ? `${vendor.warrantyMonths} months` : '(none set)'}.</p>
        </div>
        <PaymentChoice terms={terms} onTerms={setTerms} days={days} onDays={setDays} vendorName={vendor?.name || ''} vendorDays={vendor?.creditDays} />
        <CreditRoom vendorId={vendorId} terms={terms} adding={total} gate={gate} onPayInFull={() => setTerms('advance')} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Wanted by (optional)"><Input type="date" value={expectedAt} onChange={(e) => setExpectedAt(e.target.value)} /></Field>
          <Field label="Note to the vendor (optional)"><Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
        </div>
        {good.length > 0 && <p className="text-right text-[14px]">Total with GST <b className="tabular-nums">{money(total)}</b></p>}
      </div>
    </Dialog>
  )
}

/** The vendor's answer and its dispatches (from its partner portal). */
function VendorTrack({ d }: { d: Order }) {
  const qc = useQueryClient()
  const can = useCan()
  // Whoever may buy or receive may record a step of the courier (backend procure/index.js), as the vendor may in its portal.
  const canRecord = can('purchases.edit') || can('purchases.create') || can('inventory.adjust')
  return (
    <section aria-label="Vendor" className="grid gap-2 rounded-[18px] border border-card-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13.5px]">Vendor</b>
        <Badge tone={VENDOR_TONE[d.vendorState]}>{VENDOR_LABEL[d.vendorState]}</Badge>
        {d.acceptedAt && d.vendorState !== 'sent' && d.vendorState !== 'declined' && <span className="text-xs text-dim">approved {fmtDate(d.acceptedAt)}{d.acceptedByName ? ` by ${d.acceptedByName}` : ''}</span>}
      </div>
      {d.vendorState === 'sent' && <p className="text-[12.5px] text-dim">Sent to the vendor’s portal. You are told as soon as they approve or decline it, and when they dispatch it.</p>}
      {d.notes && <p className="text-[12.5px] text-dim">Your note to the vendor: {d.notes}</p>}
      {d.vendorState === 'declined' && <p className="text-[13px] text-bad">Declined{d.declinedAt ? ` on ${fmtDate(d.declinedAt)}` : ''}: {d.vendorNote}</p>}
      {d.shipments.length > 0 && (
        <ul className="divide-y divide-line" aria-label="Dispatches">
          {d.shipments.map((s) => (
            <ShipmentCard<Order> key={s.id} s={s} side="company" url={`/procure/orders/${d.id}/shipments/${s.id}/status`} canRecord={canRecord} onRecorded={() => { toast.success('Courier updated: the vendor is told'); qc.invalidateQueries({ queryKey: ['procure'] }) }} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** How the order is paid: the terms, paid and still owed, when it is due, and paying against it. */
function OrderPay({ d, onPaid }: { d: Order; onPaid: () => void }) {
  const can = useCan()
  const [paying, setPaying] = useState(false)
  const [f, setF] = useState({ amount: '', mode: 'Bank transfer', paidAt: '' })
  const [proof, setProof] = useState<Proof>(emptyProof)
  const rule = useProofRule(f.mode)
  const mny = d.money
  const pay = useMutation({
    mutationFn: () => post<Order>(`/procure/orders/${d.id}/pay`, { amount: Number(f.amount), mode: f.mode, ...proofBody(proof), paidAt: f.paidAt || undefined }),
    onSuccess: (o) => { toast.success(`Paid ${money(Number(f.amount) * 100)} against ${o.number}`); setPaying(false); onPaid() },
    onError: errMsg,
  })
  if (!mny) return null
  // What this reader may pay: a bill filed under another branch is paid there (backend payments.js).
  const owed = Math.max(0, Math.min(mny.balance, mny.payable ?? mny.balance))
  const elsewhere = Math.max(0, mny.balance) - owed
  // Paid beyond what it owes once nothing more will be billed on it: the vendor owes it back (backend orderMoney toRecover).
  const recover = mny.toRecover || 0
  return (
    <section aria-label="Payment" className="grid gap-2 rounded-[18px] border border-card-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13.5px]">Payment</b>
        <MoneyBadge m={mny} />
        <span className="flex-1" />
        {can('purchases.edit') && owed > 0 && d.status !== 'cancelled' && !paying && (
          <Button size="sm" variant="secondary" onClick={() => { setF({ amount: String(owed / 100), mode: 'Bank transfer', paidAt: '' }); setProof(emptyProof()); setPaying(true) }}><IndianRupee className="h-4 w-4" /> Pay</Button>
        )}
      </div>
      <p className="text-[12.5px] text-dim">{termsText(d.terms, d.creditDays)}{mny.dueOn && mny.state !== 'paid' ? ` · due ${fmtDate(mny.dueOn)}` : ''}</p>
      <div className="grid grid-cols-3 gap-2 text-[13px]">
        <span>Order <b className="block tabular-nums">{money(mny.billed > mny.total ? mny.billed : mny.total)}</b></span>
        <span>Paid <b className="block tabular-nums">{money(mny.paid)}</b></span>
        <span>{recover > 0 ? 'To recover' : mny.balance < 0 ? 'Paid ahead' : 'To pay'} <b className={`block tabular-nums ${mny.state === 'overdue' || recover > 0 ? 'text-bad' : ''}`}>{money(Math.abs(mny.balance))}</b></span>
      </div>
      {!!mny.notComing && d.status !== 'cancelled' && <p className="text-xs text-dim">{money(mny.notComing)} of the order is not coming (closed with the vendor), so it is not owed.</p>}
      {mny.advance > 0 && (
        <p className="text-xs text-dim">
          {recover <= 0
            ? `${money(mny.advance)} paid ahead is held on this order and pays the vendor’s bill when you record it.`
            : mny.advance > recover
              ? `${money(mny.advance)} paid ahead is held on this order: ${money(mny.advance - recover)} pays the vendor’s bill when you record it, and ${money(recover)} is to recover from the vendor.`
              : `${money(recover)} was paid ahead and will not be billed: it is to recover from the vendor.`}
        </p>
      )}
      {elsewhere > 0 && d.status !== 'cancelled' && <p className="text-xs text-dim">{money(elsewhere)} of this is on a bill filed under another branch and is paid there.</p>}
      {paying && (
        <form className="grid gap-2 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); pay.mutate() }}>
          <Field label="Amount ₹"><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^0-9.]/g, '') })} autoFocus /></Field>
          <Field label="Paid by">
            <Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
              {['Bank transfer', 'UPI', 'Cash', 'Cheque', 'Card', 'Other'].map((x) => <option key={x}>{x}</option>)}
            </Select>
          </Field>
          <Field label="Date (optional)" className="sm:col-span-2"><Input type="date" value={f.paidAt} onChange={(e) => setF({ ...f, paidAt: e.target.value })} /></Field>
          <ProofFields mode={f.mode} value={proof} onChange={setProof} className="sm:col-span-4" />
          <div className="flex gap-2 sm:col-span-4">
            <Button type="submit" size="sm" disabled={!(Number(f.amount) > 0) || (rule.required && !proof.files.length)} loading={pay.isPending}>Record payment</Button>
            <Button size="sm" variant="ghost" onClick={() => setPaying(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  )
}

/** The order, what the vendor dispatched and invoiced, and what was billed: in money, with what does not agree. */
function OrderMatch({ m }: { m: Match }) {
  const coming = m.lines.filter((l) => l.inTransit > 0)
  return (
    <section aria-label="Order, invoice and bill" className="grid gap-2 rounded-[18px] border border-card-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13.5px]">Order, invoice and bill</b>
        <Badge tone={m.ok ? 'ok' : 'warn'}>{m.ok ? 'They agree' : `${m.issues.length} to check`}</Badge>
      </div>
      <div className="grid grid-cols-2 gap-2 text-[13px] sm:grid-cols-4">
        <span>Ordered <b className="block tabular-nums">{money(m.amounts.ordered)}</b></span>
        <span>Dispatched <b className="block tabular-nums">{money(m.amounts.dispatched)}</b></span>
        <span>Vendor invoiced <b className="block tabular-nums">{money(m.amounts.invoiced)}</b></span>
        <span>Billed <b className="block tabular-nums">{money(m.amounts.billed)}</b></span>
      </div>
      {coming.length > 0 && <p className="text-[12.5px] text-dim">On the way: {coming.map((l) => `${l.inTransit} ${l.unit} ${l.name}`.replace(/\s+/g, ' ')).join(', ')}</p>}
      {m.issues.length > 0 && (
        <ul className="grid list-disc gap-1 pl-4 text-[12.5px] text-warn">
          {m.issues.map((x) => <li key={x}>{x}</li>)}
        </ul>
      )}
      {m.issues.some(hasReason) && <p className="text-xs text-dim">The words in brackets are the reason the vendor typed on its invoice for a price or GST rate that is not the order’s.</p>}
    </section>
  )
}

/** A line of an invoice the vendor made in the portal whose price or GST rate is not the order's carries the vendor's reason in brackets (backend procure/dispatch.js matchOf). */
const hasReason = (issue: string) => /^Line ".*" of invoice .*\)$/.test(issue)

/** A dispatch's invoice as the company's screen gets it: what the vendor's own screen gets, and whether the typed bank line needs a look (backend shipmentDocs). */
type MadeInvoice = NonNullable<Shipment['invoice']> & { bankLineDiffers?: boolean }

/**
 * The tax invoices the vendor made in its portal (in the supplier format), one line each: Print invoice opens the PDF the company's screen can read
 * (purchases.view). The bank line on such an invoice is text the vendor typed, and a changed bank line is how a payment goes to the wrong person, so
 * when it shows an account number that is not the bank saved for the vendor the line says so, in plain words, before anyone pays.
 */
function VendorInvoices({ d }: { d: Order }) {
  const can = useCan()
  const made = (d.shipments ?? []).flatMap((s) => (s.invoice?.made ? [{ s, inv: s.invoice as MadeInvoice }] : []))
  if (!made.length) return null
  return (
    <section aria-label="Invoices the vendor made" className="grid gap-2 rounded-[18px] border border-card-line p-3">
      <b className="text-[13.5px]">Invoices the vendor made</b>
      <ul className="divide-y divide-line">
        {made.map(({ s, inv }) => (
          <li key={s.id} className="grid gap-1.5 py-2 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <FileText className="h-4 w-4 shrink-0 text-faint" aria-hidden />
              <span className="min-w-0 flex-1 text-[13px]">
                <b>Invoice {inv.number}</b>
                {inv.date ? ` · ${fmtDate(inv.date)}` : ''}
                {inv.amount != null ? <> · <span className="tabular-nums">{money(inv.amount)}</span></> : null}
                <span className="block text-xs text-dim">For the dispatch by {s.carrier}{inv.billed ? ', billed' : ', not billed yet'}</span>
              </span>
              {can('purchases.view') && (
                <Button size="sm" variant="secondary" className="sm:h-9" aria-label={`Print invoice ${inv.number}`} onClick={() => void openPdf(`/procure/orders/${d.id}/shipments/${s.id}/invoice/pdf`)}>
                  <Printer className="h-4 w-4" aria-hidden /> Print invoice
                </Button>
              )}
            </div>
            {inv.bankLineDiffers && (
              <p role="status" className="flex items-start gap-1.5 rounded-lg bg-[color-mix(in_srgb,var(--warn)_12%,transparent)] px-3 py-2 text-[12.5px] font-semibold text-warn">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                The bank line on the invoice is not the vendor's saved bank: check it before paying.
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** One order: its lines (ordered, received, billed), the documents before and after it, receiving goods and making the bill. */
function OrderSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const o = useQuery({ queryKey: ['procure', 'order', id], queryFn: () => get<Order>(`/procure/orders/${id}`), enabled: Boolean(id) })
  /** Null until typed: the bill starts from the vendor's invoice on the order, if it gave one. */
  const [billNo, setBillNo] = useState<string | null>(null)
  useEffect(() => { setBillNo(null) }, [id])
  const done = (msg: string) => { toast.success(msg); qc.invalidateQueries({ queryKey: ['procure'] }); refreshBilling(qc) }
  const d = o.data
  const billNoNow = billNo ?? d?.openInvoices?.[0]?.number ?? ''
  const key = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
  /** The vendor's invoice this bill number is (the bill takes its date). */
  const invoice = billNoNow.trim() ? d?.openInvoices?.find((i) => key(i.number) === key(billNoNow)) : undefined
  const bill = useMutation({
    mutationFn: () => post<{ bill: { number: string; grandTotal: number } }>(`/procure/orders/${id}/bill`, { billNo: billNoNow.trim() || undefined, date: invoice?.date || undefined }),
    onSuccess: (r) => done(`Bill ${r.bill.number} recorded (${money(r.bill.grandTotal)})`),
    onError: errMsg,
  })
  const cancel = useMutation({ mutationFn: () => post<Order>(`/procure/orders/${id}/cancel`), onSuccess: () => done('Order cancelled'), onError: errMsg })
  const sent = new Map(d?.match?.lines.map((l) => [l.lineId, l.dispatched]) || [])
  const toCome = d?.items.filter((i) => i.received < i.qty) || []
  const toBill = d?.items.some((i) => i.received > (i.billed || 0))
  return (
    <Dialog open={Boolean(id)} onOpenChange={(x) => !x && onClose()} title={d ? `${d.number} · ${d.vendorSnapshot?.name || ''}` : 'Purchase order'} description={d ? `${PO_LABEL[d.status]} · ${money(d.totals.grandTotal)} with GST` : undefined} className="max-w-2xl" footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      {!d ? <SkeletonRows rows={3} /> : (
        <div className="grid gap-4">
          {/* Scrolls sideways inside its own box on a phone, and says so while a column (Received, Billed) is off the edge. */}
          <Table
            min={0}
            head={<tr><th className="min-w-[8rem] px-3 py-2">Item</th><th className="px-2 py-2 text-right">Ordered</th>{d.match && <th className="px-2 py-2 text-right">Dispatched</th>}<th className="px-2 py-2 text-right">Received</th><th className="py-2 pl-2 pr-3 text-right">Billed</th></tr>}
          >
            {d.items.map((i) => (
              <tr key={i.id} className="border-t border-line">
                <td className="px-3 py-1.5">{i.name} <span className="block text-dim sm:inline">@ {money(i.unitPrice)}{i.warrantyMonths != null ? ` · ${i.warrantyMonths} mo vendor warranty` : ''}</span></td>
                <td className="px-2 py-1.5 text-right tabular-nums">{i.qty}</td>
                {d.match && <td className="px-2 py-1.5 text-right tabular-nums">{sent.get(i.id) || 0}</td>}
                <td className="px-2 py-1.5 text-right tabular-nums">{i.received}</td>
                <td className="py-1.5 pl-2 pr-3 text-right tabular-nums">{i.billed || 0}</td>
              </tr>
            ))}
          </Table>
          <p className="text-[12.5px] text-dim">
            {d.requests?.length ? <>From {d.requests.map((r) => r.number).join(', ')}{d.receipts?.length ? ' · ' : ''}</> : null}
            {d.receipts?.length ? (
              <>
                Received:{' '}
                {d.receipts.map((r, k) => (
                  <span key={r.id}>
                    {k > 0 && ', '}
                    <Link className="font-bold text-accent hover:underline" to={`/billing?tab=buying&grn=${r.id}`}>{r.number}</Link>
                    {' '}({[fmtDate(r.receivedAt), r.challanNo && `challan ${r.challanNo}`, r.state === 'inspecting' && 'being inspected', r.missing && `${r.missing} missing`, r.unexpected && `${r.unexpected} not on the vendor’s list`].filter(Boolean).join(', ')})
                  </span>
                ))}
              </>
            ) : !d.requests?.length ? 'Nothing received yet.' : null}
          </p>
          {d.bills?.length ? (
            <p className="text-[13px]">Bills: {d.bills.map((b, k) => <span key={b.id || `other-${k}`}>{k > 0 && ', '}{b.otherBranch ? <span className="text-dim">billed in another branch</span> : <><Link className="font-bold text-accent hover:underline" to={`/billing/purchases/${b.id}`}>{b.number}</Link> ({money(b.grandTotal)}{b.balance ? `, ${money(b.balance)} to pay` : ', paid'})</>}</span>)}</p>
          ) : null}
          {/* Keyed by the order, so another order starts with only its latest steps shown. */}
          <OrderJourney key={d.id} id={d.id} />
          {showVendor(d) && <VendorTrack d={d} />}
          <VendorInvoices d={d} />
          {d.match && <OrderMatch m={d.match} />}
          <OrderPay d={d} onPaid={() => { qc.invalidateQueries({ queryKey: ['procure'] }); refreshBilling(qc) }} />
          {d.status !== 'cancelled' && toCome.length > 0 && ['purchases.create', 'inventory.adjust'].some(can) && (
            // A fresh form after each receipt (its quantities, serials and choices start empty again).
            <ReceiveForm key={d.receipts?.length || 0} order={d} onDone={done} />
          )}
          {toBill && can('purchases.create') && (
            <section aria-label="Vendor bill" className="grid gap-1.5">
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Vendor’s bill no." className="min-w-0 flex-1">
                  {(d.openInvoices?.length || 0) > 1 ? (
                    <Select value={invoice ? invoice.number : ''} onChange={(e) => setBillNo(e.target.value)}>
                      {(d.openInvoices || []).map((x) => <option key={x.id} value={x.number}>{x.number}{x.amount != null ? ` · ${money(x.amount)}` : ''}</option>)}
                      <option value="">Another number…</option>
                    </Select>
                  ) : null}
                  {((d.openInvoices?.length || 0) <= 1 || !invoice) && <Input value={billNoNow} onChange={(e) => setBillNo(e.target.value)} aria-label="Vendor’s bill number" />}
                </Field>
                <Button loading={bill.isPending} onClick={() => bill.mutate()}><Receipt className="h-4 w-4" /> Record the bill</Button>
              </div>
              {invoice && <p className="text-xs text-dim">From the vendor’s invoice {invoice.number}{invoice.date ? `, dated ${fmtDate(invoice.date)}` : ''}{invoice.amount != null ? `, ${money(invoice.amount)}` : ''}. The bill is made from the goods received, at the order’s prices.</p>}
            </section>
          )}
          {d.status === 'open' && can('purchases.edit') && <Button variant="ghost" className="w-fit" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel the order</Button>}
        </div>
      )}
    </Dialog>
  )
}
