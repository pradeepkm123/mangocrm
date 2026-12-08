import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Printer } from 'lucide-react'
import { ApiError, get } from '@/lib/api'
import { fmtYmd, inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { buttonClass } from '@/components/ui/button'
import { Badge, Empty, ErrorState, KV, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import type { Advance, HrProfile, SlipRow, SlipView } from './types'
import { MonthNav, Tabs, currentMonth, monthLabel } from './ui'
import { SlipBody, SlipDialog, num, printPath } from './payroll-slip'
import { MonthTab } from './payroll-month'
import { Adjustments, Advances, Employees } from './payroll-admin'

type Tab = 'month' | 'employees' | 'adjustments' | 'advances' | 'mine'
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/

export default function PayrollPage() {
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const manage = can('payroll.manage')
  const tabs: { value: Tab; label: string; show: boolean }[] = [
    { value: 'month', label: 'Month', show: manage },
    { value: 'employees', label: 'Salary & bank', show: manage },
    { value: 'adjustments', label: 'Bonus & deductions', show: manage },
    { value: 'advances', label: 'Advances', show: can('advances.manage') },
    { value: 'mine', label: 'My salary', show: can('payroll.self') },
  ]
  const visible = tabs.filter((t) => t.show)
  const asked = sp.get('tab') === 'run' ? 'month' : (sp.get('tab') as Tab | null)
  const tab = visible.find((t) => t.value === asked)?.value || visible[0]?.value || 'mine'
  const now = currentMonth()
  const m = sp.get('month')
  const month = m && MONTH_RE.test(m) && m <= now ? m : now
  const setParams = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(next)) (v ? p.set(k, v) : p.delete(k))
    setSp(p, { replace: true })
  }
  const setMonth = (v: string) => setParams({ month: v === now ? null : v })
  return (
    <div className="page-in">
      <PageHeader
        kicker="HR"
        title={manage ? 'Payroll' : 'My Salary'}
        subtitle={manage ? 'Salaries from attendance, leave and permissions, advances, PF · ESI · PT · TDS and salary slips' : 'Your salary so far this month, past slips and advances'}
      />
      {visible.length > 1 && <Tabs value={tab} onChange={(t) => setParams({ tab: t === visible[0].value ? null : t, person: null })} items={visible} />}
      {tab === 'month' && <MonthTab month={month} onMonth={setMonth} onPerson={(id) => setParams({ person: id })} />}
      {tab === 'employees' && <Employees />}
      {tab === 'adjustments' && <Adjustments />}
      {tab === 'advances' && <Advances />}
      {tab === 'mine' && <MineTab month={month} onMonth={setMonth} />}
      {manage && sp.get('person') && <SlipDialog month={month} userId={sp.get('person')} onClose={() => setParams({ person: null })} />}
      {sp.get('slip') && <SlipDialog slipId={sp.get('slip')} onClose={() => setParams({ slip: null })} />}
    </div>
  )
}

type MyRes = { slips: (SlipRow & { label: string })[]; profile: HrProfile | null; currentMonth: string }

