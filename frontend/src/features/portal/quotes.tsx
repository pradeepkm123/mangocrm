import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Send, X } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { CREDIT_DAYS_HINT, creditDaysText } from '@/lib/credit'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, KV, PageHeader, Pagination, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { Back, Table, money, th, usePage, type List } from './ui'

/**
 * Requests for quotation sent to this vendor (docs/VENDOR_SCM_PLAN.md, phase 1): it answers with what
 * it can supply, its price, delivery and payment terms, revises until the company decides, or
 * declines. Money from the server is integer paise; prices are typed in rupees.
 */
type Terms = 'credit' | 'advance' | 'on_delivery'
type Status = 'sent' | 'quoted' | 'accepted' | 'not_chosen' | 'rejected' | 'declined' | 'cancelled'
type Row = { id: string; number: string; date: string; neededBy: string | null; status: Status; expired: boolean; lines: number; total: number | null; validUntil: string | null }
type QLine = { id: string; name: string; unit: string; qty: number; note: string; available: number | null; unitPrice: number | null; gstRate: number | null; leadDays: number | null; warrantyMonths: number | null; remark: string }
type QuoteView = {
  id: string; number: string; date: string; neededBy: string | null; note: string; status: Status; expired: boolean; items: QLine[]
  terms: Terms | null; creditDays: number | null; validUntil: string | null; deliveryDays: number | null; vendorNote: string
  totals: { taxable: number; tax: number; grandTotal: number } | null; quotedAt: string | null; quotedByName: string; revision: number; declineReason: string
  decidedAt: string | null; decisionNote: string; orderId: string | null; orderNumber: string | null
}

// Said to the vendor: "you" is the vendor, "we" the company.
const STATUS: Record<Status, [string, Tone]> = {
  sent: ['Waiting for your quote', 'warn'], quoted: ['Quoted', 'info'], accepted: ['Accepted: order made', 'ok'], not_chosen: ['Ordered elsewhere', 'neutral'],
  rejected: ['Not accepted', 'neutral'], declined: ['You declined', 'bad'], cancelled: ['Withdrawn', 'neutral'],
}
const StatusBadge = ({ s, expired }: { s: Status; expired?: boolean }) => (expired ? <Badge tone="bad">Expired</Badge> : <Badge tone={STATUS[s][1]}>{STATUS[s][0]}</Badge>)
const OPEN: Status[] = ['sent', 'quoted']
const fail = (e: unknown) => toast.error((e as Error).message)

