import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Ban, Check, Phone, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, Plus, Search, Trash2, Undo2, X } from 'lucide-react'
import { api, del, post, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { addDays, cn, fmtDateTime, fmtYmd, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Tip } from '@/components/ui/tooltip'
import { errMsg } from '@/features/shared'
import { AcceptDialog, IgnoreDialog } from './dialogs'
import { DIR_LABEL, STATUS_TABS, fmtDur, isMissed, leadName, simText, type Call, type CallStatus, type Direction } from './types'

const DIR_ICON = { incoming: PhoneIncoming, outgoing: PhoneOutgoing, missed: PhoneMissed, rejected: PhoneOff }
const DIR_TILE = { incoming: 'bg-ok-d text-ok', outgoing: 'bg-info-d text-info', missed: 'bg-bad-d text-bad', rejected: 'bg-bad-d text-bad' }
/** Wide screens: a column each for the caller, talk time, when, whose phone, and the actions. */
const COLS = '2xl:grid-cols-[2.25rem_minmax(0,1fr)_7.5rem_8rem_12rem_21rem] 2xl:gap-x-5'
const dayOf = (d: string) => {
  const k = ymd(new Date(d))
  return k === ymd() ? 'Today' : k === addDays(ymd(), -1) ? 'Yesterday' : fmtYmd(k)
}
const timeOf = (d: string) => new Date(d).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
const STATUS_BADGE: Record<CallStatus, { label: string; tone: 'warn' | 'ok' | 'info' | 'bad' | 'neutral' }> = {
  pending: { label: 'Waiting review', tone: 'warn' },
  missed: { label: 'Missed — call back', tone: 'bad' },
  called_back: { label: 'Called back', tone: 'ok' },
  accepted: { label: 'Added to leads', tone: 'ok' },
  existing: { label: 'Already a lead', tone: 'info' },
  ignore_requested: { label: 'Ignore requested', tone: 'bad' },
  ignored: { label: 'Ignored', tone: 'neutral' },
}

const EMPTY: Partial<Record<CallStatus | 'all', [string, string]>> = {
  pending: ['No calls waiting for review', 'Calls with unknown numbers appear here once the app on a registered phone uploads them, or when you log a call by hand.'],
  missed: ['No missed calls to call back', 'Missed and rejected calls appear here when “Missed calls” is on in Settings, and leave once someone calls the number back.'],
}

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = useState(v)
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t) }, [v, ms])
  return d
}

