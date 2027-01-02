import { useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { CheckCheck, ClipboardCheck, Pencil, RefreshCw, Scissors, Undo2, UserRoundX } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { fmtWhen, useReturnFocus } from '../util'
import { ApproveDialog, ReviewDialog, WaiveDialog, WithdrawDialog } from './CaseDialogs'
import { ClearanceSummary, Decision, History, NotesBlock, OtherSteps, PapersBlock, StaleNote } from './CaseParts'
import { CompleteDialog } from './CompleteDialog'
import { blockersOf, bypassedWords } from './blockers'
import { RecordDialog } from './RecordDialog'
import type { CaseDetail } from './types'
import { BlockedLink, Callout, Fact, Facts, NoticeBadge, SectionTitle, StatusBadge, Tracker } from './ui'
import { KIND_WORDS, caseKey, fmtDay, plural, refreshLists, useCase, useFocusBack, useMe, useOpenLink, who } from './util'

type Dlg = 'edit' | 'review' | 'approve' | 'waive' | 'withdraw' | 'complete' | null

/** A titled block of the panel (the title names the region for a screen reader). */
function Block({ title, id, extra, children }: { title: string; id: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <SectionTitle id={id} extra={extra}>{title}</SectionTitle>
      {children}
    </section>
  )
}

/**
 * One resignation case, for HR and the Super Admin (the employee has no page and is told nothing). The server says what can be done (`can`) and
 * works out the tracker, the notice and the last working day: the panel shows them and does not recompute. A case that is not there (or is the
 * signed-in person's own, which the server hides) is shown as not found, like any unknown case.
 *
 * Every read of a case is recorded in the audit history, so the case is read when the panel opens and again only after a change or when the
 * person asks. A refused step because someone else changed the case first (409) reads it again and shows the server's words.
 */
export function CaseSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const me = useMe()
  const q = useCase(id)
  const c = q.data
  const opener = useOpenLink()
  const back = useFocusBack()
  const [dialog, setDialog] = useState<Dlg>(null)
  const [told, setTold] = useState<string | null>(null)
  const top = useRef<HTMLDivElement>(null)

  const put = (next: CaseDetail) => {
    // A reading asked for before this answer and still on its way (Read again on a slow line) holds the case as it was before the step, and would be laid over this
    // answer when it arrives: it is given up first (the reading that the person asks for next is a new one).
    void qc.cancelQueries({ queryKey: caseKey(id), exact: true })
    qc.setQueryData(caseKey(id), next)
    refreshLists(qc)
    setTold(null)
    setDialog(null)
    back.focus()
  }
  /** Something under the panel changed (a note, a paper): the case is read again so the history and the counts are right. */
  const changed = () => {
    refreshLists(qc)
    void q.refetch()
    back.focus()
  }
  /** Someone else changed the case first: read it again and say so in the server's words. */
  const stale = (message: string) => {
    setDialog(null)
    setTold(message)
    refreshLists(qc)
    void q.refetch()
    back.focus()
    setTimeout(() => top.current?.scrollIntoView({ block: 'nearest' }), 50)
  }
  const notFound = q.error instanceof ApiError && q.error.status === 404

  return (
    <>
      <Sheet
        open
        className="wrap-anywhere"
        onOpenChange={(o) => !o && !dialog && onClose()}
        title={c ? c.caseNo : 'Resignation case'}
        description={c ? `${who(c.employee)} · ${c.statusLabel}` : notFound ? 'Not found' : 'Loading the case'}
      >
        {notFound ? (
          <Empty title="Case not found" icon={<UserRoundX className="h-6 w-6" />} action={<Button variant="secondary" onClick={onClose}>Close</Button>}>
            There is no such case. Check the link, or choose one from the list.
          </Empty>
        ) : q.error && !c ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !c ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the case"><Skeleton className="h-8" /><Skeleton className="h-40" /><Skeleton className="h-32" /></div>
        ) : (
          <div className="space-y-6">
            <div ref={top} />
            {told && <StaleNote message={told} onRead={() => { setTold(null); void q.refetch() }} />}
            {opener.blocked && <BlockedLink link={opener.blocked} onClose={opener.clearBlocked} />}
            <Header c={c} me={me} onDialog={setDialog} onRead={() => { setTold(null); void q.refetch() }} reading={q.isFetching} back={back} />

            <Block title="Where it stands" id="exit-tracker" extra={<small className="text-xs text-faint">{c.tracker.completed} of {c.tracker.total} steps done</small>}>
              <Tracker steps={c.tracker.steps} />
              <p className="mt-2 text-xs text-faint">The steps, the notice days and the last working day are worked out by the server just now. The settlement is a later step and says what the server says.</p>
            </Block>

            <Block title="The resignation" id="exit-details">
              <Details c={c} />
            </Block>

            {(c.review || c.approval || c.withdrawal || c.closing) && (
              <Block title="Decisions" id="exit-decisions">
                <div className="space-y-2">
                  {c.review && <Decision title="Reviewed" by={c.review.by} at={c.review.at} text={c.review.notes} />}
                  {c.approval && <Decision title="Approved" by={c.approval.by} at={c.approval.at} text={c.approval.notes} />}
                  {c.notice.waiver && <Decision title="Notice waived" by={c.notice.waiver.by} at={c.notice.waiver.at} text={c.notice.waiver.reason} label="Why" />}
                  {c.withdrawal && <Decision title="Withdrawn" by={c.withdrawal.by} at={c.withdrawal.at} text={c.withdrawal.reason} label="Why" />}
                </div>
              </Block>
            )}

            <Block title="Supporting papers" id="exit-papers">
              <PapersBlock c={c} opener={opener} onChanged={changed} onStale={stale} />
            </Block>

            <Block title="Management notes" id="exit-notes">
              <NotesBlock c={c} onChanged={changed} onStale={stale} />
            </Block>

            <Block title="Clearance" id="exit-clearance">
              <ClearanceSummary c={c} />
            </Block>

            <Block title="Interview, letters and settlement" id="exit-other">
              <OtherSteps c={c} />
            </Block>

            <Block title="Closing" id="exit-closing">
              <Closing c={c} own={c.employee?.id === me.id} onComplete={() => setDialog('complete')} />
            </Block>

            <Block title="History" id="exit-history">
              <History events={c.events} />
            </Block>
          </div>
        )}
      </Sheet>
      {c && dialog === 'edit' && <RecordDialog c={c} onClose={() => setDialog(null)} onDone={put} onStale={stale} />}
      {c && dialog === 'review' && <ReviewDialog c={c} onClose={() => setDialog(null)} onDone={put} onStale={stale} />}
      {c && dialog === 'approve' && <ApproveDialog c={c} onClose={() => setDialog(null)} onDone={put} onStale={stale} />}
      {c && dialog === 'waive' && <WaiveDialog c={c} onClose={() => setDialog(null)} onDone={put} onStale={stale} />}
      {c && dialog === 'withdraw' && <WithdrawDialog c={c} onClose={() => setDialog(null)} onDone={put} onStale={stale} />}
      {c && dialog === 'complete' && (
        <CompleteDialog
          c={c}
          blockers={blockersOf(c)}
          own={c.employee?.id === me.id}
          onClose={() => setDialog(null)}
          onRead={() => void q.refetch()}
          onStale={stale}
          onDone={() => {
            setDialog(null)
            refreshLists(qc)
            void q.refetch()
            back.focus()
          }}
        />
      )}
    </>
  )
}

