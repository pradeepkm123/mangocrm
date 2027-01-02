import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Archive, Ban, CalendarClock, Camera, Check, Clock3, Pencil, RotateCcw, Search, Send, Trash2, Undo2, UserCheck, X } from 'lucide-react'
import { api, del, get, post, put, qs } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { cn, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Skeleton, SkeletonRows } from '@/components/ui/misc'
import { Sheet, SheetCloseButton, useConfirm } from '@/components/ui/dialog'
import { useSheetDirty } from '@/components/ui/sheet-state'
import { errMsg } from '../shared'
import { useClock } from '../hr/ui'
import { FilePicker } from './FilePicker'
import { ScheduleDialog } from './PostSheet'
import type { Invitee, InviteeList, Listed, ManageEvent, Response } from './types'
import { Detail, Figure } from './ui'
import { EVENT_STATE, PICTURE_FILES, RESPONSE, audienceText, eventTimes, eventToldText, fmtWhen, plural, reminderLabel, safeUrl, useDebounced, usePage, useReturnFocus } from './util'

type Tab = 'details' | 'invitees' | 'photos'

/** One event, for HR: its details and what can be done to it, the invitees with their answers and attendance, and the photographs. */
export function EventSheet({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (e: ManageEvent) => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  useReturnFocus()
  const [tab, setTab] = useState<Tab>('details')
  const [scheduling, setScheduling] = useState(false)
  const q = useQuery({ queryKey: ['hrms', 'event', 'manage', id], queryFn: () => get<ManageEvent>(`/hrms/events/${id}`), retry: false })
  const ev = q.data
  const done = () => qc.invalidateQueries({ queryKey: ['hrms'] })
  const act = useMutation({
    mutationFn: (a: { path: string; body?: unknown; message: (r: ManageEvent) => string }) => post<ManageEvent>(`/hrms/events/${id}/${a.path}`, a.body).then((r) => ({ r, a })),
    onSuccess: ({ r, a }) => {
      toast.success(a.message(r))
      done()
      setScheduling(false)
    },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: () => del(`/hrms/events/${id}`),
    onSuccess: () => {
      toast.success('Draft deleted')
      done()
      onClose()
    },
    onError: errMsg,
  })
  const busy = act.isPending || remove.isPending
  const now = useClock(30_000)
  const started = !!ev && new Date(ev.startsAt).getTime() <= now.getTime()
  const out = !!ev && (ev.status === 'published' || ev.status === 'cancelled')

  const publishNow = async () => {
    if (!ev) return
    if ((await confirm({ title: `Send the invitations to “${ev.name}” now?`, body: `${audienceText(ev.audience)} will be invited and told in the app straight away.`, confirm: 'Invite now' })).ok) {
      act.mutate({ path: 'publish', body: {}, message: (r) => eventToldText('Invitations sent', r.told) })
    }
  }
  const cancel = async () => {
    if (!ev) return
    const r = await confirm({ title: `Cancel “${ev.name}”?`, body: 'The people invited are told it is cancelled. You cannot undo this; create a new event if it is back on.', confirm: 'Cancel the event', danger: true, reason: { label: 'Reason (shown to the people invited)' } })
    if (r.ok) act.mutate({ path: 'cancel', body: r.reason ? { reason: r.reason } : {}, message: (x) => eventToldText('Event cancelled', x.told) })
  }
  const archive = async () => {
    if (!ev) return
    if ((await confirm({ title: `Archive “${ev.name}”?`, body: 'It leaves the lists for everyone. Answers and attendance are kept, and you can restore it.', confirm: 'Archive' })).ok) act.mutate({ path: 'archive', message: () => 'Archived' })
  }
  const dropDraft = async () => {
    if (!ev) return
    if ((await confirm({ title: `Delete the draft “${ev.name}”?`, body: 'Nobody has been invited. This cannot be undone.', confirm: 'Delete', danger: true })).ok) remove.mutate()
  }

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={ev?.name || 'Event'}
      description={ev ? eventTimes(ev.startsAt, ev.endsAt) : undefined}
      footer={<SheetCloseButton />}
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !ev ? (
        <div className="space-y-2"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-32" /></div>
      ) : (
        <div className="space-y-4">
          <Segmented
            tabs
            label="Event"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'details', label: 'Event' },
              { value: 'invitees', label: `Invitees${out ? ` (${ev.stats.invited})` : ''}` },
              { value: 'photos', label: `Photographs (${ev.photos.length})` },
            ]}
          />
          {tab === 'details' && (
            <div className="space-y-4 text-[13.5px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={EVENT_STATE[ev.state].tone}>{EVENT_STATE[ev.state].label}</Badge>
                {ev.editedAt && <Badge>Edited</Badge>}
              </div>
              <div className="flex flex-wrap gap-2" role="group" aria-label="What you can do">
                {(ev.status === 'draft' || ev.status === 'scheduled' || (ev.status === 'published' && ev.state === 'upcoming')) && <Button size="sm" variant="secondary" onClick={() => onEdit(ev)} disabled={busy}><Pencil className="h-4 w-4" /> Edit</Button>}
                {(ev.status === 'draft' || ev.status === 'scheduled') && <Button size="sm" onClick={publishNow} disabled={busy}><Send className="h-4 w-4" /> Send the invitations now</Button>}
                {(ev.status === 'draft' || ev.status === 'scheduled') && <Button size="sm" variant="secondary" onClick={() => setScheduling(true)} disabled={busy}><CalendarClock className="h-4 w-4" /> {ev.status === 'scheduled' ? 'Change the time' : 'Schedule the invitations'}</Button>}
                {ev.status === 'scheduled' && <Button size="sm" variant="secondary" onClick={() => act.mutate({ path: 'unschedule', message: () => 'Taken back to a draft' })} disabled={busy}><Undo2 className="h-4 w-4" /> Back to draft</Button>}
                {ev.status === 'published' && ev.state === 'upcoming' && <Button size="sm" variant="secondary" onClick={cancel} disabled={busy}><Ban className="h-4 w-4" /> Cancel the event</Button>}
                {ev.status !== 'archived' && ev.status !== 'draft' && <Button size="sm" variant="secondary" onClick={archive} disabled={busy}><Archive className="h-4 w-4" /> Archive</Button>}
                {ev.status === 'archived' && <Button size="sm" onClick={() => act.mutate({ path: 'restore', message: (r) => `Restored as ${r.state === 'draft' ? 'a draft' : r.state === 'cancelled' ? 'cancelled' : 'published'}` })} disabled={busy}><RotateCcw className="h-4 w-4" /> Restore</Button>}
                {ev.status === 'draft' && <Button size="sm" variant="ghost" className="text-bad" onClick={dropDraft} disabled={busy}><Trash2 className="h-4 w-4" /> Delete the draft</Button>}
              </div>
              {ev.status === 'cancelled' && <p className="rounded-xl bg-bad-d px-3 py-2 font-semibold text-bad">Cancelled{ev.cancelledAt ? ` on ${fmtDateTime(ev.cancelledAt)}` : ''}{ev.cancelReason ? `: ${ev.cancelReason}` : '.'}</p>}
              {ev.image && <img src={safeUrl(ev.image.url)} alt={`Invitation to ${ev.name}`} className="max-h-72 w-full rounded-xl border border-line object-cover" />}
              <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                <Detail label="When">{eventTimes(ev.startsAt, ev.endsAt)}</Detail>
                {ev.place && <Detail label="Where">{ev.place}</Detail>}
                <Detail label="Who is invited">{audienceText(ev.audience)}</Detail>
                {ev.status === 'scheduled' && <Detail label="Invitations go out">{fmtWhen(ev.publishAt)}</Detail>}
                {ev.publishedAt && <Detail label="Invitations sent">{fmtDateTime(ev.publishedAt)}</Detail>}
                <Detail label="Set up by">{ev.author?.name || 'A former employee'}</Detail>
              </dl>
              {ev.description && <p className="whitespace-pre-line break-words leading-relaxed">{ev.description}</p>}
              {ev.reminders.length > 0 && (
                <div>
                  <b className="mb-1 block text-xs font-bold uppercase tracking-wider text-faint">Reminders</b>
                  <ul className="space-y-1" aria-label="Reminders">
                    {ev.reminders.map((r) => (
                      <li key={r.minutes} className="flex flex-wrap items-center gap-2 text-[13px]">
                        <Clock3 className="h-3.5 w-3.5 text-faint" aria-hidden /> {reminderLabel(r.minutes)}
                        <span className="text-xs text-faint">
                          {r.sentAt ? `sent ${fmtDateTime(r.sentAt)}` : r.skipped ? 'skipped: its time had passed' : out && ev.status === 'published' ? `goes out ${fmtDateTime(r.at)}` : 'goes out once the invitations are sent'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {out && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="The numbers">
                  <Figure label="Invited" value={ev.stats.invited} />
                  <Figure label="Attending" value={ev.stats.attending} tone="ok" />
                  <Figure label="Not attending" value={ev.stats.notAttending} />
                  <Figure label="Not answered" value={ev.stats.pending} tone={ev.stats.pending ? 'warn' : undefined} />
                </div>
              )}
            </div>
          )}
          {tab === 'invitees' && <InviteesTab event={ev} started={started} />}
          {tab === 'photos' && <PhotosTab event={ev} started={started} />}
        </div>
      )}
      {scheduling && ev && (
        <ScheduleDialog
          title={`Schedule the invitations to “${ev.name}”`}
          what="The people invited are told at this time. It must be before the event starts."
          initial={ev.publishAt}
          busy={act.isPending}
          onClose={() => setScheduling(false)}
          onPick={(at) => act.mutate({ path: 'publish', body: { at }, message: () => 'Invitations scheduled' })}
        />
      )}
    </Sheet>
  )
}

type Answer = 'all' | Response
type Came = 'all' | 'yes' | 'no' | 'unmarked'

/** Everyone invited with their answer, and (once the event has started) who came. */
function InviteesTab({ event: ev, started }: { event: ManageEvent; started: boolean }) {
  const qc = useQueryClient()
  const [answer, setAnswer] = useState<Answer>('all')
  const [came, setCame] = useState<Came>('all')
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([answer, came, q]))
  const shown = ev.status === 'published' || ev.status === 'cancelled'
  const list = useQuery({
    queryKey: ['hrms', 'invitees', ev.id, { answer, came, q, page }],
    queryFn: () => api<Listed<InviteeList>>(`/hrms/events/${ev.id}/invitees${qs({ response: answer === 'all' ? '' : answer, attended: came === 'all' ? '' : came, q, page })}`),
    placeholderData: keepPreviousData,
    enabled: shown,
  })
  const mark = useMutation({
    mutationFn: (marks: { userId: string; attended: boolean | null }[]) => put(`/hrms/events/${ev.id}/attendance`, { marks }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['hrms'] }),
    onError: errMsg,
  })
  const canMark = ev.status === 'published' && started
  if (!shown) return <Empty title="Nobody has been invited yet" icon={<UserCheck className="h-6 w-6" />}>Once the invitations are sent you see here who is coming{ev.status === 'archived' ? '' : ', and mark who came afterwards'}.</Empty>
  const d = list.data?.data
  const meta = list.data?.meta
  const s = d?.summary ?? ev.stats
  // Only people not marked yet: someone HR has already put down as "Did not come" is not turned round by a bulk button.
  const toMark = (d?.items || []).filter((i) => i.attended === null)
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" aria-label="The numbers">
        <Figure label="Invited" value={s.invited} />
        <Figure label="Attending" value={s.attending} tone="ok" />
        <Figure label="Not attending" value={s.notAttending} />
        <Figure label="Not answered" value={s.pending} tone={s.pending ? 'warn' : undefined} />
        {started && <Figure label="Came" value={s.attended} tone={s.attended ? 'ok' : undefined} />}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Answer"
          value={answer}
          onChange={setAnswer}
          options={[{ value: 'all', label: 'Everyone' }, { value: 'attending', label: 'Attending' }, { value: 'not_attending', label: 'Not attending' }, { value: 'pending', label: 'Not answered' }]}
        />
        {started && (
          <Segmented
            label="Attendance"
            value={came}
            onChange={setCame}
            options={[{ value: 'all', label: 'Any attendance' }, { value: 'yes', label: 'Came' }, { value: 'no', label: 'Did not come' }, { value: 'unmarked', label: 'Not marked' }]}
          />
        )}
        <div className="relative w-full sm:ml-auto sm:w-52">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name" aria-label="Search invitees" className="pl-9" />
        </div>
      </div>
      {canMark && !!toMark.length && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-tint p-3">
          <p className="min-w-0 flex-1 text-[13px] text-dim">The event has started. Mark who came: each person below, or everyone shown who is not marked yet.</p>
          <Button size="sm" variant="secondary" loading={mark.isPending} onClick={() => mark.mutate(toMark.map((i) => ({ userId: i.id, attended: true })), { onSuccess: () => toast.success(`Marked ${plural(toMark.length, 'person', 'people')} as having come`) })}>
            <UserCheck className="h-4 w-4" /> Mark {toMark.length} unmarked as came
          </Button>
        </div>
      )}
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
        <Empty title="Nobody here" icon={<UserCheck className="h-6 w-6" />}>{search || answer !== 'all' || came !== 'all' ? 'No one matches this filter.' : 'Nobody is in this audience yet.'}</Empty>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-2xl border border-line" aria-label="Invitees">
            {d.items.map((i) => <InviteeRow key={i.id} invitee={i} canMark={canMark} busy={mark.isPending} onMark={(attended) => mark.mutate([{ userId: i.id, attended }])} />)}
          </ul>
          {meta && <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />}
        </>
      )}
      {!started && <p className="text-xs text-faint">Attendance can be marked once the event has started.</p>}
    </div>
  )
}

