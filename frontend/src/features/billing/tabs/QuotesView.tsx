import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, FileQuestion, Send, Trash2, X } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { money } from '../kit'
import { ProductAdder } from '../editor/ProductAdder'
import type { VendorStatus } from '../vendor/types'

/**
 * Requests for quotation (docs/VENDOR_SCM_PLAN.md, phase 1): ask vendors for a price, compare their
 * quotes side by side, accept one (the purchase order is made from it) or close it. Every figure comes
 * from the server (backend procure/quotes.js); money is paise.
 */
type Terms = 'credit' | 'advance' | 'on_delivery'
type QLine = { id: string; productId: string | null; name: string; unit: string; qty: number; note: string; available: number | null; unitPrice: number | null; gstRate: number | null; leadDays: number | null; warrantyMonths: number | null; remark: string }
export type Quote = {
  id: string; number: string; vendorId: string; vendorName: string; requestId: string | null; requestNumber?: string | null; group: string
  items: QLine[]; neededBy: string | null; note: string; status: 'sent' | 'quoted' | 'accepted' | 'not_chosen' | 'rejected' | 'declined' | 'cancelled'; expired: boolean
  terms: Terms | null; creditDays: number | null; validUntil: string | null; deliveryDays: number | null; vendorNote: string
  totals: { taxable: number; tax: number; grandTotal: number } | null; quotedAt: string | null; quotedByName: string; revision: number; declineReason: string
  decidedAt: string | null; decidedByName: string; decisionNote: string; orderId: string | null; orderNumber?: string | null; createdAt: string; createdByName: string; told?: number
}
export type AskFrom = { id: string; number: string; neededBy?: string }

const TONE: Record<Quote['status'], Tone> = { sent: 'warn', quoted: 'info', accepted: 'ok', not_chosen: 'neutral', rejected: 'neutral', declined: 'bad', cancelled: 'neutral' }
const LABEL: Record<Quote['status'], string> = { sent: 'Waiting for the vendor', quoted: 'Quoted', accepted: 'Accepted', not_chosen: 'Not chosen', rejected: 'Not accepted', declined: 'Vendor declined', cancelled: 'Withdrawn' }
const termsShort = (q: Quote) => (q.terms === 'advance' ? 'Advance' : q.terms === 'on_delivery' ? 'On delivery' : q.terms === 'credit' ? `Credit${q.creditDays ? ` ${q.creditDays} days` : ''}` : '')

type Draft = { productId?: string; name: string; unit?: string; qty: string }
/** Whom to ask (backend procure/quotes.js quoteVendors): those carrying the products' brands first, blocked ones left out. */
type QuoteVendor = { id: string; name: string; company: string; city: string; state: string; status: VendorStatus; statusReason: string; brands: string[]; carries: string[] }

