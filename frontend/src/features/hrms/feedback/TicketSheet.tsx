import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, ClipboardCheck, History, Lock, RefreshCw, ShieldCheck, UserRound, X } from 'lucide-react'
import { ApiError, get, patch, post } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Sheet, SheetCloseButton } from '@/components/ui/dialog'
import { Field, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { Detail } from '../ui'
import { useReturnFocus } from '../util'
import { Composer } from './Composer'
import { useConfirmBack } from './hooks'
import { TextDialog } from './TextDialog'
import type { OfficerTicket, Status, Step, TicketPriority } from './types'
import { AttachmentList, ConfidentialBadge, StatusBadge, Steps, Thread, TicketPriorityBadge, type Bubble } from './ui'
import { HR_STATUS, MAY_WAIT, OFFICER_STEPS, TICKET_PRIORITY, useOpenFile } from './util'

const SIGNED: Record<OfficerTicket['viewerRole'], string> = { super_admin: 'Super Admin', hr: 'HR', escalation_contact: 'Escalation contact' }
const MOVE_LABEL: Record<string, string> = { in_review: 'Move to in review', waiting_employee: 'Wait for the employee’s reply' }
const MESSAGE_MAX = 3000
type Ask = 'resolve' | 'close' | 'refuse' | null

/** The server's note about who was told, after what an officer did that the employee must hear of. */
const withTold = (said: string, told?: OfficerTicket['told']) => (told?.note ? `${said}. ${told.note}` : said)

/** The server names statuses by their codes when it refuses a move ("cannot go to “in_review”"): the words HR reads instead. */
const plainStatuses = (m: string) => m.replace(/\b(submitted|in_review|waiting_employee|resolved|acknowledged|closed|reopened|reopen_requested)\b/g, (k) => HR_STATUS[k as Status].toLowerCase())

/**
 * One ticket, for an officer who may read it (HR, the Super Admin, or the escalation contact). Opening it is recorded in the
 * audit history, which is why it is read once on opening and again only when the officer asks (Load it again): a page that
 * refreshed itself in the background would write a look every time. What can be done next is what the server says it allows
 * (`can`): the buttons that are shown are the moves the ticket may make now.
 */
export function TicketSheet({ id, latest, onClose }: { id: string; /** The last activity the inbox knows of, to say when this copy is behind. */ latest?: string; onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirmBack()
  useReturnFocus()
  const key = ['grievance-ticket', id]
  const q = useQuery({
    queryKey: key,
    queryFn: () => get<OfficerTicket>(`/hrms/grievances/${id}`),
    retry: false,
    // A read is audited: no background reads, and none from a copy kept after the panel closed.
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: 'always',
  })
  const t = q.data
  const files = useOpenFile((fileId) => `/hrms/grievances/${id}/files/${fileId}`)
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState<Ask>(null)
  // One action at a time (a second click or key press while one runs does nothing), and focus is given back afterwards: the control
  // that started an action is disabled while it runs, which would otherwise drop a keyboard user to the top of the page.
  const running = useRef(false)
  const returnTo = useRef<HTMLElement | null>(null)
  const handlePanel = useRef<HTMLElement>(null)
  useEffect(() => {
    if (busy) return
    const was = returnTo.current
    returnTo.current = null
    if (!was || (document.activeElement && document.activeElement !== document.body)) return
    const back = was.isConnected && !(was as HTMLButtonElement).disabled ? was : handlePanel.current
    back?.focus()
  }, [busy])

  /** Runs an action; its answer is the ticket as it is now, which replaces what is on screen. */
  const run = async (fn: () => Promise<OfficerTicket>, said: string | ((r: OfficerTicket) => string)) => {
    if (running.current) return false
    running.current = true
    const on = document.activeElement
    returnTo.current = on instanceof HTMLElement && on !== document.body ? on : handlePanel.current
    setBusy(true)
    try {
      const { told, ...r } = await fn()
      qc.setQueryData(key, r)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      toast.success(withTold(typeof said === 'function' ? said({ ...r, told } as OfficerTicket) : said, told))
      setAsk(null)
      return true
    } catch (e) {
      const changed = e instanceof ApiError && e.status === 409
      errMsg(changed ? new ApiError(e.status, e.code, plainStatuses(e.message), e.details) : e)
      // Someone else changed the ticket first: read it again so the buttons match what it is now.
      if (changed) void q.refetch()
      return false
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  const base = `/hrms/grievances/${id}`

  const behind = Boolean(t && latest && new Date(latest).getTime() > new Date(t.lastActivityAt).getTime())
  const pending = t?.reopenRequests.find((r) => r.status === 'pending')
  // The seven steps have none for a reopening that waits for a decision: it is shown as a last step, so that one step is always the current one.
  const steps: Step[] = t
    ? [
        ...OFFICER_STEPS.map((s) => ({ key: s.key, label: s.label, at: [...t.timeline].reverse().find((x) => x.to === s.key)?.at || null, current: t.status === s.key })),
        ...(t.status === 'reopen_requested' ? [{ key: t.status, label: HR_STATUS[t.status], at: pending?.at || null, current: true }] : []),
      ]
    : []
  const bubbles: Bubble[] = (t?.thread || []).map((m) =>
    m.kind === 'note'
      ? { id: m.id, side: 'note', who: m.author?.name || 'An officer', text: m.text, at: m.at }
      : m.by === 'employee'
        ? { id: m.id, side: 'employee', who: t?.submittedBy?.name || 'The employee', text: m.text, at: m.at }
        : { id: m.id, side: 'officer', who: m.author?.name || 'An officer', label: m.label, text: m.text, at: m.at, isResolution: m.isResolution },
  )
  const hiddenAssign = t && !t.can.assign && t.sensitive && t.concerns === 'none' && t.viewerRole !== 'super_admin' && t.status !== 'closed'

  const approve = async () => {
    if (!t) return
    const ok = await confirm({ title: 'Reopen this ticket?', body: 'The employee is told in the app that it is open again. Nothing is emailed. It goes back to review.', confirm: 'Reopen it' })
    if (ok.ok) await run(() => post<OfficerTicket>(`${base}/reopen/decide`, { decision: 'approve' }), 'The ticket was reopened')
  }

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-3xl"
      title={<span className="font-mono">{t?.ticketId || 'Ticket'}</span>}
      description={t ? `${t.kindLabel} · ${t.categoryLabel}` : undefined}
      footer={<SheetCloseButton />}
    >
      {q.error && (q.error as { status?: number }).status === 404 ? (
        <Empty title="You cannot open this ticket" icon={<Lock className="h-6 w-6" />}>It does not exist, or it is one that you may not read.</Empty>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !t ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading the ticket"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-40" /><Skeleton className="h-28" /></div>
      ) : (
        <div className="space-y-5 text-[13.5px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={t.status} label={t.statusLabel} />
            <TicketPriorityBadge priority={t.priority} />
            {t.sensitive && <ConfidentialBadge />}
            {t.concerns === 'hr' && <Badge tone="bad">About HR</Badge>}
            {t.concerns === 'super_admin' && <Badge tone="bad">About the Super Admin</Badge>}
          </div>
          <p className="flex items-start gap-2 rounded-xl bg-s2 px-3 py-2 text-xs text-dim">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden />
            <span>Opening a ticket is recorded in the audit history: who opened it and when, never what it says.</span>
          </p>
          {behind && (
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-2xl border border-info/30 bg-info-d px-3.5 py-2.5 text-info">
              <p className="min-w-0 flex-1 font-semibold">There is newer activity on this ticket.</p>
              <Button size="sm" variant="secondary" className="max-sm:h-9" onClick={() => void q.refetch()} loading={q.isFetching}><RefreshCw className="h-3.5 w-3.5" /> Load it again</Button>
            </div>
          )}

          {pending && t.can.decideReopen && (
            <section aria-label="Request to reopen" className="rounded-2xl border border-warn/40 bg-warn-d px-3.5 py-3">
              <h3 className="text-[13px] font-extrabold text-warn">The employee asks to reopen this ticket</h3>
              <p className="mt-0.5 text-xs text-warn">Asked on {fmtDateTime(pending.at)}, when the ticket was {HR_STATUS[pending.from].toLowerCase()}. Refusing puts it back there. They read your decision, and are told in the app.</p>
              <p className="mt-2 whitespace-pre-line break-words rounded-xl bg-surface px-3 py-2 text-fg">{pending.reason}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button onClick={() => void approve()} disabled={busy}><Check className="h-4 w-4" /> Approve reopening</Button>
                <Button variant="secondary" onClick={() => setAsk('refuse')} disabled={busy}><X className="h-4 w-4" /> Refuse…</Button>
              </div>
            </section>
          )}

          <div className="grid gap-5 sm:grid-cols-2">
            <section aria-label="Where it is" className="space-y-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-faint">Where it is</h3>
              <Steps steps={steps} />
            </section>
            <section aria-label="The ticket" className="space-y-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-faint">The ticket</h3>
              <dl className="grid gap-x-4 gap-y-2 [grid-template-columns:repeat(auto-fit,minmax(9rem,1fr))]">
                <Detail label="Sent by">{t.submittedBy ? `${t.submittedBy.name}${t.submittedBy.title ? `, ${t.submittedBy.title}` : ''}` : 'Former employee'}</Detail>
                {t.submittedBy?.branch && <Detail label="Branch">{t.submittedBy.branch}</Detail>}
                <Detail label="Sent on">{fmtDateTime(t.createdAt)}</Detail>
                <Detail label="Last activity">{fmtDateTime(t.lastActivityAt)}</Detail>
                <Detail label="Assigned to">{t.assignedTo ? `${t.assignedTo.name}${t.assignedAt ? ` (${fmtDateTime(t.assignedAt)})` : ''}` : 'Nobody yet'}</Detail>
                <Detail label="You read it as">{SIGNED[t.viewerRole]}</Detail>
              </dl>
            </section>
          </div>

          <section aria-label="What was sent" className="space-y-2">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-faint">What was sent</h3>
            <b className="block break-words text-[15px]">{t.subject}</b>
            <p className="whitespace-pre-line break-words leading-relaxed">{t.description}</p>
            <AttachmentList files={t.attachments} onOpen={files.open} busy={files.busy} />
          </section>

          <section ref={handlePanel} tabIndex={-1} aria-label="Handle this ticket" className="space-y-3 rounded-2xl border border-line p-3.5 outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]">
            <h3 className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-faint"><ClipboardCheck className="h-4 w-4" aria-hidden /> Handle this ticket</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Priority" hint="The employee never sees it.">
                <Select
                  value={t.priority}
                  disabled={!t.can.triage || busy}
                  onChange={(e) => void run(() => patch<OfficerTicket>(base, { priority: e.target.value as TicketPriority }), `Priority set to ${e.target.value}`)}
                >
                  {(Object.keys(TICKET_PRIORITY) as TicketPriority[]).map((p) => <option key={p} value={p}>{TICKET_PRIORITY[p].label}</option>)}
                </Select>
              </Field>
              {t.can.assign ? (
                <Field label="Assigned officer" hint="Only people who may read this ticket are listed. The one you choose is told in the app.">
                  <Select
                    value={t.assignedTo?.id || ''}
                    disabled={busy}
                    onChange={(e) => void run(() => post<OfficerTicket>(`${base}/assign`, { userId: e.target.value || null }), e.target.value ? 'The ticket was given to the officer' : 'The ticket was taken back')}
                  >
                    <option value="">Nobody</option>
                    {t.assignedTo && !t.assignees.some((p) => p.id === t.assignedTo!.id) && <option value={t.assignedTo.id}>{t.assignedTo.name}</option>}
                    {t.assignees.map((p) => <option key={p.id} value={p.id}>{p.name}{p.title ? ` · ${p.title}` : ''}</option>)}
                  </Select>
                </Field>
              ) : (
                <div>
                  <span className="mb-1.5 block text-xs font-bold text-dim">Assigned officer</span>
                  <p className="flex items-center gap-2 font-semibold"><UserRound className="h-4 w-4 shrink-0 text-faint" aria-hidden /> <span className="min-w-0 [overflow-wrap:anywhere]">{t.assignedTo ? t.assignedTo.name : 'Nobody yet'}</span></p>
                  {hiddenAssign && <p className="mt-1 flex items-start gap-1.5 text-xs text-faint"><Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> Only the Super Admin gives a confidential ticket to an officer.</p>}
                  {t.status === 'closed' && <p className="mt-1 text-xs text-faint">A closed ticket is not given to anyone.</p>}
                </div>
              )}
            </div>
            {(t.can.setStatus.length > 0 || t.can.resolve || t.can.close) && (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Move the ticket on">
                {t.can.setStatus.map((s) => (
                  <Button key={s} size="sm" variant="secondary" className="max-sm:h-9" disabled={busy} onClick={() => void run(() => post<OfficerTicket>(`${base}/status`, { to: s }), s === 'in_review' ? 'Moved to in review' : 'Now waiting for the employee')}>
                    {MOVE_LABEL[s] || s}
                  </Button>
                ))}
                {t.can.resolve && <Button size="sm" className="max-sm:h-9" disabled={busy} onClick={() => setAsk('resolve')}><Check className="h-4 w-4" /> Resolve…</Button>}
                {t.can.close && <Button size="sm" variant="ghost" className="text-bad max-sm:h-9" disabled={busy} onClick={() => setAsk('close')}><X className="h-4 w-4" /> Close…</Button>}
              </div>
            )}
          </section>

          <section aria-label="The conversation" className="space-y-2.5">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-faint">The conversation{bubbles.length ? ` (${bubbles.length})` : ''}</h3>
            <Thread items={bubbles} viewer="officer" />
          </section>

          <Composer
            max={MESSAGE_MAX}
            canReply={t.can.reply}
            closedNote={t.status === 'closed' ? 'This ticket is closed: there is nobody to reply to until it is reopened.' : undefined}
            signedAs={SIGNED[t.viewerRole]}
            canWait={t.can.reply && MAY_WAIT.includes(t.status)}
            busy={busy}
            onReply={(text, waitForEmployee) => run(() => post<OfficerTicket>(`${base}/reply`, { text, waitForEmployee }), 'Reply sent')}
            onNote={(text) => run(() => post<OfficerTicket>(`${base}/note`, { text }), 'Internal note saved: only HR sees it, and nobody is told')}
          />

          <details className="rounded-2xl border border-line px-3.5 py-2.5">
            <summary className="flex min-h-9 cursor-pointer items-center gap-2 text-[13px] font-bold"><History className="h-4 w-4 text-faint" aria-hidden /> History of the steps ({t.timeline.length})</summary>
            <ol className="mt-2 space-y-1.5 text-xs" aria-label="History of the steps">
              {[...t.timeline].reverse().map((s, i) => (
                <li key={`${s.at}-${i}`} className="break-words">
                  <b>{s.statusLabel}</b> · {s.by === 'employee' ? 'the employee' : s.user?.name || 'an officer'} · <span className="text-faint">{fmtDateTime(s.at)}</span>
                  {s.reason && <span className="block text-dim">“{s.reason}”</span>}
                </li>
              ))}
            </ol>
          </details>
        </div>
      )}

      {ask === 'resolve' && t && (
        <TextDialog
          title="Resolve the ticket"
          description={t.ticketId}
          label="The answer the employee will read"
          min={5}
          max={3000}
          confirm="Resolve the ticket"
          busy={busy}
          onClose={() => setAsk(null)}
          note="The employee reads this answer and is told in the app. Nothing is emailed. They can accept it, which closes the ticket, or ask you to reopen it."
          onSubmit={(resolution) => void run(() => post<OfficerTicket>(`${base}/resolve`, { resolution }), 'The ticket was resolved')}
        />
      )}
      {ask === 'close' && t && (
        <TextDialog
          title="Close the ticket"
          description={t.ticketId}
          label="Why is it being closed?"
          min={3}
          max={500}
          rows={3}
          confirm="Close the ticket"
          danger
          busy={busy}
          onClose={() => setAsk(null)}
          note="The employee reads this reason and is told in the app. The ticket is closed without their acknowledgement; they can still ask to reopen it."
          onSubmit={(reason) => void run(() => post<OfficerTicket>(`${base}/close`, { reason }), 'The ticket was closed')}
        />
      )}
      {ask === 'refuse' && t && (
        <TextDialog
          title="Refuse to reopen"
          description={t.ticketId}
          label="Why is it not being reopened?"
          min={3}
          max={500}
          rows={3}
          confirm="Refuse"
          danger
          busy={busy}
          onClose={() => setAsk(null)}
          note="The employee reads this reason and is told in the app. The ticket goes back to where it was."
          onSubmit={(reason) => void run(() => post<OfficerTicket>(`${base}/reopen/decide`, { decision: 'refuse', reason }), 'The request to reopen was refused')}
        />
      )}
    </Sheet>
  )
}
