import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarClock, CheckCircle2, Phone, XCircle } from 'lucide-react'
import { api, get, post, put } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, SkeletonRows } from '@/components/ui/misc'
import { errMsg, usePeople } from '../shared'
import { SearchBox } from '../billing/kit'
import { FOLLOWUP_LABEL, OUTCOMES, OUTCOME_LABEL, showPhone, type FollowUp, type FollowUpKind } from './types'

type Resp = { data: FollowUp[]; meta: { page: number; pages: number; total: number; counts: { due: number; upcoming: number; overdue: number }; today: string } }
const plusDays = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

/**
 * Customer CRM › Follow-ups: calls and visits to make, made by the automations (installation check,
 * maintenance, feedback, warranty ending) or by hand. Someone without the customer list sees only
 * the ones given to them.
 */
export default function FollowUpsTab() {
  const can = useCan()
  const all = can('outreach.view')
  const [params, setParams] = useSearchParams()
  const [tab, setTab] = useState<'due' | 'upcoming' | 'done'>('due')
  const [mine, setMine] = useState(!all)
  const [kind, setKind] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [doing, setDoing] = useState<FollowUp | null>(null)
  const [cancel, setCancel] = useState<FollowUp | null>(null)
  const list = useQuery({
    queryKey: ['outreach', 'followups', tab, mine, kind, q, page],
    queryFn: () => api<Resp>(`/outreach/followups?${new URLSearchParams({ tab, page: String(page), ...(mine ? { mine: 'true' } : {}), ...(kind ? { kind } : {}), ...(q ? { q } : {}) })}`),
    placeholderData: keepPreviousData,
  })
  const [moving, setMoving] = useState<FollowUp | null>(null)
  // A notification links here with ?followup=<id>: open that one.
  const asked = params.get('followup')
  const linked = useQuery({ queryKey: ['outreach', 'followup', asked], queryFn: () => get<FollowUp>(`/outreach/followups/${asked}`), enabled: !!asked })
  useEffect(() => {
    if (!linked.data) return
    if (linked.data.status !== 'open') toast.info(`${linked.data.contact?.name || 'This follow-up'}: already ${linked.data.status === 'done' ? 'done' : 'cancelled'}`)
    else if (can('outreach.followup')) setDoing(linked.data)
    setParams((p) => { p.delete('followup'); return p }, { replace: true })
  }, [linked.data]) // eslint-disable-line react-hooks/exhaustive-deps
  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />
  const r = list.data
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented value={tab} onChange={(t) => { setTab(t); setPage(1) }} options={[
          { value: 'due', label: <>Due{r ? ` (${r.meta.counts.due})` : ''}{r?.meta.counts.overdue ? <span className="text-bad"> · {r.meta.counts.overdue} late</span> : null}</> },
          { value: 'upcoming', label: `Upcoming${r ? ` (${r.meta.counts.upcoming})` : ''}` },
          { value: 'done', label: 'Done' },
        ]} />
        <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1) }} placeholder="Customer, serial…" className="min-w-40" />
        <Select aria-label="Kind" className="w-48" value={kind} onChange={(e) => { setKind(e.target.value); setPage(1) }}>
          <option value="">Every kind</option>{(Object.keys(FOLLOWUP_LABEL) as FollowUpKind[]).map((k) => <option key={k} value={k}>{FOLLOWUP_LABEL[k]}</option>)}
        </Select>
        {all && <Checkbox checked={mine} onChange={(v) => { setMine(v); setPage(1) }} label="Mine only" />}
      </div>
      {!r ? <SkeletonRows /> : !r.data.length ? (
        <Empty title={tab === 'due' ? 'Nothing due' : tab === 'upcoming' ? 'Nothing coming up' : 'Nothing done yet'}>
          {all ? 'Follow-ups come from the automations (Settings) and from a customer’s page in the Customers tab.' : 'Follow-ups given to you show here.'}
        </Empty>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
          {r.data.map((f) => {
            const late = f.status === 'open' && f.dueOn < r.meta.today
            return (
              <li key={f.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <b className="text-[14px]">{f.contact?.name || 'Customer'}</b>
                    <Badge tone="neutral">{FOLLOWUP_LABEL[f.kind]}</Badge>
                    {f.auto && <Badge tone="info">Automatic</Badge>}
                    {f.status !== 'open' && <Badge tone={f.status === 'done' ? 'ok' : 'neutral'}>{f.status === 'done' ? OUTCOME_LABEL[f.outcome!] : 'Cancelled'}</Badge>}
                  </div>
                  <p className="text-[13px]">{f.title}{f.about.serial ? ` · ${f.about.serial}` : ''}{f.about.ticketNo ? ` · job #${f.about.ticketNo}` : ''}{f.about.warrantyEndsAt ? ` · warranty ends ${fmtDate(f.about.warrantyEndsAt)}` : ''}</p>
                  <p className="text-xs text-faint">
                    {f.contact?.phone && <a className="mr-2 inline-flex items-center gap-1 font-semibold text-accent" href={`tel:+${f.contact.phone}`}><Phone className="h-3 w-3" /> {showPhone(f.contact.phone)}</a>}
                    {f.contact?.city ? `${f.contact.city} · ` : ''}{f.assignee ? `For ${f.assignee.name}` : 'Not given to anyone'}
                    {f.status !== 'open' && f.doneAt ? ` · ${fmtDateTime(f.doneAt)}${f.doneByName ? ` by ${f.doneByName}` : ''}` : ''}
                  </p>
                  {f.note && <p className="mt-1 text-xs text-dim">“{f.note}”</p>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <span className={`text-[12.5px] font-bold ${late ? 'text-bad' : 'text-dim'}`}>{late ? 'Late · ' : ''}{fmtDate(f.dueOn)}</span>
                  {f.status === 'open' && can('outreach.followup') && (
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="ghost" onClick={() => setCancel(f)} aria-label="Cancel" title="Cancel"><XCircle className="h-4 w-4" /></Button>
                      <Button size="sm" variant="secondary" onClick={() => setMoving(f)}><CalendarClock className="h-4 w-4" /> {all ? 'Change' : 'Move'}</Button>
                      <Button size="sm" onClick={() => setDoing(f)}><CheckCircle2 className="h-4 w-4" /> Done</Button>
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {r && r.meta.pages > 1 && <Pagination page={r.meta.page} pages={r.meta.pages} total={r.meta.total} onPage={setPage} />}
      {doing && <DoneDialog f={doing} onClose={() => setDoing(null)} />}
      {cancel && <CancelDialog f={cancel} onClose={() => setCancel(null)} />}
      {moving && <MoveDialog f={moving} reassign={all} onClose={() => setMoving(null)} />}
    </div>
  )
}

/** A new date or title; someone who sees the customer list can also give it to another person. */
function MoveDialog({ f, reassign, onClose }: { f: FollowUp; reassign: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const people = usePeople()
  const [dueOn, setDueOn] = useState(f.dueOn)
  const [title, setTitle] = useState(f.title)
  const [assigneeId, setAssigneeId] = useState(f.assignee?.id || '')
  const m = useMutation({
    mutationFn: () => put(`/outreach/followups/${f.id}`, { dueOn, title: title.trim() || undefined, ...(reassign ? { assigneeId: assigneeId || null } : {}) }),
    onSuccess: () => { toast.success('Follow-up changed'); qc.invalidateQueries({ queryKey: ['outreach'] }); onClose() },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title={`Change: ${f.contact?.name || 'follow-up'}`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!dueOn}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="What for" className="sm:col-span-2"><Input value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Due on"><Input type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} /></Field>
        {reassign && (
          <Field label="For">
            <Select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
              <option value="">Nobody yet</option>
              {people.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        )}
      </div>
    </Dialog>
  )
}

function DoneDialog({ f, onClose }: { f: FollowUp; onClose: () => void }) {
  const qc = useQueryClient()
  const [outcome, setOutcome] = useState<(typeof OUTCOMES)[number]>('reached')
  const [note, setNote] = useState('')
  const [next, setNext] = useState('')
  const [nextTitle, setNextTitle] = useState('')
  const m = useMutation({
    mutationFn: () => post(`/outreach/followups/${f.id}/done`, { outcome, note: note || undefined, ...(next ? { next: { dueOn: next, title: nextTitle || undefined } } : {}) }),
    onSuccess: () => { toast.success(next ? 'Done; the next one is set' : 'Done'); qc.invalidateQueries({ queryKey: ['outreach'] }); onClose() },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title={`${f.contact?.name || 'Customer'}: how did it go?`} description={f.title}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending}>Save</Button></>}>
      <div className="space-y-3">
        {f.contact?.phone && <a className="inline-flex items-center gap-1.5 text-[13px] font-bold text-accent" href={`tel:+${f.contact.phone}`}><Phone className="h-4 w-4" /> Call {showPhone(f.contact.phone)}</a>}
        <Field label="Outcome"><Segmented value={outcome} onChange={setOutcome} className="flex-wrap" options={OUTCOMES.map((o) => ({ value: o, label: OUTCOME_LABEL[o] }))} /></Field>
        <Field label="Note"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Booked a visit for Saturday" /></Field>
        <Field label="Next follow-up" hint="Optional: on this date, for the same person">
          <div className="flex flex-wrap gap-2">
            <Input type="date" className="w-44" value={next} min={plusDays(0)} onChange={(e) => setNext(e.target.value)} />
            {[7, 30, 90].map((d) => <Button key={d} size="sm" variant="secondary" onClick={() => setNext(plusDays(d))}>{d === 7 ? 'In a week' : d === 30 ? 'In a month' : 'In 3 months'}</Button>)}
          </div>
        </Field>
        {next && <Field label="What for"><Input value={nextTitle} onChange={(e) => setNextTitle(e.target.value)} placeholder={f.title} /></Field>}
      </div>
    </Dialog>
  )
}

function CancelDialog({ f, onClose }: { f: FollowUp; onClose: () => void }) {
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  const m = useMutation({
    mutationFn: () => post(`/outreach/followups/${f.id}/cancel`, { note: note || undefined }),
    onSuccess: () => { toast.success('Follow-up cancelled'); qc.invalidateQueries({ queryKey: ['outreach'] }); onClose() },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Cancel this follow-up?" description={`${f.contact?.name || ''} · ${f.title}`}
      footer={<><Button variant="ghost" onClick={onClose}>Keep it</Button><Button variant="danger" onClick={() => m.mutate()} loading={m.isPending}>Cancel follow-up</Button></>}>
      <Field label="Why (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Customer moved away" /></Field>
    </Dialog>
  )
}

/** A follow-up added by hand from a customer's page. */
export function AddFollowUp({ contact, onClose }: { contact: { id: string; name: string }; onClose: () => void }) {
  const qc = useQueryClient()
  const people = usePeople()
  const [dueOn, setDueOn] = useState(plusDays(1))
  const [title, setTitle] = useState('')
  const [assigneeId, setAssigneeId] = useState('')
  const [note, setNote] = useState('')
  const m = useMutation({
    mutationFn: () => post('/outreach/followups', { contactId: contact.id, dueOn, title, assigneeId: assigneeId || undefined, note: note || undefined }),
    onSuccess: () => { toast.success('Follow-up added'); qc.invalidateQueries({ queryKey: ['outreach'] }); onClose() },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title={`Follow-up with ${contact.name}`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={title.trim().length < 2 || !dueOn}>Add</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="What for" className="sm:col-span-2"><Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ask about the AMC renewal" /></Field>
        <Field label="Due on"><Input type="date" value={dueOn} min={plusDays(0)} onChange={(e) => setDueOn(e.target.value)} /></Field>
        <Field label="For"><Select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}><option value="">Me</option>{people.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        <Field label="Note" className="sm:col-span-2"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Dialog>
  )
}
