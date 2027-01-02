import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowUpRight, Check, CheckCheck, MessageSquare, UserRound, X } from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import { cn, fmtDate, fmtDateTime, ymd } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import type { Tone } from '@/components/ui/misc'
import { errMsg, usePeople } from '@/features/shared'
import { money } from '@/features/portal/ui'
import { DecideCredit } from '@/features/finance/Decide'
import type { CreditReq } from '@/features/finance/types'
import type { ActionItem, ActionsList, ActionSource, Priority } from './types'

const LIMIT = 30
const PRIORITY: { value: Priority; label: string; tone: Tone }[] = [
  { value: 'urgent', label: 'Urgent', tone: 'bad' },
  { value: 'high', label: 'High', tone: 'warn' },
  { value: 'normal', label: 'Normal', tone: 'neutral' },
  { value: 'low', label: 'Low', tone: 'neutral' },
]
const toneOf = (p: Priority) => PRIORITY.find((x) => x.value === p)!.tone
type Show = 'all' | 'mine' | 'none'

const DAY = 86400_000
function waitingFor(since: string) {
  const d = Math.floor((Date.now() - new Date(since).getTime()) / DAY)
  return d <= 0 ? 'today' : d === 1 ? '1 day' : `${d} days`
}
/** What approving reads as, per kind. */
const approveWord = (s: ActionSource) => (s === 'payment_check' ? 'Verify' : 'Approve')

/**
 * The action centre (/actions, docs/CHANNEL_NETWORK_PLAN.md G3; the brief's 2.2): everything waiting on
 * the company, from the kinds of item the person may see: counts by kind on top, then the items, most
 * urgent and oldest first. Each can be given to a person, a priority, a due date and remarks; a credit
 * request, a credit approval, a purchase request, a gift request and a payment check are decided here
 * (the same rules as their own page), a dealer registered by a distributor is marked reviewed, and the
 * rest open their own page.
 */
