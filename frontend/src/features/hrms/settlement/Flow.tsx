import { useId } from 'react'
import { Link } from 'react-router-dom'
import { CheckCheck, ExternalLink, FilePlus2, RefreshCw, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/misc'
import { fmtWhen } from '../util'
import type { Difference, HistoryEntry, Settlement, Step } from './types'
import { Callout, Fact, Facts } from './ui'
import { DIRECTION_WORDS, FINANCE_NAME, FINANCE_TONE, closedUnpaid, differenceText, fmtDay, money, words } from './util'

// =====================================================================================================
// The totals (the server's, worked out from the lines)
// =====================================================================================================

function Tile({ label, value, sub, tone, strong }: { label: string; value: string; sub?: string; tone?: 'bad'; strong?: boolean }) {
  return (
    <div className={cn('min-w-0 rounded-2xl border px-3.5 py-3', strong ? 'border-accent/40 bg-tint' : 'border-line bg-surface')}>
      <dt className="text-xs font-bold text-dim">{label}</dt>
      <dd className={cn('mt-0.5 wrap-anywhere text-[19px] font-extrabold leading-tight tracking-tight tabular-nums', tone === 'bad' && 'text-bad')}>{value}</dd>
      {sub && <dd className="mt-0.5 text-xs font-semibold text-dim">{sub}</dd>}
    </div>
  )
}

/** The three totals exactly as the server sends them, the net in words (to the employee, by the employee, or nothing), and what a negative or nil net means. */
export function Totals({ s }: { s: Settlement }) {
  const t = s.totals
  return (
    <div className="space-y-2.5">
      <dl className="grid gap-2.5 sm:grid-cols-3" aria-label="Totals of the settlement">
        <Tile label="Total earnings" value={money(t.earningsPaise)} />
        <Tile label="Total deductions" value={money(t.deductionsPaise)} />
        <Tile label="Net payable" value={money(t.netPaise)} sub={DIRECTION_WORDS[t.direction]} tone={t.direction === 'from_employee' ? 'bad' : undefined} strong />
      </dl>
      {s.negativeNotice && <Callout tone="warn" title="The employee owes the company">{s.negativeNotice}</Callout>}
      {t.direction === 'nil' && (
        <Callout title="The net is nil">Earnings and deductions cancel out: nothing is paid to the employee and nothing is owed by them. The payment step still closes the record, with a reference and a day.</Callout>
      )}
      <p className="text-xs text-dim">The totals are worked out by the server from the lines below. The page does not add anything up.</p>
    </div>
  )
}

// =====================================================================================================
// What stands in the way
// =====================================================================================================

/** What the server says about the figures against their sources, and what it found that needs a look (warnings and notes). */
export function Findings({ s, onRecalculate, recalculating }: { s: Settlement; onRecalculate: () => void; recalculating: boolean }) {
  const f = s.freshness
  return (
    <div className="space-y-2.5">
      {f?.stale && (
        <Callout tone="bad" role="alert" title="The figures no longer agree with their sources">
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{f.differences.map((d) => <li key={`${d.key}-${d.change}`} className="wrap-anywhere">{differenceText(d)}</li>)}</ul>
          <p className="mt-1.5">Nothing can be approved or paid until you recalculate and confirm again. Recalculating keeps the lines you typed and the figures you changed.</p>
          {s.can.edit && <Button size="sm" className="mt-2 min-h-9" onClick={onRecalculate} loading={recalculating}><RefreshCw className="h-4 w-4" aria-hidden /> Recalculate</Button>}
        </Callout>
      )}
      {s.warnings.map((w) => <Callout key={w.code} tone="warn" title="Look at this before you approve">{words(w.text)}</Callout>)}
      {s.notes.length > 0 && (
        <Callout title="What was not worked out">
          <ul className="list-disc space-y-0.5 pl-5">{s.notes.map((n) => <li key={n} className="wrap-anywhere">{words(n)}</li>)}</ul>
        </Callout>
      )}
    </div>
  )
}

/** The server's list of what blocks an approval, in its words, while the settlement is open. */
export function Blockers({ s }: { s: Settlement }) {
  if (!s.readiness.length && !s.freshness?.stale) return null
  return (
    <Callout tone="warn" title="Approval is blocked until this is done">
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {s.readiness.map((b) => <li key={`${b.code}-${b.key || ''}`} className="wrap-anywhere">{words(b.text)}</li>)}
        {s.freshness?.stale && <li>The figures no longer agree with their sources: recalculate.</li>}
      </ul>
    </Callout>
  )
}

/** What a refused step told the page (a 409): the server's words, and the differences or blockers it sent. */
export function Refused({ message, differences, blockers, onRead, onRecalculate, canRecalculate }: {
  message: string
  differences: Difference[]
  blockers: { code: string; text: string }[]
  onRead: () => void
  onRecalculate?: () => void
  canRecalculate: boolean
}) {
  return (
    <Callout tone="warn" role="alert" title="That step was not done">
      <p>{words(message)}</p>
      {differences.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5">{differences.map((d) => <li key={`${d.key}-${d.change}`} className="wrap-anywhere">{differenceText(d)}</li>)}</ul>}
      {blockers.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5">{blockers.map((b) => <li key={b.code + b.text} className="wrap-anywhere">{words(b.text)}</li>)}</ul>}
      <p className="mt-1.5">The settlement was read again below, so what you see is how it stands now.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {canRecalculate && onRecalculate && <Button size="sm" className="min-h-9" onClick={onRecalculate}><RefreshCw className="h-4 w-4" aria-hidden /> Recalculate</Button>}
        <Button size="sm" variant="secondary" className="min-h-9" onClick={onRead}>Read it again</Button>
      </div>
    </Callout>
  )
}

// =====================================================================================================
// The three confirmations
// =====================================================================================================

/** The three separate confirmations, each with who made it and when. The third moves the settlement to "verified". */
export function Confirmations({ s, onConfirm }: { s: Settlement; onConfirm: (step: Step) => void }) {
  return (
    <div className="space-y-2">
      <ul className="space-y-2" aria-label="The three confirmations">
        {s.verification.map((v) => (
          <li key={v.key} className="rounded-xl border border-line px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <b className="min-w-0 flex-1 wrap-anywhere text-[13.5px]">{v.label}</b>
              <Badge tone={v.done ? 'ok' : 'neutral'}>{v.done ? 'Confirmed' : 'Not confirmed yet'}</Badge>
            </div>
            <p className="wrap-anywhere text-xs text-dim">{v.covers}</p>
            {v.done ? (
              <p className="mt-1 wrap-anywhere text-xs font-semibold text-dim">Confirmed by {v.by?.name || 'a former employee'} on {fmtWhen(v.at)}{v.note ? `. Note: ${v.note}` : ''}</p>
            ) : s.can.verify ? (
              <Button size="sm" variant="secondary" className="mt-2 min-h-9" onClick={() => onConfirm(v)} aria-label={`Confirm ${v.label}`}><CheckCheck className="h-4 w-4" aria-hidden /> Confirm</Button>
            ) : null}
          </li>
        ))}
      </ul>
      {!s.can.verify && s.status !== 'cancelled' && <p className="text-xs text-dim">Confirmations are made while the settlement is a draft. A change to any line clears them.</p>}
      {s.can.verify && <p className="text-xs text-dim">Each confirmation is recorded with your name and the time. Any change to a line later clears them all, and the person who changed the figures becomes the preparer.</p>}
    </div>
  )
}

// =====================================================================================================
// The approvals
// =====================================================================================================

/**
 * HR's approval and the Super Admin's. A button is offered only when the server would take it; otherwise it is disabled and the reason is written under it:
 * the person who prepared the figures cannot give the HR approval (the Super Admin can), only the Super Admin gives the final one, and nothing is
 * approved while something is missing or the figures have moved. The server still decides.
 */
export function Approvals({ s, meId, superAdmin, onHr, onSuperAdmin, pending }: {
  s: Settlement
  meId: string
  superAdmin: boolean
  onHr: () => void
  onSuperAdmin: () => void
  pending: boolean
}) {
  const uid = useId()
  const ap = s.approvals
  const blocked = s.readiness.length > 0 ? 'Something is still missing: see the list above.' : s.freshness?.stale ? 'The figures no longer agree with their sources: recalculate first.' : ''
  const preparer = ap.preparedBy?.id === meId
  const hrWhy = s.status === 'verified' ? (!s.can.hrApprove ? (preparer ? 'You prepared these figures, so another HR person or the Super Admin gives the HR approval.' : 'You cannot give this approval.') : blocked) : ''
  const saWhy = s.status === 'hr_approved' ? (!s.can.superAdminApprove ? (superAdmin ? 'You cannot give this approval now.' : 'Only the Super Admin gives the final approval.') : blocked) : ''
  return (
    <div className="space-y-2.5">
      <p className="wrap-anywhere text-xs text-dim">
        Prepared by <b>{ap.preparedBy?.name || 'a former employee'}</b> on {fmtWhen(ap.preparedAt)}. The person who prepared the figures cannot give the HR approval (the Super Admin can). Only the Super Admin gives the final approval.
      </p>
      <ul className="space-y-2" aria-label="Approvals">
        <li className="rounded-xl border border-line px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <b className="min-w-0 flex-1 text-[13.5px]">HR approval</b>
            <Badge tone={ap.hr ? 'ok' : 'neutral'}>{ap.hr ? 'Given' : 'Not given yet'}</Badge>
          </div>
          {ap.hr ? <p className="mt-1 wrap-anywhere text-xs font-semibold text-dim">Approved by {ap.hr.by?.name || 'a former employee'} on {fmtWhen(ap.hr.at)}</p>
            : s.status === 'verified' ? (
              <>
                <Button size="sm" className="mt-2 min-h-9" disabled={Boolean(hrWhy) || pending} aria-describedby={hrWhy ? `${uid}-hr` : undefined} onClick={onHr}><ShieldCheck className="h-4 w-4" aria-hidden /> Give the HR approval</Button>
                {hrWhy && <p id={`${uid}-hr`} className="mt-1 text-xs font-semibold text-warn">{hrWhy}</p>}
              </>
            ) : s.status === 'draft' ? <p className="mt-1 text-xs text-dim">It comes after the three confirmations.</p>
              : s.status === 'cancelled' ? <p className="mt-1 text-xs text-dim">The settlement was cancelled.</p> : null}
        </li>
        <li className="rounded-xl border border-line px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <b className="min-w-0 flex-1 text-[13.5px]">Super Admin approval</b>
            <Badge tone={ap.superAdmin ? 'ok' : 'neutral'}>{ap.superAdmin ? 'Given' : 'Not given yet'}</Badge>
          </div>
          {ap.superAdmin ? <p className="mt-1 wrap-anywhere text-xs font-semibold text-dim">Approved by {ap.superAdmin.by?.name || 'a former employee'} on {fmtWhen(ap.superAdmin.at)}</p>
            : s.status === 'hr_approved' ? (
              <>
                <Button size="sm" className="mt-2 min-h-9" disabled={Boolean(saWhy) || pending} aria-describedby={saWhy ? `${uid}-sa` : undefined} onClick={onSuperAdmin}><ShieldCheck className="h-4 w-4" aria-hidden /> Give the final approval</Button>
                {saWhy && <p id={`${uid}-sa`} className="mt-1 text-xs font-semibold text-warn">{saWhy}</p>}
              </>
            ) : s.status === 'draft' || s.status === 'verified' ? <p className="mt-1 text-xs text-dim">It comes after the HR approval. {superAdmin ? '' : 'Only the Super Admin gives it.'}</p>
              : s.status === 'cancelled' ? <p className="mt-1 text-xs text-dim">The settlement was cancelled.</p> : null}
        </li>
      </ul>
    </div>
  )
}

// =====================================================================================================
// Payment and Finance
// =====================================================================================================

/** The payment once it is recorded: what HR said happened, and what Finance says (the server's words). */
export function PaymentDetails({ s, onRetry, retrying }: { s: Settlement; onRetry: () => void; retrying: boolean }) {
  const p = s.payment
  if (!p) return null
  const f = p.finance
  const retry = f && (f.state === 'pending' || f.state === 'failed')
  const check = f?.state === 'billing_off'
  // Money was paid to the employee only when the net is in their favour: otherwise the record is closed, and the words do not say "paid".
  const paying = p.direction === 'to_employee'
  return (
    <div className="space-y-2.5">
      <Facts>
        <Fact label="Payment reference">{p.reference}</Fact>
        <Fact label={paying ? 'Paid on' : 'Closed on'}>{fmtDay(p.date)}</Fact>
        <Fact label={paying ? 'How' : 'Recorded as'}>{p.modeLabel}</Fact>
        <Fact label="Net recorded">{money(p.netPaise)} <span className="font-normal text-dim">({DIRECTION_WORDS[p.direction]})</span></Fact>
        <Fact label="Recorded by">{p.recordedBy?.name || 'a former employee'} · {fmtWhen(p.recordedAt)}</Fact>
        {p.note && <Fact label="Note">{p.note}</Fact>}
      </Facts>
      <p className="text-xs text-dim">{paying ? 'HR recorded this payment. MangoFlo does not move money.' : 'HR recorded this as closed. Nothing was paid to the employee. MangoFlo does not move money and collects none.'}</p>
      {f && (
        <div className="rounded-xl border border-line px-3 py-2.5" aria-label="Finance">
          <div className="flex flex-wrap items-center gap-2">
            <b className="text-[13.5px]">Finance</b>
            <Badge tone={FINANCE_TONE[f.state]}>{FINANCE_NAME[f.state]}</Badge>
          </div>
          <p className="mt-1 wrap-anywhere text-[13px] text-dim">{f.label}</p>
          {(retry || check) && (
            <Button size="sm" variant="secondary" className="mt-2 min-h-9" onClick={onRetry} loading={retrying}>
              <RefreshCw className="h-4 w-4" aria-hidden /> {retry ? 'Retry posting' : 'Check again'}
            </Button>
          )}
          {retry && <p className="mt-1 text-xs text-dim">Trying again never makes a second entry.</p>}
          {check && <p className="mt-1 text-xs text-dim">Use this if billing was switched on after the payment.</p>}
        </div>
      )}
    </div>
  )
}

// =====================================================================================================
// The statement
// =====================================================================================================

const DOC_STATUS: Record<string, string> = { draft: 'Draft', approved: 'Approved', released: 'Released', revoked: 'Revoked', missing: 'Missing' }

/**
 * The statement: made after the Super Admin's approval as a DRAFT with a watermark, made again after the payment as the final, clean one, and kept in
 * the employee's document vault. It is opened through the audited opener only when the button is pressed.
 */
export function StatementBlock({ s, onMake, making, onOpen, opening }: {
  s: Settlement
  onMake: () => void
  making: boolean
  onOpen: () => void
  opening: boolean
}) {
  const st = s.statement
  const paid = s.status === 'paid' || s.status === 'released'
  const live = st && st.documentStatus !== 'revoked' && st.documentStatus !== 'missing'
  const mayMake = s.can.statement && st?.documentStatus !== 'released' && (!st || !live || st.outdated)
  return (
    <div className="space-y-2.5">
      {st ? (
        <Facts>
          <Fact label="Statement">
            <span className="block">{st.referenceNo || 'Filed'} <span className="font-normal text-dim">(version {st.version})</span></span>
            <span className="mt-0.5 flex flex-wrap gap-1">
              <Badge tone={st.final ? 'ok' : 'warn'}>{st.final ? 'Final: clean copy' : 'Draft: watermarked'}</Badge>
              <Badge tone={st.documentStatus === 'released' ? 'ok' : st.documentStatus === 'revoked' ? 'bad' : 'neutral'}>{DOC_STATUS[st.documentStatus] || st.documentStatus}</Badge>
              {st.outdated && <Badge tone="warn">Out of date</Badge>}
            </span>
          </Fact>
          <Fact label="Made">{fmtWhen(st.generatedAt)}{st.generatedBy ? ` · ${st.generatedBy.name}` : ''}</Fact>
        </Facts>
      ) : (
        <p className="text-[13px] text-dim">
          {s.can.statement ? `No statement has been made yet. Before the payment it is a draft with a watermark; after the payment, make it again for the final, clean copy.` : 'The statement is made after the Super Admin has approved the settlement.'}
        </p>
      )}
      {st?.outdated && !paid && <Callout tone="warn">This statement was made from older figures. Make it again so it matches the settlement.</Callout>}
      {st?.outdated && paid && !st.final && <Callout tone="warn">The payment is recorded, but this statement is still the watermarked draft. Make the final statement.</Callout>}
      <div className="flex flex-wrap gap-2">
        {mayMake && (
          <Button size="sm" variant={st ? 'secondary' : 'primary'} className="min-h-9" onClick={onMake} loading={making}>
            <FilePlus2 className="h-4 w-4" aria-hidden /> {st && live ? (paid && !st.final ? 'Make the final statement' : 'Make the statement again') : paid ? 'Make the final statement' : 'Make the draft statement'}
          </Button>
        )}
        {st && live && (
          <Button size="sm" variant="secondary" className="min-h-9" onClick={onOpen} loading={opening}><ExternalLink className="h-4 w-4" aria-hidden /> Open the statement</Button>
        )}
      </div>
      {st && (
        <p className="text-xs text-dim">
          It is filed in the employee’s documents, and every opening is recorded.{' '}
          {st.documentStatus !== 'released' && st.documentStatus !== 'revoked' && (
            <>To hand it over, open it in <Link to={`/hrms/documents?doc=${st.documentId}`} className="font-bold text-accent hover:underline max-md:inline-flex max-md:min-h-9 max-md:items-center">Employee Documents</Link> and release it there. Releasing it tells the employee, in the app, that a document is ready with HR; it is emailed only if you choose that there and mail is set up.</>
          )}
        </p>
      )}
    </div>
  )
}

// =====================================================================================================
// The resignation and the history
// =====================================================================================================

/** What the letters and the closing of the exit wait for, as it stands: once the payment is recorded (or the record is closed with nothing paid) they no longer wait for this settlement. */
const waitsFor = (s: Settlement) => {
  if (s.status === 'paid' || s.status === 'released') return closedUnpaid({ status: s.status, direction: s.payment?.direction ?? null }) ? 'It is closed with nothing paid, so a relieving letter and the closing of the exit no longer wait for it.' : 'Its payment is recorded, so a relieving letter and the closing of the exit no longer wait for it.'
  if (s.status === 'cancelled') return 'It was cancelled. A relieving letter and the closing of the exit wait for a settlement that is paid.'
  return 'A relieving letter and the closing of the exit wait for this settlement to be paid.'
}

export function CaseLink({ s }: { s: Settlement }) {
  const r = s.resignation
  return (
    <div className="space-y-1.5">
      <Link to={`/hrms/exits?exit=${s.resignationId}`} className="inline-flex min-h-9 items-center gap-1.5 text-[13.5px] font-bold text-accent hover:underline">
        Open the resignation {r?.caseNo || s.caseNo}
      </Link>
      {r && (
        <p className="text-xs text-dim">
          Resignation {r.status.replace(/_/g, ' ')} · last working day {fmtDay(r.lastDay)}. {waitsFor(s)}
        </p>
      )}
    </div>
  )
}

const EVENT_NAME: Record<string, string> = {
  created: 'Started', restarted: 'Started again', recalculated: 'Recalculated', lines_changed: 'Lines changed', verified: 'Confirmed', hr_approved: 'HR approved', sa_approved: 'Super Admin approved',
  paid: 'Payment recorded', cancelled: 'Cancelled', statement: 'Statement', finance: 'Finance',
}

/**
 * Every step of the settlement, newest first, with who took it. The figures of a changed line are the server's own. `closed`: the settlement was closed with
 * nothing paid to the employee, so its payment step is not called a payment (the server's sentence under it says the same).
 */
export function History({ events, closed = false }: { events: HistoryEntry[]; closed?: boolean }) {
  if (!events.length) return <p className="text-[13px] text-dim">Nothing has happened yet.</p>
  return (
    <ol className="space-y-2" aria-label="History of the settlement">
      {[...events].reverse().map((h, i) => (
        <li key={`${h.at}-${i}`} className="rounded-xl border border-line px-3 py-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <Badge tone="neutral">{h.type === 'paid' && closed ? 'Closed, nothing paid' : EVENT_NAME[h.type] || h.type}</Badge>
            <small className="text-xs text-dim">{fmtWhen(h.at)}</small>
            <small className="text-xs font-semibold text-dim">{h.by?.name || 'The system'}</small>
          </div>
          <p className="mt-0.5 wrap-anywhere text-[13px] text-dim">{words(h.summary)}</p>
          {h.lines && h.lines.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-dim">
              {h.lines.map((l) => (
                <li key={`${l.key}-${l.change}`} className="wrap-anywhere">
                  {words(l.label)}: {l.change === 'added' ? `added, ${money(l.after?.amountPaise)}` : l.change === 'removed' ? `removed (it was ${money(l.before?.amountPaise)})` : `${money(l.before?.amountPaise)} to ${money(l.after?.amountPaise)}`}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  )
}