/** My salary: this month so far (or a finalised month), past slips, salary details and advances. */
function MineTab({ month, onMonth }: { month: string; onMonth: (m: string) => void }) {
  const me = useAuth((s) => s.profile?.user.id)
  const my = useQuery({ queryKey: ['payroll', 'my'], queryFn: () => get<MyRes>('/payroll/my') })
  const slip = useQuery({
    queryKey: ['payroll', 'person', month, me],
    queryFn: () => get<SlipView>(`/payroll/months/${month}/people/${me}`),
    enabled: !!me,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    refetchOnWindowFocus: true,
  })
  const adv = useQuery({ queryKey: ['payroll', 'advances', 'mine'], queryFn: () => get<{ items: Advance[]; outstanding: number }>('/advances/my') })
  const p = my.data?.profile
  const s = p?.salary
  const missing = slip.error instanceof ApiError && slip.error.status === 404
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <MonthNav month={month} onChange={onMonth} max={currentMonth()} />
          <span className="flex-1" />
          {slip.data && <Link to={printPath(month, me)} className={buttonClass({ variant: 'secondary', size: 'sm' })}><Printer className="h-4 w-4" /> Print / PDF</Link>}
        </div>
        {missing ? (
          <Panel><Empty title={(slip.error as ApiError).message}>Slips for past months appear here once payroll for the month is finalised.</Empty></Panel>
        ) : slip.error ? <ErrorState error={slip.error} onRetry={slip.refetch} /> : !slip.data ? <SkeletonRows rows={8} /> : <SlipBody s={slip.data} />}
        <Panel title="Past salary slips" pad={false}>
          {my.error ? <div className="p-5"><ErrorState error={my.error} onRetry={my.refetch} /></div> : !my.data ? <div className="p-5"><SkeletonRows rows={3} /></div> : !my.data.slips.length ? (
            <p className="px-5 py-4 text-[13px] text-dim">No finalised slips yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {my.data.slips.map((x) => (
                <li key={x.id}>
                  <button type="button" className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-hover" onClick={() => onMonth(x.month)} aria-current={x.month === month ? 'true' : undefined}>
                    <span className="min-w-0 flex-1">
                      <b className="block text-[13.5px]">{x.label}</b>
                      <span className="text-xs text-dim">{num(x.attendance.paidDays)} of {x.attendance.daysInMonth} days paid</span>
                    </span>
                    {x.month === month && <Badge tone="accent">Showing</Badge>}
                    <b className="tabular-nums">{inr(x.net)}</b>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      <div className="space-y-4">
        <Panel title="My salary">
          {my.error ? <ErrorState error={my.error} onRetry={my.refetch} /> : !my.data ? <SkeletonRows rows={3} /> : !p || !s?.gross ? <p className="text-[13px] text-dim">Your salary has not been set up yet. Ask HR or your admin.</p> : (
            <dl className="grid grid-cols-2 gap-3">
              <KV k="Monthly salary" v={inr(s.gross)} />
              {s.mode === 'monthly' ? <KV k="Per day · half day" v={`${inr(Math.round(s.gross / 3000) * 100)} · ${inr(Math.round(s.gross / 6000) * 100)}`} /> : <KV k="Basic · HRA" v={`${inr(s.basic)} · ${inr(s.hra)}`} />}
              <KV k="Free leave days" v={`${p.rules.freeLeaveDays} a month`} />
              <KV k="Free permissions" v={`${p.rules.freePermissions} a month`} />
              <KV k="Deductions" v={[s.pfEnabled && 'PF', s.esiEnabled && 'ESI', s.ptEnabled && 'PT', s.tdsMode !== 'none' && 'TDS'].filter(Boolean).join(', ') || 'None'} />
              <KV k="Salary account" v={p.bank.accountMasked ? `${p.bank.bankName || 'Bank'} ${p.bank.accountMasked}` : p.bank.upi || 'Not set'} />
            </dl>
          )}
        </Panel>
        <Panel title="My advances">
          {adv.error ? <ErrorState error={adv.error} onRetry={adv.refetch} /> : !adv.data ? <SkeletonRows rows={2} /> : !adv.data.items.length ? <p className="text-[13px] text-dim">No advances.</p> : (
            <div className="space-y-3">
              <KV k="Still to come off salary" v={inr(adv.data.outstanding)} />
              {adv.data.items.map((a) => (
                <div key={a.id} className="rounded-xl border border-line p-2.5 text-[13px]">
                  <div className="flex items-center gap-2">
                    <b className="flex-1">{inr(a.amount)}</b>
                    <Badge tone={a.kind === 'petrol' ? 'info' : 'accent'}>{a.kind === 'petrol' ? 'Petrol' : 'Advance'}</Badge>
                    {a.status !== 'active' && <Badge className="capitalize">{a.status}</Badge>}
                  </div>
                  <span className="block text-xs text-dim">
                    Given {fmtYmd(a.givenOn)} · {a.perMonth >= a.amount ? `from the ${monthLabel(a.startMonth)} salary` : `${inr(a.perMonth)} a month from ${monthLabel(a.startMonth)}`}
                    {a.outstanding ? ` · ${inr(a.outstanding)} still to come off` : ''}
                  </span>
                  {(a.ref?.label || a.note) && <span className="block break-words text-xs text-faint">{[a.ref?.label, a.note].filter(Boolean).join(' · ')}</span>}
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
  )
}
