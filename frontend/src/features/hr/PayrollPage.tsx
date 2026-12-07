import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bell, Calculator, Download, Lock, LockOpen, RefreshCw } from 'lucide-react'
import { download, get, post } from '@/lib/api'
import { fmtDateTime, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Badge, Empty, ErrorState, KV, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import type { Advance, HrProfile, RunRes, SlipRow } from './types'
import { MonthNav, Stat, Tabs, addMonths, currentMonth } from './ui'
import { SlipDialog } from './payroll-slip'
import { Adjustments, Advances, Employees, Rates } from './payroll-admin'

type Tab = 'run' | 'employees' | 'adjustments' | 'advances' | 'rates' | 'mine'

export default function PayrollPage() {
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const manage = can('payroll.manage')
  const tabs: { value: Tab; label: string; show: boolean }[] = [
    { value: 'run', label: 'Monthly payroll', show: manage },
    { value: 'employees', label: 'Salary & bank', show: manage },
    { value: 'adjustments', label: 'Bonus & deductions', show: manage },
    { value: 'advances', label: 'Advances', show: can('advances.manage') },
    { value: 'rates', label: 'PF, ESI & PT', show: manage },
    { value: 'mine', label: 'My salary', show: can('payroll.self') },
  ]
  const visible = tabs.filter((t) => t.show)
  const asked = sp.get('tab') as Tab | null
  const tab = visible.find((t) => t.value === asked)?.value || visible[0]?.value || 'mine'
  const slip = sp.get('slip')
  const setParams = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(next)) (v ? p.set(k, v) : p.delete(k))
    setSp(p, { replace: true })
  }
  return (
    <div className="page-in">
      <PageHeader kicker="HR" title={manage ? 'Payroll' : 'My Salary'} subtitle={manage ? 'Salary from attendance, statutory deductions, advances and salary slips' : 'Your salary slips, structure and advances'} />
      {visible.length > 1 && <Tabs value={tab} onChange={(t) => setParams({ tab: t === visible[0].value ? null : t })} items={visible} />}
      {tab === 'run' && <RunTab onSlip={(id) => setParams({ slip: id })} />}
      {tab === 'employees' && <Employees />}
      {tab === 'adjustments' && <Adjustments />}
      {tab === 'advances' && <Advances />}
      {tab === 'rates' && <Rates />}
      {tab === 'mine' && <MineTab onSlip={(id) => setParams({ slip: id })} />}
      <SlipDialog id={slip} onClose={() => setParams({ slip: null })} />
    </div>
  )
}

const days = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

