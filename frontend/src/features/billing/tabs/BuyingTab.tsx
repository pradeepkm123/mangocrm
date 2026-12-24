import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ClipboardList, PackageCheck, PackageOpen, Receipt, ShoppingCart, Trash2 } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { fmtDate } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { money, refreshBilling } from '../kit'
import type { Vendor } from '../types'

/**
 * Buying: what to reorder, purchase requests (asked → approved → ordered), and purchase orders with
 * their goods receipts (stock comes in) and the vendor's bill (an ordinary purchase in Purchases).
 * Every figure here is read from the documents (backend modules/procure).
 */
type Line = { productId?: string; name: string; unit?: string; qty: number; note?: string }
type Req = { id: string; number: string; items: Line[]; reason?: string; neededBy?: string; status: 'pending' | 'approved' | 'rejected' | 'ordered' | 'cancelled'; source: 'person' | 'rule'; requestedBy?: string; requestedByName?: string; decidedByName?: string; decisionNote?: string; vendorId?: string; orderId?: string | null; createdAt: string }
type OLine = { id: string; productId?: string; name: string; unit?: string; qty: number; unitPrice: number; gstRate: number; received: number; billed?: number }
type Order = {
  id: string; number: string; date: string; expectedAt?: string; vendorId: string; vendorSnapshot?: { name?: string }; items: OLine[]; status: 'open' | 'partly_received' | 'received' | 'billed' | 'cancelled'
  totals: { taxable: number; tax: number; grandTotal: number }; requests?: { id: string; number: string; status: string }[]; receipts?: { id: string; number: string; receivedAt: string; receivedByName?: string; challanNo?: string }[]; bills?: { id: string; number: string; status: string; grandTotal: number; balance: number }[]
}
type Reorder = { productId: string; name: string; unit?: string; stock: number; lowStockAt: number; onOrder: number; onOrderIn: string[]; suggest: number; vendorId: string | null; vendorName: string | null; cost: number }

const REQ_TONE: Record<Req['status'], Tone> = { pending: 'warn', approved: 'info', rejected: 'bad', ordered: 'ok', cancelled: 'neutral' }
const REQ_LABEL: Record<Req['status'], string> = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Not approved', ordered: 'Ordered', cancelled: 'Cancelled' }
const PO_TONE: Record<Order['status'], Tone> = { open: 'info', partly_received: 'warn', received: 'accent', billed: 'ok', cancelled: 'neutral' }
const PO_LABEL: Record<Order['status'], string> = { open: 'Ordered', partly_received: 'Part received', received: 'All received', billed: 'Billed', cancelled: 'Cancelled' }
const lineText = (items: Line[]) => items.map((i) => `${i.qty} ${i.unit || ''} ${i.name}`.replace(/\s+/g, ' ')).join(', ')

