import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarDays, Check, MapPin, Users, X } from 'lucide-react'
import { api, get, put, qs } from '@/lib/api'
import { cn, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Skeleton, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import type { Listed, MyEvent, Response } from './types'
import { Attachments, DateTile } from './ui'
import { RESPONSE, eventTimes, plural, safeUrl, usePage, useReturnFocus } from './util'

type When = 'upcoming' | 'past' | 'all'

/** Answer an invitation: Attending or Not attending (pressing the chosen one again takes the answer back to "not answered"). */
function Rsvp({ ev, note, size = 'sm' }: { ev: MyEvent; note?: string; size?: 'sm' | 'md' }) {
  const qc = useQueryClient()
  const answer = useMutation({
    mutationFn: (response: Response) => put<MyEvent>(`/hrms/my/events/${ev.id}/rsvp`, { response, ...(note?.trim() ? { note: note.trim() } : {}) }),
    onSuccess: (r) => {
      toast.success(r.myResponse === 'pending' ? 'Your answer is taken back' : r.myResponse === 'attending' ? 'Marked as attending: HR can see it' : 'Marked as not attending: HR can see it')
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: errMsg,
  })
  const choose = (r: 'attending' | 'not_attending') => answer.mutate(ev.myResponse === r ? 'pending' : r)
  const why = !ev.canRespond ? (ev.status === 'cancelled' ? 'This event was cancelled.' : 'This event is over.') : ''
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`Your answer to ${ev.name}`}>
      <Button size={size} variant={ev.myResponse === 'attending' ? 'primary' : 'secondary'} aria-pressed={ev.myResponse === 'attending'} disabled={!ev.canRespond || answer.isPending} onClick={() => choose('attending')}>
        <Check className="h-4 w-4" /> Attending
      </Button>
      <Button size={size} variant={ev.myResponse === 'not_attending' ? 'danger' : 'secondary'} aria-pressed={ev.myResponse === 'not_attending'} disabled={!ev.canRespond || answer.isPending} onClick={() => choose('not_attending')}>
        <X className="h-4 w-4" /> Not attending
      </Button>
      {why && <span className="text-xs text-faint">{why}</span>}
    </div>
  )
}

/** The state of an invitation in words, for the name a screen reader gives the card (the badge says the same on screen). */
const stateWords = (ev: MyEvent) =>
  ev.status === 'cancelled' ? 'cancelled' : ev.state === 'past' ? (ev.attended === true ? 'you attended' : ev.attended === false ? 'marked absent' : 'over') : ev.myResponse === 'pending' ? 'you have not answered' : `you: ${RESPONSE[ev.myResponse].label.toLowerCase()}`

function ResponseBadge({ ev }: { ev: MyEvent }) {
  if (ev.status === 'cancelled') return <Badge tone="bad">Cancelled</Badge>
  if (ev.state === 'past') {
    return ev.attended === true ? <Badge tone="ok">You attended</Badge> : ev.attended === false ? <Badge>Marked absent</Badge> : <Badge>Over · {RESPONSE[ev.myResponse].label.toLowerCase()}</Badge>
  }
  return <Badge tone={RESPONSE[ev.myResponse].tone}>{ev.myResponse === 'pending' ? 'You have not answered' : `You: ${RESPONSE[ev.myResponse].label.toLowerCase()}`}</Badge>
}

/** Company Events as an invitee sees them: the invitations, newest first for the coming ones, with the person's answer. */
export function EventsFeed({ openId, onOpen, onClose }: { openId: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const [when, setWhen] = useState<When>('upcoming')
  const [answer, setAnswer] = useState('')
  const [page, setPage] = usePage(JSON.stringify([when, answer]))
  const list = useQuery({
    queryKey: ['hrms', 'events', 'mine', { when, answer, page }],
    queryFn: () => api<Listed<{ items: MyEvent[] }>>(`/hrms/my/events${qs({ state: when, response: answer, page })}`),
    placeholderData: keepPreviousData,
  })
  const items = list.data?.data.items
  const meta = list.data?.meta
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="When" value={when} onChange={setWhen} options={[{ value: 'upcoming', label: 'Coming up' }, { value: 'past', label: 'Past events' }, { value: 'all', label: 'All' }]} />
        <Select className="w-auto max-w-full" value={answer} onChange={(e) => setAnswer(e.target.value)} aria-label="Your answer">
          <option value="">Any answer</option>
          <option value="attending">I am attending</option>
          <option value="not_attending">I am not attending</option>
          <option value="pending">I have not answered</option>
        </Select>
      </div>
      {list.error && !items ? <ErrorState error={list.error} onRetry={list.refetch} /> : !items ? <SkeletonRows rows={3} /> : !items.length ? (
        <Empty title={answer || when !== 'upcoming' ? 'No events match' : 'No events coming up'} icon={<CalendarDays className="h-6 w-6" />}>
          {answer || when !== 'upcoming' ? 'Try another group or answer, or clear the filters.' : 'When HR invites you to an event, it shows up here and you get a notification.'}
        </Empty>
      ) : (
        <>
          <ul className="space-y-3" aria-label="Company events">
            {items.map((ev) => (
              <li key={ev.id}>
                <article className={cn('overflow-hidden rounded-panel border border-card-line bg-surface shadow-panel', ev.status === 'cancelled' && 'opacity-80')}>
                  <button type="button" onClick={() => onOpen(ev.id)} className="block w-full text-left hover:bg-hover" aria-label={`${ev.name}: see the details, ${stateWords(ev)}`}>
                    {ev.image && <img src={safeUrl(ev.image.url)} alt="" loading="lazy" className="h-36 w-full object-cover sm:h-44" />}
                    <span className="flex gap-3.5 p-4 md:p-5">
                      <DateTile at={ev.startsAt} />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5"><ResponseBadge ev={ev} /></span>
                        <b className={cn('mt-1.5 block break-words text-[16px] leading-snug', ev.status === 'cancelled' && 'line-through')}>{ev.name}</b>
                        <span className="mt-0.5 block text-[13px] text-dim">{eventTimes(ev.startsAt, ev.endsAt)}</span>
                        {ev.place && <span className="mt-0.5 flex items-center gap-1 text-[13px] text-dim"><MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden /> <span className="min-w-0 break-words">{ev.place}</span></span>}
                        {ev.attendingCount > 0 && <span className="mt-1 flex items-center gap-1 text-xs text-faint"><Users className="h-3.5 w-3.5" aria-hidden /> {plural(ev.attendingCount, 'person is', 'people are')} attending</span>}
                      </span>
                    </span>
                  </button>
                  {ev.canRespond && <div className="border-t border-line px-4 py-3 md:px-5"><Rsvp ev={ev} note={ev.myNote || undefined} /></div>}
                </article>
              </li>
            ))}
          </ul>
          {meta && <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />}
        </>
      )}
      {openId && <EventReader id={openId} onClose={onClose} />}
    </div>
  )
}

