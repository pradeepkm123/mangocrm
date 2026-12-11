import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Wallet } from 'lucide-react'
import { get, put } from '@/lib/api'
import { inr, toRupees, ymd } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select } from '@/components/ui/form'
import { ErrorState, SkeletonRows } from '@/components/ui/misc'
import type { HrProfile, PayRulesPerson, SalaryMode, TdsMode } from './types'
import { useServerErrors } from './ui'

type EmployeeRes = { user: { id: string; name: string; title?: string; email?: string }; profile: HrProfile | null; defaults: PayRulesPerson }

const r2 = (v: string) => Math.round((Number(v) || 0) * 100) / 100
const whole = (v: string) => Math.max(0, Math.round(Number(v) || 0))

/**
 * Salary, per-person pay rules, statutory deductions and salary bank account for one member.
 * Shown in Team → Edit member and Payroll → Salary & bank; only to people with payroll.manage.
 * It saves on its own (PUT /payroll/employees/:id), separately from the member details.
 * `hideDob`: the date of birth is edited elsewhere on the page (Team → Edit member), so it is neither shown nor sent.
 */
export function MemberPayRules({ userId, onSaved, hideDob }: { userId: string; onSaved?: () => void; hideDob?: boolean }) {
  const profile = useAuth((s) => s.profile)
  const show = allowed(profile, { perm: 'payroll.manage', feature: 'attendance' })
  const q = useQuery({ queryKey: ['payroll', 'employee', userId], queryFn: () => get<EmployeeRes>(`/payroll/employees/${userId}`), enabled: show })
  if (!show) return null
  return (
    <section className="mt-5 border-t border-line pt-4" aria-label="Salary and pay rules">
      <h3 className="mb-0.5 flex items-center gap-2 text-[14px] font-extrabold"><Wallet className="h-4 w-4 text-accent" /> Salary &amp; pay rules</h3>
      <p className="mb-3 text-xs text-faint">Used by Payroll. Saved separately from the member details.</p>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={4} /> : <PayForm key={userId} data={q.data} onSaved={onSaved} hideDob={hideDob} />}
    </section>
  )
}