function InviteeRow({ invitee: i, canMark, busy, onMark }: { invitee: Invitee; canMark: boolean; busy: boolean; onMark: (attended: boolean | null) => void }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3.5 py-2.5">
      <span className="min-w-0 flex-1">
        <b className="block truncate text-[13.5px]">{i.name}</b>
        {i.title && <small className="block truncate text-xs text-faint">{i.title}</small>}
        {i.note && <small className="block break-words text-xs italic text-dim">“{i.note}”</small>}
      </span>
      <Badge tone={RESPONSE[i.response].tone}>{RESPONSE[i.response].label}</Badge>
      {(canMark || i.attended !== null) && (
        <span className="flex items-center gap-1" role="group" aria-label={`Attendance of ${i.name}`}>
          <button
            type="button"
            aria-pressed={i.attended === true}
            disabled={!canMark || busy}
            onClick={() => onMark(i.attended === true ? null : true)}
            className={cn('inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-bold transition disabled:cursor-default', i.attended === true ? 'bg-ok-d text-ok' : 'bg-s2 text-dim hover:bg-hover disabled:hover:bg-s2')}
          >
            <Check className="h-3.5 w-3.5" /> Came
          </button>
          <button
            type="button"
            aria-pressed={i.attended === false}
            disabled={!canMark || busy}
            onClick={() => onMark(i.attended === false ? null : false)}
            className={cn('inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-bold transition disabled:cursor-default', i.attended === false ? 'bg-bad-d text-bad' : 'bg-s2 text-dim hover:bg-hover disabled:hover:bg-s2')}
          >
            <X className="h-3.5 w-3.5" /> Did not come
          </button>
        </span>
      )}
    </li>
  )
}