/** One invitation in full: when, where, what, the pictures afterwards, and the answer with an optional note for HR. */
function EventReader({ id, onClose }: { id: string; onClose: () => void }) {
  useReturnFocus()
  const detail = useQuery({ queryKey: ['hrms', 'event', 'read', id], queryFn: () => get<MyEvent>(`/hrms/my/events/${id}`), retry: false })
  const ev = detail.data
  const [note, setNote] = useState<string | null>(null)
  const text = note ?? ev?.myNote ?? ''
  const qc = useQueryClient()
  // The same answer again, with the note as it stands now.
  const saveNote = useMutation({
    mutationFn: () => put<MyEvent>(`/hrms/my/events/${id}/rsvp`, { response: ev?.myResponse, ...(text.trim() ? { note: text.trim() } : {}) }),
    onSuccess: () => {
      toast.success('Note saved')
      setNote(null)
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: errMsg,
  })
  const gone = detail.error && (detail.error as { status?: number }).status === 404
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-2xl"
      title={<span className="[overflow-wrap:anywhere]">{ev?.name || 'Company event'}</span>}
      description={ev ? eventTimes(ev.startsAt, ev.endsAt) : undefined}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {gone ? (
        <Empty title="This event is no longer available" icon={<CalendarDays className="h-6 w-6" />}>HR may have taken it down, or it is not meant for you.</Empty>
      ) : detail.error ? (
        <ErrorState error={detail.error} onRetry={detail.refetch} />
      ) : !ev ? (
        <div className="space-y-2"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-24" /></div>
      ) : (
        <div className="space-y-4 text-[13.5px]">
          {ev.image && <img src={safeUrl(ev.image.url)} alt={`Invitation to ${ev.name}`} className="max-h-80 w-full rounded-xl border border-line object-cover" />}
          <div className="flex flex-wrap items-center gap-1.5">
            <ResponseBadge ev={ev} />
            {ev.attendingCount > 0 && <Badge>{plural(ev.attendingCount, 'person is', 'people are')} attending</Badge>}
          </div>
          {ev.status === 'cancelled' && (
            <p className="rounded-xl bg-bad-d px-3 py-2 font-semibold text-bad">This event was cancelled{ev.cancelReason ? `: ${ev.cancelReason}` : '.'}</p>
          )}
          <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
            <div><dt className="text-xs text-faint">When</dt><dd className="font-semibold">{eventTimes(ev.startsAt, ev.endsAt)}</dd></div>
            {ev.place && <div><dt className="text-xs text-faint">Where</dt><dd className="break-words font-semibold">{ev.place}</dd></div>}
          </dl>
          {ev.description && <p className="whitespace-pre-line break-words leading-relaxed">{ev.description}</p>}
          {ev.canRespond && (
            <div className="space-y-2 rounded-2xl bg-tint p-3.5">
              <b className="block text-sm">Will you come?</b>
              <Rsvp ev={ev} note={text} size="md" />
              <Field label="A note for HR (optional)" hint="Kept with your answer, for example “I can come only after lunch”.">
                <Textarea rows={2} maxLength={300} value={text} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <div className="flex flex-wrap items-center gap-3">
                <Button size="sm" variant="secondary" onClick={() => saveNote.mutate()} loading={saveNote.isPending} disabled={ev.myResponse === 'pending' || text.trim() === (ev.myNote || '')}>Save note</Button>
                <span className="text-xs text-faint">
                  {ev.myResponse === 'pending' ? 'Answer first, then the note is saved with your answer.' : ev.respondedAt ? `You answered on ${fmtDateTime(ev.respondedAt)}.` : ''}
                </span>
              </div>
            </div>
          )}
          {ev.photos.length > 0 && (
            <div>
              <b className="mb-2 block text-sm">Photographs</b>
              <Attachments files={ev.photos} />
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}
