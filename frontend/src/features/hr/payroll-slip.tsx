import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, Plus, Printer } from 'lucide-react'
import { get } from '@/lib/api'
import { Button, buttonClass } from '@/components/ui/button'
import { Avatar, Badge, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { cn, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import type { Line, SlipView } from './types'
import { WEEKDAYS, dayLabel } from './ui'
import { GiveAdvanceDialog } from './payroll-advance'

export const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))
export const joinedLabel = (d?: string | null) => (d ? dayLabel(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '')
/** "Role · branch" under a person's name. */
export const roleLine = (e: { title?: string | null; roleName?: string | null; branchName?: string | null }) => [e.title || e.roleName, e.branchName].filter(Boolean).join(' · ')
export const weekOffLabel = (days: number[] = []) => (days.length ? days.map((d) => WEEKDAYS[d]).join(', ') : 'none')

const BASE_EARNINGS = ['salary', 'basic', 'hra', 'allowances']

/** The explanation under "Salary for the month". */
function explain(s: SlipView) {
  const c = s.calc
  if (s.mode === 'monthly') {
    return [
      `Leave ${num(c.leave)} + absent ${num(c.absent)} (${c.freeLeaveDays ?? 0} free)`,
      `Permissions ${c.permissions} (${c.freePermissions ?? 0} free)`,
      `Half days ${c.halfDays}`,
      c.elapsedWorking ? `Present ${num(c.present)} of ${c.elapsedWorking} days` : `Present ${num(c.present)} days`,
      `Week off ${weekOffLabel(c.weeklyOff)}`,
      c.overtimeMinutes ? `Overtime ${num(Math.round(c.overtimeMinutes / 6) / 10)} h` : '',
    ].filter(Boolean).join(' · ')
  }
  const a = s.attendance
  return [`Present ${num(a.present)}`, `Leave ${num(c.leave)}`, `Absent ${num(c.absent)}`, `Half days ${c.halfDays}`, `Paid days ${num(a.paidDays)} of ${a.daysInMonth}`].join(' · ')
}

function Row({ label, value, tone, strong, muted }: { label: React.ReactNode; value: React.ReactNode; tone?: 'bad' | 'ok'; strong?: boolean; muted?: boolean }) {
  return (
    <div className={cn('flex items-baseline gap-3 border-t border-line py-2.5 first:border-t-0', muted && 'text-[12.5px] text-dim', strong && 'font-extrabold')}>
      <span className="min-w-0 flex-1 break-words">{label}</span>
      <span className={cn('shrink-0 tabular-nums', tone === 'bad' && 'text-bad', tone === 'ok' && 'text-ok')}>{value}</span>
    </div>
  )
}

/** The slip itself (dialog and print page). All figures come from the API. */
export function SlipBody({ s, className }: { s: SlipView; className?: string }) {
  const c = s.calc
  const plus: Line[] = s.earnings.filter((l) => !BASE_EARNINGS.includes(l.key))
  const minus: Line[] = s.deductions.filter((l) => l.key !== 'cuts')
  const prorated = c.monthSalary !== c.salary && s.attendance.notJoined > 0
  return (
    <div className={cn('rounded-2xl bg-s2 p-4 sm:p-5 print:rounded-none print:border print:border-line print:bg-white', className)}>
      <div className="mb-3 flex flex-wrap items-start gap-3">
        <Avatar name={s.employee.name} src={s.employee.photoUrl} size="lg" className="print:hidden" />
        <div className="min-w-0 flex-1">
          <b className="block text-[16px] font-extrabold">{s.employee.name}</b>
          <span className="block text-[12.5px] text-dim">
            {[roleLine(s.employee), s.employee.joinDate && `joined ${joinedLabel(s.employee.joinDate)}`, s.employee.employeeCode].filter(Boolean).join(' · ')}
          </span>
        </div>
        <div className="text-right">
          <span className="block text-[11px] font-bold uppercase tracking-wider text-faint">{s.status === 'live' ? (s.inProgress ? 'So far in' : 'Not finalised') : s.status === 'finalised' ? 'Finalised' : 'Draft'}</span>
          <b className="block text-[15px] font-extrabold">{s.label}</b>
        </div>
      </div>
      <div className="text-[13.5px]">
        <Row label="Monthly salary" value={inr(c.salary)} strong />
        {s.mode === 'monthly' ? (
          <Row muted label="Per day (÷30) · half day (÷60)" value={`${inr(c.perDay)} · ${inr(c.halfDay)}`} />
        ) : (
          <Row muted label="Basic · HRA · allowances" value={`${inr(s.structure.basic)} · ${inr(s.structure.hra)} · ${inr(s.structure.allowances)}`} />
        )}
        <Row
          strong
          label={<>Salary for the month{prorated && <span className="font-semibold text-dim"> ({s.attendance.daysInMonth - s.attendance.notJoined} of {s.attendance.daysInMonth} days after joining)</span>}</>}
          value={inr(c.monthSalary)}
        />
        <p className="border-t border-line py-2.5 text-[12.5px] text-dim">{explain(s)}</p>
        <Row label={s.mode === 'monthly' ? 'Leave / permission deductions' : `Loss of pay (${num(s.attendance.lopDays)} days)`} value={c.cuts ? `− ${inr(c.cuts)}` : inr(0)} tone={c.cuts ? 'bad' : undefined} />
        {plus.map((l, i) => <Row key={`p${i}`} label={l.label} value={`+ ${inr(l.amount)}`} tone="ok" />)}
        {minus.map((l, i) => <Row key={`m${i}`} label={l.label} value={`− ${inr(l.amount)}`} tone="bad" />)}
        {(c.employerPf > 0 || c.employerEsi > 0) && (
          <Row muted label="Company also pays (not deducted)" value={[c.employerPf ? `PF ${inr(c.employerPf)}` : '', c.employerEsi ? `ESI ${inr(c.employerEsi)}` : ''].filter(Boolean).join(' · ')} />
        )}
        <div className="mt-1 flex items-baseline gap-3 border-t-2 border-fg pt-3">
          <span className="flex-1 text-[17px] font-extrabold text-ok">Salary to pay</span>
          <b className="text-[22px] font-extrabold tabular-nums text-ok">{inr(s.net)}</b>
        </div>
      </div>
      {s.bank.accountMasked || s.bank.upi ? <p className="mt-2 text-xs text-faint">Paid to {[s.bank.bankName, s.bank.accountMasked, s.bank.ifsc].filter(Boolean).join(' · ') || s.bank.upi}</p> : null}
      {s.status === 'live' && s.inProgress && <p className="mt-3 text-[12.5px] text-dim">Month in progress — this updates as leave, permissions and advances are added.</p>}
      {s.status === 'live' && !s.inProgress && <p className="mt-3 text-[12.5px] text-dim">This month is not finalised yet; the figures follow the latest attendance and advances.</p>}
    </div>
  )
}

/** Print route for one slip (also used by staff for their own). */
export const printPath = (month: string, userId?: string) => `/payroll/print/${month}${userId ? `?user=${userId}` : ''}`

/**
 * Salary slip dialog: a person's month (`month` + `userId`, live while open) or a stored slip by id
 * (links in older notifications).
 */
export function SlipDialog({ month, userId, slipId, onClose }: { month?: string | null; userId?: string | null; slipId?: string | null; onClose: () => void }) {
  const can = useCan()
  const [advance, setAdvance] = useState(false)
  const byPerson = !!(month && userId)
  const q = useQuery({
    queryKey: byPerson ? ['payroll', 'person', month, userId] : ['payroll', 'slip', slipId],
    queryFn: () => get<SlipView>(byPerson ? `/payroll/months/${month}/people/${userId}` : `/payroll/slips/${slipId}`),
    enabled: byPerson || !!slipId,
  })
  if (!byPerson && !slipId) return null
  const s = q.data
  const open = s && s.status !== 'finalised'
  return (
    <>
      <Dialog
        open
        onOpenChange={(o) => !o && onClose()}
        title={s ? s.employee.name : 'Salary slip'}
        description="Salary slip"
        className="max-w-xl"
        footer={
          s && (
            <>
              <Link to={printPath(s.month, s.userId)} className={buttonClass({ variant: 'secondary' })}><Printer className="h-4 w-4" /> Print / PDF</Link>
              {open && can('advances.manage') && <Button variant="secondary" onClick={() => setAdvance(true)}><Plus className="h-4 w-4" /> Give advance</Button>}
              {can('attendance.mark') && (
                <Link to={`/attendance?user=${s.userId}&month=${s.month}`} className={buttonClass({ variant: 'secondary' })}><CalendarDays className="h-4 w-4" /> Attendance</Link>
              )}
            </>
          )
        }
      >
        {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !s ? <SkeletonRows rows={6} /> : (
          <>
            {s.status === 'draft' && <Badge tone="warn" className="mb-3">Draft — figures can change until payroll is finalised</Badge>}
            <SlipBody s={s} />
          </>
        )}
      </Dialog>
      {advance && s && (
        <GiveAdvanceDialog
          people={[{ id: s.userId, label: [s.employee.name, roleLine(s.employee)].filter(Boolean).join(' · ') }]}
          defaultUserId={s.userId}
          onClose={() => setAdvance(false)}
        />
      )}
    </>
  )
}
