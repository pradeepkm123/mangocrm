import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, MessageSquareWarning } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Segmented, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, KV, PageHeader, Pagination, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { Back, Table, money, th, usePage, usePortalCan, type List } from './ui'

/**
 * Shortage and damage claims from the company on this vendor's goods (docs/VENDOR_SCM_PLAN.md,
 * phase 5): what did not come or arrived damaged, with the inspection's photos. The vendor agrees, or
 * disputes it with the reason; the company settles it by a replacement, a debit note, or as not coming.
 * Said to the vendor: "you" is the vendor, "we" the company. Money from the server is integer paise.
 */
type State = 'open' | 'acknowledged' | 'disputed' | 'settled' | 'cancelled'
type Kind = 'shortage' | 'damage'
type SettledBy = 'replacement' | 'debit_note' | 'short' | null
type Row = { id: string; number: string; kind: Kind; state: State; amount: number; createdAt: string; orderNumber: string; receiptNumber: string; units: number; lines: { name: string; qty: number }[]; settledBy: SettledBy; returnedAt: string | null }
type ClaimView = {
  id: string; number: string; kind: Kind; state: State; answer: 'acknowledged' | 'disputed' | null; vendorNote: string; answeredAt: string | null
  orderId: string; orderNumber: string; receiptNumber: string; receivedAt: string | null
  lines: { lineId: string; name: string; qty: number; serials: string[]; reason?: string; unitPrice: number; gstRate: number; replaced: number; returned: number }[]
  together?: { id: string; number: string; kind: Kind }[]
  amount: number; note: string; files: { id: string; name: string; mime: string; url: string }[]
  settledBy: SettledBy; settledAt: string | null; debitNote: { number: string; amount: number } | null
  replacements: { id: string; number: string; receivedAt: string }[]
  returnedAt: string | null; returnInfo: { carrier: string; trackingNo: string; note: string } | null
  history: { at: string; by: 'company' | 'vendor'; action: string; note: string }[]; createdAt: string
}

const STATE: Record<State, [string, Tone]> = {
  open: ['Waiting for your answer', 'warn'], acknowledged: ['You agreed', 'info'], disputed: ['You disputed', 'bad'], settled: ['Settled', 'ok'], cancelled: ['Withdrawn', 'neutral'],
}
const KIND: Record<Kind, string> = { shortage: 'Did not arrive', damage: 'Arrived damaged' }
const SETTLED: Record<Exclude<SettledBy, null>, string> = { replacement: 'by your replacement', debit_note: 'by a debit note', short: 'as not coming: not billed' }
const ACTIVE: State[] = ['open', 'acknowledged', 'disputed']
const n = (x: number) => x.toLocaleString('en-IN', { maximumFractionDigits: 3 })

