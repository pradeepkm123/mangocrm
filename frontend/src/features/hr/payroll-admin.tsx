import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { del, get, patch, post, put, qs } from '@/lib/api'
import { fmtYmd, inr, toRupees, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg, usePeople } from '../shared'
import type { Adjustment, Advance, HrProfile, PayRules, PersonRef, RunRes } from './types'
import { MonthNav, currentMonth, monthLabel, personOf, useServerErrors } from './ui'

type EmployeeRow = { user: PersonRef & { email?: string }; profile: HrProfile | null }
const useEmployees = () => useQuery({ queryKey: ['payroll', 'employees'], queryFn: () => get<EmployeeRow[]>('/payroll/employees') })
const r2 = (v: string) => Math.round((Number(v) || 0) * 100) / 100

// ---------- Salary structure and bank ----------
export function Employees() {
  const q = useEmployees()
  const [edit, setEdit] = useState<EmployeeRow | null>(null)
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows />
  const withSalary = q.data.filter((e) => e.profile?.salary.gross).length
  return (
    <Panel pad={false} title={`${withSalary} of ${q.data.length} members on payroll`}>
      <ul className="divide-y divide-line">
        {q.data.map((e) => {
          const p = e.profile
          const flags = p ? [p.salary.pfEnabled && 'PF', p.salary.esiEnabled && 'ESI', p.salary.ptEnabled && 'PT', p.salary.tds > 0 && 'TDS'].filter(Boolean) : []
          return (
            <li key={e.user.id}>
              <button type="button" className="flex w-full flex-wrap items-center gap-3 px-5 py-3 text-left hover:bg-hover" onClick={() => setEdit(e)}>
                <Avatar name={e.user.name} />
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[13.5px]">{e.user.name}{p?.employeeCode && <span className="font-semibold text-faint"> · {p.employeeCode}</span>}</b>
                  <span className="block truncate text-xs text-dim">
                    {p?.bank.accountMasked ? `${p.bank.bankName || 'Bank'} ${p.bank.accountMasked}` : p?.bank.upi || 'No bank details'}
                    {p?.joinDate && ` · joined ${fmtYmd(p.joinDate)} ${p.joinDate.slice(0, 4)}`}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-1">
                  {flags.map((f) => <Badge key={String(f)}>{f}</Badge>)}
                  {p?.salary.gross ? <b className="ml-1 text-[13.5px] tabular-nums">{inr(p.salary.gross)}</b> : <Badge tone="warn">No salary set</Badge>}
                </span>
                <Pencil className="h-4 w-4 text-faint" aria-hidden />
              </button>
            </li>
          )
        })}
      </ul>
      {edit && <EmployeeDialog row={edit} onClose={() => setEdit(null)} />}
    </Panel>
  )
}