/** Separate call-back control: a tel: link, so it works on phones and with desktop dialers. */
function CallBack({ number, label }: { number: string; label?: string }) {
  const link = (
    <a href={`tel:${number}`} aria-label={`Call ${number}`} className={cn(buttonClass({ variant: label ? 'primary' : 'secondary', size: label ? 'sm' : 'icon' }), !label && 'h-8 w-8')}>
      <Phone className={label ? 'h-3.5 w-3.5' : 'h-4 w-4'} />{label}
    </a>
  )
  return label ? link : <Tip label={`Call ${number}`} side="top">{link}</Tip>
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
  const calledBack = useMutation({ mutationFn: (id: string) => post<Call>(`/calls/${id}/called-back`), onSuccess: done('Marked as called back'), onError: errMsg })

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
  const empty = EMPTY[status] ?? [`No calls in “${label}”`, 'Try another tab, person or search.']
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
            {(Object.keys(DIR_LABEL) as Direction[]).map((d) => <option key={d} value={d}>{DIR_LABEL[d]}</option>)}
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
          <Empty title={empty[0]}>{empty[1]}</Empty>
        ) : (
          <>
          <div aria-hidden className={cn('hidden border-b border-line px-4 py-2.5 text-[11px] font-extrabold uppercase tracking-wider text-faint 2xl:grid 2xl:items-center', COLS)}>
            <span />
            <span>Caller</span>
            <span>Talk time</span>
            <span>When</span>
            <span>Staff</span>
            <span className="text-right">Actions</span>
          </div>
          <ul className="divide-y divide-line">
            {list.data.data.map((c) => {
              const Icon = DIR_ICON[c.direction]
              const mine = c.userId?.id === me
              const number = c.rawNumber || c.phone
              const lead = leadName(c)
              const known = c.match.kind === 'customer' || c.match.kind === 'staff' ? c.match.label : null
              const headline = lead || c.contactName || known || number
              const missed = isMissed(c.direction)
              const how = [missed ? null : DIR_LABEL[c.direction], simText(c)].filter(Boolean).join(' · ')
              const badge = c.status && c.status !== status ? STATUS_BADGE[c.status] : null // the tab already says it
              const ignoredBy = c.status === 'ignored' ? c.decidedBy?.name : c.status === 'ignore_requested' ? c.requestedBy?.name : null
              const canAdd = can('leads.create') && (c.status === 'pending' || (c.status === 'called_back' && !c.match.kind))
              const canDelete = c.source === 'manual' && (mine || can('calls.manage'))
              return (
                <li key={c.id} className={cn('grid grid-cols-[2.25rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 px-4 py-3.5 transition-colors hover:bg-hover/40 sm:grid-cols-[2.25rem_minmax(0,1fr)_auto] 2xl:items-center', COLS)}>
                  <div className={cn('grid h-9 w-9 place-items-center rounded-xl', DIR_TILE[c.direction])} title={DIR_LABEL[c.direction]}>
                    <Icon className="h-4 w-4" aria-label={DIR_LABEL[c.direction]} />
                  </div>

                  {/* Caller: who it was, and anything written about the call. */}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="truncate text-[15px] font-bold">{headline}</span>
                      {c.match.kind === 'customer' && <Badge tone="accent">Customer</Badge>}
                      {c.match.kind === 'staff' && <Badge>Staff</Badge>}
                      {c.source === 'manual' && <Badge>Logged by hand</Badge>}
                    </div>
                    {headline !== number && <p className="mt-0.5 text-xs font-semibold tabular-nums text-dim">{number}</p>}
                    {(c.ignoreNote || c.decisionNote || c.note || c.calledBackAt) && (
                      <div className="mt-2 max-w-2xl space-y-0.5 rounded-xl bg-s2 px-3 py-2 text-xs text-dim">
                        {c.calledBackAt && (
                          <p className="font-semibold text-ok">
                            Called back{c.calledBackBy?.name ? ` by ${c.calledBackBy.name}` : ''} · {fmtDateTime(c.calledBackAt)}{c.calledBackCallId ? '' : ' (marked by hand)'}
                          </p>
                        )}
                        {c.ignoreNote && <p>Note: {c.ignoreNote}</p>}
                        {c.decisionNote && <p>{c.status === 'pending' ? 'Sent back' : 'Manager'}: {c.decisionNote}</p>}
                        {c.note && <p>Note: {c.note}</p>}
                      </div>
                    )}
                  </div>

                  {/* Talk time, when and whose phone: one line under the caller, or their own columns on wide screens. */}
                  <div className="col-start-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs 2xl:contents">
                    <div className="flex items-baseline gap-1.5 2xl:block">
                      {missed
                        ? <span className="font-extrabold text-bad">{DIR_LABEL[c.direction]}</span>
                        : <span className="text-[13px] font-extrabold tabular-nums text-fg 2xl:text-[15px]">{fmtDur(c.durationSec)}</span>}
                      {how && <span className="text-faint 2xl:mt-0.5 2xl:block 2xl:truncate">{how}</span>}
                    </div>
                    <div className="text-dim 2xl:text-faint">
                      <span className="font-semibold text-dim 2xl:block 2xl:text-[13px] 2xl:text-fg">{dayOf(c.startedAt)}</span>
                      <span className="2xl:hidden">, </span>
                      <span className="tabular-nums 2xl:mt-0.5 2xl:block">{timeOf(c.startedAt)}</span>
                    </div>
                    {c.userId?.name ? (
                      <div className="flex min-w-0 items-center gap-1.5 2xl:gap-2">
                        <Avatar name={c.userId.name} size="sm" className="h-5 w-5 text-[8px] 2xl:h-7 2xl:w-7 2xl:text-[10px]" />
                        <span className="truncate font-semibold text-dim 2xl:text-[13px] 2xl:text-fg">{c.userId.name}</span>
                      </div>
                    ) : <span className="hidden 2xl:block" />}
                  </div>

                  {/* What to do. The call and delete icons keep one fixed place, so the buttons line up. */}
                  <div className="col-span-2 flex flex-wrap items-center justify-start gap-1.5 sm:col-span-1 sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:justify-end 2xl:col-start-6 2xl:row-span-1">
                    {badge && <Badge tone={badge.tone}>{badge.label}</Badge>}
                    {c.leadId && lead && (c.leadId.open === false
                      ? <span title="Your login cannot open this lead" className="text-xs font-bold text-dim">lead {lead}</span>
                      : <Link to={`/leads/${c.leadId.id}`} className="text-xs font-bold text-accent hover:underline">lead {lead}</Link>)}
                    {c.ignoreReason && (c.status === 'ignored' || c.status === 'ignore_requested') && (
                      <span className="text-xs font-semibold text-bad">{ignoredBy || 'Ignored'}: ‘{c.ignoreReason}’</span>
                    )}
                    {c.status === 'missed' && (
                      <>
                        <CallBack number={number} label="Call back" />
                        <Button size="sm" variant="secondary" loading={calledBack.isPending && calledBack.variables === c.id} onClick={() => calledBack.mutate(c.id)}>
                          <PhoneCall className="h-3.5 w-3.5" /> Mark called back
                        </Button>
                      </>
                    )}
                    {canAdd && <Button size="sm" onClick={() => setAccepting(c)}><Plus className="h-3.5 w-3.5" /> Add to leads</Button>}
                    {c.status === 'pending' && <Button size="sm" variant="secondary" onClick={() => setIgnoring(c)}><Ban className="h-3.5 w-3.5" /> Ignore…</Button>}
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
                    <div className="flex shrink-0 items-center justify-end gap-1 sm:w-[4.25rem]">
                      {c.status !== 'missed' && <CallBack number={number} />}
                      {canDelete && (
                        <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Delete logged call with ${number}`} onClick={() => askRemove(c)}><Trash2 className="h-4 w-4" /></Button>
                      )}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
          </>
        )}
      </Panel>
      {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={setPage} />}
      <AcceptDialog call={accepting} onClose={() => setAccepting(null)} />
      <IgnoreDialog call={ignoring} onClose={() => setIgnoring(null)} />
    </>
  )
}
