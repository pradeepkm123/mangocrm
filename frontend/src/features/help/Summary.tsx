import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { allowed, type Access } from '@/components/layout/nav'
import { fmtYmd, inr } from '@/lib/utils'

export type Period = 'today' | 'month'

/**
 * GET /assist/summary. A part is present only when the person may open its page (permission,
 * plan feature and record scope are applied by the server); absent parts are simply not shown.
 */
export type Summary = {
  period: Period
  from: string
  to: string
  today: string
  scope: 'own' | 'team' | 'all'
  leads?: { added: number; won: number; followUps: { today: number; overdue: number; laterThisMonth?: number } }
  calls?: { team: boolean; total: number; incoming: number; outgoing: number; missed: number; addedToLeads: number }
  tasks?: { done: number; open: number; overdue: number }
  services?: { opened: number; completed: number; open: number; unassigned: number }
  field?: { team: boolean; visits: number; completed: number; people: number }
  billing?: {
    quotations?: { count: number; value: number }
    invoices?: { count: number; value: number }
    collected?: { count: number; amount: number }
    outstanding?: { count: number; amount: number }
  }
  attendance?: {
    me?: {
      status?: string
      in?: string | null
      out?: string | null
      late?: boolean
      lateMinutes?: number
      leaveType?: string | null
      holiday?: string | null
      pendingRequests?: number
      present?: number
      absent?: number
      leave?: number
      lateDays?: number
      workingDays?: number
    }
    team?: {
      today?: { people: number; in: number; late: number; notIn: number; leave: number; absent: number; off: number }
      month?: { people: number; presentDays: number; absentDays: number; leaveDays: number; lateArrivals: number }
      waiting?: number
    }
  }
}

