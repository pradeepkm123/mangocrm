import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Ban, Check, PhoneIncoming, PhoneMissed, PhoneOutgoing, Search, Trash2, Undo2, UserPlus, X } from 'lucide-react'
import { api, del, post, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { cn, fmtDateTime } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '@/features/shared'
import { AcceptDialog, IgnoreDialog } from './dialogs'
import { STATUS_TABS, fmtDur, type Call, type CallStatus, type Direction } from './types'

const DIR_ICON = { incoming: PhoneIncoming, outgoing: PhoneOutgoing, missed: PhoneMissed }
const DIR_COLOR = { incoming: 'text-ok', outgoing: 'text-info', missed: 'text-bad' }
const STATUS_BADGE: Record<CallStatus, { label: string; tone: 'warn' | 'ok' | 'info' | 'bad' | 'neutral' }> = {
  pending: { label: 'Waiting review', tone: 'warn' },
  accepted: { label: 'Added to leads', tone: 'ok' },
  existing: { label: 'Already a lead', tone: 'info' },
  ignore_requested: { label: 'Ignore requested', tone: 'bad' },
  ignored: { label: 'Ignored', tone: 'neutral' },
}

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = useState(v)
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t) }, [v, ms])
  return d
}

export function CallList({ status, userId, people, onUser }: { status: CallStatus | 'all'; userId: string; people?: { id: string; name: string }[]; onUser: (u: string) => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const me = useAuth((s) => s.profile?.user.id)
  const [q, setQ] = useState('')
  const [direction, setDirection] = useState<Direction | ''>('')
  const [page, setPage] = useState(1)
  const [accepting, setAccepting] = useState<Call | null>(null)
  const [ignoring, setIgnoring] = useState<Call | null>(null)
  const dq = useDebounced(q.trim())
  useEffect(() => setPage(1), [status, userId, dq, direction])
  const params = { status, userId: userId || undefined, q: dq || undefined, direction: direction || undefined, page, limit: 30 }
  const list = useQuery({
    queryKey: ['calls', 'list', params],
    queryFn: ({ signal }) => api<Page<Call>>(`/calls${qs(params)}`, { signal }),
    placeholderData: keepPreviousData,
  })
  const done = (msg: string) => () => { qc.invalidateQueries({ queryKey: ['calls'] }); toast.success(msg) }
  const decide = useMutation({
    mutationFn: ({ id, approve, note }: { id: string; approve: boolean; note?: string }) => post<Call>(`/calls/${id}/decide`, { approve, note }),
    onSuccess: (c) => done(c.status === 'ignored' ? 'Ignore approved' : 'Sent back for review')(),
    onError: errMsg,
  })
  const undo = useMutation({ mutationFn: (id: string) => post<Call>(`/calls/${id}/undo`), onSuccess: done('The call is back in Waiting'), onError: errMsg })
  const remove = useMutation({ mutationFn: (id: string) => del(`/calls/${id}`), onSuccess: done('Call deleted'), onError: errMsg })

  const approve = async (c: Call, ok: boolean) => {
    const r = await confirm(ok
      ? { title: 'Approve ignoring this call?', body: `${c.rawNumber || c.phone} — ${c.ignoreReason}`, confirm: 'Approve', reason: { label: 'Note (optional)' } }
      : { title: 'Send back for review?', body: `${c.requestedBy?.name || 'The requester'} will be asked to review this call again.`, confirm: 'Send back', reason: { label: 'Why (shown to them)' } })
    if (r.ok) decide.mutate({ id: c.id, approve: ok, note: r.reason })
  }
  const askRemove = async (c: Call) => {
    const r = await confirm({ title: 'Delete this call?', body: c.leadId ? 'The lead created from it stays.' : 'Only calls you logged by hand can be deleted.', confirm: 'Delete', danger: true })
    if (r.ok) remove.mutate(c.id)
  }

  const label = STATUS_TABS.find((t) => t.key === status)?.label
  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <Field label="Search" className="min-w-0 flex-1 basis-48">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Number or name" className="pl-9" maxLength={60} />
          </div>
        </Field>
        <Field label="Direction">
          <Select value={direction} onChange={(e) => setDirection(e.target.value as Direction | '')} className="w-auto">
            <option value="">All</option>
            <option value="incoming">Incoming</option>
            <option value="outgoing">Outgoing</option>
            <option value="missed">Missed</option>
          </Select>
        </Field>
        {people && (
          <Field label="Person">
            <Select value={userId} onChange={(e) => onUser(e.target.value)} className="w-auto max-w-[200px]">
              <option value="">Everyone I can see</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.id === me ? `${p.name} (me)` : p.name}</option>)}
            </Select>
          </Field>
        )}
      </div>
      <Panel pad={false}>
        {list.error ? <div className="p-4"><ErrorState error={list.error} onRetry={list.refetch} /></div> : !list.data ? <div className="p-4"><SkeletonRows /></div> : !list.data.data.length ? (
          <Empty title={status === 'pending' ? 'No calls waiting for review' : `No calls in “${label}”`}>
            {status === 'pending'
              ? 'Incoming calls from unknown numbers appear here once the companion app on a registered phone uploads them, or when you log a call by hand.'
              : 'Try another tab, person or search.'}
          </Empty>
        ) : (
          <ul className="divide-y divide-line">
            {list.data.data.map((c) => {
              const Icon = DIR_ICON[c.direction]
              const mine = c.userId?.id === me
              const title = c.contactName || (c.match.kind ? c.match.label : null)
              const badge = c.status && c.status !== status ? STATUS_BADGE[c.status] : null // the tab already says it
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                  <div className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-s2', DIR_COLOR[c.direction])} title={c.direction}>
                    <Icon className="h-4 w-4" aria-label={c.direction} />
                  </div>
                  <div className="min-w-0 flex-1 basis-52">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <a href={`tel:${c.rawNumber || c.phone}`} className="font-bold tabular-nums hover:text-accent">{c.rawNumber || c.phone}</a>
                      {title && <span className="truncate text-[13px] text-dim">{title}</span>}
                      {c.match.kind === 'customer' && <Badge tone="accent">Customer</Badge>}
                      {c.match.kind === 'staff' && <Badge>Staff</Badge>}
                      {c.source === 'manual' && <Badge>Logged by hand</Badge>}
                    </div>
                    <div className="mt-0.5 text-xs text-faint">
                      {fmtDateTime(c.startedAt)} · {c.direction === 'missed' ? 'missed' : fmtDur(c.durationSec)}
                      {!mine && c.userId?.name ? ` · ${c.userId.name}` : ''}
                    </div>
                    {(c.ignoreReason || c.decisionNote || c.note) && (
                      <div className="mt-1 space-y-0.5 text-xs text-dim">
                        {c.ignoreReason && <p>Reason: {c.ignoreReason}{c.ignoreNote ? ` — ${c.ignoreNote}` : ''}{c.requestedBy?.name && c.status === 'ignore_requested' ? ` (asked by ${c.requestedBy.name})` : ''}</p>}
                        {c.decisionNote && <p>{c.status === 'pending' ? 'Sent back' : 'Manager'}: {c.decisionNote}</p>}
                        {c.note && <p>Note: {c.note}</p>}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {badge && <Badge tone={badge.tone}>{badge.label}</Badge>}
                    {c.leadId && <Link to={`/leads/${c.leadId.id}`} className="text-xs font-bold text-accent hover:underline">Lead #{c.leadId.leadNo}</Link>}
                    {c.status === 'pending' && (
                      <>
                        {can('leads.create') && <Button size="sm" onClick={() => setAccepting(c)}><UserPlus className="h-3.5 w-3.5" /> Add to leads</Button>}
                        <Button size="sm" variant="secondary" onClick={() => setIgnoring(c)}><Ban className="h-3.5 w-3.5" /> Ignore</Button>
                      </>
                    )}
                    {c.status === 'ignore_requested' && can('calls.manage') && (
                      <>
                        <Button size="sm" onClick={() => approve(c, true)} loading={decide.isPending && decide.variables?.id === c.id && decide.variables.approve}><Check className="h-3.5 w-3.5" /> Approve</Button>
                        <Button size="sm" variant="secondary" onClick={() => approve(c, false)}><X className="h-3.5 w-3.5" /> Send back</Button>
                      </>
                    )}
                    {c.status === 'ignore_requested' && !can('calls.manage') && c.requestedBy?.id === me && (
                      <Button size="sm" variant="secondary" loading={undo.isPending && undo.variables === c.id} onClick={() => undo.mutate(c.id)}><Undo2 className="h-3.5 w-3.5" /> Withdraw</Button>
                    )}
                    {c.status === 'ignored' && can('calls.manage') && (
                      <Button size="sm" variant="ghost" loading={undo.isPending && undo.variables === c.id} onClick={() => undo.mutate(c.id)}><Undo2 className="h-3.5 w-3.5" /> Undo</Button>
                    )}
                    {c.source === 'manual' && (mine || can('calls.manage')) && (
                      <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Delete logged call with ${c.rawNumber || c.phone}`} onClick={() => askRemove(c)}><Trash2 className="h-4 w-4" /></Button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Panel>
      {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={setPage} />}
      <AcceptDialog call={accepting} onClose={() => setAccepting(null)} />
      <IgnoreDialog call={ignoring} onClose={() => setIgnoring(null)} />
    </>
  )
}