export default function BuyingTab() {
  const can = useCan()
  const [sp] = useSearchParams()
  const [view, setView] = useState<'reorder' | 'requests' | 'orders'>(sp.get('po') ? 'orders' : sp.get('pr') ? 'requests' : 'reorder')
  return (
    <div className="space-y-3">
      <Segmented
        label="Buying"
        value={view}
        onChange={setView}
        options={[
          { value: 'reorder', label: 'Reorder' },
          { value: 'requests', label: 'Purchase requests' },
          { value: 'orders', label: 'Purchase orders', disabled: !can('purchases.view') },
        ]}
      />
      {view === 'reorder' ? <ReorderView /> : view === 'requests' ? <RequestsView focus={sp.get('pr')} /> : <OrdersView focus={sp.get('po')} />}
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
  const [items, setItems] = useState<Line[]>([])
  const [reason, setReason] = useState('')
  const [neededBy, setNeededBy] = useState('')
  useEffect(() => { if (lines) { setItems(lines.length ? lines : [{ name: '', qty: 1 }]); setReason(''); setNeededBy('') } }, [lines])
  const m = useMutation({
    mutationFn: () => post<Req>('/procure/requests', { items: items.filter((i) => i.qty > 0 && (i.productId || i.name.trim())).map((i) => ({ productId: i.productId, name: i.productId ? undefined : i.name.trim(), qty: i.qty, note: i.note || undefined })), reason: reason.trim() || undefined, neededBy: neededBy || undefined }),
    onSuccess: (r) => { toast.success(`${r.number} sent for approval`); qc.invalidateQueries({ queryKey: ['procure'] }); onClose() },
    onError: errMsg,
  })
  return (
    <Dialog
      open={Boolean(lines)}
      onOpenChange={(o) => !o && onClose()}
      title="Purchase request"
      description="A buyer approves it before anything is ordered."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={m.isPending} onClick={() => m.mutate()}>Send for approval</Button></>}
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
  const [declining, setDeclining] = useState<Req | null>(null)
  const [note, setNote] = useState('')
  const decide = useMutation({
    mutationFn: ({ r, approve }: { r: Req; approve: boolean }) => post<Req>(`/procure/requests/${r.id}/decide`, { approve, note: note.trim() || undefined }),
    onSuccess: (r) => { toast.success(r.status === 'approved' ? `${r.number} approved` : `${r.number} not approved`); setDeclining(null); setNote(''); qc.invalidateQueries({ queryKey: ['procure'] }) },
    onError: errMsg,
  })
  const cancel = useMutation({ mutationFn: (r: Req) => post<Req>(`/procure/requests/${r.id}/cancel`), onSuccess: () => qc.invalidateQueries({ queryKey: ['procure'] }), onError: errMsg })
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
              <li key={r.id} className={`flex flex-wrap items-start gap-3 px-5 py-3 ${focus === r.id ? 'bg-tint' : ''}`}>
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

/** A purchase order to a vendor for an approved request: the vendor, and the price of each line. */
function OrderDialog({ from, onClose }: { from: Req | null; onClose: () => void }) {
  const qc = useQueryClient()
  const vendors = useQuery({ queryKey: ['billing', 'vendors', 'pick'], queryFn: () => api<Page<Vendor>>(`/billing/vendors${qs({ status: 'active', limit: 200 })}`), enabled: Boolean(from) })
  const [vendorId, setVendorId] = useState('')
  const [expectedAt, setExpectedAt] = useState('')
  const [lines, setLines] = useState<{ productId?: string; name: string; qty: number; price: string; gstRate: number }[]>([])
  useEffect(() => {
    if (from) { setVendorId(from.vendorId || ''); setExpectedAt(''); setLines(from.items.map((i) => ({ productId: i.productId, name: i.name, qty: i.qty, price: '', gstRate: 18 }))) }
  }, [from])
  const m = useMutation({
    mutationFn: () => post<Order>('/procure/orders', { vendorId, requestIds: [from!.id], expectedAt: expectedAt || undefined, items: lines.map((l) => ({ productId: l.productId, name: l.productId ? undefined : l.name, qty: l.qty, unitPrice: Number(l.price || 0), gstRate: l.gstRate })) }),
    onSuccess: (o) => { toast.success(`${o.number} made`, { description: `${money(o.totals.grandTotal)} to ${o.vendorSnapshot?.name || 'the vendor'}` }); qc.invalidateQueries({ queryKey: ['procure'] }); onClose() },
    onError: errMsg,
  })
  return (
    <Dialog
      open={Boolean(from)}
      onOpenChange={(o) => !o && onClose()}
      title={`Order for ${from?.number || ''}`}
      description="The agreed price of each line, before GST."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!vendorId} loading={m.isPending} onClick={() => m.mutate()}>Make the order</Button></>}
    >
      <div className="grid gap-3">
        <Field label="Vendor">
          <Select value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
            <option value="">Choose a vendor</option>
            {(vendors.data?.data || []).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </Select>
        </Field>
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_72px_100px_76px] items-end gap-2">
            <Field label={i === 0 ? 'Item' : undefined}><Input value={l.name} disabled aria-label={`Item ${i + 1}`} /></Field>
            <Field label={i === 0 ? 'Qty' : undefined}><Input type="number" min={0} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value) } : x)))} aria-label={`Quantity of ${l.name}`} /></Field>
            <Field label={i === 0 ? 'Price ₹' : undefined}><Input inputMode="decimal" value={l.price} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, price: e.target.value.replace(/[^0-9.]/g, '') } : x)))} aria-label={`Price of ${l.name}`} /></Field>
            <Field label={i === 0 ? 'GST %' : undefined}>
              <Select value={l.gstRate} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, gstRate: Number(e.target.value) } : x)))} aria-label={`GST of ${l.name}`}>
                {[0, 5, 12, 18, 28].map((g) => <option key={g} value={g}>{g}</option>)}
              </Select>
            </Field>
          </div>
        ))}
        <Field label="Expected by (optional)"><Input type="date" value={expectedAt} onChange={(e) => setExpectedAt(e.target.value)} /></Field>
      </div>
    </Dialog>
  )
}