/** The badges and the buttons of the case: what the server offers (`can`), and for the rest, why it is not offered, in words. */
function Header({ c, me, onDialog, onRead, reading, back }: {
  c: CaseDetail
  me: ReturnType<typeof useMe>
  onDialog: (d: Dlg) => void
  onRead: () => void
  reading: boolean
  back: ReturnType<typeof useFocusBack>
}) {
  const reviewWhy = c.status === 'recorded' && !c.can.review ? (c.recordedBy?.id === me.id ? 'You recorded this resignation, so another HR person or the Super Admin reviews it.' : 'It cannot be reviewed by you.') : ''
  const approveWhy = c.status === 'under_review' && !c.can.approve ? 'Only the Super Admin approves a resignation.' : ''
  const waiveWhy = c.status === 'approved' && !c.can.waiveNotice ? 'Only the Super Admin can waive the notice.' : ''
  const why = reviewWhy || approveWhy || waiveWhy
  const next = c.status === 'recorded' ? 'It waits for an HR review.' : c.status === 'under_review' ? (c.can.approve ? 'You are the Super Admin: the approval and the confirmation of the last working day are yours to give.' : 'It waits for the Super Admin to approve it and confirm the last working day.') : ''
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusBadge status={c.status} label={c.statusLabel} />
        <NoticeBadge state={c.notice.state} daysLeft={c.notice.daysLeft} />
        {c.sample && <Badge tone="neutral">Sample data</Badge>}
        {c.account.closed && <Badge tone="bad">Sign-in switched off</Badge>}
      </div>
      {next && <p className="text-[13px] text-dim">{next}</p>}
      <div className="flex flex-wrap gap-2" role="group" aria-label="What can be done with this case">
        {c.can.edit && <Button size="sm" variant="secondary" className="min-h-9" onClick={() => onDialog('edit')}><Pencil className="h-4 w-4" aria-hidden /> Edit</Button>}
        {c.status === 'recorded' && <Button size="sm" className="min-h-9" disabled={!c.can.review} aria-describedby={reviewWhy ? 'exit-why' : undefined} onClick={() => onDialog('review')}><ClipboardCheck className="h-4 w-4" aria-hidden /> Review</Button>}
        {c.status === 'under_review' && <Button size="sm" className="min-h-9" disabled={!c.can.approve} aria-describedby={approveWhy ? 'exit-why' : undefined} onClick={() => onDialog('approve')}><CheckCheck className="h-4 w-4" aria-hidden /> Approve</Button>}
        {c.status === 'approved' && <Button size="sm" variant="secondary" className="min-h-9" disabled={!c.can.waiveNotice} aria-describedby={waiveWhy ? 'exit-why' : undefined} onClick={() => onDialog('waive')}><Scissors className="h-4 w-4" aria-hidden /> Waive the notice</Button>}
        {c.can.withdraw && <Button size="sm" variant="secondary" className="min-h-9" onClick={() => onDialog('withdraw')}><Undo2 className="h-4 w-4" aria-hidden /> Withdraw</Button>}
        <Button ref={back.handle} size="sm" variant="ghost" className="min-h-9" onClick={onRead} disabled={reading} aria-label="Read the case again (each reading is recorded)"><RefreshCw className={reading ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} aria-hidden /> Read again</Button>
      </div>
      {why && <p id="exit-why" className="text-xs font-semibold text-warn">{why}</p>}
    </div>
  )
}