function PayForm({ data, onSaved, hideDob }: { data: EmployeeRes; onSaved?: () => void; hideDob?: boolean }) {
  const qc = useQueryClient()
  const p = data.profile
  const s = p?.salary
  const rules = p?.rules || data.defaults
  const [f, setF] = useState({
    mode: (s?.gross ? s.mode : 'monthly') as SalaryMode,
    monthly: s?.monthly ? toRupees(s.monthly) : s?.gross && s.mode === 'monthly' ? toRupees(s.gross) : '',
    basic: toRupees(s?.basic || 0),
    hra: toRupees(s?.hra || 0),
    allowances: toRupees(s?.allowances || 0),
    employeeCode: p?.employeeCode || '',
    joinDate: p?.joinDate || '',
    dob: p?.dob || '',
    freeLeaveDays: String(rules.freeLeaveDays),
    freePermissions: String(rules.freePermissions),
    overtimePerHour: rules.overtimePerHour ? toRupees(rules.overtimePerHour) : '',
    pfEnabled: s?.pfEnabled ?? false,
    pfCapped: s?.pfCapped ?? true,
    esiEnabled: s?.esiEnabled ?? false,
    ptEnabled: s?.ptEnabled ?? false,
    tdsMode: (s?.tdsMode || 'none') as TdsMode,
    tds: s?.tdsMode === 'fixed' ? toRupees(s.tds) : '',
    accountName: p?.bank.accountName || '',
    bankName: p?.bank.bankName || '',
    accountNumber: '',
    removeAccount: false,
    ifsc: p?.bank.ifsc || '',
    branch: p?.bank.branch || '',
    upi: p?.bank.upi || '',
  })
  const { errors, onError } = useServerErrors()
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const monthlyPaise = Math.round(r2(f.monthly) * 100)
  const gross = f.mode === 'monthly' ? monthlyPaise : Math.round((r2(f.basic) + r2(f.hra) + r2(f.allowances)) * 100)
  const save = useMutation({
    mutationFn: () => {
      const flags = { pfEnabled: f.pfEnabled, pfCapped: f.pfCapped, esiEnabled: f.esiEnabled, ptEnabled: f.ptEnabled, tdsMode: f.tdsMode, tds: f.tdsMode === 'fixed' ? r2(f.tds) : 0 }
      return put(`/payroll/employees/${data.user.id}`, {
        employeeCode: f.employeeCode,
        joinDate: f.joinDate,
        ...(hideDob ? {} : { dob: f.dob }),
        salary: f.mode === 'monthly' ? { mode: 'monthly', monthly: r2(f.monthly), ...flags } : { mode: 'structured', basic: r2(f.basic), hra: r2(f.hra), allowances: r2(f.allowances), ...flags },
        rules: { freeLeaveDays: whole(f.freeLeaveDays), freePermissions: whole(f.freePermissions), overtimePerHour: r2(f.overtimePerHour) },
        bank: {
          accountName: f.accountName,
          bankName: f.bankName,
          ifsc: f.ifsc,
          branch: f.branch,
          upi: f.upi,
          ...(f.removeAccount ? { accountNumber: '' } : f.accountNumber ? { accountNumber: f.accountNumber.replace(/\s/g, '') } : {}),
        },
      })
    },
    onSuccess: () => {
      toast.success(`Salary and pay rules saved for ${data.user.name}`, { description: 'This month’s payroll updates straight away; finalised months are not changed.' })
      setF((x) => ({ ...x, accountNumber: '', removeAccount: false }))
      qc.invalidateQueries({ queryKey: ['payroll'] })
      onSaved?.()
    },
    onError,
  })
  return (
    <div className="space-y-4">
      <Field label="Salary type">
        <Segmented value={f.mode} onChange={(mode) => setF({ ...f, mode })} options={[{ value: 'monthly', label: 'Monthly salary' }, { value: 'structured', label: 'Basic + HRA + allowances' }]} />
      </Field>
      {f.mode === 'monthly' ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Monthly salary (₹)" error={errors['salary.monthly']} hint={monthlyPaise ? `Per day ${inr(Math.round(monthlyPaise / 3000) * 100)} (÷30) · half day ${inr(Math.round(monthlyPaise / 6000) * 100)} (÷60)` : undefined}>
            <Input type="number" min={0} step="1" inputMode="numeric" value={f.monthly} onChange={set('monthly')} />
          </Field>
          <Field label="Joining date" error={errors.joinDate} hint="Days before it are not paid"><Input type="date" value={f.joinDate} onChange={set('joinDate')} /></Field>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Basic (₹)" error={errors['salary.basic']}><Input type="number" min={0} step="0.01" value={f.basic} onChange={set('basic')} /></Field>
            <Field label="HRA (₹)" error={errors['salary.hra']}><Input type="number" min={0} step="0.01" value={f.hra} onChange={set('hra')} /></Field>
            <Field label="Allowances (₹)" error={errors['salary.allowances']}><Input type="number" min={0} step="0.01" value={f.allowances} onChange={set('allowances')} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <p className="self-center text-[13px]">Monthly gross: <b>{inr(gross)}</b></p>
            <Field label="Joining date" error={errors.joinDate} hint="Days before it are not paid"><Input type="date" value={f.joinDate} onChange={set('joinDate')} /></Field>
          </div>
        </>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Employee code" error={errors.employeeCode}><Input value={f.employeeCode} onChange={set('employeeCode')} maxLength={30} /></Field>
        {!hideDob && <Field label="Date of birth" error={errors.dob}><Input type="date" value={f.dob} max={ymd()} onChange={set('dob')} /></Field>}
      </div>

      <fieldset className="space-y-3">
        <legend className="mb-1 text-[13px] font-extrabold">Pay rules</legend>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Free leave / absent days" error={errors['rules.freeLeaveDays']} hint="a month"><Input type="number" min={0} max={31} step="1" value={f.freeLeaveDays} onChange={set('freeLeaveDays')} /></Field>
          <Field label="Free permissions" error={errors['rules.freePermissions']} hint="a month"><Input type="number" min={0} max={31} step="1" value={f.freePermissions} onChange={set('freePermissions')} /></Field>
          <Field label="Overtime pay / hour (₹)" error={errors['rules.overtimePerHour']} hint="blank = no overtime"><Input type="number" min={0} step="1" value={f.overtimePerHour} onChange={set('overtimePerHour')} /></Field>
        </div>
        <p className="text-xs text-faint">Each extra leave or absent day cuts a day’s salary (÷30); each extra permission or half day cuts half a day (÷60). Shift and week off come from attendance settings.</p>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-1 text-[13px] font-extrabold">Deductions</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          <Checkbox checked={f.pfEnabled} onChange={(v) => setF({ ...f, pfEnabled: v })} label="PF" />
          {f.pfEnabled && <Checkbox checked={f.pfCapped} onChange={(v) => setF({ ...f, pfCapped: v })} label="PF on capped wage" />}
          <Checkbox checked={f.esiEnabled} onChange={(v) => setF({ ...f, esiEnabled: v })} label="ESI (when under the limit)" />
          <Checkbox checked={f.ptEnabled} onChange={(v) => setF({ ...f, ptEnabled: v })} label="Professional tax" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="TDS" error={errors['salary.tdsMode']}>
            <Select value={f.tdsMode} onChange={(e) => setF({ ...f, tdsMode: e.target.value as TdsMode })}>
              <option value="none">None</option>
              <option value="new">Estimate — new regime</option>
              <option value="old">Estimate — old regime</option>
              <option value="fixed">Fixed amount a month</option>
            </Select>
          </Field>
          {f.tdsMode === 'fixed' && (
            <Field label="TDS a month (₹)" error={errors['salary.tds']}><Input type="number" min={0} step="1" value={f.tds} onChange={set('tds')} /></Field>
          )}
        </div>
        {(f.tdsMode === 'new' || f.tdsMode === 'old') && <p className="text-xs text-faint">Estimated from salary × 12 with the standard deduction and this year’s slabs, spread over 12 months. Please confirm with your accountant.</p>}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-1 text-[13px] font-extrabold">Salary bank account</legend>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Account holder name" error={errors['bank.accountName']}><Input value={f.accountName} onChange={set('accountName')} maxLength={120} /></Field>
          <Field label="Bank" error={errors['bank.bankName']}><Input value={f.bankName} onChange={set('bankName')} maxLength={120} /></Field>
          <Field label="Account number" error={errors['bank.accountNumber']} hint={p?.bank.accountMasked ? `Saved: ${p.bank.accountMasked}. Leave blank to keep it.` : 'Stored encrypted; only the last 4 digits are shown.'}>
            <Input value={f.accountNumber} onChange={set('accountNumber')} inputMode="numeric" autoComplete="off" disabled={f.removeAccount} placeholder={p?.bank.accountMasked || ''} />
          </Field>
          <Field label="IFSC" error={errors['bank.ifsc']}><Input value={f.ifsc} onChange={(e) => setF({ ...f, ifsc: e.target.value.toUpperCase() })} maxLength={11} /></Field>
          <Field label="Branch" error={errors['bank.branch']}><Input value={f.branch} onChange={set('branch')} maxLength={120} /></Field>
          <Field label="UPI ID" error={errors['bank.upi']}><Input value={f.upi} onChange={set('upi')} placeholder="name@bank" /></Field>
        </div>
        {p?.bank.accountMasked && <Checkbox checked={f.removeAccount} onChange={(v) => setF({ ...f, removeAccount: v })} label="Remove the saved account number" />}
      </fieldset>

      <div className="flex justify-end">
        <Button variant="dark" loading={save.isPending} onClick={() => save.mutate()}>Save salary &amp; pay rules</Button>
      </div>
    </div>
  )
}