function OrdersView({ focus }: { focus: string | null }) {
  const list = useQuery({ queryKey: ['procure', 'orders'], queryFn: () => get<Order[]>('/procure/orders') })
  const [open, setOpen] = useState<string | null>(focus)
  if (list.error) return <ErrorState error={list.error} onRetry={list.refetch} />
  if (!list.data) return <SkeletonRows rows={4} />
  return (
    <Panel title="Purchase orders" pad={false}>
      {list.data.length ? (
        <ul className="divide-y divide-line" aria-label="Purchase orders">
          {list.data.map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => setOpen(o.id)} className="flex w-full flex-wrap items-center gap-3 px-5 py-3 text-left hover:bg-hover" aria-label={`Open ${o.number}`}>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2"><b className="text-[14px]">{o.number}</b><Badge tone={PO_TONE[o.status]}>{PO_LABEL[o.status]}</Badge></span>
                  <span className="block text-[12.5px] text-dim">{o.vendorSnapshot?.name} · {fmtDate(o.date)}{o.expectedAt ? ` · expected ${fmtDate(o.expectedAt)}` : ''} · {o.items.length} line{o.items.length === 1 ? '' : 's'}</span>
                </span>
                <b className="tabular-nums">{money(o.totals.grandTotal)}</b>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="No purchase orders yet" icon={<PackageOpen className="h-6 w-6" />}>Approved purchase requests are ordered from here.</Empty>
      )}
      <OrderSheet id={open} onClose={() => setOpen(null)} />
    </Panel>
  )
}