/** The photographs of the event: seen by everyone invited; HR adds them once it has started and removes any. */
function PhotosTab({ event: ev, started }: { event: ManageEvent; started: boolean }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [fresh, setFresh] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  // Photographs put up and not yet added to the event: closing the sheet asks first.
  useSheetDirty(fresh.length > 0)
  const room = Math.max(0, 60 - ev.photos.length)
  const canAdd = (ev.status === 'published' || ev.status === 'cancelled') && started
  const add = useMutation({
    mutationFn: () => post<ManageEvent>(`/hrms/events/${ev.id}/photos`, { fileIds: fresh.map((f) => f.id) }),
    onSuccess: () => {
      toast.success(`Added ${plural(fresh.length, 'photograph')}: everyone invited can see ${fresh.length === 1 ? 'it' : 'them'}`)
      setFresh([])
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: errMsg,
  })
  const drop = useMutation({
    mutationFn: (fileId: string) => del(`/hrms/events/${ev.id}/photos/${fileId}`),
    onSuccess: () => {
      toast.success('Photograph removed')
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: errMsg,
  })
  return (
    <div className="space-y-4">
      {ev.photos.length === 0 ? (
        <Empty title="No photographs yet" icon={<Camera className="h-6 w-6" />}>{canAdd ? 'Add the pictures from the event. Everyone invited can see them.' : 'Photographs can be added once the event has started.'}</Empty>
      ) : (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Photographs">
          {ev.photos.map((p) => (
            <li key={p.id} className="group relative">
              <a href={safeUrl(p.url)} target="_blank" rel="noreferrer" aria-label={`Open the photograph ${p.name}`}>
                <img src={safeUrl(p.url)} alt={p.name} loading="lazy" className="aspect-square w-full rounded-xl border border-line object-cover" />
              </a>
              <button
                type="button"
                aria-label={`Remove the photograph ${p.name}`}
                disabled={drop.isPending}
                onClick={async () => (await confirm({ title: 'Remove this photograph?', body: 'The people invited no longer see it.', confirm: 'Remove', danger: true })).ok && drop.mutate(p.id)}
                className="absolute right-1.5 top-1.5 grid h-9 w-9 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80 sm:h-8 sm:w-8"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {canAdd && room > 0 && (
        <div className="space-y-2 rounded-2xl border border-line p-3.5">
          <b className="block text-sm">Add photographs</b>
          <FilePicker label="Choose photographs" purpose="news.event" value={fresh} onChange={setFresh} kinds={PICTURE_FILES} max={Math.min(20, room)} onBusy={setUploading} hint={`Pictures, up to 10 MB each, ${Math.min(20, room)} at a time.`} />
          {fresh.length > 0 && (
            <Button size="sm" onClick={() => add.mutate()} loading={add.isPending} disabled={uploading}>
              <Camera className="h-4 w-4" /> {uploading ? 'Uploading…' : `Add ${plural(fresh.length, 'photograph')} to the event`}
            </Button>
          )}
        </div>
      )}
      {canAdd && room === 0 && <p className="text-xs text-faint">An event has up to 60 photographs: remove one to add another.</p>}
    </div>
  )
}
