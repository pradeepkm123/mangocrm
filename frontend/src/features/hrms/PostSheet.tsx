import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Archive, BellRing, CalendarClock, CheckCircle2, Eye, Pencil, Pin, PinOff, RotateCcw, Search, Send, Trash2, Undo2 } from 'lucide-react'
import { ApiError, api, del, get, patch, post, qs } from '@/lib/api'
import { cn, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Skeleton, SkeletonRows } from '@/components/ui/misc'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { Comments } from './Comments'
import type { Listed, ManagePost, RemindResult, Tracking } from './types'
import { Attachments, Detail, Figure, PinnedBadge, PriorityBadge } from './ui'
import { POST_STATE, audienceText, fmtWhen, fromInput, lastDayText, nowInput, plural, toInput, toldText, useDebounced, usePage, useReturnFocus } from './util'

type Tab = 'post' | 'track' | 'comments'

/** One announcement, for HR: the post and what can be done to it, who has read and acknowledged it, and its comments. */
export function PostSheet({ id, today, onClose, onEdit }: { id: string; today: string; onClose: () => void; onEdit: (p: ManagePost) => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  useReturnFocus()
  const [tab, setTab] = useState<Tab>('post')
  const [scheduling, setScheduling] = useState(false)
  const q = useQuery({ queryKey: ['hrms', 'post', 'manage', id], queryFn: () => get<ManagePost>(`/hrms/announcements/${id}`), retry: false })
  const p = q.data
  const done = () => qc.invalidateQueries({ queryKey: ['hrms'] })
  const act = useMutation({
    mutationFn: (a: { path: string; body?: unknown; message: (r: ManagePost) => string }) => post<ManagePost>(`/hrms/announcements/${id}/${a.path}`, a.body).then((r) => ({ r, a })),
    onSuccess: ({ r, a }) => {
      toast.success(a.message(r))
      done()
      setScheduling(false)
    },
    onError: errMsg,
  })
  const pin = useMutation({
    mutationFn: (pinned: boolean) => patch<ManagePost>(`/hrms/announcements/${id}`, { pinned }),
    onSuccess: (r) => {
      toast.success(r.pinned ? 'Pinned to the top of the feed' : 'Unpinned')
      done()
    },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: () => del(`/hrms/announcements/${id}`),
    onSuccess: () => {
      toast.success('Draft deleted')
      done()
      onClose()
    },
    onError: errMsg,
  })
  const busy = act.isPending || pin.isPending || remove.isPending
  const live = p?.state === 'published'
  const reach = p ? p.stats.audience : 0
  const sent = p && ['published', 'expired', 'archived'].includes(p.state) && p.publishedAt

  const publishNow = async () => {
    if (!p) return
    const ok = (await confirm({ title: `Publish “${p.title}” now?`, body: `${audienceText(p.audience)} will be told in the app straight away.`, confirm: 'Publish now' })).ok
    if (ok) act.mutate({ path: 'publish', body: {}, message: (r) => toldText('Published', r.told) })
  }
  const archive = async () => {
    if (!p) return
    const ok = (await confirm({ title: `Archive “${p.title}”?`, body: 'Employees no longer see it. Who read and acknowledged it is kept, and you can restore it.', confirm: 'Archive' })).ok
    if (ok) act.mutate({ path: 'archive', message: () => 'Archived' })
  }
  const dropDraft = async () => {
    if (!p) return
    if ((await confirm({ title: `Delete the draft “${p.title}”?`, body: 'Nobody has seen it. This cannot be undone.', confirm: 'Delete', danger: true })).ok) remove.mutate()
  }

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={p?.title || 'Announcement'}
      description={p ? `${p.categoryLabel} · written by ${p.author?.name || 'a former employee'}` : undefined}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !p ? (
        <div className="space-y-2"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-32" /></div>
      ) : (
        <div className="space-y-4">
          <Segmented
            tabs
            label="Announcement"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'post', label: 'Announcement' },
              { value: 'track', label: 'Who has read it' },
              { value: 'comments', label: `Comments (${p.stats.comments})` },
            ]}
          />
          {tab === 'post' && (
            <div className="space-y-4 text-[13.5px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={POST_STATE[p.state].tone}>{POST_STATE[p.state].label}</Badge>
                {p.pinned && <PinnedBadge />}
                <PriorityBadge priority={p.priority} />
                {p.editedAt && <Badge>Edited</Badge>}
                {p.ackRequired && <Badge tone="warn">Acknowledgement needed</Badge>}
                {!p.commentsEnabled && <Badge>Comments off</Badge>}
              </div>
              <div className="flex flex-wrap gap-2" role="group" aria-label="What you can do">
                {p.state !== 'archived' && <Button size="sm" variant="secondary" onClick={() => onEdit(p)} disabled={busy}><Pencil className="h-4 w-4" /> Edit</Button>}
                {(p.state === 'draft' || p.state === 'scheduled') && <Button size="sm" onClick={publishNow} disabled={busy}><Send className="h-4 w-4" /> Publish now</Button>}
                {(p.state === 'draft' || p.state === 'scheduled') && <Button size="sm" variant="secondary" onClick={() => setScheduling(true)} disabled={busy}><CalendarClock className="h-4 w-4" /> {p.state === 'scheduled' ? 'Change the time' : 'Schedule'}</Button>}
                {p.state === 'scheduled' && <Button size="sm" variant="secondary" onClick={() => act.mutate({ path: 'unschedule', message: () => 'Taken back to a draft' })} disabled={busy}><Undo2 className="h-4 w-4" /> Back to draft</Button>}
                {(live || p.state === 'draft' || p.state === 'scheduled') && (
                  <Button size="sm" variant="secondary" onClick={() => pin.mutate(!p.pinned)} disabled={busy}>
                    {p.pinned ? <><PinOff className="h-4 w-4" /> Unpin</> : <><Pin className="h-4 w-4" /> Pin to the top</>}
                  </Button>
                )}
                {p.state !== 'archived' && p.state !== 'draft' && <Button size="sm" variant="secondary" onClick={archive} disabled={busy}><Archive className="h-4 w-4" /> Archive</Button>}
                {p.state === 'archived' && <Button size="sm" onClick={() => act.mutate({ path: 'restore', message: (r) => `Restored as ${r.state === 'published' ? 'live' : 'a draft'}` })} disabled={busy}><RotateCcw className="h-4 w-4" /> Restore</Button>}
                {p.state === 'draft' && <Button size="sm" variant="ghost" className="text-bad" onClick={dropDraft} disabled={busy}><Trash2 className="h-4 w-4" /> Delete the draft</Button>}
              </div>
              <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                <Detail label="Who it is for">{audienceText(p.audience)}</Detail>
                {p.state === 'scheduled' && <Detail label="Goes out">{fmtWhen(p.publishAt)}</Detail>}
                {p.publishedAt && <Detail label="Published">{fmtDateTime(p.publishedAt)}</Detail>}
                {p.editedAt && <Detail label="Last edited">{fmtDateTime(p.editedAt)}{p.updatedBy ? ` by ${p.updatedBy.name}` : ''}</Detail>}
                {p.archivedAt && <Detail label="Archived">{fmtDateTime(p.archivedAt)}</Detail>}
                {p.expiresOn && <Detail label="Last day it is shown">{lastDayText(p.expiresOn, today)}</Detail>}
                <Detail label="Comments">{p.commentsEnabled ? 'Employees can comment' : 'Switched off'}</Detail>
              </dl>
              <p className="whitespace-pre-line break-words leading-relaxed">{p.body}</p>
              <Attachments files={p.attachments} />
              {sent && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="The numbers">
                  <Figure label="People it is for" value={reach} />
                  <Figure label="Opened it" value={`${p.stats.viewed}`} tone={reach && p.stats.viewed === reach ? 'ok' : undefined} />
                  {p.ackRequired && <Figure label="Acknowledged" value={`${p.stats.acknowledged}`} tone={reach && p.stats.acknowledged === reach ? 'ok' : 'warn'} />}
                  <Figure label="Comments" value={p.stats.comments} />
                </div>
              )}
            </div>
          )}
          {tab === 'track' && <TrackingTab post={p} />}
          {tab === 'comments' && <Comments base={`/hrms/announcements/${id}`} canPost={false} moderate />}
        </div>
      )}
      {scheduling && p && (
        <ScheduleDialog
          title={`Schedule “${p.title}”`}
          what="It is published and the audience told at this time."
          initial={p.publishAt}
          busy={act.isPending}
          onClose={() => setScheduling(false)}
          onPick={(at) => act.mutate({ path: 'publish', body: { at }, message: () => 'Scheduled' })}
        />
      )}
    </Sheet>
  )
}