const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`
const time12 = (hm?: string | null) => {
  if (!hm) return ''
  const [h, m] = hm.split(':').map(Number)
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}
const monthName = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** Today's own attendance in words. */
function myDay(me: NonNullable<NonNullable<Summary['attendance']>['me']>) {
  switch (me.status) {
    case 'present':
    case 'half':
      return `You checked in at ${time12(me.in)}${me.late ? ` — late by ${me.lateMinutes || 0} min` : ''}${me.out ? `, out at ${time12(me.out)}` : ''}${me.status === 'half' ? ' (half day)' : ''}`
    case 'today':
      return 'You haven’t checked in yet'
    case 'leave':
      return `You’re on leave${me.leaveType ? ` (${me.leaveType})` : ''}`
    case 'leave_half':
      return `Half-day leave${me.leaveType ? ` (${me.leaveType})` : ''}${me.in ? `, checked in at ${time12(me.in)}` : ''}`
    case 'holiday':
      return `Holiday${me.holiday ? `: ${me.holiday}` : ''}`
    case 'weekoff':
      return 'Your week off'
    case 'company_leave':
      return 'Leave given by the company'
    case 'absent':
      return 'Marked absent'
    default:
      return null
  }
}

type Row = { label: string; text: ReactNode; to?: string; access?: Access }

export function SummaryCard({ data, at, onNavigate }: { data: Summary; at: string; onNavigate: () => void }) {
  const profile = useAuth((s) => s.profile)
  const month = data.period === 'month'
  const rows: Row[] = []
  const { leads, calls, tasks, services, field, billing, attendance } = data

  if (leads) {
    rows.push({ label: 'Leads', text: `${n(leads.added, 'lead')} added${leads.won ? `, ${leads.won} won` : ''}`, to: '/leads', access: { perm: 'leads.view', feature: 'leads' } })
    const f = leads.followUps
    const parts = [`${f.today} due today`, f.overdue ? `${f.overdue} overdue` : '', month && f.laterThisMonth ? `${f.laterThisMonth} later this month` : ''].filter(Boolean)
    rows.push({ label: 'Follow-ups', text: parts.join(', '), to: '/leads?due=today', access: { perm: 'leads.view', feature: 'leads' } })
  }
  if (calls) {
    rows.push({
      label: calls.team ? 'Calls (your team)' : 'Your calls',
      text: `${n(calls.total, 'call')} — ${calls.outgoing} outgoing, ${calls.incoming} incoming, ${calls.missed} missed${calls.addedToLeads ? `; ${calls.addedToLeads} added to leads` : ''}`,
      to: '/calls?tab=report',
      access: { perm: 'calls.view', feature: 'leads' },
    })
  }
  if (tasks) {
    rows.push({ label: 'Your to-dos', text: `${tasks.done} done, ${tasks.open} open${tasks.overdue ? ` (${tasks.overdue} overdue)` : ''}`, to: '/todo', access: { perm: 'tasks.view' } })
  }
  if (services) {
    rows.push({
      label: 'Service jobs',
      text: `${services.opened} opened, ${services.completed} completed · ${services.open} still open${services.unassigned ? `, ${services.unassigned} not assigned` : ''}`,
      to: '/services',
      access: { perm: 'services.view', feature: 'service' },
    })
  }
  if (field) {
    rows.push({
      label: field.team ? 'Field visits (your team)' : 'Your field visits',
      text: `${n(field.visits, 'visit')}, ${field.completed} checked out${field.team && field.people ? ` · ${n(field.people, 'person', 'people')} out` : ''}`,
      to: '/field-visits',
      access: { perm: ['field.use', 'field.view_team'], feature: 'field' },
    })
  }
  if (billing) {
    const B = { perm: 'billing.view', feature: 'billing' }
    // Billing documents are not split by person: the Billing page shows the whole company's.
    const co = data.scope === 'all' ? '' : ' (whole company)'
    if (billing.quotations) rows.push({ label: `Quotations${co}`, text: `${billing.quotations.count} · ${inr(billing.quotations.value)}`, to: '/billing?tab=quotation', access: B })
    if (billing.invoices) rows.push({ label: `Invoices${co}`, text: `${billing.invoices.count} · ${inr(billing.invoices.value)}`, to: '/billing?tab=invoice', access: B })
    if (billing.collected) {
      const pay = allowed(profile, { perm: 'payments.view' })
      rows.push({ label: `Collected${co}`, text: `${inr(billing.collected.amount)} from ${n(billing.collected.count, 'payment')}`, to: pay ? '/payments' : '/billing?tab=insights', access: pay ? { perm: 'payments.view' } : B })
    }
    if (billing.outstanding) rows.push({ label: co ? 'Still to collect (whole company, all unpaid)' : 'Still to collect (all unpaid)', text: `${inr(billing.outstanding.amount)} on ${n(billing.outstanding.count, 'invoice')}`, to: '/billing?tab=invoice', access: B })
  }
  if (attendance?.me) {
    const me = attendance.me
    const text = month
      ? `${me.present ?? 0} of ${me.workingDays ?? 0} working days present so far · ${me.leave ?? 0} leave · ${n(me.lateDays ?? 0, 'late day')}`
      : myDay(me)
    if (text) rows.push({ label: 'Your attendance', text, to: '/attendance?tab=me', access: { perm: 'attendance.mark', feature: 'attendance' } })
    if (!month && me.pendingRequests) rows.push({ label: 'Your requests', text: `${n(me.pendingRequests, 'request')} waiting for approval`, to: '/attendance?tab=me', access: { perm: 'attendance.mark', feature: 'attendance' } })
  }
  if (attendance?.team) {
    const t = attendance.team
    const TEAM = { perm: ['attendance.view_team', 'attendance.manage'], feature: 'attendance' }
    if (t.today) {
      rows.push({
        label: month ? 'Team today' : 'Team attendance',
        text: `${t.today.in + t.today.late} of ${t.today.people} in${t.today.late ? ` (${t.today.late} late)` : ''}, ${t.today.leave} on leave, ${t.today.notIn} not in yet`,
        to: '/attendance?tab=team',
        access: TEAM,
      })
    }
    if (t.month) {
      rows.push({
        label: 'Team this month',
        text: `${t.month.presentDays} present days, ${t.month.leaveDays} leave days, ${t.month.absentDays} absent days, ${n(t.month.lateArrivals, 'late arrival')}`,
        to: '/attendance?tab=team',
        access: TEAM,
      })
    }
    if (t.waiting !== undefined) {
      rows.push({ label: 'Requests to decide', text: t.waiting ? `${n(t.waiting, 'request')} waiting` : 'None waiting', to: '/attendance?tab=requests', access: { perm: 'leave.approve', feature: 'attendance' } })
    }
  }

  const heading = month ? monthName(data.from) : `Today, ${fmtYmd(data.today)}`
  return (
    <div className="min-w-0">
      <p className="font-extrabold">{heading}</p>
      <p className="text-xs text-faint">
        {data.scope === 'own' ? 'Your own records' : data.scope === 'team' ? 'You and your team' : 'Everyone you can see'} · as of {at}
      </p>
      {rows.length ? (
        <ul className="mt-2 divide-y divide-line">
          {rows.map((r) => {
            const body = (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block text-[12px] font-bold text-dim">{r.label}</span>
                  <span className="block break-words">{r.text}</span>
                </span>
                {r.to && <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden />}
              </>
            )
            return (
              <li key={r.label}>
                {r.to && allowed(profile, r.access || {}) ? (
                  <Link to={r.to} onClick={onNavigate} className="-mx-2 flex items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-hover" aria-label={`${r.label}: ${typeof r.text === 'string' ? r.text : ''}. Open`}>
                    {body}
                  </Link>
                ) : (
                  <div className="flex items-center gap-2 py-1.5">{body}</div>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="mt-2 text-dim">There’s nothing to sum up with your access. Ask me how to do something instead.</p>
      )}
    </div>
  )
}