function EmployeeDialog({ row, onClose }: { row: EmployeeRow; onClose: () => void }) {
  const qc = useQueryClient()
  const p = row.profile
  const s = p?.salary
  const [f, setF] = useState({
    employeeCode: p?.employeeCode || '',
    joinDate: p?.joinDate || '',
    dob: p?.dob || '',
    basic: toRupees(s?.basic || 0),
    hra: toRupees(s?.hra || 0),
    allowances: toRupees(s?.allowances || 0),
    tds: toRupees(s?.tds || 0),
    pfEnabled: s?.pfEnabled ?? true,
    pfCapped: s?.pfCapped ?? true,
    esiEnabled: s?.esiEnabled ?? false,
    ptEnabled: s?.ptEnabled ?? true,
    accountName: p?.bank.accountName || '',
    bankName: p?.bank.bankName || '',
    accountNumber: '',
    removeAccount: false,
    ifsc: p?.bank.ifsc || '',
    branch: p?.bank.branch || '',
    upi: p?.bank.upi || '',
  })
  const [split, setSplit] = useState('')
  const { errors, onError } = useServerErrors()
  const gross = r2(f.basic) + r2(f.hra) + r2(f.allowances)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const applySplit = () => {
    const g = r2(split)
    if (!g) return
    const basic = Math.round(g * 0.5)
    const hra = Math.round(g * 0.2)
    setF({ ...f, basic: String(basic), hra: String(hra), allowances: String(Math.round((g - basic - hra) * 100) / 100) })
  }
  const save = useMutation({
    mutationFn: () =>
      put(`/payroll/employees/${row.user.id}`, {
        employeeCode: f.employeeCode,
        joinDate: f.joinDate,
        dob: f.dob,
        salary: { basic: r2(f.basic), hra: r2(f.hra), allowances: r2(f.allowances), tds: r2(f.tds), pfEnabled: f.pfEnabled, pfCapped: f.pfCapped, esiEnabled: f.esiEnabled, ptEnabled: f.ptEnabled },
        bank: {
          accountName: f.accountName,
          bankName: f.bankName,
          ifsc: f.ifsc,
          branch: f.branch,
          upi: f.upi,
          ...(f.removeAccount ? { accountNumber: '' } : f.accountNumber ? { accountNumber: f.accountNumber.replace(/\s/g, '') } : {}),
        },
      }),
    onSuccess: () => {
      toast.success(`Saved ${row.user.name}`)
      qc.invalidateQueries({ queryKey: ['payroll'] })
      onClose()
    },
    onError,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={row.user.name}
      description="Salary structure, statutory deductions and bank details. Changes apply when payroll is next run."
      className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="emp-form" type="submit" loading={save.isPending}>Save</Button></>}
    >
      <form id="emp-form" className="space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Employee code" error={errors.employeeCode}><Input value={f.employeeCode} onChange={set('employeeCode')} maxLength={30} /></Field>
          <Field label="Joining date" error={errors.joinDate} hint="Days before it are unpaid"><Input type="date" value={f.joinDate} onChange={set('joinDate')} /></Field>
          <Field label="Date of birth" error={errors.dob}><Input type="date" value={f.dob} max={ymd()} onChange={set('dob')} /></Field>
        </div>
        <fieldset className="space-y-3">
          <legend className="mb-2 text-[13.5px] font-extrabold">Monthly salary (₹)</legend>
          <div className="flex flex-wrap items-end gap-2 rounded-xl bg-s2 p-2.5">
            <Field label="Split a monthly gross" className="w-40"><Input type="number" min={0} step="0.01" value={split} onChange={(e) => setSplit(e.target.value)} /></Field>
            <Button variant="secondary" disabled={!r2(split)} onClick={applySplit}>Split 50 / 20 / 30</Button>
            <span className="pb-2 text-xs text-faint">Basic 50%, HRA 20%, allowances 30%. Adjust below.</span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label="Basic" error={errors['salary.basic']}><Input type="number" min={0} step="0.01" value={f.basic} onChange={set('basic')} /></Field>
            <Field label="HRA" error={errors['salary.hra']}><Input type="number" min={0} step="0.01" value={f.hra} onChange={set('hra')} /></Field>
            <Field label="Allowances" error={errors['salary.allowances']}><Input type="number" min={0} step="0.01" value={f.allowances} onChange={set('allowances')} /></Field>
            <Field label="TDS a month" error={errors['salary.tds']}><Input type="number" min={0} step="0.01" value={f.tds} onChange={set('tds')} /></Field>
          </div>
          <p className="text-[13px]">Monthly gross: <b>{inr(Math.round(gross * 100), { decimals: true })}</b></p>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <Checkbox checked={f.pfEnabled} onChange={(v) => setF({ ...f, pfEnabled: v })} label="Provident fund (PF)" />
            {f.pfEnabled && <Checkbox checked={f.pfCapped} onChange={(v) => setF({ ...f, pfCapped: v })} label="PF on capped wage" />}
            <Checkbox checked={f.esiEnabled} onChange={(v) => setF({ ...f, esiEnabled: v })} label="ESI (when under the limit)" />
            <Checkbox checked={f.ptEnabled} onChange={(v) => setF({ ...f, ptEnabled: v })} label="Professional tax" />
          </div>
        </fieldset>
        <fieldset className="space-y-3">
          <legend className="mb-2 text-[13.5px] font-extrabold">Bank details</legend>
          <div className="grid gap-3 sm:grid-cols-2">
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
      </form>
    </Dialog>
  )
}