export function PortalQuotes() {
  const { page, setPage } = usePage()
  const q = useQuery({ queryKey: ['portal', 'quotes', page], queryFn: () => get<List<Row>>(`/portal/vendor/quotes${qs({ page, limit: 25 })}`) })
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Requests for quotation" subtitle="What we would like to buy: quote what you can supply, your price, delivery and payment terms, or tell us you cannot." />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No requests yet">Requests we send you show here.</Empty> : (
        <>
          <Table
            head={
              <tr>
                <th className={th}>Request</th>
                <th className={th}>Date</th>
                <th className={th}>Needed by</th>
                <th className={th}>Status</th>
                <th className={`${th} text-right`}>Lines</th>
                <th className={`${th} text-right`}>Your quote</th>
              </tr>
            }
          >
            {q.data.items.map((r) => (
              <tr key={r.id} className="border-t border-line hover:bg-hover">
                <td className={th}><Link to={`/portal/requests/${r.id}`} className="font-bold hover:text-accent">{r.number}</Link></td>
                <td className={`${th} text-dim`}>{fmtDate(r.date)}</td>
                <td className={`${th} text-dim`}>{r.neededBy ? fmtDate(r.neededBy) : '—'}</td>
                <td className={th}><StatusBadge s={r.status} expired={r.expired} /></td>
                <td className={`${th} text-right tabular-nums`}>{r.lines}</td>
                <td className={`${th} text-right tabular-nums`}>{r.total != null ? money(r.total) : '—'}</td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </div>
  )
}

type Draft = { available: string; price: string; gstRate: number; leadDays: string; warrantyMonths: string; remark: string }
const draftOf = (l: QLine): Draft => ({ available: String(l.available ?? l.qty), price: l.unitPrice != null ? String(l.unitPrice / 100) : '', gstRate: l.gstRate ?? 18, leadDays: l.leadDays != null ? String(l.leadDays) : '', warrantyMonths: l.warrantyMonths != null ? String(l.warrantyMonths) : '', remark: l.remark })
const num = (s: string) => (s.trim() === '' ? undefined : Number(s))

export function PortalQuote() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['portal', 'quote', id], queryFn: () => get<QuoteView>(`/portal/vendor/quotes/${id}`) })
  const [editing, setEditing] = useState(false)
  const [lines, setLines] = useState<Record<string, Draft>>({})
  const [terms, setTerms] = useState<Terms>('credit')
  const [creditDays, setCreditDays] = useState('')
  const [validUntil, setValidUntil] = useState('')
  const [deliveryDays, setDeliveryDays] = useState('')
  const [note, setNote] = useState('')
  const [declining, setDeclining] = useState(false)
  const [reason, setReason] = useState('')
  const done = (msg: string) => (r: QuoteView) => {
    toast.success(msg)
    qc.setQueryData(['portal', 'quote', id], r)
    qc.invalidateQueries({ queryKey: ['portal', 'quotes'] })
    qc.invalidateQueries({ queryKey: ['portal', 'summary'] })
    setEditing(false)
    setDeclining(false)
  }
  const onFail = (e: unknown) => { fail(e); void q.refetch() }
  const send = useMutation({
    mutationFn: (o: QuoteView) => post<QuoteView>(`/portal/vendor/quotes/${o.id}/answer`, {
      terms, creditDays: terms === 'credit' ? num(creditDays) : undefined, validUntil: validUntil || undefined, deliveryDays: num(deliveryDays), note: note.trim() || undefined,
      items: o.items.map((l) => { const d = lines[l.id]; return { lineId: l.id, available: Number(d.available || 0), unitPrice: num(d.price), gstRate: d.gstRate, leadDays: num(d.leadDays), warrantyMonths: num(d.warrantyMonths), remark: d.remark.trim() || undefined } }),
    }),
    onSuccess: (r) => done(r.revision > 1 ? 'Revised quote sent' : 'Quote sent')(r),
    onError: onFail,
  })
  const decline = useMutation({ mutationFn: (o: QuoteView) => post<QuoteView>(`/portal/vendor/quotes/${o.id}/decline`, { reason: reason.trim() }), onSuccess: done('Request declined'), onError: onFail })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const o = q.data
  const open = OPEN.includes(o.status)
  const start = () => {
    setLines(Object.fromEntries(o.items.map((l) => [l.id, draftOf(l)])))
    setTerms(o.terms || 'credit')
    setCreditDays(creditDaysText(o.creditDays ?? ''))
    setValidUntil(o.validUntil || '')
    setDeliveryDays(o.deliveryDays != null ? String(o.deliveryDays) : '')
    setNote(o.vendorNote)
    setEditing(true)
  }
  const set = (lineId: string, patch: Partial<Draft>) => setLines({ ...lines, [lineId]: { ...lines[lineId], ...patch } })
  const draftTotal = editing ? o.items.reduce((a, l) => { const d = lines[l.id]; if (!d) return a; const t = Math.round(Number(d.available || 0) * Number(d.price || 0) * 100); return a + t + Math.round((t * d.gstRate) / 100) }, 0) : 0
  return (
    <div className="page-in">
      <Back to="/portal/requests">Requests</Back>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-[26px] font-extrabold tracking-tight">{o.number}</h1>
        <StatusBadge s={o.status} expired={o.expired} />
        <span className="flex-1" />
        {open && !editing && !declining && (
          <>
            <Button onClick={start}><Send className="h-4 w-4" /> {o.status === 'quoted' ? 'Revise your quote' : 'Send your quote'}</Button>
            <Button variant="secondary" onClick={() => { setReason(''); setDeclining(true) }}><X className="h-4 w-4" /> Cannot quote</Button>
          </>
        )}
      </div>
      <Panel title="Request" className="mb-4">
        <dl className="grid gap-4 sm:grid-cols-3">
          <KV k="Date" v={fmtDate(o.date)} />
          <KV k="Needed by" v={o.neededBy ? fmtDate(o.neededBy) : ''} />
          <KV k="Lines" v={o.items.length} />
        </dl>
        {o.note && <p className="mt-3 text-[13.5px]"><span className="text-dim">Our note: </span>{o.note}</p>}
        {o.status === 'accepted' && o.orderId && <p className="mt-3 text-[13.5px] text-ok">We accepted your quote: <Link className="font-bold underline" to={`/portal/orders/${o.orderId}`}>purchase order {o.orderNumber}</Link>. Please confirm it there.</p>}
        {o.status === 'not_chosen' && <p className="mt-3 text-[13.5px] text-dim">We ordered these items elsewhere this time. Thank you for quoting.</p>}
        {['rejected', 'cancelled'].includes(o.status) && o.decisionNote && <p className="mt-3 text-[13.5px] text-dim">{o.status === 'cancelled' ? 'We withdrew this request' : 'We did not accept this quote'}: {o.decisionNote}</p>}
        {o.status === 'declined' && <p className="mt-3 text-[13.5px] text-bad">You declined: {o.declineReason}</p>}
        {o.expired && <p className="mt-3 text-[13.5px] text-bad">Your quote was valid until {fmtDate(o.validUntil)}. Revise it with a new date if it still holds.</p>}
      </Panel>
      {declining && (
        <Panel title="Cannot quote" className="mb-4">
          <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); decline.mutate(o) }}>
            <Field label="Why can you not supply this?"><Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500} required autoFocus /></Field>
            <div className="flex gap-2">
              <Button type="submit" size="sm" variant="danger" disabled={reason.trim().length < 3} loading={decline.isPending}>Decline the request</Button>
              <Button size="sm" variant="ghost" onClick={() => setDeclining(false)}>Back</Button>
            </div>
          </form>
        </Panel>
      )}
      {editing ? (
        <form onSubmit={(e) => { e.preventDefault(); send.mutate(o) }}>
          <Panel title="Your quote">
            <div className="grid gap-3">
              {o.items.map((l) => {
                const d = lines[l.id]
                return (
                  <div key={l.id} className="rounded-xl border border-line p-3">
                    <p className="text-[13.5px]"><b>{l.name}</b> <span className="text-dim">· we need {l.qty} {l.unit}{l.note ? ` · ${l.note}` : ''}</span></p>
                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-6">
                      <Field label="You can supply"><Input type="number" min={0} max={l.qty} step="any" value={d.available} onChange={(e) => set(l.id, { available: e.target.value })} aria-label={`Quantity of ${l.name} you can supply`} /></Field>
                      <Field label="Price ₹ (excl. GST)"><Input inputMode="decimal" value={d.price} onChange={(e) => set(l.id, { price: e.target.value.replace(/[^0-9.]/g, '') })} required={Number(d.available) > 0} aria-label={`Your price for ${l.name}`} /></Field>
                      <Field label="GST %">
                        <Select value={d.gstRate} onChange={(e) => set(l.id, { gstRate: Number(e.target.value) })} aria-label={`GST on ${l.name}`}>
                          {[0, 5, 12, 18, 28].map((g) => <option key={g} value={g}>{g}</option>)}
                        </Select>
                      </Field>
                      <Field label="Ready in (days)"><Input type="number" min={0} max={365} value={d.leadDays} onChange={(e) => set(l.id, { leadDays: e.target.value })} aria-label={`Days until ${l.name} is ready`} /></Field>
                      <Field label="Warranty (months)"><Input type="number" min={0} max={120} value={d.warrantyMonths} onChange={(e) => set(l.id, { warrantyMonths: e.target.value })} aria-label={`Your warranty on ${l.name}`} /></Field>
                      <Field label="Remark"><Input value={d.remark} onChange={(e) => set(l.id, { remark: e.target.value })} maxLength={200} aria-label={`Remark on ${l.name}`} /></Field>
                    </div>
                  </div>
                )
              })}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Payment terms">
                  <Segmented value={terms} onChange={setTerms} options={[{ value: 'credit', label: 'Credit' }, { value: 'advance', label: 'Full payment in advance' }, { value: 'on_delivery', label: 'On delivery' }]} />
                </Field>
                {terms === 'credit' ? <Field label="Days of credit" hint={CREDIT_DAYS_HINT}><Input inputMode="numeric" value={creditDays} onChange={(e) => setCreditDays(creditDaysText(e.target.value))} /></Field> : <span />}
                <Field label="Delivery in (days, optional)"><Input type="number" min={0} max={365} value={deliveryDays} onChange={(e) => setDeliveryDays(e.target.value)} /></Field>
                <Field label="Quote valid until (optional)"><Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field>
                <Field label="Note (optional)" className="sm:col-span-2"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" loading={send.isPending}><Send className="h-4 w-4" /> {o.status === 'quoted' ? 'Send revised quote' : 'Send quote'}</Button>
                <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
                <span className="flex-1" />
                <span className="text-[14px]">Total with GST <b className="tabular-nums">{money(draftTotal)}</b></span>
              </div>
            </div>
          </Panel>
        </form>
      ) : (
        <Panel title={o.quotedAt ? 'Your quote' : 'What we would like'}>
          <Table
            min={640}
            head={
              <tr>
                <th className={th}>Item</th>
                <th className={`${th} text-right`}>We need</th>
                <th className={`${th} text-right`}>You can supply</th>
                <th className={`${th} text-right`}>Price</th>
                <th className={`${th} text-right`}>GST</th>
                <th className={th}>Remark</th>
              </tr>
            }
          >
            {o.items.map((l) => (
              <tr key={l.id} className="border-t border-line">
                <td className={`${th} font-semibold`}>{l.name}{l.note && <span className="block text-xs font-normal text-dim">{l.note}</span>}</td>
                <td className={`${th} text-right tabular-nums`}>{l.qty} {l.unit}</td>
                <td className={cn(th, 'text-right tabular-nums', l.available != null && l.available < l.qty && 'text-warn')}>{l.available ?? '—'}</td>
                <td className={`${th} text-right tabular-nums`}>{l.unitPrice != null ? money(l.unitPrice) : '—'}</td>
                <td className={`${th} text-right tabular-nums`}>{l.gstRate != null ? `${l.gstRate}%` : '—'}</td>
                <td className={`${th} text-dim`}>{[l.leadDays != null && `ready in ${l.leadDays} days`, l.warrantyMonths ? `${l.warrantyMonths} months warranty` : '', l.remark].filter(Boolean).join(' · ') || '—'}</td>
              </tr>
            ))}
          </Table>
          {o.quotedAt && (
            <p className="mt-3 text-[13px] text-dim">
              {[o.terms === 'advance' ? 'Full payment in advance' : o.terms === 'on_delivery' ? 'Payment on delivery' : `Credit${o.creditDays ? ` of ${o.creditDays} days` : ''}`, o.deliveryDays != null && `delivery in ${o.deliveryDays} days`, o.validUntil && `valid until ${fmtDate(o.validUntil)}`, `sent ${fmtDate(o.quotedAt)}${o.quotedByName ? ` by ${o.quotedByName}` : ''}`].filter(Boolean).join(' · ')}
              {o.totals && <> · total with GST <b className="text-fg tabular-nums">{money(o.totals.grandTotal)}</b></>}
            </p>
          )}
          {o.vendorNote && <p className="mt-1 text-[13px]"><span className="text-dim">Your note: </span>{o.vendorNote}</p>}
        </Panel>
      )}
    </div>
  )
}