export default function ActionsPage() {
  const [sp, setSp] = useSearchParams()
  const source = (sp.get('source') || '') as ActionSource | ''
  const show: Show = sp.get('mine') === 'true' ? 'mine' : sp.get('assigned') === 'none' ? 'none' : 'all'
  const priority = (sp.get('priority') || '') as Priority | ''
  const [page, setPage] = useState(1)
  const [managing, setManaging] = useState<ActionItem | null>(null)
  const [deciding, setDeciding] = useState<{ item: ActionItem; decision: 'approve' | 'reject' | 'review' } | null>(null)
  const [credit, setCredit] = useState<ActionItem | null>(null)
  const qc = useQueryClient()

  const setParam = (changes: Record<string, string | null>) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(changes)) (v ? n.set(k, v) : n.delete(k))
    setSp(n, { replace: true })
    setPage(1)
  }
  const q = useQuery({
    queryKey: ['actions', 'list', source, show, priority, page],
    queryFn: () => get<ActionsList>(`/actions${qs({ source: source || undefined, mine: show === 'mine' ? 'true' : undefined, assigned: show === 'none' ? 'none' : undefined, priority: priority || undefined, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
    // The items come from many pages of the app: look again every minute as well as on every change here.
    refetchInterval: 60_000,
  })
  const one = useQuery({ queryKey: ['finance', 'request', credit?.id], queryFn: () => get<CreditReq>(`/finance/credit-requests/${credit!.id}`), enabled: !!credit })
  const refresh = () => { qc.invalidateQueries({ queryKey: ['actions'] }); qc.invalidateQueries({ queryKey: ['finance'] }) }

  const d = q.data
  const capped = d?.counts.filter((c) => (!source || c.source === source) && c.n > c.listed && show !== 'mine') || []
  return (
    <div className="page-in">
      <PageHeader
        kicker="Action centre"
        title="Waiting on the company"
        subtitle="Everything you can see that waits for someone here: give it to a person, set its priority and a due date, and decide the simple ones without leaving the page."
      />

      {q.isLoading ? <SkeletonRows /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : d && (
        <>
          <nav aria-label="Kinds of item" className="mb-4 flex flex-wrap gap-2">
            <SourceChip label="Everything" n={d.total} mine={d.mine} active={!source} onClick={() => setParam({ source: null })} />
            {d.counts.map((c) => (
              <SourceChip key={c.source} label={c.label} n={c.n} mine={c.mine} active={source === c.source} onClick={() => setParam({ source: source === c.source ? null : c.source })} />
            ))}
          </nav>

          <div className="mb-3 flex flex-wrap items-end gap-3">
            <Segmented<Show>
              label="Show"
              value={show}
              onChange={(v) => setParam({ mine: v === 'mine' ? 'true' : null, assigned: v === 'none' ? 'none' : null })}
              options={[{ value: 'all', label: 'All' }, { value: 'mine', label: `Given to me${d.mine ? ` (${d.mine})` : ''}` }, { value: 'none', label: 'Not given to anyone' }]}
            />
            <Field label="Priority" className="w-40">
              <Select value={priority} onChange={(e) => setParam({ priority: e.target.value || null })}>
                <option value="">Any</option>
                {PRIORITY.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </Select>
            </Field>
          </div>

          {capped.length > 0 && (
            <p className="mb-3 rounded-xl border border-line bg-s2 px-3 py-2 text-xs text-dim">
              {capped.map((c) => `${c.label}: the oldest ${c.listed} of ${c.n} are listed`).join(' · ')}. Open their own page for the rest.
            </p>
          )}

          <Panel pad={false}>
            {d.items.length === 0 ? (
              <Empty title={show === 'mine' ? 'Nothing is given to you' : d.total ? 'Nothing matches' : 'Nothing is waiting'}>
                {show === 'mine' ? 'Items given to you show here until they are dealt with.' : d.total ? 'Try another kind or priority.' : 'Requests, approvals, claims and overdue bills show here as they come.'}
              </Empty>
            ) : (
              <ul className="divide-y divide-line">
                {d.items.map((i) => (
                  <ItemRow
                    key={i.key}
                    i={i}
                    onManage={() => setManaging(i)}
                    onDecide={(decision) => (i.decide === 'credit' && decision === 'approve' ? setCredit(i) : setDeciding({ item: i, decision }))}
                  />
                ))}
              </ul>
            )}
          </Panel>
          <Pagination page={d.page} pages={Math.ceil(d.found / d.limit) || 1} total={d.found} onPage={setPage} />
        </>
      )}

      <ManageSheet i={managing} onClose={() => setManaging(null)} onDone={refresh} />
      <DecideDialog x={deciding} onClose={() => setDeciding(null)} onDone={refresh} />
      <DecideCredit r={credit ? one.data || null : null} path={`/actions/credit_request/${credit?.id}/decide`} onClose={() => setCredit(null)} onDone={refresh} />
    </div>
  )
}

function SourceChip({ label, n, mine, active, onClick }: { label: string; n: number; mine: number; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'press inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[13px] font-semibold',
        active ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-fg hover:border-[color-mix(in_srgb,var(--accent)_40%,transparent)]',
        !n && !active && 'text-faint',
      )}
    >
      {label}
      <span className={cn('rounded-md px-1.5 text-xs tabular-nums', n ? 'bg-s2 text-fg' : 'text-faint')}>{n}</span>
      {mine > 0 && <span className="text-xs font-bold text-accent">{mine} yours</span>}
    </button>
  )
}

function ItemRow({ i, onManage, onDecide }: { i: ActionItem; onManage: () => void; onDecide: (d: 'approve' | 'reject' | 'review') => void }) {
  return (
    <li className={cn('grid gap-3 px-4 py-3.5 md:grid-cols-[1fr_auto] md:items-center md:px-5', i.mine && 'bg-tint/40')}>
      <div className="min-w-0">
        <div className="mb-1 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-faint">{i.sourceLabel}</span>
          {i.priority !== 'normal' && <Badge tone={toneOf(i.priority)}>{PRIORITY.find((p) => p.value === i.priority)!.label}</Badge>}
          {i.flagged && <Badge tone="bad">Flagged</Badge>}
          {i.late && <Badge tone="bad">Past due {fmtDate(i.due)}</Badge>}
        </div>
        <p className="truncate text-[14.5px] font-bold">
          {i.number && <span className="mr-1.5 font-mono text-[13px] text-dim">{i.number}</span>}
          {i.title}
        </p>
        <p className="mt-0.5 truncate text-xs text-dim">
          {[i.party, `waiting ${waitingFor(i.since)}`, i.hint].filter(Boolean).join(' · ')}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-dim">
          <span className="inline-flex items-center gap-1"><UserRound className="h-3.5 w-3.5" aria-hidden />{i.assignee ? (i.mine ? 'You' : i.assignee.name) : 'Not given to anyone'}</span>
          {i.due && !i.late && <span>Due {fmtDate(i.due)}</span>}
          {i.remarks.length > 0 && <span className="inline-flex items-center gap-1"><MessageSquare className="h-3.5 w-3.5" aria-hidden />{i.remarks.length} remark{i.remarks.length === 1 ? '' : 's'}</span>}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 md:justify-end">
        {i.amount != null && <span className="mr-1 text-[15px] font-extrabold tabular-nums">{money(i.amount)}</span>}
        {i.decide === 'simple' && (
          <>
            <Button size="sm" onClick={() => onDecide('approve')}><Check className="h-4 w-4" />{approveWord(i.source)}</Button>
            <Button size="sm" variant="secondary" onClick={() => onDecide('reject')}><X className="h-4 w-4" />Reject</Button>
          </>
        )}
        {i.decide === 'credit' && <Button size="sm" onClick={() => onDecide('approve')}><Check className="h-4 w-4" />Decide</Button>}
        {i.decide === 'review' && <Button size="sm" onClick={() => onDecide('review')}><CheckCheck className="h-4 w-4" />Mark reviewed</Button>}
        <Button size="sm" variant="secondary" onClick={onManage}>{i.canManage ? 'Assign' : 'Remarks'}</Button>
        {i.link && (
          <Link to={i.link} className="press inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-bold text-accent hover:bg-tint" aria-label={`Open ${i.number || i.title}`}>
            Open <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        )}
      </div>
    </li>
  )
}

/** Approve or reject (a reason is needed to reject), or mark a registered dealer reviewed. */
function DecideDialog({ x, onClose, onDone }: { x: { item: ActionItem; decision: 'approve' | 'reject' | 'review' } | null; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState('')
  useEffect(() => setNote(''), [x?.item.key, x?.decision])
  const m = useMutation({
    mutationFn: () => post(`/actions/${x!.item.source}/${x!.item.id}/decide`, { decision: x!.decision, note: note.trim() || undefined }),
    onSuccess: () => {
      toast.success(x!.decision === 'review' ? 'Marked reviewed' : x!.decision === 'reject' ? 'Rejected' : x!.item.source === 'payment_check' ? 'Verified' : 'Approved')
      onDone()
      onClose()
    },
    onError: (e) => { errMsg(e); onDone() },
  })
  const i = x?.item
  const rejecting = x?.decision === 'reject'
  const verb = !x ? '' : x.decision === 'review' ? 'Mark reviewed' : rejecting ? 'Reject' : approveWord(x.item.source)
  return (
    <Dialog
      open={!!x}
      onOpenChange={(o) => !o && onClose()}
      title={i ? `${verb}: ${i.number || i.title}` : ''}
      description={i ? [i.sourceLabel, i.party, i.amount != null ? money(i.amount) : null].filter(Boolean).join(' · ') : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant={rejecting ? 'danger' : 'primary'} disabled={rejecting && note.trim().length < 3} loading={m.isPending} onClick={() => m.mutate()}>{verb}</Button>
        </>
      }
    >
      {i && (
        <div className="grid gap-3">
          <p className="text-sm">{i.title}</p>
          {i.hint && <p className="text-xs text-dim">{i.hint}</p>}
          {i.source === 'payment_check' && !rejecting && <p className="rounded-xl border border-warn/30 bg-warn-d px-3 py-2 text-xs text-warn">Verify only once you have seen the money in the bank, or the proof checks out.</p>}
          {i.source === 'payment_check' && rejecting && <p className="rounded-xl border border-bad/30 bg-bad-d px-3 py-2 text-xs text-bad">Rejecting takes the payment off the bills it paid.</p>}
          <Field label={rejecting ? 'Why (needed)' : 'Note (optional)'}>
            <Textarea value={note} maxLength={500} rows={2} autoFocus onChange={(e) => setNote(e.target.value)} />
          </Field>
          <p className="text-xs text-faint">The same rules hold as on its own page.{i.link && <> <Link className="font-semibold text-accent" to={i.link}>Open it there</Link> to see everything first.</>}</p>
        </div>
      )}
    </Dialog>
  )
}

/** Give it to someone, set its priority and due date (with the permission to act on it), and add remarks. */
function ManageSheet({ i, onClose, onDone }: { i: ActionItem | null; onClose: () => void; onDone: () => void }) {
  const me = useAuth((s) => s.profile?.user)
  const people = usePeople()
  const [f, setF] = useState({ assigneeId: '', priority: 'normal' as Priority, due: '' })
  const [remark, setRemark] = useState('')
  const [remarks, setRemarks] = useState(i?.remarks || [])
  useEffect(() => {
    if (!i) return
    setF({ assigneeId: i.assignee?.id || '', priority: i.priority, due: i.due || '' })
    setRemark('')
    setRemarks(i.remarks)
  }, [i])
  const changed = !!i && (f.assigneeId !== (i.assignee?.id || '') || f.priority !== i.priority || f.due !== (i.due || ''))
  const save = useMutation({
    mutationFn: () => patch(`/actions/${i!.source}/${i!.id}`, {
      ...(f.assigneeId !== (i!.assignee?.id || '') ? { assigneeId: f.assigneeId || null } : {}),
      ...(f.priority !== i!.priority ? { priority: f.priority } : {}),
      ...(f.due !== (i!.due || '') ? { due: f.due || null } : {}),
    }),
    onSuccess: () => { toast.success(f.assigneeId && f.assigneeId !== me?.id && f.assigneeId !== (i!.assignee?.id || '') ? 'Given, and they are told' : 'Saved'); onDone(); onClose() },
    onError: (e) => errMsg(e),
  })
  const add = useMutation({
    mutationFn: () => patch<{ remarks: ActionItem['remarks'] }>(`/actions/${i!.source}/${i!.id}`, { remark: remark.trim() }),
    onSuccess: (out) => { setRemarks(out.remarks); setRemark(''); onDone() },
    onError: (e) => errMsg(e),
  })
  return (
    <Sheet
      open={!!i}
      onOpenChange={(o) => !o && onClose()}
      title={i ? i.number || i.title : ''}
      description={i ? [i.sourceLabel, i.party, i.amount != null ? money(i.amount) : null].filter(Boolean).join(' · ') : undefined}
      footer={i?.canManage ? <><Button variant="secondary" onClick={onClose}>Close</Button><Button disabled={!changed} loading={save.isPending} onClick={() => save.mutate()}>Save</Button></> : <Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {i && (
        <div className="grid gap-5">
          <p className="text-sm">{i.title}{i.hint ? <span className="block text-xs text-dim">{i.hint}</span> : null}</p>
          {i.canManage ? (
            <section className="grid gap-3" aria-label="Who and when">
              <Field label="Given to" hint="Only people who can see this kind of item, in its branch, can be given it. They are told.">
                <Select value={f.assigneeId} onChange={(e) => setF({ ...f, assigneeId: e.target.value })}>
                  <option value="">No one</option>
                  {people.data?.map((p) => <option key={p.id} value={p.id}>{p.id === me?.id ? `Me (${p.name})` : p.name}</option>)}
                </Select>
              </Field>
              <Segmented<Priority> label="Priority" value={f.priority} onChange={(v) => setF({ ...f, priority: v })} options={PRIORITY.map((p) => ({ value: p.value, label: p.label }))} />
              <Field label="Due by">
                <div className="flex gap-2">
                  <Input type="date" value={f.due} min={ymd()} onChange={(e) => setF({ ...f, due: e.target.value })} />
                  {f.due && <Button variant="secondary" onClick={() => setF({ ...f, due: '' })}>Clear</Button>}
                </div>
              </Field>
              {i.assignee && i.assignedByName && <p className="text-xs text-faint">Given to {i.assignee.name} by {i.assignedByName}{i.assignedAt ? `, ${fmtDateTime(i.assignedAt)}` : ''}.</p>}
            </section>
          ) : (
            <p className="text-xs text-dim">{i.assignee ? `Given to ${i.assignee.name}` : 'Not given to anyone'}{i.due ? `, due ${fmtDate(i.due)}` : ''}. Those who act on it decide who it is given to; you can add a remark.</p>
          )}
          <section aria-label="Remarks" className="grid gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-faint">Remarks</h3>
            {remarks.length === 0 ? <p className="text-xs text-faint">None yet.</p> : (
              <ol className="grid gap-2">
                {remarks.map((r, n) => (
                  <li key={n} className="rounded-xl border border-line bg-s2 px-3 py-2 text-sm">
                    {r.text}
                    <span className="mt-0.5 block text-[11px] text-faint">{r.byName} · {fmtDateTime(r.at)}</span>
                  </li>
                ))}
              </ol>
            )}
            <Textarea aria-label="New remark" value={remark} maxLength={500} rows={2} placeholder="Called him, he pays on Friday…" onChange={(e) => setRemark(e.target.value)} />
            <div><Button size="sm" variant="secondary" disabled={!remark.trim()} loading={add.isPending} onClick={() => add.mutate()}>Add remark</Button></div>
          </section>
        </div>
      )}
    </Sheet>
  )
}