// ---------- One-off bonus / deduction / reimbursement ----------
const KIND_LABEL: Record<Adjustment['kind'], string> = { bonus: 'Bonus', deduction: 'Deduction', reimbursement: 'Reimbursement', advance_recovery: 'Advance recovery' }

export function Adjustments() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [month, setMonth] = useState(currentMonth())
  const emps = useEmployees()
  const q = useQuery({ queryKey: ['payroll', 'adjustments', month], queryFn: () => get<Adjustment[]>(`/payroll/adjustments${qs({ month })}`) })
  const run = useQuery({ queryKey: ['payroll', 'run', month], queryFn: () => get<RunRes>(`/payroll/runs/${month}`) })
  const locked = run.data?.run?.status === 'finalised'
  const [f, setF] = useState({ userId: '', kind: 'bonus' as 'bonus' | 'deduction' | 'reimbursement', amount: '', reason: '' })
  const { errors, onError, clear } = useServerErrors()
  const add = useMutation({
    mutationFn: () => post('/payroll/adjustments', { ...f, month, amount: r2(f.amount) }),
    onSuccess: () => {
      toast.success('Added. It is included the next time payroll is run for this month.')
      setF({ ...f, amount: '', reason: '' })
      clear()
      qc.invalidateQueries({ queryKey: ['payroll'] })
    },
    onError,
  })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/payroll/adjustments/${id}`),
    onSuccess: () => {
      toast.success('Removed')
      qc.invalidateQueries({ queryKey: ['payroll'] })
    },
    onError: errMsg,
  })
  const people = (emps.data || []).filter((e) => e.profile?.salary.gross)
  return (
    <div className="grid gap-4 lg:grid-cols-[360px_minmax(0,1fr)]">
      <Panel title="Add to a month">
        <div className="mb-3"><MonthNav month={month} onChange={setMonth} /></div>
        {locked ? <p className="text-[13px] text-dim">{monthLabel(month)} is finalised. Reopen it under “Monthly payroll” to add or remove items.</p> : (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); add.mutate() }}>
            <Field label="Employee" error={errors.userId}>
              <Select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}>
                <option value="">Choose…</option>
                {people.map((e) => <option key={e.user.id} value={e.user.id}>{e.user.name}</option>)}
              </Select>
            </Field>
            <Field label="Type">
              <Segmented value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={[{ value: 'bonus', label: 'Bonus' }, { value: 'reimbursement', label: 'Reimburse' }, { value: 'deduction', label: 'Deduct' }]} />
            </Field>
            <Field label="Amount (₹)" error={errors.amount}><Input type="number" min={0} step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
            <Field label="Reason (shown on the slip)" error={errors.reason}><Textarea rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={300} /></Field>
            <Button type="submit" loading={add.isPending} disabled={!f.userId || !r2(f.amount)}><Plus className="h-4 w-4" /> Add</Button>
          </form>
        )}
      </Panel>
      <Panel pad={false} title={`${monthLabel(month)} · ${q.data?.length ?? ''} items`}>
        {q.error ? <div className="p-5"><ErrorState error={q.error} onRetry={q.refetch} /></div> : !q.data ? <div className="p-5"><SkeletonRows /></div> : !q.data.length ? <div className="p-5"><Empty title="Nothing added for this month" /></div> : (
          <ul className="divide-y divide-line">
            {q.data.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <span className="min-w-0 flex-1">
                  <b className="block text-[13.5px]">{personOf(a.userId).name}</b>
                  <span className="block break-words text-xs text-dim">{a.reason}{a.ref?.label ? ` · ${a.ref.label}` : ''}</span>
                </span>
                <Badge tone={a.kind === 'bonus' || a.kind === 'reimbursement' ? 'ok' : 'bad'}>{KIND_LABEL[a.kind]}</Badge>
                <b className="w-24 text-right tabular-nums">{a.kind === 'bonus' || a.kind === 'reimbursement' ? '+' : '−'}{inr(a.amount, { decimals: true })}</b>
                {a.kind !== 'advance_recovery' && !locked ? (
                  <Button size="icon" variant="ghost" aria-label={`Remove ${KIND_LABEL[a.kind].toLowerCase()} for ${personOf(a.userId).name}`} disabled={remove.isPending} onClick={async () => (await confirm({ title: 'Remove this item?', body: a.reason, confirm: 'Remove', danger: true })).ok && remove.mutate(a.id)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                ) : <span className="w-9" />}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}

// ---------- Salary advances ----------
type AdvRes = { items: Advance[]; balances: { user: PersonRef; outstanding: number; advances: number }[] }

export function Advances() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [status, setStatus] = useState<'open' | 'all'>('open')
  const [edit, setEdit] = useState<Advance | 'new' | null>(null)
  const q = useQuery({ queryKey: ['payroll', 'advances', status], queryFn: () => get<AdvRes>(`/advances${qs({ status: status === 'open' ? 'open' : undefined })}`) })
  const change = useMutation({
    mutationFn: ({ a, body }: { a: Advance; body: Record<string, unknown>; msg: string }) => patch(`/advances/${a.id}`, body),
    onSuccess: (_d, v) => {
      toast.success(v.msg)
      qc.invalidateQueries({ queryKey: ['payroll'] })
    },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: (a: Advance) => del(`/advances/${a.id}`),
    onSuccess: () => {
      toast.success('Advance deleted')
      qc.invalidateQueries({ queryKey: ['payroll'] })
    },
    onError: errMsg,
  })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented value={status} onChange={setStatus} options={[{ value: 'open', label: 'Still recovering' }, { value: 'all', label: 'All advances' }]} />
        <span className="flex-1" />
        <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Give advance</Button>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-2">
            {!q.data.items.length ? <Empty title={status === 'open' ? 'No advances being recovered' : 'No advances yet'}>An advance is recovered from salary each month when payroll runs.</Empty> : q.data.items.map((a) => {
              const person = personOf(a.userId)
              const pct = a.amount ? Math.min(100, Math.round((100 * (a.recovered + a.scheduled)) / a.amount)) : 0
              return (
                <div key={a.id} className="rounded-2xl border border-line p-3">
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <b className="block text-[13.5px]">{person.name} · {inr(a.amount)}</b>
                      <span className="block text-xs text-dim">Given {fmtYmd(a.givenOn)} {a.givenOn.slice(0, 4)} · {inr(a.perMonth)} a month from {monthLabel(a.startMonth)}</span>
                    </div>
                    <Badge tone={a.status === 'active' ? 'info' : a.status === 'paused' ? 'warn' : 'neutral'} className="capitalize">{a.status}</Badge>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-s2" role="progressbar" aria-label="Recovered so far" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                    <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
                  </div>
                  <p className="mt-1.5 text-xs text-dim">
                    {inr(a.recovered)} recovered{a.scheduled ? ` · ${inr(a.scheduled)} in draft payroll` : ''} · <b className="text-fg">{inr(a.outstanding)} outstanding</b>
                    {a.writtenOff ? ` · ${inr(a.writtenOff)} written off` : ''}
                  </p>
                  {a.note && <p className="mt-1 break-words text-xs text-faint">{a.note}</p>}
                  {a.recoveries.length > 0 && <p className="mt-1 text-xs text-faint">{a.recoveries.map((r) => `${r.label}: ${inr(r.amount)}${r.final ? '' : ' (draft)'}`).join(' · ')}</p>}
                  {a.status !== 'cancelled' && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button size="sm" variant="secondary" onClick={() => setEdit(a)}>Change plan</Button>
                      <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ a, body: { status: a.status === 'paused' ? 'active' : 'paused' }, msg: a.status === 'paused' ? 'Recovery resumed' : 'Recovery paused' })}>
                        {a.status === 'paused' ? 'Resume' : 'Pause'}
                      </Button>
                      <Button size="sm" variant="ghost" disabled={change.isPending} onClick={async () => (await confirm({ title: 'Stop recovering this advance?', body: `${inr(a.outstanding)} still outstanding will be written off. Recoveries already in finalised payroll stay.`, confirm: 'Write off the rest', danger: true })).ok && change.mutate({ a, body: { status: 'cancelled' }, msg: 'Advance closed' })}>
                        Write off
                      </Button>
                      {!a.recovered && (
                        <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={async () => (await confirm({ title: 'Delete this advance?', body: 'Use this only for an advance entered by mistake. Draft recoveries are removed too.', confirm: 'Delete', danger: true })).ok && remove.mutate(a)}>
                          Delete
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          <Panel title="Outstanding by person">
            {!q.data.balances.length ? <p className="text-[13px] text-dim">Nothing outstanding.</p> : (
              <ul className="divide-y divide-line">
                {q.data.balances.map((b) => (
                  <li key={b.user.id} className="flex items-center gap-2 py-2 text-[13px]">
                    <span className="min-w-0 flex-1 truncate">{b.user.name}{b.advances > 1 && <span className="text-faint"> · {b.advances} advances</span>}</span>
                    <b className="tabular-nums">{inr(b.outstanding)}</b>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
      {edit && <AdvanceDialog advance={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  )
}

function AdvanceDialog({ advance, onClose }: { advance: Advance | null; onClose: () => void }) {
  const qc = useQueryClient()
  const people = usePeople()
  const [f, setF] = useState({
    userId: advance ? personOf(advance.userId).id : '',
    amount: advance ? toRupees(advance.amount) : '',
    givenOn: advance?.givenOn || ymd(),
    perMonth: advance ? toRupees(advance.perMonth) : '',
    startMonth: advance?.startMonth || currentMonth(),
    note: advance?.note || '',
  })
  const { errors, onError } = useServerErrors()
  const save = useMutation({
    mutationFn: () =>
      advance
        ? patch(`/advances/${advance.id}`, { perMonth: r2(f.perMonth), startMonth: f.startMonth, note: f.note })
        : post('/advances', { userId: f.userId, amount: r2(f.amount), givenOn: f.givenOn, perMonth: r2(f.perMonth), startMonth: f.startMonth, note: f.note }),
    onSuccess: () => {
      toast.success(advance ? 'Recovery plan updated' : 'Advance recorded; the employee has been notified')
      qc.invalidateQueries({ queryKey: ['payroll'] })
      onClose()
    },
    onError,
  })
  const months = r2(f.perMonth) ? Math.ceil(r2(f.amount) / r2(f.perMonth)) : 0
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={advance ? 'Change recovery plan' : 'Give a salary advance'}
      description="Recoveries are deducted when payroll runs for each month from the start month."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="adv-form" type="submit" loading={save.isPending}>Save</Button></>}
    >
      <form id="adv-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Field label="Employee" error={errors.userId}>
          <Select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })} disabled={!!advance}>
            <option value="">Choose…</option>
            {advance && !people.data?.some((p) => p.id === f.userId) && <option value={f.userId}>{personOf(advance.userId).name}</option>}
            {(people.data || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount (₹)" error={errors.amount}><Input type="number" min={0} step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} disabled={!!advance} /></Field>
          <Field label="Given on" error={errors.givenOn}><Input type="date" value={f.givenOn} onChange={(e) => setF({ ...f, givenOn: e.target.value })} disabled={!!advance} /></Field>
          <Field label="Recover each month (₹)" error={errors.perMonth} hint={months ? `About ${months} month${months === 1 ? '' : 's'}` : undefined}><Input type="number" min={0} step="0.01" value={f.perMonth} onChange={(e) => setF({ ...f, perMonth: e.target.value })} /></Field>
          <Field label="Start from" error={errors.startMonth}><Input type="month" value={f.startMonth} onChange={(e) => setF({ ...f, startMonth: e.target.value })} /></Field>
        </div>
        <Field label="Note" error={errors.note}><Textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={300} /></Field>
      </form>
    </Dialog>
  )
}

// ---------- PF / ESI / PT rates ----------
export function Rates() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['payroll', 'settings'], queryFn: () => get<PayRules>('/payroll/settings') })
  const [f, setF] = useState<{ pfRate: string; pfWageCap: string; esiRate: string; esiLimit: string; ptSlabs: { upTo: string; amount: string }[] } | null>(null)
  const { errors, onError } = useServerErrors()
  const load = (r: PayRules) => setF({ pfRate: String(r.pfRate), pfWageCap: toRupees(r.pfWageCap), esiRate: String(r.esiRate), esiLimit: toRupees(r.esiLimit), ptSlabs: r.ptSlabs.map((s) => ({ upTo: s.upTo == null ? '' : toRupees(s.upTo), amount: toRupees(s.amount) })) })
  useEffect(() => {
    if (q.data && !f) load(q.data)
  }, [q.data, f])
  const save = useMutation({
    mutationFn: () =>
      put<PayRules>('/payroll/settings', {
        pfRate: Number(f!.pfRate),
        pfWageCap: r2(f!.pfWageCap),
        esiRate: Number(f!.esiRate),
        esiLimit: r2(f!.esiLimit),
        ptSlabs: f!.ptSlabs.map((s) => ({ upTo: s.upTo === '' ? null : r2(s.upTo), amount: r2(s.amount) })),
      }),
    onSuccess: (r) => {
      toast.success('Rates saved. They apply the next time payroll is run.')
      load(r)
      qc.invalidateQueries({ queryKey: ['payroll'] })
    },
    onError,
  })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!f) return <SkeletonRows />
  const setSlab = (i: number, v: Partial<{ upTo: string; amount: string }>) => setF({ ...f, ptSlabs: f.ptSlabs.map((s, j) => (j === i ? { ...s, ...v } : s)) })
  return (
    <form className="grid gap-4 lg:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <Panel title="Provident fund and ESI">
        <div className="grid grid-cols-2 gap-3">
          <Field label="PF rate (% of basic)" error={errors.pfRate}><Input type="number" min={0} max={100} step="0.01" value={f.pfRate} onChange={(e) => setF({ ...f, pfRate: e.target.value })} /></Field>
          <Field label="PF wage cap (₹ basic)" error={errors.pfWageCap} hint="Used for people on capped PF"><Input type="number" min={0} step="1" value={f.pfWageCap} onChange={(e) => setF({ ...f, pfWageCap: e.target.value })} /></Field>
          <Field label="ESI rate (% of gross)" error={errors.esiRate}><Input type="number" min={0} max={10} step="0.01" value={f.esiRate} onChange={(e) => setF({ ...f, esiRate: e.target.value })} /></Field>
          <Field label="ESI gross limit (₹)" error={errors.esiLimit} hint="No ESI above this gross"><Input type="number" min={0} step="1" value={f.esiLimit} onChange={(e) => setF({ ...f, esiLimit: e.target.value })} /></Field>
        </div>
        <p className="mt-3 text-xs text-faint">Employee share only. PF is rounded to the rupee; ESI is rounded up.</p>
      </Panel>
      <Panel title="Professional tax slabs (monthly earned)" actions={<Button size="sm" variant="secondary" onClick={() => setF({ ...f, ptSlabs: [...f.ptSlabs, { upTo: '', amount: '0' }] })}><Plus className="h-4 w-4" /> Add slab</Button>}>
        <div className="space-y-2">
          {f.ptSlabs.map((s, i) => (
            <div key={i} className="flex items-end gap-2">
              <Field label={i === 0 ? 'Earned up to (₹) — blank for “and above”' : undefined} className="min-w-0 flex-1"><Input type="number" min={0} step="0.01" value={s.upTo} onChange={(e) => setSlab(i, { upTo: e.target.value })} aria-label="Earned up to" placeholder="and above" /></Field>
              <Field label={i === 0 ? 'Tax (₹)' : undefined} className="w-28"><Input type="number" min={0} step="0.01" value={s.amount} onChange={(e) => setSlab(i, { amount: e.target.value })} aria-label="Tax" /></Field>
              <Button size="icon" variant="ghost" aria-label="Remove slab" disabled={f.ptSlabs.length <= 1} onClick={() => setF({ ...f, ptSlabs: f.ptSlabs.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
        {Object.entries(errors).find(([k]) => k.startsWith('ptSlabs')) && <p className="mt-2 text-xs font-semibold text-bad" role="alert">{Object.entries(errors).find(([k]) => k.startsWith('ptSlabs'))![1]}</p>}
        <p className="mt-3 text-xs text-faint">Set these to your state’s current half-yearly slabs, divided per month.</p>
      </Panel>
      <div className="flex gap-2 lg:col-span-2">
        <Button type="submit" loading={save.isPending}>Save rates</Button>
        <Button variant="ghost" onClick={() => q.data && load(q.data)}>Discard changes</Button>
      </div>
    </form>
  )
}
