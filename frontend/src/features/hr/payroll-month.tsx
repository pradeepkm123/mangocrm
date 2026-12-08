import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bell, Download, Lock, LockOpen, Percent, Plus, Printer, Trash2 } from 'lucide-react'
import { del, download, get, post } from '@/lib/api'
import { cn, fmtDateTime, fmtYmd, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Avatar, Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import type { MonthAdvance, MonthRes, MonthRow } from './types'
import { MonthNav, Stat, currentMonth, monthLabel } from './ui'
import { num, printPath, roleLine } from './payroll-slip'
import { GiveAdvanceDialog } from './payroll-advance'
import { DeductionRatesDialog } from './payroll-rates'

type SendRes = {
  notified: number
  final: boolean
  push: { configured: boolean }
  email: { delivered: boolean; reason?: string; sent?: number; failed?: number } | null
}

const dash = <span className="text-faint">—</span>
const cut = (v: number) => (v ? <span className="font-semibold text-bad">− {inr(v)}</span> : dash)
const plain = (v: number) => (v ? inr(v) : dash)
const count = (v: number) => (v ? num(v) : dash)

function sendSummary(r: SendRes) {
  const push = r.push.configured
    ? 'Push notifications also go to phones and browsers that turned them on.'
    : 'Only in-app notifications went out: push notifications are not set up on the server.'
  if (!r.email) return push
  const email = r.email.delivered
    ? `Email sent to ${r.email.sent}${r.email.failed ? `, ${r.email.failed} failed` : ''}.`
    : r.email.reason === 'SMTP_NOT_CONFIGURED'
      ? 'Email was not sent: outgoing email (SMTP) is not configured on the server.'
      : `Email could not be sent (${r.email.failed} failed).`
  return `${push} ${email}`
}

/** Payroll → Month: everyone's salary for the month so far (or as finalised), advances and actions. */
export function MonthTab({ month, onMonth, onPerson }: { month: string; onMonth: (m: string) => void; onPerson: (userId: string) => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [advance, setAdvance] = useState(false)
  const [rates, setRates] = useState(false)
  const [csvBusy, setCsvBusy] = useState<'' | 'month' | 'bank'>('')
  const q = useQuery({ queryKey: ['payroll', 'month', month], queryFn: () => get<MonthRes>(`/payroll/months/${month}`), refetchOnWindowFocus: true })
  const d = q.data
  const ended = month < currentMonth()
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['payroll'] })
    qc.invalidateQueries({ queryKey: ['attendance'] })
  }
  const act = useMutation({
    mutationFn: ({ path }: { path: 'finalise' | 'reopen'; msg: string }) => post(`/payroll/runs/${month}/${path}`),
    onSuccess: (_d, v) => {
      toast.success(v.msg)
      refresh()
    },
    onError: errMsg,
  })
  const send = useMutation({
    mutationFn: () => post<SendRes>(`/payroll/months/${month}/send-slips`),
    onSuccess: (r) => {
      toast.success(`${r.notified} ${r.notified === 1 ? 'person' : 'people'} notified in the app`, { description: sendSummary(r), duration: 10000 })
      qc.invalidateQueries({ queryKey: ['payroll'] })
    },
    onError: errMsg,
  })
  const removeAdv = useMutation({
    mutationFn: (a: MonthAdvance) => del(`/advances/${a.id}`),
    onSuccess: () => {
      toast.success('Advance deleted')
      qc.invalidateQueries({ queryKey: ['payroll'] })
    },
    onError: errMsg,
  })
  const csv = async (kind: 'month' | 'bank') => {
    setCsvBusy(kind)
    try {
      if (kind === 'month') await download(`/payroll/months/${month}/csv`, `salaries-${month}.csv`)
      else await download(`/payroll/runs/${month}/bank-csv`, `bank-transfer-${month}.csv`)
    } catch (e) {
      errMsg(e)
    } finally {
      setCsvBusy('')
    }
  }
  const final = !!d?.final
  const canSend = d && d.rows.length > 0 && (d.inProgress || final)
  const extraPlus = !!d?.rows.some((r) => r.plus)
  const extraMinus = !!d?.rows.some((r) => r.minus)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <MonthNav month={month} onChange={onMonth} max={currentMonth()} />
        {d?.inProgress && <span className="text-[13px] font-bold text-dim">{d.label} · so far</span>}
        {final && <Badge tone="ok"><Lock className="h-3 w-3" /> Finalised</Badge>}
        {d && ended && !final && <Badge tone="warn">Not finalised</Badge>}
        <span className="flex-1" />
        {d && !final && can('advances.manage') && (
          <Button onClick={() => setAdvance(true)} disabled={!d.rows.length}><Plus className="h-4 w-4" /> Give advance</Button>
        )}
        <Button variant="secondary" onClick={() => setRates(true)}><Percent className="h-4 w-4" /> Deduction rates</Button>
      </div>

      {d && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" loading={csvBusy === 'month'} disabled={!d.rows.length} onClick={() => csv('month')}><Download className="h-4 w-4" /> Download month</Button>
          {d.rows.length > 0 && <Link to={printPath(month)} className={buttonClass({ variant: 'secondary', size: 'sm' })}><Printer className="h-4 w-4" /> Print all slips / PDF</Link>}
          {canSend && (
            <Button
              variant="secondary"
              size="sm"
              loading={send.isPending}
              onClick={async () =>
                (await confirm({
                  title: `Send ${d.label} slips to everyone?`,
                  body: final
                    ? 'Each person gets an in-app notification with a link to their finalised slip, and an email where outgoing email is set up.'
                    : 'Each person gets an in-app notification with their salary so far and a link to their slip.',
                  confirm: 'Send',
                })).ok && send.mutate()
              }
            >
              <Bell className="h-4 w-4" /> {final && d.run?.notifiedAt ? 'Send slips again' : 'Send slips to everyone'}
            </Button>
          )}
          {ended && !final && d.rows.length > 0 && (
            <Button
              size="sm"
              loading={act.isPending}
              onClick={async () =>
                (await confirm({
                  title: `Finalise ${d.label}?`,
                  body: 'Slips are worked out one last time and the month is locked: attendance corrections, leave decisions, holidays, bonuses and advances for this month are blocked until it is reopened. Staff can then see their slips.',
                  confirm: 'Finalise',
                })).ok && act.mutate({ path: 'finalise', msg: `${d.label} finalised` })
              }
            >
              <Lock className="h-4 w-4" /> Finalise
            </Button>
          )}
          {final && (
            <>
              <Button variant="secondary" size="sm" loading={csvBusy === 'bank'} onClick={() => csv('bank')}><Download className="h-4 w-4" /> Bank transfer CSV</Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={act.isPending}
                onClick={async () =>
                  (await confirm({ title: `Reopen ${d.label}?`, body: 'Staff stop seeing these slips until you finalise again, and the month can be edited.', confirm: 'Reopen', danger: true })).ok &&
                  act.mutate({ path: 'reopen', msg: `${d.label} reopened` })
                }
              >
                <LockOpen className="h-4 w-4" /> Reopen
              </Button>
            </>
          )}
        </div>
      )}

      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows /> : (
        <>
          {ended && !final && d.rows.length > 0 && (
            <p className="rounded-xl bg-warn-d px-3 py-2 text-[13px] text-warn">{d.label} has ended. Finalise it to lock the figures, send slips and download the bank transfer file.</p>
          )}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
            <Stat label="Salaries" value={inr(d.totals.salary)} sub={`${d.totals.people} ${d.totals.people === 1 ? 'person' : 'people'}`} />
            <Stat label="Leave / permission cuts" value={d.totals.cuts ? `− ${inr(d.totals.cuts)}` : inr(0)} color={d.totals.cuts ? 'var(--bad)' : undefined} />
            <Stat label="Advances" value={d.totals.advance ? `− ${inr(d.totals.advance)}` : inr(0)} color={d.totals.advance ? 'var(--bad)' : undefined} />
            <Stat label="Petrol advances" value={d.totals.petrol ? `− ${inr(d.totals.petrol)}` : inr(0)} color={d.totals.petrol ? 'var(--bad)' : undefined} />
            <Stat label="PF · ESI · PT · TDS" value={inr(d.totals.statutory)} />
            <Stat
              label="Net to pay"
              value={inr(d.totals.net)}
              color="var(--ok)"
              sub={[d.totals.plus ? `+ ${inr(d.totals.plus)} overtime & bonus` : '', d.totals.minus ? `− ${inr(d.totals.minus)} other` : ''].filter(Boolean).join(' · ') || undefined}
            />
          </div>
          {d.run && (d.run.finalisedAt || d.run.notifiedAt) && (
            <p className="text-xs text-faint">
              {d.run.finalisedAt && `Finalised ${fmtDateTime(d.run.finalisedAt)}${d.run.finalisedByName ? ` by ${d.run.finalisedByName}` : ''}`}
              {d.run.notifiedAt && ` · slips sent ${fmtDateTime(d.run.notifiedAt)}`}
            </p>
          )}

          <Panel pad={false} title={`Salaries · ${d.label}${d.inProgress ? ' · so far' : ''}`}>
            {!d.rows.length ? (
              <div className="p-5">
                <Empty title="Nobody is on payroll yet">Set a monthly salary for each person in Team → Edit member (or under “Salary & bank”).</Empty>
              </div>
            ) : (
              <PeopleTable rows={d.rows} totals={d.totals} extraPlus={extraPlus} extraMinus={extraMinus} onPerson={onPerson} />
            )}
          </Panel>

          <Panel pad={false} title={`Advances · ${d.label}`}>
            {!d.advances.length ? (
              <p className="px-5 py-4 text-[13px] text-dim">No advances taken from {d.label} salaries.</p>
            ) : (
              <ul className="divide-y divide-line">
                {d.advances.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                    <Avatar name={a.user.name} src={a.user.photoUrl} size="sm" />
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-[13.5px]">{a.user.name}</b>
                      <span className="block break-words text-xs text-dim">
                        {[`Given ${fmtYmd(a.givenOn)}`, a.ref?.label, a.note, a.createdByName && `by ${a.createdByName}`, a.thisMonth !== a.amount && `${inr(a.thisMonth)} of ${inr(a.amount)} this month (${inr(a.perMonth)} a month from ${monthLabel(a.startMonth)})`].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <Badge tone={a.kind === 'petrol' ? 'info' : 'accent'}>{a.kind === 'petrol' ? 'Petrol' : 'Advance'}</Badge>
                    <b className="w-24 text-right tabular-nums">{cut(a.thisMonth)}</b>
                    {can('advances.manage') && !final && !a.locked ? (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete advance for ${a.user.name}`}
                        disabled={removeAdv.isPending}
                        onClick={async () =>
                          (await confirm({ title: 'Delete this advance?', body: `${a.user.name} · ${inr(a.amount)} given ${fmtYmd(a.givenOn)}. Use this for an advance entered by mistake.`, confirm: 'Delete', danger: true })).ok && removeAdv.mutate(a)
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    ) : <span className="w-10" />}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <p className="text-[12.5px] text-dim">
            Each person’s free leave days, free permissions, overtime pay, PF / ESI / PT and TDS are set in{' '}
            {can('team.edit') ? <Link to="/team" className="font-bold text-accent hover:underline">Team → Edit member</Link> : 'Team → Edit member'}.
            Leave and absent days beyond the free days cut one day’s salary each (monthly salary ÷ 30); permissions beyond the free ones and half days cut half a day (÷ 60).
            Advances come off the salary of the month they are given. Days before someone joined are not paid.
          </p>

          {d.missing.length > 0 && (
            <Panel title={`Not on payroll (${d.missing.length})`}>
              <p className="mb-2 text-[13px] text-dim">These active members have no salary set, so they have no slip.</p>
              <div className="flex flex-wrap gap-1.5">{d.missing.map((p) => <Badge key={p.id}>{p.name}</Badge>)}</div>
            </Panel>
          )}
        </>
      )}
      {advance && d && (
        <GiveAdvanceDialog
          people={d.rows.map((r) => ({ id: r.userId, label: [r.name, roleLine(r)].filter(Boolean).join(' · ') }))}
          onClose={() => setAdvance(false)}
        />
      )}
      {rates && <DeductionRatesDialog onClose={() => setRates(false)} />}
    </div>
  )
}

function PeopleTable({ rows, totals, extraPlus, extraMinus, onPerson }: { rows: MonthRow[]; totals: MonthRes['totals']; extraPlus: boolean; extraMinus: boolean; onPerson: (id: string) => void }) {
  const th = 'px-2 py-2 text-right'
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[920px] text-[13px]">
        <thead>
          <tr className="border-b border-line text-left text-[11px] font-bold uppercase tracking-wider text-faint">
            <th className="px-4 py-2">Person</th>
            <th className={th}>Salary</th>
            <th className={th}>Leave</th>
            <th className={th}>Perm.</th>
            <th className={th}>Absent</th>
            <th className={th}>Cuts</th>
            <th className={th}>Advance</th>
            <th className={th}>Petrol</th>
            <th className={th}>PF/ESI/PT/TDS</th>
            {extraPlus && <th className={th}>Overtime &amp; bonus</th>}
            {extraMinus && <th className={th}>Other cuts</th>}
            <th className="px-4 py-2 text-right">Net</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.userId} className="cursor-pointer hover:bg-hover" onClick={() => onPerson(r.userId)}>
              <td className="px-4 py-2.5">
                <button type="button" className="flex items-center gap-2.5 text-left" onClick={(e) => { e.stopPropagation(); onPerson(r.userId) }}>
                  <Avatar name={r.name} src={r.photoUrl} size="sm" />
                  <span className="min-w-0">
                    <b className="block truncate">{r.name}</b>
                    <span className="block truncate text-xs text-dim">{roleLine(r) || (r.joinDate ? `Joined ${fmtYmd(r.joinDate)}` : '')}</span>
                  </span>
                </button>
              </td>
              <td className="px-2 py-2.5 text-right tabular-nums">
                {inr(r.salary)}
                {r.monthSalary !== r.salary && <span className="block text-[11px] text-faint">{inr(r.monthSalary)} after joining</span>}
              </td>
              <td className="px-2 py-2.5 text-right tabular-nums">{count(r.leave)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{count(r.permissions)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">
                {count(r.absent)}
                {r.halfDays > 0 && <span className="block text-[11px] text-faint">+ {r.halfDays} half day{r.halfDays === 1 ? '' : 's'}</span>}
              </td>
              <td className="px-2 py-2.5 text-right tabular-nums">{cut(r.cuts)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{cut(r.advance)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{cut(r.petrol)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{plain(r.statutory)}</td>
              {extraPlus && <td className="px-2 py-2.5 text-right tabular-nums">{r.plus ? <span className="font-semibold text-ok">+ {inr(r.plus)}</span> : dash}</td>}
              {extraMinus && <td className="px-2 py-2.5 text-right tabular-nums">{cut(r.minus)}</td>}
              <td className={cn('px-4 py-2.5 text-right font-extrabold tabular-nums', r.net > 0 ? 'text-fg' : 'text-faint')}>{inr(r.net)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-line font-extrabold">
            <td className="px-4 py-2.5">Total · {totals.people}</td>
            <td className="px-2 py-2.5 text-right tabular-nums">{inr(totals.salary)}</td>
            <td colSpan={3} />
            <td className="px-2 py-2.5 text-right tabular-nums">{cut(totals.cuts)}</td>
            <td className="px-2 py-2.5 text-right tabular-nums">{cut(totals.advance)}</td>
            <td className="px-2 py-2.5 text-right tabular-nums">{cut(totals.petrol)}</td>
            <td className="px-2 py-2.5 text-right tabular-nums">{plain(totals.statutory)}</td>
            {extraPlus && <td className="px-2 py-2.5 text-right tabular-nums text-ok">+ {inr(totals.plus)}</td>}
            {extraMinus && <td className="px-2 py-2.5 text-right tabular-nums">{cut(totals.minus)}</td>}
            <td className="px-4 py-2.5 text-right tabular-nums text-ok">{inr(totals.net)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}
