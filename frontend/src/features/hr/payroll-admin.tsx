import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { del, get, patch, post, qs } from '@/lib/api'
import { fmtYmd, inr, toRupees } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import type { Adjustment, Advance, HrProfile, MonthRes, PersonRef } from './types'
import { MonthNav, currentMonth, monthLabel, personOf, useServerErrors } from './ui'
import { MemberPayRules } from './MemberPayRules'
import { GiveAdvanceDialog } from './payroll-advance'

type EmployeeRow = { user: PersonRef & { email?: string; photoUrl?: string | null }; profile: HrProfile | null }
const useEmployees = () => useQuery({ queryKey: ['payroll', 'employees'], queryFn: () => get<EmployeeRow[]>('/payroll/employees') })
const r2 = (v: string) => Math.round((Number(v) || 0) * 100) / 100

// ---------- Salary, pay rules and bank (same form as Team → Edit member) ----------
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
          const s = p?.salary
          const flags = s ? [s.pfEnabled && 'PF', s.esiEnabled && 'ESI', s.ptEnabled && 'PT', s.tdsMode !== 'none' && 'TDS'].filter(Boolean) : []
          return (
            <li key={e.user.id}>
              <button type="button" className="flex w-full flex-wrap items-center gap-3 px-5 py-3 text-left hover:bg-hover" onClick={() => setEdit(e)}>
                <Avatar name={e.user.name} src={e.user.photoUrl} />
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[13.5px]">{e.user.name}{p?.employeeCode && <span className="font-semibold text-faint"> · {p.employeeCode}</span>}</b>
                  <span className="block truncate text-xs text-dim">
                    {[
                      p?.bank.accountMasked ? `${p.bank.bankName || 'Bank'} ${p.bank.accountMasked}` : p?.bank.upi || 'No bank details',
                      p?.joinDate && `joined ${fmtYmd(p.joinDate)} ${p.joinDate.slice(0, 4)}`,
                      p && `${p.rules.freeLeaveDays} free leave · ${p.rules.freePermissions} free permissions`,
                    ].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-1">
                  {flags.map((f) => <Badge key={String(f)}>{f}</Badge>)}
                  {s?.gross ? (
                    <b className="ml-1 text-[13.5px] tabular-nums">{inr(s.gross)}<span className="font-semibold text-faint">{s.mode === 'structured' ? ' gross' : ' a month'}</span></b>
                  ) : <Badge tone="warn">No salary set</Badge>}
                </span>
                <Pencil className="h-4 w-4 text-faint" aria-hidden />
              </button>
            </li>
          )
        })}
      </ul>
      {edit && (
        <Dialog open onOpenChange={(o) => !o && setEdit(null)} title={edit.user.name} description={[edit.user.title, edit.user.email].filter(Boolean).join(' · ') || undefined} className="max-w-2xl">
          <MemberPayRules userId={edit.user.id} onSaved={() => setEdit(null)} />
        </Dialog>
      )}
    </Panel>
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
  const view = useQuery({ queryKey: ['payroll', 'month', month], queryFn: () => get<MonthRes>(`/payroll/months/${month}`) })
  const locked = !!view.data?.final
  const [f, setF] = useState({ userId: '', kind: 'bonus' as 'bonus' | 'deduction' | 'reimbursement', amount: '', reason: '' })
  const { errors, onError, clear } = useServerErrors()
  const add = useMutation({
    mutationFn: () => post('/payroll/adjustments', { ...f, month, amount: r2(f.amount) }),
    onSuccess: () => {
      toast.success(`Added to ${monthLabel(month)}`, { description: 'It shows in the month’s salaries and the person’s slip now.' })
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
        {locked ? <p className="text-[13px] text-dim">{monthLabel(month)} is finalised. Reopen it under “Month” to add or remove items.</p> : (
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

// ---------- Salary and petrol advances ----------
type AdvRes = { items: Advance[]; balances: { user: PersonRef; outstanding: number; advances: number }[] }

export function Advances() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [status, setStatus] = useState<'open' | 'all'>('open')
  const [give, setGive] = useState(false)
  const [edit, setEdit] = useState<Advance | null>(null)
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
        <Segmented value={status} onChange={setStatus} options={[{ value: 'open', label: 'Still to come off salary' }, { value: 'all', label: 'All advances' }]} />
        <span className="flex-1" />
        <Button onClick={() => setGive(true)}><Plus className="h-4 w-4" /> Give advance</Button>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-2">
            {!q.data.items.length ? <Empty title={status === 'open' ? 'Nothing left to come off salary' : 'No advances yet'}>An advance comes off the salary of the month it is given, or a set amount each month.</Empty> : q.data.items.map((a) => {
              const person = personOf(a.userId)
              const pct = a.amount ? Math.min(100, Math.round((100 * (a.recovered + a.scheduled)) / a.amount)) : 0
              return (
                <div key={a.id} className="rounded-2xl border border-line p-3">
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <b className="block text-[13.5px]">{person.name} · {inr(a.amount)}</b>
                      <span className="block text-xs text-dim">
                        Given {fmtYmd(a.givenOn)} {a.givenOn.slice(0, 4)} · {a.perMonth >= a.amount ? `from the ${monthLabel(a.startMonth)} salary` : `${inr(a.perMonth)} a month from ${monthLabel(a.startMonth)}`}
                        {a.createdByName ? ` · by ${a.createdByName}` : ''}
                      </span>
                    </div>
                    <Badge tone={a.kind === 'petrol' ? 'info' : 'accent'}>{a.kind === 'petrol' ? 'Petrol' : 'Advance'}</Badge>
                    <Badge tone={a.status === 'active' ? 'ok' : a.status === 'paused' ? 'warn' : 'neutral'} className="capitalize">{a.status}</Badge>
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-s2" role="progressbar" aria-label="Taken from salary so far" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                    <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
                  </div>
                  <p className="mt-1.5 text-xs text-dim">
                    {inr(a.recovered)} taken in finalised months{a.scheduled ? ` · ${inr(a.scheduled)} in months not finalised yet` : ''} · <b className="text-fg">{inr(a.outstanding)} outstanding</b>
                    {a.writtenOff ? ` · ${inr(a.writtenOff)} written off` : ''}
                  </p>
                  {(a.ref?.label || a.note) && <p className="mt-1 break-words text-xs text-faint">{[a.ref?.label, a.note].filter(Boolean).join(' · ')}</p>}
                  {a.recoveries.length > 0 && <p className="mt-1 text-xs text-faint">{a.recoveries.map((r) => `${r.label}: ${inr(r.amount)}${r.final ? '' : ' (not finalised)'}`).join(' · ')}</p>}
                  {a.status !== 'cancelled' && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button size="sm" variant="secondary" onClick={() => setEdit(a)}>Change plan</Button>
                      <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ a, body: { status: a.status === 'paused' ? 'active' : 'paused' }, msg: a.status === 'paused' ? 'Recovery resumed' : 'Recovery paused' })}>
                        {a.status === 'paused' ? 'Resume' : 'Pause'}
                      </Button>
                      <Button size="sm" variant="ghost" disabled={change.isPending} onClick={async () => (await confirm({ title: 'Stop recovering this advance?', body: `${inr(a.outstanding)} still outstanding will be written off. Amounts already taken in finalised months stay.`, confirm: 'Write off the rest', danger: true })).ok && change.mutate({ a, body: { status: 'cancelled' }, msg: 'Advance closed' })}>
                        Write off
                      </Button>
                      {!a.recovered && (
                        <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={async () => (await confirm({ title: 'Delete this advance?', body: 'Use this only for an advance entered by mistake.', confirm: 'Delete', danger: true })).ok && remove.mutate(a)}>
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
      {give && <GiveAdvanceDialog onClose={() => setGive(false)} />}
      {edit && <PlanDialog advance={edit} onClose={() => setEdit(null)} />}
    </div>
  )
}

/** Spread an existing advance over several months (or change when it starts). */
function PlanDialog({ advance, onClose }: { advance: Advance; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ perMonth: toRupees(advance.perMonth), startMonth: advance.startMonth, note: advance.note || '' })
  const { errors, onError } = useServerErrors()
  const save = useMutation({
    mutationFn: () => patch(`/advances/${advance.id}`, { perMonth: r2(f.perMonth), startMonth: f.startMonth, note: f.note }),
    onSuccess: () => {
      toast.success('Recovery plan updated')
      qc.invalidateQueries({ queryKey: ['payroll'] })
      onClose()
    },
    onError,
  })
  const months = r2(f.perMonth) ? Math.ceil(advance.amount / 100 / r2(f.perMonth)) : 0
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Change recovery plan"
      description={`${personOf(advance.userId).name} · ${advance.kind === 'petrol' ? 'petrol advance' : 'advance'} of ${inr(advance.amount)} given ${fmtYmd(advance.givenOn)}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="adv-plan-form" type="submit" loading={save.isPending}>Save</Button></>}
    >
      <form id="adv-plan-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Take each month (₹)" error={errors.perMonth} hint={months ? `About ${months} month${months === 1 ? '' : 's'}` : undefined}><Input type="number" min={0} step="0.01" value={f.perMonth} onChange={(e) => setF({ ...f, perMonth: e.target.value })} /></Field>
          <Field label="Start from" error={errors.startMonth}><Input type="month" value={f.startMonth} onChange={(e) => setF({ ...f, startMonth: e.target.value })} /></Field>
        </div>
        <Field label="Note" error={errors.note}><Textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={300} /></Field>
      </form>
    </Dialog>
  )
}