/** Ask one or more vendors for a quote: on an approved purchase request's lines, or on lines typed here. */
export function AskQuotesDialog({ open, from, onClose, onSent }: { open: boolean; from?: AskFrom | null; onClose: () => void; onSent?: () => void }) {
  const qc = useQueryClient()
  const [picked, setPicked] = useState<string[]>([])
  const [lines, setLines] = useState<Draft[]>([])
  // The products asked for decide whose brands come first: the request's, or the lines picked here.
  const productIds = from ? '' : [...new Set(lines.map((l) => l.productId).filter(Boolean))].join(',')
  const vendors = useQuery({
    queryKey: ['billing', 'vendors', 'quote', from?.id || '', productIds],
    queryFn: () => get<{ brands: string[]; vendors: QuoteVendor[] }>(`/procure/quote-vendors${qs({ requestId: from?.id, productIds: productIds || undefined })}`),
    enabled: open,
    placeholderData: keepPreviousData,
  })
  const [neededBy, setNeededBy] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => { if (open) { setPicked([]); setLines([]); setNeededBy(from?.neededBy || ''); setNote('') } }, [open, from])
  const good = lines.filter((l) => Number(l.qty) > 0 && l.name.trim())
  const m = useMutation({
    mutationFn: () => post<Quote[]>('/procure/quotes', {
      vendorIds: picked, requestId: from?.id, neededBy: neededBy || undefined, note: note.trim() || undefined,
      items: from ? undefined : good.map((l) => ({ productId: l.productId, name: l.productId ? undefined : l.name.trim(), qty: Number(l.qty) })),
    }),
    onSuccess: (list) => {
      const silent = list.filter((q) => !q.told).map((q) => q.vendorName)
      toast.success(`Asked ${list.length} vendor${list.length === 1 ? '' : 's'} for a quote`, { description: silent.length ? `${silent.join(', ')} ${silent.length === 1 ? 'has' : 'have'} no portal login: send the request by phone or email too.` : 'Each vendor sees it in its partner portal.' })
      qc.invalidateQueries({ queryKey: ['procure'] })
      onSent?.()
      onClose()
    },
    onError: errMsg,
  })
  const toggle = (id: string, on: boolean) => setPicked(on ? [...picked, id] : picked.filter((x) => x !== id))
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={from ? `Ask for quotes: ${from.number}` : 'Ask for quotes'}
      description="Each vendor gets the same lines in its partner portal and answers with its quantity, price, delivery and payment terms."
      className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!picked.length || (!from && !good.length)} loading={m.isPending} onClick={() => m.mutate()}><Send className="h-4 w-4" /> Send to {picked.length || ''} vendor{picked.length === 1 ? '' : 's'}</Button></>}
    >
      <div className="grid gap-3">
        <Field label="Vendors">
          {vendors.error ? <ErrorState error={vendors.error} onRetry={vendors.refetch} /> : !vendors.data ? <SkeletonRows rows={3} /> : (
            <div className="grid gap-1.5">
              {vendors.data.brands.length > 0 && <p className="text-xs text-dim">Brands asked for: {vendors.data.brands.join(', ')}. Vendors that carry them come first.</p>}
              {vendors.data.vendors.length ? (
                <div className="grid max-h-56 gap-1.5 overflow-y-auto rounded-xl border border-line p-2.5 sm:grid-cols-2">
                  {vendors.data.vendors.map((v) => v.status === 'active' ? (
                    <span key={v.id} className="flex flex-wrap items-center gap-1.5">
                      <Checkbox checked={picked.includes(v.id)} onChange={(on) => toggle(v.id, on)} label={`${v.name}${v.state ? ` · ${v.state}` : ''}`} />
                      {v.carries.length > 0 && <Badge tone="accent">Carries {v.carries.join(', ')}</Badge>}
                    </span>
                  ) : (
                    // On hold: listed with its reason, never asked (the server refuses it too).
                    <span key={v.id} className="text-[13px] text-dim" title={v.statusReason || undefined}>
                      {v.name} <Badge tone="warn">On hold</Badge>{v.carries.length > 0 && <> <Badge tone="accent">Carries {v.carries.join(', ')}</Badge></>}
                      {v.statusReason && <span className="block text-xs">{v.statusReason}</span>}
                    </span>
                  ))}
                </div>
              ) : <p className="text-[13px] text-dim">No vendors to ask. Add vendors under Vendors.</p>}
            </div>
          )}
        </Field>
        {!from && (
          <div className="grid gap-2">
            <b className="text-[13px]">Items</b>
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-[minmax(0,1fr)_88px_36px] items-end gap-2">
                <Field label={i === 0 ? 'Item' : undefined}><Input value={l.name} disabled={Boolean(l.productId)} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} aria-label={`Item ${i + 1}`} /></Field>
                <Field label={i === 0 ? 'Qty' : undefined}><Input type="number" min={0} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} aria-label={`Quantity of ${l.name}`} /></Field>
                <Button size="icon" variant="ghost" aria-label={`Remove ${l.name}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
              </div>
            ))}
            {/* Added after a barcode lookup: onto the lines as they are then. */}
            <ProductAdder bos={false} into="request" price="cost" onAdd={(p, qty) => setLines((ls) => [...ls, { productId: p.id, name: p.name, unit: p.unit, qty: qty || '1' }])} onAddText={(name, qty) => setLines((ls) => [...ls, { name, qty: qty || '1' }])} />
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Needed by (optional)"><Input type="date" value={neededBy} onChange={(e) => setNeededBy(e.target.value)} /></Field>
          <Field label="Note to the vendors (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
        </div>
      </div>
    </Dialog>
  )
}

/** All requests for quotation, one card per request (or per direct ask), the vendors' quotes side by side. */
export function QuotesView({ focus }: { focus: string | null }) {
  const can = useCan()
  const list = useQuery({ queryKey: ['procure', 'quotes'], queryFn: () => get<Quote[]>('/procure/quotes') })
  const [asking, setAsking] = useState(false)
  const [accepting, setAccepting] = useState<Quote | null>(null)
  const [closing, setClosing] = useState<Quote | null>(null)
  if (list.error) return <ErrorState error={list.error} onRetry={list.refetch} />
  if (!list.data) return <SkeletonRows rows={4} />
  const groups = new Map<string, Quote[]>()
  for (const q of list.data) groups.set(q.group, [...(groups.get(q.group) || []), q])
  return (
    <Panel
      title="Quotes from vendors"
      pad={false}
      actions={can('purchases.create') && can('settings.manage') ? <Button size="sm" onClick={() => setAsking(true)}><FileQuestion className="h-4 w-4" /> Ask for quotes</Button> : undefined}
    >
      {groups.size ? (
        <div className="grid gap-3 p-4">
          {[...groups.values()].map((g) => <QuoteGroup key={g[0].group} quotes={g} focus={focus} onAccept={setAccepting} onClose={setClosing} />)}
        </div>
      ) : (
        <Empty title="No requests for quotation yet" icon={<FileQuestion className="h-6 w-6" />}>Ask vendors for a price from an approved purchase request, or here. Their quotes come back from their partner portals.</Empty>
      )}
      <AskQuotesDialog open={asking} onClose={() => setAsking(false)} />
      <AcceptDialog q={accepting} onClose={() => setAccepting(null)} />
      <CloseDialog q={closing} onClose={() => setClosing(null)} />
    </Panel>
  )
}

function QuoteGroup({ quotes, focus, onAccept, onClose }: { quotes: Quote[]; focus: string | null; onAccept: (q: Quote) => void; onClose: (q: Quote) => void }) {
  const can = useCan()
  const head = quotes[0]
  const live = quotes.filter((q) => q.status === 'quoted' && !q.expired && q.totals)
  const lowest = live.length > 1 ? live.reduce((a, q) => (q.totals!.grandTotal < a.totals!.grandTotal ? q : a)) : null
  return (
    <section aria-label={head.requestNumber ? `Quotes for ${head.requestNumber}` : `Quotes ${head.number}`} className={cn('rounded-[18px] border border-card-line', quotes.some((q) => q.id === focus) && 'ring-2 ring-accent')}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <b className="text-[14px]">{head.requestNumber ? `For ${head.requestNumber}` : 'Direct request'}</b>
        <span className="text-[12.5px] text-dim">{[head.items.map((i) => `${i.qty} ${i.unit} ${i.name}`.replace(/\s+/g, ' ')).join(', '), head.neededBy && `needed by ${fmtDate(head.neededBy)}`, `asked ${fmtDate(head.createdAt)}${head.createdByName ? ` by ${head.createdByName}` : ''}`].filter(Boolean).join(' · ')}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-[13px]">
          <thead className="bg-s2 text-left text-xs font-bold text-dim">
            <tr>
              <th className="px-3 py-2">Vendor</th>
              {head.items.map((i) => <th key={i.id} className="px-3 py-2 text-right">{i.name}<span className="block font-normal">asked {i.qty}</span></th>)}
              <th className="px-3 py-2 text-right">Total with GST</th>
              <th className="px-3 py-2">Terms</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {quotes.map((q) => (
              <tr key={q.id} className={cn('border-t border-line align-top', q.id === focus && 'bg-tint')}>
                <td className="px-3 py-2.5">
                  <b>{q.vendorName}</b>
                  <span className="mt-0.5 flex flex-wrap gap-1"><Badge tone={TONE[q.status]}>{LABEL[q.status]}</Badge>{q.expired && <Badge tone="bad">Expired</Badge>}{lowest?.id === q.id && <Badge tone="ok">Lowest</Badge>}</span>
                  <span className="block text-xs text-faint">{q.number}{q.revision > 1 ? ` · revised ${q.revision - 1}×` : ''}</span>
                  {q.status === 'declined' && <span className="block text-xs text-bad">{q.declineReason}</span>}
                  {q.decisionNote && <span className="block text-xs text-dim">{q.decisionNote}</span>}
                </td>
                {q.items.map((i) => (
                  <td key={i.id} className="px-3 py-2.5 text-right tabular-nums">
                    {i.available == null ? <span className="text-faint">—</span> : i.available > 0 ? (
                      <>
                        <span className={cn(i.available < i.qty && 'text-warn')}>{i.available}</span> × {money(i.unitPrice || 0)}
                        <span className="block text-xs text-dim">{[i.gstRate != null && `GST ${i.gstRate}%`, i.leadDays != null && `${i.leadDays} days`, i.warrantyMonths ? `${i.warrantyMonths} mo warranty` : ''].filter(Boolean).join(' · ')}</span>
                      </>
                    ) : <span className="text-dim">Cannot supply</span>}
                    {i.remark && <span className="block text-xs text-faint">{i.remark}</span>}
                  </td>
                ))}
                <td className="px-3 py-2.5 text-right font-bold tabular-nums">{q.totals ? money(q.totals.grandTotal) : '—'}</td>
                <td className="px-3 py-2.5 text-[12.5px]">
                  {q.terms ? termsShort(q) : '—'}
                  <span className="block text-xs text-dim">{[q.deliveryDays != null && `delivery ${q.deliveryDays} days`, q.validUntil && `valid till ${fmtDate(q.validUntil)}`].filter(Boolean).join(' · ')}</span>
                  {q.vendorNote && <span className="block text-xs text-dim">“{q.vendorNote}”</span>}
                </td>
                <td className="px-3 py-2.5">
                  <span className="flex flex-wrap justify-end gap-1.5">
                    {q.status === 'quoted' && !q.expired && can('purchases.create') && <Button size="sm" onClick={() => onAccept(q)}><Check className="h-4 w-4" /> Accept</Button>}
                    {['sent', 'quoted'].includes(q.status) && can('purchases.edit') && <Button size="sm" variant="ghost" onClick={() => onClose(q)}><X className="h-4 w-4" /> {q.status === 'sent' ? 'Withdraw' : 'Close'}</Button>}
                    {q.orderId && <Link className="text-xs font-bold text-accent" to={`/billing?tab=buying&po=${q.orderId}`}>Open the order</Link>}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function AcceptDialog({ q, onClose }: { q: Quote | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [expectedAt, setExpectedAt] = useState('')
  const [notes, setNotes] = useState('')
  useEffect(() => { if (q) { setExpectedAt(''); setNotes('') } }, [q])
  const m = useMutation({
    mutationFn: () => post<Quote>(`/procure/quotes/${q!.id}/accept`, { expectedAt: expectedAt || undefined, notes: notes.trim() || undefined }),
    onSuccess: (r) => { toast.success(`Order ${r.orderNumber || ''} made from ${r.number}`, { description: `Sent to ${r.vendorName} to confirm.` }); qc.invalidateQueries({ queryKey: ['procure'] }); onClose() },
    onError: (e) => { errMsg(e); qc.invalidateQueries({ queryKey: ['procure', 'quotes'] }) },
  })
  return (
    <Dialog
      open={Boolean(q)}
      onOpenChange={(o) => !o && onClose()}
      title={`Accept ${q?.vendorName || ''}'s quote`}
      description="A purchase order is made with the vendor's quantities, prices and terms and sent to it to confirm. The other open quotes for this request are closed as not chosen."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={m.isPending} onClick={() => m.mutate()}><Check className="h-4 w-4" /> Make the order</Button></>}
    >
      {q && (
        <div className="grid gap-3">
          <p className="text-[13.5px]">{q.items.filter((i) => (i.available || 0) > 0).map((i) => `${i.available} × ${i.name} at ${money(i.unitPrice || 0)}`).join(', ')} · <b>{q.totals ? money(q.totals.grandTotal) : ''}</b> with GST · {termsShort(q)}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Wanted by (optional)" hint={q.deliveryDays != null ? `Blank: in the vendor's ${q.deliveryDays} days` : undefined}><Input type="date" value={expectedAt} onChange={(e) => setExpectedAt(e.target.value)} /></Field>
            <Field label="Note to the vendor (optional)" hint="The vendor sees this on the order"><Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
          </div>
        </div>
      )}
    </Dialog>
  )
}

function CloseDialog({ q, onClose }: { q: Quote | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  useEffect(() => { if (q) setNote('') }, [q])
  const m = useMutation({
    mutationFn: () => post<Quote>(`/procure/quotes/${q!.id}/close`, { note: note.trim() }),
    onSuccess: (r) => { toast.success(`${r.number} ${r.status === 'cancelled' ? 'withdrawn' : 'closed'}`); qc.invalidateQueries({ queryKey: ['procure', 'quotes'] }); onClose() },
    onError: errMsg,
  })
  return (
    <Dialog
      open={Boolean(q)}
      onOpenChange={(o) => !o && onClose()}
      title={q?.status === 'sent' ? `Withdraw ${q?.number || ''}` : `Close ${q?.vendorName || ''}'s quote`}
      description="The vendor is told, with your reason."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={note.trim().length < 3} loading={m.isPending} onClick={() => m.mutate()}>{q?.status === 'sent' ? 'Withdraw' : 'Close'}</Button></>}
    >
      <Field label="Why"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} autoFocus /></Field>
    </Dialog>
  )
}