export function PortalClaims() {
  const { page, setPage } = usePage()
  const [state, setState] = useState<'active' | 'all'>('active')
  const q = useQuery({ queryKey: ['portal', 'claims', state, page], queryFn: () => get<List<Row> & { waiting: number }>(`/portal/vendor/claims${qs({ state: state === 'all' ? undefined : state, page, limit: 25 })}`) })
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Claims" subtitle="Goods we ordered from you that did not arrive or arrived damaged. Tell us if you agree, or why not." />
      <div className="mb-3">
        <Segmented
          label="Which claims"
          value={state}
          onChange={(v) => { setState(v); setPage(1) }}
          options={[{ value: 'active', label: `Open${q.data?.waiting ? ` (${q.data.waiting} to answer)` : ''}` }, { value: 'all', label: 'All' }]}
        />
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title={state === 'active' ? 'No open claims' : 'No claims'}>Claims we raise on your goods show here.</Empty> : (
        <>
          <Table
            head={
              <tr>
                <th className={th}>Claim</th>
                <th className={th}>Date</th>
                <th className={th}>Order</th>
                <th className={th}>What</th>
                <th className={th}>Status</th>
                <th className={`${th} text-right`}>Value</th>
              </tr>
            }
          >
            {q.data.items.map((r) => (
              <tr key={r.id} className="border-t border-line hover:bg-hover">
                <td className={th}><Link to={`/portal/claims/${r.id}`} className="font-bold hover:text-accent">{r.number}</Link></td>
                <td className={`${th} text-dim`}>{fmtDate(r.createdAt)}</td>
                <td className={`${th} text-dim`}>{r.orderNumber}</td>
                <td className={th}>{KIND[r.kind]}<span className="block text-xs text-dim">{r.lines.map((l) => `${n(l.qty)} ${l.name}`).join(', ')}</span></td>
                <td className={th}><Badge tone={STATE[r.state][1]}>{STATE[r.state][0]}</Badge></td>
                <td className={`${th} text-right tabular-nums`}>{money(r.amount)}</td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </div>
  )
}

export function PortalClaim() {
  const { id = '' } = useParams()
  const can = usePortalCan()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['portal', 'claim', id], queryFn: () => get<ClaimView>(`/portal/vendor/claims/${id}`) })
  const [disputing, setDisputing] = useState(false)
  const [note, setNote] = useState('')
  const answer = useMutation({
    mutationFn: (a: 'acknowledged' | 'disputed') => post<ClaimView>(`/portal/vendor/claims/${id}/answer`, { answer: a, note: note.trim() || undefined }),
    onSuccess: (r) => {
      toast.success(r.answer === 'disputed' ? 'Sent: you dispute this claim' : 'Sent: you agree with this claim')
      qc.setQueryData(['portal', 'claim', id], r)
      qc.invalidateQueries({ queryKey: ['portal', 'claims'] })
      setDisputing(false)
      setNote('')
    },
    onError: (e) => { toast.error((e as Error).message); void q.refetch() },
  })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const c = q.data
  const open = ACTIVE.includes(c.state)
  return (
    <div className="page-in">
      <Back to="/portal/claims">Claims</Back>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-[26px] font-extrabold tracking-tight">{c.number}</h1>
        <Badge tone={c.kind === 'damage' ? 'bad' : 'warn'}>{KIND[c.kind]}</Badge>
        <Badge tone={STATE[c.state][1]}>{STATE[c.state][0]}{c.state === 'settled' && c.settledBy ? ` ${SETTLED[c.settledBy]}` : ''}</Badge>
        <span className="flex-1" />
        {open && !disputing && (
          <>
            {c.answer !== 'acknowledged' && <Button onClick={() => answer.mutate('acknowledged')} loading={answer.isPending && !disputing}><Check className="h-4 w-4" /> We agree</Button>}
            {c.answer !== 'disputed' && <Button variant="secondary" onClick={() => setDisputing(true)}><MessageSquareWarning className="h-4 w-4" /> Dispute it</Button>}
          </>
        )}
      </div>
      <Panel title="Claim" className="mb-4">
        <dl className="grid gap-4 sm:grid-cols-4">
          <KV k="Date" v={fmtDate(c.createdAt)} />
          <KV k="Our order" v={can('orders.view') ? <Link className="font-bold hover:text-accent" to={`/portal/orders/${c.orderId}`}>{c.orderNumber}</Link> : <b>{c.orderNumber}</b>} />
          <KV k="Received" v={c.receivedAt ? `${fmtDate(c.receivedAt)} (${c.receiptNumber})` : c.receiptNumber} />
          <KV k="Value with GST" v={money(c.amount)} />
        </dl>
        {c.together && c.together.length > 0 && (
          <p className="mt-3 text-[13.5px]">
            <span className="text-dim">Reported with it: </span>
            {c.together.map((x, k) => <span key={x.id}>{k > 0 ? ', ' : ''}<Link className="font-bold hover:text-accent" to={`/portal/claims/${x.id}`}>{x.number}</Link> <span className="text-dim">({KIND[x.kind].toLowerCase()})</span></span>)}
          </p>
        )}
        {c.note && <p className="mt-3 text-[13.5px]"><span className="text-dim">Our note: </span>{c.note}</p>}
        {c.answer && <p className="mt-3 text-[13.5px]"><span className="text-dim">Your answer{c.answeredAt ? ` (${fmtDate(c.answeredAt)})` : ''}: </span>{c.answer === 'disputed' ? 'you dispute it' : 'you agree'}{c.vendorNote ? `. ${c.vendorNote}` : ''}</p>}
        {c.state === 'settled' && <p className="mt-3 text-[13.5px] text-ok">Settled {SETTLED[c.settledBy || 'replacement']}{c.debitNote ? `: debit note ${c.debitNote.number} of ${money(c.debitNote.amount)}` : ''}{c.settledAt ? ` on ${fmtDate(c.settledAt)}` : ''}.</p>}
        {c.state === 'cancelled' && <p className="mt-3 text-[13.5px] text-dim">We withdrew this claim.</p>}
        {c.returnInfo && (
          <p className="mt-3 text-[13.5px]">
            {c.returnInfo.carrier
              ? <>We sent the damaged goods back to you on {fmtDate(c.returnedAt)} by {c.returnInfo.carrier}{c.returnInfo.trackingNo ? `, tracking ${c.returnInfo.trackingNo}` : ''}{c.returnInfo.note ? `. ${c.returnInfo.note}` : ''}.</>
              : <>We are sending the damaged goods back to you (recorded {fmtDate(c.returnedAt)}). The courier will show here when we add it.</>}
          </p>
        )}
      </Panel>
      {disputing && (
        <Panel title="Dispute this claim" className="mb-4">
          <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); answer.mutate('disputed') }}>
            <Field label="Why do you not agree?"><Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} minLength={3} maxLength={500} required autoFocus /></Field>
            <div className="flex gap-2">
              <Button type="submit" size="sm" variant="danger" disabled={note.trim().length < 3} loading={answer.isPending}>Send the dispute</Button>
              <Button size="sm" variant="ghost" onClick={() => setDisputing(false)}>Back</Button>
            </div>
          </form>
        </Panel>
      )}
      <Panel title={c.kind === 'damage' ? 'What arrived damaged' : 'What did not arrive'} className="mb-4">
        <Table
          min={680}
          head={
            <tr>
              <th className={th}>Item</th>
              <th className={`${th} text-right`}>Quantity</th>
              <th className={`${th} text-right`}>Price</th>
              <th className={th}>Serial numbers</th>
              <th className={th}>Reason</th>
              <th className={`${th} text-right`}>Replaced</th>
            </tr>
          }
        >
          {c.lines.map((l) => (
            <tr key={l.lineId} className="border-t border-line">
              <td className={`${th} font-semibold`}>{l.name}</td>
              <td className={`${th} text-right tabular-nums`}>{n(l.qty)}</td>
              <td className={`${th} text-right tabular-nums`}>{money(l.unitPrice)} + {l.gstRate}%</td>
              <td className={`${th} font-mono text-xs`}>
                {l.serials.length > 12 && <span className="mb-1 block font-sans font-semibold">{n(l.serials.length)} serial numbers</span>}
                <span className="block max-h-28 overflow-y-auto break-all">{l.serials.join(', ') || '—'}</span>
              </td>
              <td className={`${th} text-xs`}>{l.reason || '—'}</td>
              <td className={`${th} text-right tabular-nums`}>{l.replaced ? n(l.replaced) : '—'}</td>
            </tr>
          ))}
        </Table>
        {c.files.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-3">
            {c.files.map((f) => (
              <a key={f.id} href={f.url} target="_blank" rel="noreferrer" className="block w-28 overflow-hidden rounded-xl border border-line hover:border-accent" title={f.name}>
                {f.mime.startsWith('image/') ? <img src={f.url} alt={f.name} className="h-20 w-full object-cover" loading="lazy" /> : <span className="block p-2 text-xs">{f.name}</span>}
              </a>
            ))}
          </div>
        )}
        {c.replacements.length > 0 && <p className="mt-3 text-[13px] text-dim">Your replacement received: {c.replacements.map((r) => `${r.number} (${fmtDate(r.receivedAt)})`).join(', ')}</p>}
      </Panel>
      <Panel title="History">
        <ul className="grid gap-1 text-[13px]">
          {c.history.map((h, k) => (
            <li key={k}>{fmtDate(h.at)} · {h.by === 'vendor' ? 'You' : 'We'}: {h.action}{h.note ? <span className="text-dim"> · {h.note}</span> : null}</li>
          ))}
        </ul>
      </Panel>
    </div>
  )
}