/** The facts of the case. Dates are the server's (India time); the notice is the company's default unless HR gave a reason for another. */
function Details({ c }: { c: CaseDetail }) {
  const n = c.notice
  const e = c.employee
  return (
    <div className="space-y-3">
      <Facts>
        <Fact label="Employee">
          {e ? (
            <>
              <Link to={`/hrms/employees/${e.id}`} className="-my-2 inline-flex min-h-9 items-center text-accent underline-offset-2 hover:underline">{who(e)}</Link>
              <span className="block text-xs font-normal text-dim">{[e.title, e.department, e.branch?.name].filter(Boolean).join(' · ') || ' '}</span>
            </>
          ) : 'A former employee'}
        </Fact>
        <Fact label="Recorded">{c.recordedBy?.name || 'HR'} · {fmtWhen(c.recordedAt)}</Fact>
        <Fact label="Letter received on">{fmtDay(c.receivedOn)}</Fact>
        <Fact label="Resignation date">{fmtDay(c.resignationDate)}</Fact>
        <Fact label="Proposed last working day">{fmtDay(c.proposedLastDay)}</Fact>
        <Fact label="Confirmed last working day">{c.confirmedLastDay ? fmtDay(c.confirmedLastDay) : 'Not confirmed yet'}</Fact>
        <Fact label="Last working day">{fmtDay(n.lastDay)} <span className="font-normal text-dim">({KIND_WORDS[n.kind]})</span></Fact>
        <Fact label="Days left">{n.daysLeft === null ? '—' : n.state === 'completed' || n.state === 'withdrawn' ? '—' : n.daysLeft >= 0 ? plural(n.daysLeft, 'day') : `${plural(Math.abs(n.daysLeft), 'day')} past`}</Fact>
        <Fact label="Reason">{c.reason.label}{c.reason.text && <span className="mt-0.5 block whitespace-pre-wrap font-normal text-dim">{c.reason.text}</span>}</Fact>
        <Fact label="Notice period">
          {plural(n.noticeDays, 'day')}
          <span className="block text-xs font-normal text-dim">{n.overridden ? `Different from the company's ${plural(n.defaultDays, 'day')}: ${n.overrideReason || 'reason recorded'}` : `The company's notice period`}</span>
        </Fact>
        <Fact label="Notice would end on">{fmtDay(n.endsOn)}</Fact>
        {c.remarks && <Fact label="Remarks"><span className="whitespace-pre-wrap font-normal">{c.remarks}</span></Fact>}
      </Facts>
      {n.shorterThanNotice && (
        <Callout tone="warn">
          The last working day is {plural(n.shortBy, 'day')} short of the notice period{n.waived ? ' (the notice was waived)' : ''}. {n.waived ? '' : 'Only the Super Admin can waive a notice, and it is recorded with a reason.'}
        </Callout>
      )}
    </div>
  )
}

