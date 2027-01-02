import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HandCoins, RefreshCw, RotateCcw, UserRoundX, XCircle } from 'lucide-react'
import { ApiError, post, put as putApi } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { fmtWhen, useReturnFocus } from '../util'
import { errMsg } from '../../shared'
import { Approvals, Blockers, CaseLink, Confirmations, Findings, History, PaymentDetails, Refused, StatementBlock, Totals } from './Flow'
import { AddLineDialog, ChangeLineDialog, OverrideDialog } from './LineDialogs'
import { LinesBlock } from './Lines'
import { CancelDialog, PaymentDialog, VerifyDialog } from './StepDialogs'
import type { Line, Op, Settlement, Side, Step } from './types'
import { Block, BlockedLink, Callout, Fact, Facts, StatusBadge } from './ui'
import {
  DIRECTION_WORDS, closedUnpaid, fmtDay, mergeRead, money, plural, refreshLists, rowStatusLabel, settlementKey, told, useAsk, useFocusBack, useMe, useOpenLink, useSettlement, useStep, who, words, type Told,
} from './util'

type Dlg =
  | { k: 'add'; side: Side; topic?: string }
  | { k: 'change'; line: Line }
  | { k: 'override'; line: Line }
  | { k: 'verify'; step: Step }
  | { k: 'payment' }
  | { k: 'cancel' }
  | null

/**
 * What to do next, in words, for each state of the settlement. While the server says the figures no longer agree with their sources, no state says
 * "pay": an approval given before the sources moved is not one to act on, and the server refuses the payment until it is given again.
 */
function nextStep(s: Settlement) {
  if (s.can.edit && s.freshness?.stale) {
    return s.status === 'approved'
      ? 'This was approved, but the figures no longer agree with their sources (see below). Do not pay yet: recalculate, check what changed, and have it confirmed and approved again.'
      : 'The figures no longer agree with their sources (see below). Recalculate and check what changed before anything is confirmed, approved or paid.'
  }
  switch (s.status) {
    case 'draft': return 'Check every line against its source, then confirm the three parts. HR approval comes after all three.'
    case 'verified': return 'All three confirmations are in. It waits for the HR approval, given by someone other than the person who prepared the figures (or by the Super Admin).'
    case 'hr_approved': return 'HR has approved. It waits for the Super Admin’s approval.'
    case 'approved':
      return s.totals.direction === 'to_employee'
        ? 'Approved. Pay the employee outside MangoFlo, then record the payment here with its reference and day.'
        : 'Approved. Nothing is paid to the employee: ' + (s.totals.direction === 'from_employee' ? 'they owe the company, and any recovery is arranged outside MangoFlo. ' : 'the net is nil. ') + 'Record here, with a reference and a day, that the settlement is closed.'
    case 'paid':
      return s.payment && s.payment.direction !== 'to_employee'
        ? 'The settlement is recorded as closed: nothing was paid to the employee. Make the final statement, and release it from Employee Documents when it is to be handed over.'
        : 'The payment is recorded. Make the final statement, and release it from Employee Documents when it is to be handed over.'
    case 'released':
      return s.payment && s.payment.direction !== 'to_employee'
        ? 'The settlement is recorded as closed (nothing was paid to the employee) and the statement was released. The settlement is done.'
        : 'The payment is recorded and the statement was released. The settlement is done.'
    default: return 'This settlement was cancelled. It can be started again from the resignation.'
  }
}

/**
 * One full and final settlement, for HR and the Super Admin (the employee has no page and is told nothing). The server works out every figure, says what
 * can be done (`can`) and what still blocks an approval (`readiness`, `freshness`): the panel shows them and does not recompute. A settlement that is not
 * there (or is the signed-in person's own, which the server hides from an HR person who is leaving) is shown as not found, like any unknown one.
 *
 * Every read of a settlement is recorded in the audit history, so it is read when the panel opens and again only after a refusal or when the person asks.
 * A step refused because someone else changed the settlement first, because the figures moved or because it is not ready (409) reads it again and shows
 * the server's own words. Each button is offered only when the server would take it, and a press that is already on its way cannot be sent again.
 */