function SlipTable({ slips, onSlip }: { slips: SlipRow[]; onSlip: (id: string) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[680px] text-[13px]">
        <thead>
          <tr className="border-y border-line text-left text-[11px] font-bold uppercase tracking-wider text-faint">
            <th className="px-4 py-2">Employee</th>
            <th className="px-2 py-2 text-right">Paid days</th>
            <th className="px-2 py-2 text-right">Loss of pay</th>
            <th className="px-2 py-2 text-right">Earned</th>
            <th className="px-2 py-2 text-right">Additions</th>
            <th className="px-2 py-2 text-right">Deductions</th>
            <th className="px-4 py-2 text-right">Net pay</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {slips.map((s) => (
            <tr key={s.id} className="cursor-pointer hover:bg-hover" onClick={() => onSlip(s.id)}>
              <td className="px-4 py-2.5">
                <button type="button" className="text-left" onClick={(e) => { e.stopPropagation(); onSlip(s.id) }}>
                  <b className="block">{s.employee.name}</b>
                  <span className="text-xs text-dim">{[s.employee.employeeCode, s.employee.title].filter(Boolean).join(' · ') || `Gross ${inr(s.structureGross)}`}</span>
                </button>
              </td>
              <td className="px-2 py-2.5 text-right">{days(s.attendance.paidDays)}<span className="text-faint">/{s.attendance.daysInMonth}</span></td>
              <td className={`px-2 py-2.5 text-right ${s.attendance.lopDays ? 'font-bold text-bad' : ''}`}>{days(s.attendance.lopDays)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{inr(s.earned)}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{s.additions ? inr(s.additions) : '—'}</td>
              <td className="px-2 py-2.5 text-right tabular-nums">{inr(s.totalDeductions)}</td>
              <td className="px-4 py-2.5 text-right font-extrabold tabular-nums">{inr(s.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function RunTab({ onSlip }: { onSlip: (id: string) => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [month, setMonth] = useState(() => addMonths(currentMonth(), -1))
  const [csvBusy, setCsvBusy] = useState(false)
  const q = useQuery({ queryKey: ['payroll', 'run', month], queryFn: () => get<RunRes>(`/payroll/runs/${month}`) })
  const done = (msg: string) => {
    toast.success(msg)
    qc.invalidateQueries({ queryKey: ['payroll'] })
    qc.invalidateQueries({ queryKey: ['attendance'] })
  }
  const act = useMutation({
    mutationFn: ({ path }: { path: string; msg: string }) => (path === 'run' ? post<RunRes>('/payroll/runs', { month }) : post(`/payroll/runs/${month}/${path}`)),
    onSuccess: (_d, v) => done(v.msg),
    onError: errMsg,
  })
  const notify = useMutation({
    mutationFn: () => post<{ notified: number; email: { delivered: boolean; reason?: string; sent?: number; failed?: number } }>(`/payroll/runs/${month}/notify`),
    onSuccess: (r) => {
      toast.success(`${r.notified} people notified in the app`, {
        description: r.email.delivered ? `Email sent to ${r.email.sent}${r.email.failed ? `, ${r.email.failed} failed` : ''}.` : r.email.reason === 'SMTP_NOT_CONFIGURED' ? 'Email was not sent: outgoing email (SMTP) is not configured on the server.' : `Email could not be sent (${r.email.failed} failed).`,
        duration: 9000,
      })
      qc.invalidateQueries({ queryKey: ['payroll'] })
    },
    onError: errMsg,
  })
  const bankCsv = async () => {
    setCsvBusy(true)
    try {
      await download(`/payroll/runs/${month}/bank-csv`, `bank-transfer-${month}.csv`)
    } catch (e) {
      errMsg(e)
    } finally {
      setCsvBusy(false)
    }
  }
  const d = q.data
  const run = d?.run
  const final = run?.status === 'finalised'
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <MonthNav month={month} onChange={setMonth} max={currentMonth()} />
        {run && <Badge tone={final ? 'ok' : 'warn'}>{final ? <><Lock className="h-3 w-3" /> Finalised</> : 'Draft'}</Badge>}
        <span className="flex-1" />
        {d && !final && (
          <Button loading={act.isPending && act.variables?.path === 'run'} disabled={act.isPending} variant={run ? 'secondary' : 'primary'} onClick={() => act.mutate({ path: 'run', msg: run ? 'Recomputed from the latest attendance' : 'Payroll computed' })}>
            {run ? <RefreshCw className="h-4 w-4" /> : <Calculator className="h-4 w-4" />} {run ? 'Recompute' : 'Run payroll'}
          </Button>
        )}
        {d && run && !final && (
          <Button
            disabled={act.isPending || !d.slips.length}
            loading={act.isPending && act.variables?.path === 'finalise'}
            onClick={async () => (await confirm({ title: `Finalise ${d.label}?`, body: 'Slips are recomputed one last time and the month is locked: attendance corrections, leave decisions, holidays and adjustments for this month are blocked until it is reopened. Staff can then see their slips.', confirm: 'Finalise' })).ok && act.mutate({ path: 'finalise', msg: `${d.label} finalised` })}
          >
            <Lock className="h-4 w-4" /> Finalise
          </Button>
        )}
        {final && (
          <>
            <Button loading={notify.isPending} onClick={() => notify.mutate()}><Bell className="h-4 w-4" /> {run?.notifiedAt ? 'Notify again' : 'Send slips to staff'}</Button>
            <Button variant="secondary" loading={csvBusy} onClick={bankCsv}><Download className="h-4 w-4" /> Bank transfer CSV</Button>
            <Button
              variant="ghost"
              disabled={act.isPending}
              onClick={async () => (await confirm({ title: `Reopen ${d!.label}?`, body: 'Staff stop seeing these slips until you finalise again, and the month can be edited.', confirm: 'Reopen', danger: true })).ok && act.mutate({ path: 'reopen', msg: `${d!.label} reopened` })}
            >
              <LockOpen className="h-4 w-4" /> Reopen
            </Button>
          </>
        )}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows /> : (
        <>
          {d.inProgress && !final && <p className="rounded-xl bg-warn-d px-3 py-2 text-[13px] text-warn">{d.label} is still in progress. Days after today count as paid; recompute at month end before finalising.</p>}
          {run && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
              <Stat label="Employees" value={run.totals.employees} />
              <Stat label="Monthly gross" value={inr(run.totals.gross)} />
              <Stat label="Earned" value={inr(run.totals.earned)} sub="after loss of pay" />
              <Stat label="PF, ESI, PT, TDS" value={inr(run.totals.statutory)} />
              <Stat label="Bonus & reimbursements" value={inr(run.totals.adjustmentsPlus)} />
              <Stat label="Deductions & advances" value={inr(run.totals.adjustmentsMinus)} />
              <Stat label="Net pay" value={inr(run.totals.net)} color="var(--accent)" />
            </div>
          )}
          {run && (
            <p className="text-xs text-faint">
              {run.computedAt && `Computed ${fmtDateTime(run.computedAt)}`}
              {run.finalisedAt && ` · finalised ${fmtDateTime(run.finalisedAt)}${run.finalisedByName ? ` by ${run.finalisedByName}` : ''}`}
              {run.notifiedAt && ` · staff notified ${fmtDateTime(run.notifiedAt)}`}
            </p>
          )}
          <Panel pad={false} title={run ? `Salary slips · ${d.label}` : undefined}>
            {!run ? (
              <div className="p-5"><Empty title={`Payroll for ${d.label} has not been run`}>Running payroll reads attendance, approved leave, holidays, bonuses, deductions and advance recoveries for the month. You can recompute as often as you like until you finalise.</Empty></div>
            ) : !d.slips.length ? (
              <div className="p-5"><Empty title="No salary slips">Set salary structures under “Salary & bank”, then recompute.</Empty></div>
            ) : <SlipTable slips={d.slips} onSlip={onSlip} />}
          </Panel>
          {d.missing.length > 0 && (
            <Panel title={`Not on payroll (${d.missing.length})`}>
              <p className="mb-2 text-[13px] text-dim">These active members have no salary structure, so no slip is made for them.</p>
              <div className="flex flex-wrap gap-1.5">{d.missing.map((p) => <Badge key={p.id}>{p.name}</Badge>)}</div>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}

type MyRes = { slips: (SlipRow & { label: string })[]; profile: HrProfile | null }

function MineTab({ onSlip }: { onSlip: (id: string) => void }) {
  const q = useQuery({ queryKey: ['payroll', 'my'], queryFn: () => get<MyRes>('/payroll/my') })
  const adv = useQuery({ queryKey: ['payroll', 'advances', 'mine'], queryFn: () => get<{ items: Advance[]; outstanding: number }>('/advances/my') })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows />
  const p = q.data.profile
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <Panel title="Salary slips" pad={false}>
        {!q.data.slips.length ? <div className="p-5"><Empty title="No salary slips yet">Slips appear here once payroll for a month is finalised.</Empty></div> : (
          <ul className="divide-y divide-line">
            {q.data.slips.map((s) => (
              <li key={s.id}>
                <button type="button" className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-hover" onClick={() => onSlip(s.id)}>
                  <span className="min-w-0 flex-1">
                    <b className="block text-[13.5px]">{s.label}</b>
                    <span className="text-xs text-dim">{days(s.attendance.paidDays)} of {s.attendance.daysInMonth} days paid{s.attendance.lopDays ? ` · ${days(s.attendance.lopDays)} loss of pay` : ''}</span>
                  </span>
                  <b className="tabular-nums">{inr(s.net)}</b>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <div className="space-y-4">
        <Panel title="My salary structure">
          {!p || !p.salary.gross ? <p className="text-[13px] text-dim">Your salary structure has not been set up yet. Ask HR or your admin.</p> : (
            <dl className="grid grid-cols-2 gap-3">
              <KV k="Monthly gross" v={inr(p.salary.gross)} />
              <KV k="Basic" v={inr(p.salary.basic)} />
              <KV k="HRA" v={inr(p.salary.hra)} />
              <KV k="Allowances" v={inr(p.salary.allowances)} />
              <KV k="Deductions" v={[p.salary.pfEnabled && 'PF', p.salary.esiEnabled && 'ESI', p.salary.ptEnabled && 'PT', p.salary.tds && 'TDS'].filter(Boolean).join(', ') || 'None'} />
              <KV k="Salary account" v={p.bank.accountMasked ? `${p.bank.bankName || 'Bank'} ${p.bank.accountMasked}` : p.bank.upi || 'Not set'} />
            </dl>
          )}
        </Panel>
        <Panel title="My advances">
          {adv.error ? <ErrorState error={adv.error} onRetry={adv.refetch} /> : !adv.data ? <SkeletonRows rows={2} /> : !adv.data.items.length ? <p className="text-[13px] text-dim">No salary advances.</p> : (
            <div className="space-y-3">
              <KV k="Still to be recovered" v={inr(adv.data.outstanding)} />
              {adv.data.items.map((a) => (
                <div key={a.id} className="rounded-xl border border-line p-2.5 text-[13px]">
                  <div className="flex items-center gap-2">
                    <b className="flex-1">{inr(a.amount)}</b>
                    <Badge tone={a.status === 'active' ? 'info' : 'neutral'} className="capitalize">{a.status}</Badge>
                  </div>
                  <span className="text-xs text-dim">{inr(a.perMonth)} a month from salary · {inr(a.recovered)} recovered{a.outstanding ? ` · ${inr(a.outstanding)} left` : ''}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
  )
}