/** The closing of the case: a button for an approved case, the record for a completed one, and a word on what is missing otherwise. */
function Closing({ c, own, onComplete }: { c: CaseDetail; own: boolean; onComplete: () => void }) {
  if (c.status === 'completed' && c.closing) {
    return (
      <div className="space-y-2">
        <Callout tone="ok" title="The exit is completed">
          Completed {fmtWhen(c.closing.completedAt)}{c.closing.completedBy ? ` by ${c.closing.completedBy.name}` : ''}. {c.account.closed ? 'Sign-in is disabled: the person is signed out everywhere and cannot sign in. Their records, history and letters stay.' : c.account.status ? 'Sign-in was switched off when it was completed, but the account is not disabled now.' : 'The account no longer exists.'}
        </Callout>
        {c.closing.forced && (
          <Callout tone="warn" title="Closed before everything was done">
            {c.closing.forcedBy?.name || 'The Super Admin'} closed it early{c.closing.forcedReason ? `: ${c.closing.forcedReason.replace(/[.\s]+$/, '')}` : ''}. Gone past: {c.closing.bypassed.length ? bypassedWords(c, c.closing.bypassed) : 'nothing recorded'}.
          </Callout>
        )}
      </div>
    )
  }
  if (c.status === 'withdrawn') return <p className="text-[13px] text-dim">The resignation was withdrawn, so there is nothing to close. No account was changed.</p>
  if (c.status !== 'approved') return <p className="text-[13px] text-dim">The exit can be completed once the Super Admin has approved the resignation.</p>
  const blockers = blockersOf(c)
  return (
    <div className="space-y-2.5">
      {blockers.length ? (
        <Callout tone="warn" title={`Not everything is done yet (${blockers.length})`}>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{blockers.map((b) => <li key={b.key} className="wrap-anywhere">{b.label}</li>)}</ul>
          <p className="mt-1.5">{c.can.forceComplete ? 'As the Super Admin you can close it anyway, with a reason that is written into the history.' : 'Only the Super Admin can close an exit before everything is done.'}</p>
        </Callout>
      ) : (
        <Callout tone="ok" title="Everything is done">The exit can be completed.{!c.settlement.registered && ' The full and final settlement is not set up in the app yet, so it is not checked here.'}</Callout>
      )}
      {own && <p className="text-xs font-semibold text-warn" id="exit-own">This is your own account: you cannot complete your own exit. Ask another Super Admin.</p>}
      <Button variant="danger" size="sm" className="min-h-9" onClick={onComplete} disabled={own || (blockers.length > 0 && !c.can.forceComplete)} aria-describedby={own ? 'exit-own' : undefined}>
        Complete the exit…
      </Button>
      <p className="text-xs text-dim">Completing switches off the sign-in. You are asked to confirm first.</p>
    </div>
  )
}
