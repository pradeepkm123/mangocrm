import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckCircle2, Hourglass, MessageCircleReply, RotateCcw, Ticket } from 'lucide-react'
import { ApiError, get, post } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { useServerErrors } from '../../hr/ui'
import { errMsg } from '../../shared'
import { Detail } from '../ui'
import { useReturnFocus } from '../util'
import { useConfirmBack } from './hooks'
import type { MyTicket } from './types'
import { AttachmentList, Counter, Steps, StatusBadge, Thread, type Bubble } from './ui'
import { useOpenFile } from './util'

const MESSAGE_MAX = 3000
const REASON_MAX = 1000

/**
 * One of the person's own tickets: where it is (the steps, from the ticket's own timeline), what they wrote, the replies they
 * may read (an internal note never reaches them), and what they may do now, as the server says: reply, accept the answer, or
 * ask HR to reopen it.
 */
export function MyTicketDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirmBack()
  useReturnFocus()
  const [reply, setReply] = useState('')
  const [reopening, setReopening] = useState(false)
  const q = useQuery({ queryKey: ['hrms', 'feedback', 'one', id], queryFn: () => get<MyTicket>(`/hrms/my/feedback/${id}`), retry: false })
  const t = q.data
  const files = useOpenFile((fileId) => `/hrms/my/feedback/${id}/files/${fileId}`)
  const done = () => qc.invalidateQueries({ queryKey: ['hrms'] })
  // The ticket moved on while the page was open (HR closed or resolved it): say why it was refused, and read it again so the buttons are the ones that work now.
  const refused = (e: unknown) => {
    errMsg(e)
    if (e instanceof ApiError && e.status === 409) void done()
  }

  const send = useMutation({
    mutationFn: () => post<MyTicket>(`/hrms/my/feedback/${id}/reply`, { text: reply.trim() }),
    onSuccess: () => {
      setReply('')
      toast.success('Your reply was sent to HR. Nothing is emailed: HR is told in the app.')
      done()
    },
    onError: refused,
  })
  const accept = useMutation({
    mutationFn: () => post<MyTicket>(`/hrms/my/feedback/${id}/acknowledge`),
    onSuccess: () => {
      toast.success('Thank you. You accepted the answer and the ticket is closed.')
      done()
    },
    onError: refused,
  })
  const acceptIt = async () => {
    if ((await confirm({ title: 'Accept the answer?', body: 'The ticket will be closed. If it is not settled later, you can still ask HR to reopen it.', confirm: 'Accept the answer' })).ok) accept.mutate()
  }

  const gone = q.error && (q.error as { status?: number }).status === 404
  const bubbles: Bubble[] = (t?.thread || []).map((m) => ({
    id: m.id,
    side: m.from === 'you' ? 'employee' : 'officer',
    who: m.from === 'you' ? 'You' : m.authorName || 'HR',
    label: m.label,
    text: m.text,
    at: m.at,
    isResolution: m.isResolution,
  }))
  const pending = t?.reopenRequests.find((r) => r.status === 'pending')

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-2xl"
      title={<span className="[overflow-wrap:anywhere]">{t?.subject || (gone ? 'Ticket' : 'Your ticket')}</span>}
      description={t ? `${t.ticketId} · ${t.kindLabel} · ${t.categoryLabel}` : undefined}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {gone ? (
        <Empty title="This ticket is not available" icon={<Ticket className="h-6 w-6" />}>It may not be yours, or the link may be wrong. Your own tickets are listed on the Feedback & Complaints page.</Empty>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !t ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading the ticket"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-40" /><Skeleton className="h-24" /></div>
      ) : (
        <div className="space-y-5 text-[13.5px]">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={t.status} label={t.statusLabel} />
            {t.officer && <span className="min-w-0 max-w-full text-xs text-dim [overflow-wrap:anywhere]">Looked after by {t.officer.name}</span>}
          </div>

          <div aria-live="polite" className="space-y-2">
            {t.status === 'waiting_employee' && (
              <div className="flex items-start gap-2.5 rounded-2xl border border-warn/30 bg-warn-d px-3.5 py-3 text-warn">
                <Hourglass className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <p><b>HR is waiting for your reply.</b> Answer in the box below so they can carry on.</p>
              </div>
            )}
            {t.status === 'resolved' && (
              <div className="rounded-2xl border border-ok/30 bg-ok-d px-3.5 py-3">
                <p className="flex items-start gap-2.5 text-ok"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> <span><b>HR has answered.</b> Read the answer below. If it settles the matter, accept it; if not, ask HR to reopen the ticket.</span></p>
                {(t.canAcknowledge || t.canRequestReopen) && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {t.canAcknowledge && <Button onClick={acceptIt} loading={accept.isPending}><CheckCircle2 className="h-4 w-4" /> Accept the answer</Button>}
                    {t.canRequestReopen && <Button variant="secondary" onClick={() => setReopening(true)}><RotateCcw className="h-4 w-4" /> Ask HR to reopen</Button>}
                  </div>
                )}
              </div>
            )}
            {t.status === 'reopen_requested' && pending && (
              <div className="rounded-2xl bg-warn-d px-3.5 py-3 text-warn"><b>You asked HR to reopen this ticket</b> on {fmtDateTime(pending.at)}. HR has not decided yet; you are told here in the app.</div>
            )}
            {t.status === 'closed' && (
              <div className="rounded-2xl bg-s2 px-3.5 py-3">
                <p><b>This ticket is closed</b>{t.closedAt ? ` (${fmtDateTime(t.closedAt)})` : ''}.{t.acknowledgedAt ? ` You accepted the answer on ${fmtDateTime(t.acknowledgedAt)}.` : ''}</p>
                {t.closeReason && <p className="mt-1 break-words text-dim">HR closed it. Reason: {t.closeReason}</p>}
                {t.canRequestReopen && (
                  <div className="mt-2.5"><Button size="sm" variant="secondary" className="max-sm:h-9" onClick={() => setReopening(true)}><RotateCcw className="h-4 w-4" /> Ask HR to reopen</Button></div>
                )}
              </div>
            )}
            {t.status === 'reopened' && <div className="rounded-2xl bg-tint px-3.5 py-3"><b>HR reopened this ticket.</b> It is being looked at again.</div>}
          </div>

          <section aria-label="Where it is" className="space-y-2">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-faint">Where it is</h3>
            <Steps steps={t.status === 'reopen_requested' ? [...t.steps, { key: t.status, label: t.statusLabel, at: pending?.at || null, current: true }] : t.steps} />
          </section>

          <section aria-label="What you sent" className="space-y-2">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-faint">What you sent</h3>
            <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
              <Detail label="Sent on">{fmtDateTime(t.createdAt)}</Detail>
              <Detail label="Last activity">{fmtDateTime(t.lastActivityAt)}</Detail>
              {t.concerns !== 'none' && <Detail label="You marked it as">{t.concerns === 'hr' ? 'About HR' : 'About the Super Admin'}</Detail>}
            </dl>
            <p className="whitespace-pre-line break-words leading-relaxed">{t.description}</p>
            <AttachmentList files={t.attachments} onOpen={files.open} busy={files.busy} label="Files you attached" />
          </section>

          <section aria-label="Replies" className="space-y-2">
            <h3 className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-faint"><MessageCircleReply className="h-4 w-4" aria-hidden /> Replies{bubbles.length ? ` (${bubbles.length})` : ''}</h3>
            {bubbles.length ? <Thread items={bubbles} viewer="employee" /> : <p className="rounded-xl bg-s2 px-3 py-4 text-center text-[13px] text-dim">No replies yet. You are told here in the app when HR writes back.</p>}
          </section>

          {t.reopenRequests.length > 0 && (
            <section aria-label="Your requests to reopen" className="space-y-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-faint">Your requests to reopen</h3>
              <ul className="space-y-1.5">
                {t.reopenRequests.map((r) => (
                  <li key={r.id} className="rounded-xl border border-line px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={r.status === 'approved' ? 'ok' : r.status === 'refused' ? 'bad' : 'warn'}>{r.status === 'approved' ? 'Approved' : r.status === 'refused' ? 'Not accepted' : 'Waiting for HR'}</Badge>
                      <span className="text-xs text-faint">{fmtDateTime(r.at)}</span>
                    </div>
                    <p className="mt-1 break-words">{r.reason}</p>
                    {r.decisionReason && <p className="mt-1 break-words text-dim">HR wrote: {r.decisionReason}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {t.canReply ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (reply.trim()) send.mutate()
              }}
            >
              <Field label={t.status === 'waiting_employee' ? 'Your reply to HR' : 'Add to this ticket'} hint="HR reads it. Nothing is emailed: they are told in the app.">
                <Textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} maxLength={MESSAGE_MAX} placeholder="Write your message" />
              </Field>
              <div className="flex items-center justify-between gap-2">
                <Counter n={reply.length} max={MESSAGE_MAX} />
                <Button type="submit" loading={send.isPending} disabled={!reply.trim()}>Send reply</Button>
              </div>
            </form>
          ) : (
            t.status !== 'closed' && t.status !== 'reopen_requested' && t.status !== 'resolved' && <p className="text-xs text-faint">This ticket takes no reply at the moment.</p>
          )}
        </div>
      )}
      {reopening && t && <ReopenDialog id={id} ticketId={t.ticketId} onClose={() => setReopening(false)} onSent={() => { setReopening(false); void done() }} onRefused={() => { setReopening(false); void done() }} />}
    </Dialog>
  )
}