export function SettlementSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const me = useMe()
  const ask = useAsk()
  const q = useSettlement(id)
  const s = q.data
  const opener = useOpenLink()
  const back = useFocusBack()
  const [dlg, setDlg] = useState<Dlg>(null)
  const [refused, setRefused] = useState<Told | null>(null)
  const [busyLine, setBusyLine] = useState<string | null>(null)
  const top = useRef<HTMLDivElement>(null)
  const key = settlementKey(id)

  /**
   * A step gave the settlement back: it goes on the screen, the lists read again, and any refusal on display is gone. A reading that was asked for before the
   * answer and is still on its way (Read again on a slow line) will come back with the settlement as it was before the step, and would be laid over this
   * answer: it is given up first (the reading of the settlement that the person asks for next is a new one).
   */
  const done = (next: Settlement) => {
    void qc.cancelQueries({ queryKey: key, exact: true })
    qc.setQueryData<Settlement>(key, (prev) => mergeRead(prev, next))
    refreshLists(qc)
    setRefused(null)
    setDlg(null)
    setBusyLine(null)
    back.focus()
  }
  /** Someone else changed it first, or the figures moved, or it is not ready: read it again and show the server's words. */
  const stale = (e: ApiError) => {
    setDlg(null)
    setBusyLine(null)
    setRefused(told(e))
    refreshLists(qc)
    void q.refetch()
    back.focus()
    setTimeout(() => top.current?.scrollIntoView({ block: 'nearest' }), 50)
  }
  const read = () => { setRefused(null); void q.refetch() }
  // After a payment request that got no answer: the settlement is read once more (each reading is recorded) and what it holds is handed to the dialog, which says it. Null when even that failed.
  const recheck = async () => {
    const r = await q.refetch()
    return r.isError ? null : r.data ?? null
  }
  // `tone` says how a toast is dressed: a Finance entry that could not be made is not a success, whatever the request's status.
  const useAction = <V,>(run: (v: V) => Promise<Settlement>, said?: (next: Settlement) => string, tone?: (next: Settlement) => 'success' | 'info' | 'warning') =>
    useStep<V>({ run, onDone: (next) => { if (said) toast[tone?.(next) ?? 'success'](said(next)); done(next) }, onStale: stale, onError: (e) => { setBusyLine(null); errMsg(e) } })

  const version = s?.version
  const recalc = useAction<void>(() => post<Settlement>(`/hrms/settlements/${id}/recalculate`, { version }), (next) => `${next.history[next.history.length - 1]?.summary || 'Recalculated'}.`)
  const hr = useAction<void>(() => post<Settlement>(`/hrms/settlements/${id}/hr-approve`, { version }), () => 'The HR approval was recorded. It now waits for the Super Admin.')
  const sa = useAction<void>(() => post<Settlement>(`/hrms/settlements/${id}/approve`, { version }), () => 'The Super Admin’s approval was recorded. The payment can be recorded now.')
  const lineOp = useAction<Op>((op) => putApi<Settlement>(`/hrms/settlements/${id}/lines`, { version, ops: [op] }), (next) => `${next.history[next.history.length - 1]?.summary || 'The line was changed'}.`)
  const finance = useAction<void>(
    () => post<Settlement>(`/hrms/settlements/${id}/finance`, {}),
    (next) => words(next.payment?.finance?.label) || 'Finance was checked.',
    (next) => { const f = next.payment?.finance?.state; return f === 'failed' || f === 'pending' ? 'warning' : f === 'billing_off' ? 'info' : 'success' },
  )
  const statement = useAction<void>(
    () => post<Settlement>(`/hrms/settlements/${id}/statement`, { version }),
    (next) => (next.statement?.final ? 'The final statement was made.' : 'The draft statement was made. It carries a watermark until the payment is recorded.'),
  )
  const restart = useAction<void>(() => post<Settlement>(`/hrms/exits/${s?.resignationId}/settlement`, {}), (next) => `${next.settlementNo} was started again.`)
  const anyPending = [recalc, hr, sa, lineOp, finance, statement, restart].some((x) => x.pending)

  const approveHr = async () => {
    if (!s) return
    const a = await ask({
      title: 'Give the HR approval?',
      body: <>You approve these figures: net {money(s.totals.netPaise)} ({DIRECTION_WORDS[s.totals.direction].toLowerCase()}). It is recorded with your name and the time, and any later change to a line clears it.</>,
      confirm: 'Give the HR approval',
    })
    if (a.ok) hr.send()
  }
  const approveSa = async () => {
    if (!s) return
    const a = await ask({
      title: 'Give the final approval?',
      body: <>You approve these figures: net {money(s.totals.netPaise)} ({DIRECTION_WORDS[s.totals.direction].toLowerCase()}). After this the payment can be recorded. It is recorded with your name and the time.</>,
      confirm: 'Give the final approval',
    })
    if (a.ok) sa.send()
  }
  const removeLine = async (l: Line) => {
    const a = await ask({ title: 'Remove this line?', body: <>The line “{l.label}” is removed from the settlement. The history keeps what it was. Confirmations and approvals, if any were made, are cleared.</>, confirm: 'Remove the line', danger: true })
    if (a.ok) { setBusyLine(l.key); lineOp.send({ op: 'remove', key: l.key }) }
  }
  const restoreLine = (l: Line) => { setBusyLine(l.key); lineOp.send({ op: 'restore', key: l.key }) }

  const notFound = q.error instanceof ApiError && q.error.status === 404
  // The figures are prepared, approved and paid by three different people (the Super Admin may do more than one): the server says who may not pay.
  const payWhy = s && s.status === 'approved' && !s.can.pay
    ? (s.approvals.preparedBy?.id === me.id ? 'You prepared these figures, so another HR person or the Super Admin records the payment.' : s.approvals.hr?.by?.id === me.id ? 'You gave the HR approval, so another HR person or the Super Admin records the payment.' : 'You cannot record this payment.')
    : ''
  const editing = Boolean(s?.can.edit)
  // The server's word for a settlement whose payment is recorded is "Paid"; when nothing was paid to the employee it was closed, and the top of the panel says so like the list.
  const statusWords = s ? rowStatusLabel({ status: s.status, statusLabel: s.statusLabel, direction: s.payment?.direction ?? null }) : ''
  return (
    <>
      <Sheet
        open
        className="wrap-anywhere"
        onOpenChange={(o) => !o && !dlg && onClose()}
        title={s ? s.settlementNo : 'Settlement'}
        description={s ? `${who(s.employee)} · ${statusWords}` : notFound ? 'Not found' : q.error ? 'It could not be read' : 'Loading the settlement'}
      >
        {notFound ? (
          <Empty title="Settlement not found" icon={<UserRoundX className="h-6 w-6" />} action={<Button variant="secondary" onClick={onClose}>Close</Button>}>
            There is no such settlement. Check the link, or choose one from the list.
          </Empty>
        ) : q.error && !s ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !s ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the settlement"><Skeleton className="h-8" /><Skeleton className="h-28" /><Skeleton className="h-48" /></div>
        ) : (
          <div className="space-y-6">
            <div ref={top} />
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge status={s.status} label={statusWords} />
                {s.sample && <Badge tone="neutral">Sample data</Badge>}
                <small className="text-xs text-dim">Version {s.version} of the figures</small>
              </div>
              <p className="text-[13px] text-dim">{nextStep(s)}</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="What can be done with this settlement">
                {editing && (
                  <Button size="sm" className="min-h-9" onClick={() => recalc.send()} loading={recalc.pending} disabled={anyPending && !recalc.pending}>
                    <RefreshCw className="h-4 w-4" aria-hidden /> Recalculate
                  </Button>
                )}
                <Button ref={back.handle} size="sm" variant="ghost" className="min-h-9" onClick={read} disabled={q.isFetching} aria-label="Read again (each reading of the settlement is recorded)">
                  <RefreshCw className={q.isFetching ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} aria-hidden /> Read again
                </Button>
                {s.can.cancel && <Button size="sm" variant="ghost" className="min-h-9 text-bad" onClick={() => setDlg({ k: 'cancel' })}><XCircle className="h-4 w-4" aria-hidden /> Cancel the settlement…</Button>}
              </div>
              {editing && <p className="text-xs text-dim">Recalculate takes the computed lines from their sources again. The lines you typed and the figures you changed stay.</p>}
            </div>

            {refused && <Refused message={refused.message} differences={refused.differences} blockers={refused.blockers} onRead={read} canRecalculate={editing} onRecalculate={() => recalc.send()} />}
            {opener.blocked && <BlockedLink link={opener.blocked} onClose={opener.clearBlocked} />}
            {s.status === 'cancelled' && s.cancelled && (
              <Callout tone="bad" title="This settlement was cancelled">
                {s.cancelled.by?.name || 'Someone'} cancelled it on {fmtWhen(s.cancelled.at)}. Reason: {s.cancelled.reason}
                <span className="mt-1 block">The statement, if one was made, was revoked. The history below stays. It can be started again from the resignation.</span>
                <Button size="sm" className="mt-2 min-h-9" onClick={() => restart.send()} loading={restart.pending}><RotateCcw className="h-4 w-4" aria-hidden /> Start it again</Button>
              </Callout>
            )}
            {editing && <Findings s={s} onRecalculate={() => recalc.send()} recalculating={recalc.pending} />}
            <Callout title="Calculated by MangoFlo, decided by people">{s.banner}</Callout>

            <Block title="Totals" id="set-totals"><Totals s={s} /></Block>

            <Block title="The employee and the dates" id="set-facts">
              <Facts>
                <Fact label="Employee">{s.employee ? who(s.employee) : 'A former employee'}{s.employee && <span className="block text-xs font-normal text-dim">{[s.employee.title, s.employee.department, s.employee.branch?.name].filter(Boolean).join(' · ') || ' '}</span>}</Fact>
                <Fact label="Last working day">{fmtDay(s.lastDay)}</Fact>
                <Fact label="Figures worked out">{fmtWhen(s.calcAt)}{s.calcBy ? ` · ${s.calcBy.name}` : ''}</Fact>
                <Fact label="Lines">{plural(s.lines.length, 'line')}</Fact>
              </Facts>
            </Block>

            <LinesBlock
              s={s}
              a={{
                add: (side, topic) => setDlg({ k: 'add', side, topic }),
                change: (line) => setDlg({ k: 'change', line }),
                override: (line) => setDlg({ k: 'override', line }),
                restore: restoreLine,
                remove: (line) => void removeLine(line),
                busy: busyLine,
              }}
            />

            <Block title="The three confirmations" id="set-verify"><Confirmations s={s} onConfirm={(step) => setDlg({ k: 'verify', step })} /></Block>

            <Block title="Approvals" id="set-approve">
              <div className="space-y-2.5">
                {editing && <Blockers s={s} />}
                <Approvals s={s} meId={me.id} superAdmin={me.superAdmin} onHr={() => void approveHr()} onSuperAdmin={() => void approveSa()} pending={hr.pending || sa.pending} />
              </div>
            </Block>

            {(s.status === 'approved' || s.payment) && (
              <Block title="Payment" id="set-payment">
                {s.payment ? (
                  <PaymentDetails s={s} onRetry={() => finance.send()} retrying={finance.pending} />
                ) : (
                  <div className="space-y-2">
                    <p className="text-[13px] text-dim">{s.totals.direction === 'to_employee' ? `MangoFlo records the payment; it does not move money.${s.readiness.length > 0 || s.freshness?.stale ? '' : ' Pay the employee yourself, then record it with its reference and day.'}` : 'Nothing is paid to the employee, and MangoFlo collects nothing. Record the settlement as closed with a reference (a voucher or note number) and a day.'}</p>
                    {(s.readiness.length > 0 || s.freshness?.stale) && <p className="text-xs font-semibold text-warn" id="set-pay-why">The payment cannot be recorded while something is missing or the figures have moved: see the approvals above.</p>}
                    {payWhy && <p className="text-xs font-semibold text-warn" id="set-pay-who">{payWhy}</p>}
                    <Button className="min-h-9" disabled={!s.can.pay || s.readiness.length > 0 || Boolean(s.freshness?.stale)} aria-describedby={payWhy ? 'set-pay-who' : s.readiness.length > 0 || s.freshness?.stale ? 'set-pay-why' : undefined} onClick={() => setDlg({ k: 'payment' })}>
                      <HandCoins className="h-4 w-4" aria-hidden /> Record the payment…
                    </Button>
                  </div>
                )}
              </Block>
            )}

            {(s.status === 'approved' || s.status === 'paid' || s.status === 'released' || s.statement) && (
              <Block title="Statement" id="set-statement">
                <StatementBlock
                  s={s}
                  onMake={() => statement.send()}
                  making={statement.pending}
                  onOpen={() => void opener.open('statement', `/hrms/settlements/${id}/statement/open?mode=view`, 'Statement')}
                  opening={opener.busy === 'statement'}
                />
              </Block>
            )}

            <Block title="The resignation" id="set-case"><CaseLink s={s} /></Block>

            <Block title="History" id="set-history"><History events={s.history} closed={closedUnpaid({ status: s.status, direction: s.payment?.direction ?? null })} /></Block>
          </div>
        )}
      </Sheet>
      {s && dlg?.k === 'add' && <AddLineDialog s={s} side={dlg.side} topic={dlg.topic} onClose={() => setDlg(null)} onDone={done} onStale={stale} />}
      {s && dlg?.k === 'change' && <ChangeLineDialog key={dlg.line.key} s={s} line={dlg.line} onClose={() => setDlg(null)} onDone={done} onStale={stale} />}
      {s && dlg?.k === 'override' && <OverrideDialog key={dlg.line.key} s={s} line={dlg.line} onClose={() => setDlg(null)} onDone={done} onStale={stale} />}
      {s && dlg?.k === 'verify' && <VerifyDialog key={dlg.step.key} s={s} step={dlg.step} onClose={() => setDlg(null)} onDone={done} onStale={stale} />}
      {s && dlg?.k === 'payment' && <PaymentDialog s={s} onClose={() => setDlg(null)} onDone={done} onStale={stale} recheck={recheck} />}
      {s && dlg?.k === 'cancel' && <CancelDialog s={s} onClose={() => setDlg(null)} onDone={done} onStale={stale} />}
    </>
  )
}