/** One order: its lines (ordered, received, billed), the documents before and after it, receiving goods and making the bill. */
function OrderSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const o = useQuery({ queryKey: ['procure', 'order', id], queryFn: () => get<Order>(`/procure/orders/${id}`), enabled: Boolean(id) })
  const [qty, setQty] = useState<Record<string, string>>({})
  const [challanNo, setChallanNo] = useState('')
  const [billNo, setBillNo] = useState('')
  useEffect(() => { setQty({}); setChallanNo(''); setBillNo('') }, [id])
  const done = (msg: string) => { toast.success(msg); setQty({}); qc.invalidateQueries({ queryKey: ['procure'] }); refreshBilling(qc) }
  const receive = useMutation({
    mutationFn: () => post<Order>(`/procure/orders/${id}/receive`, { items: Object.entries(qty).filter(([, v]) => Number(v) > 0).map(([lineId, v]) => ({ lineId, qty: Number(v) })), challanNo: challanNo.trim() || undefined }),
    onSuccess: (r) => done(`Goods received: ${r.receipts?.at(-1)?.number || ''}`),
    onError: errMsg,
  })
  const bill = useMutation({
    mutationFn: () => post<{ bill: { number: string; grandTotal: number } }>(`/procure/orders/${id}/bill`, { billNo: billNo.trim() || undefined }),
    onSuccess: (r) => done(`Bill ${r.bill.number} recorded (${money(r.bill.grandTotal)})`),
    onError: errMsg,
  })
  const cancel = useMutation({ mutationFn: () => post<Order>(`/procure/orders/${id}/cancel`), onSuccess: () => done('Order cancelled'), onError: errMsg })
  const d = o.data
  const toCome = d?.items.filter((i) => i.received < i.qty) || []
  const toBill = d?.items.some((i) => i.received > (i.billed || 0))
  return (
    <Dialog open={Boolean(id)} onOpenChange={(x) => !x && onClose()} title={d ? `${d.number} · ${d.vendorSnapshot?.name || ''}` : 'Purchase order'} description={d ? `${PO_LABEL[d.status]} · ${money(d.totals.grandTotal)} with GST` : undefined} footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      {!d ? <SkeletonRows rows={3} /> : (
        <div className="grid gap-4">
          <table className="w-full text-[13px]">
            <thead><tr className="text-left text-[11px] uppercase tracking-wider text-faint"><th className="py-1">Item</th><th className="py-1 text-right">Ordered</th><th className="py-1 text-right">Received</th><th className="py-1 text-right">Billed</th></tr></thead>
            <tbody>
              {d.items.map((i) => (
                <tr key={i.id} className="border-t border-line">
                  <td className="py-1.5">{i.name} <span className="text-dim">@ {money(i.unitPrice)}</span></td>
                  <td className="py-1.5 text-right tabular-nums">{i.qty}</td>
                  <td className="py-1.5 text-right tabular-nums">{i.received}</td>
                  <td className="py-1.5 text-right tabular-nums">{i.billed || 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-[12.5px] text-dim">
            {[d.requests?.length && `From ${d.requests.map((r) => r.number).join(', ')}`, d.receipts?.length && `Received: ${d.receipts.map((r) => `${r.number} (${fmtDate(r.receivedAt)}${r.challanNo ? `, challan ${r.challanNo}` : ''})`).join(', ')}`].filter(Boolean).join(' · ') || 'Nothing received yet.'}
          </p>
          {d.bills?.length ? (
            <p className="text-[13px]">Bills: {d.bills.map((b, k) => <span key={b.id}>{k > 0 && ', '}<Link className="font-bold text-accent hover:underline" to={`/billing/purchases/${b.id}`}>{b.number}</Link> ({money(b.grandTotal)}{b.balance ? `, ${money(b.balance)} to pay` : ', paid'})</span>)}</p>
          ) : null}
          {d.status !== 'cancelled' && toCome.length > 0 && ['purchases.create', 'inventory.adjust'].some(can) && (
            <section aria-label="Receive goods" className="grid gap-2 rounded-[18px] border border-card-line p-3">
              <b className="text-[13.5px]">Goods that arrived</b>
              {toCome.map((i) => (
                <div key={i.id} className="grid grid-cols-[minmax(0,1fr)_96px] items-center gap-2">
                  <span className="text-[13px]">{i.name} <span className="text-dim">({i.qty - i.received} to come)</span></span>
                  <Input type="number" min={0} max={i.qty - i.received} value={qty[i.id] ?? ''} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} aria-label={`Received of ${i.name}`} />
                </div>
              ))}
              <Input value={challanNo} onChange={(e) => setChallanNo(e.target.value)} placeholder="Vendor’s delivery note no. (optional)" aria-label="Vendor’s delivery note number" />
              <Button size="sm" className="w-fit" disabled={!Object.values(qty).some((v) => Number(v) > 0)} loading={receive.isPending} onClick={() => receive.mutate()}><PackageCheck className="h-4 w-4" /> Receive into stock</Button>
            </section>
          )}
          {toBill && can('purchases.create') && (
            <section aria-label="Vendor bill" className="flex flex-wrap items-end gap-2">
              <Field label="Vendor’s bill no." className="min-w-0 flex-1"><Input value={billNo} onChange={(e) => setBillNo(e.target.value)} /></Field>
              <Button loading={bill.isPending} onClick={() => bill.mutate()}><Receipt className="h-4 w-4" /> Record the bill</Button>
            </section>
          )}
          {d.status === 'open' && can('purchases.edit') && <Button variant="ghost" className="w-fit" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel the order</Button>}
        </div>
      )}
    </Dialog>
  )
}