/** The reason for asking HR to reopen a resolved or closed ticket. */
function ReopenDialog({ id, ticketId, onClose, onSent, onRefused }: { id: string; ticketId: string; onClose: () => void; onSent: () => void; /** The ticket is no longer one that can be reopened (409): close this and read it again. */ onRefused: () => void }) {
  useReturnFocus()
  const { errors, onError, clear } = useServerErrors()
  const [reason, setReason] = useState('')
  const [short, setShort] = useState('')
  const ask = useMutation({
    mutationFn: () => post<MyTicket>(`/hrms/my/feedback/${id}/reopen-request`, { reason: reason.trim() }),
    onSuccess: () => {
      toast.success('HR has been asked to reopen the ticket. You will be told here in the app when they decide. Nothing is emailed.')
      onSent()
    },
    onError: (e) => {
      onError(e)
      if (e instanceof ApiError && e.status === 409) onRefused()
    },
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Ask HR to reopen the ticket"
      description={`${ticketId}. Say what is still not settled. HR decides, and you read their answer here.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="reopen-form" type="submit" loading={ask.isPending}>Ask HR to reopen</Button>
        </>
      }
    >
      <form
        id="reopen-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          clear()
          if (reason.trim().length < 5) return setShort('Say why it should be reopened')
          setShort('')
          ask.mutate()
        }}
      >
        <Field label="Why should it be reopened?" error={short || errors.reason} hint={`${reason.length}/${REASON_MAX}`}>
          <Textarea rows={4} value={reason} onChange={(e) => { setReason(e.target.value); setShort('') }} maxLength={REASON_MAX} autoFocus />
        </Field>
      </form>
    </Dialog>
  )
}