/** Choose a time in the future (India time): for scheduling a post or the invitations to an event. */
export function ScheduleDialog({ title, what, initial, busy, onClose, onPick }: { title: string; what: string; initial?: string | null; busy?: boolean; onClose: () => void; onPick: (isoTime: string) => void }) {
  useReturnFocus()
  const [at, setAt] = useState(() => (initial && new Date(initial).getTime() > Date.now() ? toInput(initial) : nowInput()))
  const [error, setError] = useState('')
  const submit = () => {
    const t = fromInput(at)
    if (!t) return setError('Choose the time')
    if (new Date(t).getTime() <= Date.now()) return setError('Choose a time in the future, or publish it now')
    onPick(t)
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={<span className="[overflow-wrap:anywhere]">{title}</span>}
      description={what}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="schedule-form" type="submit" loading={busy}>Schedule</Button>
        </>
      }
    >
      <form id="schedule-form" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Field label="Date and time (India time)" error={error}>
          <Input type="datetime-local" value={at} min={nowInput()} onChange={(e) => { setAt(e.target.value); setError('') }} autoFocus />
        </Field>
      </form>
    </Dialog>
  )
}

type Filter = 'all' | 'viewed' | 'not_viewed' | 'acknowledged' | 'not_acknowledged'

/** Everyone the post is for, with when they opened it and acknowledged it; and the Remind them button. */
function TrackingTab({ post: p }: { post: ManagePost }) {
  const qc = useQueryClient()
  const [state, setState] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([state, q]))
  const gone = p.state === 'draft' || p.state === 'scheduled'
  const list = useQuery({
    queryKey: ['hrms', 'tracking', p.id, { state, q, page }],
    queryFn: () => api<Listed<Tracking>>(`/hrms/announcements/${p.id}/tracking${qs({ state: state === 'all' ? '' : state, q, page })}`),
    placeholderData: keepPreviousData,
    enabled: !gone,
  })
  const remind = useMutation({
    mutationFn: () => post<RemindResult>(`/hrms/announcements/${p.id}/remind`),
    onSuccess: (r) => {
      toast.success(`Reminded ${plural(r.notified, 'person', 'people')} in the app. Nothing is emailed.`, { description: r.note })
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'TOO_SOON') {
        const next = typeof e.details?.nextAt === 'string' ? ` Try again after ${fmtDateTime(e.details.nextAt)}.` : ''
        toast.error(`They were reminded less than an hour ago.${next}`)
      } else errMsg(e)
    },
  })
  if (gone) {
    return <Empty title="It has not gone out yet" icon={<Eye className="h-6 w-6" />}>Once it is published you see here who has opened it{p.ackRequired ? ' and who has acknowledged it' : ''}.</Empty>
  }
  const d = list.data?.data
  const meta = list.data?.meta
  const s = d?.summary
  const pending = s ? s.audience - s.acknowledged : 0
  const options: { value: Filter; label: string }[] = [
    { value: 'all', label: 'Everyone' },
    { value: 'viewed', label: 'Opened' },
    { value: 'not_viewed', label: 'Not opened' },
    ...(p.ackRequired ? [{ value: 'acknowledged' as const, label: 'Acknowledged' }, { value: 'not_acknowledged' as const, label: 'Not acknowledged' }] : []),
  ]
  return (
    <div className="space-y-3">
      {s && (
        <div className={cn('grid gap-2', p.ackRequired ? 'grid-cols-3' : 'grid-cols-2')} aria-label="The numbers">
          <Figure label="People it is for" value={s.audience} />
          <Figure label="Opened it" value={s.viewed} tone={s.audience && s.viewed === s.audience ? 'ok' : undefined} />
          {p.ackRequired && <Figure label="Acknowledged" value={s.acknowledged} tone={s.audience && s.acknowledged === s.audience ? 'ok' : 'warn'} />}
        </div>
      )}
      {p.ackRequired && p.state === 'published' && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-tint p-3">
          <p className="min-w-0 flex-1 text-[13px] text-dim">
            {s ? (pending ? `${plural(pending, 'person', 'people')} ${pending === 1 ? 'has' : 'have'} not acknowledged yet.` : 'Everyone has acknowledged it.') : 'Counting…'}
            {p.remindedAt ? ` Last reminded ${fmtDateTime(p.remindedAt)}.` : ''} A reminder reaches them in the app (and as a push alert where it is on); nothing is emailed.
          </p>
          <Button size="sm" onClick={() => remind.mutate()} loading={remind.isPending} disabled={!!s && pending === 0}><BellRing className="h-4 w-4" /> Remind them</Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Show" value={state} onChange={setState} options={options} />
        <div className="relative w-full sm:ml-auto sm:w-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name" aria-label="Search people" className="pl-9" />
        </div>
      </div>
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
        <Empty title="Nobody here" icon={<Eye className="h-6 w-6" />}>{search || state !== 'all' ? 'No one matches this filter.' : 'Nobody is in this audience yet.'}</Empty>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-2xl border border-line" aria-label="People and what they have done">
            {d.items.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5">
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[13.5px]">{r.name}</b>
                  {r.title && <small className="block truncate text-xs text-faint">{r.title}</small>}
                </span>
                <span className="flex flex-wrap items-center gap-1.5 text-xs">
                  {r.viewedAt ? <Badge tone="info"><Eye className="h-3 w-3" aria-hidden /> Opened {fmtDateTime(r.viewedAt)}</Badge> : <Badge>Not opened</Badge>}
                  {p.ackRequired && (r.acknowledgedAt ? <Badge tone="ok"><CheckCircle2 className="h-3 w-3" aria-hidden /> Acknowledged {fmtDateTime(r.acknowledgedAt)}</Badge> : <Badge tone="warn">Not acknowledged</Badge>)}
                </span>
              </li>
            ))}
          </ul>
          {meta && <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />}
        </>
      )}
    </div>
  )
}
