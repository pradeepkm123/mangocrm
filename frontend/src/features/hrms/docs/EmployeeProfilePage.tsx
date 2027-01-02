import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { ArrowLeft, UserRound } from 'lucide-react'
import { ApiError, get, patch } from '@/lib/api'
import { addDays, fmtDate, ymd } from '@/lib/utils'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, PageHeader, Panel, Skeleton } from '@/components/ui/misc'
import { EmployeeAssetsBlock } from '../assets/EmployeeAssetsBlock'
import { Detail } from '../ui'
import { asId } from '../util'
import { Callout } from './ui'
import { PayBlock } from './PayBlock'
import { VaultView } from './VaultView'
import type { EmployeeDetail } from './types'
import { fmtDay } from './util'

const CODE = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,29}$/

/**
 * An employee's page (HR and the Super Admin): who they are, the details HR owns (edited here, and audited with before and after),
 * their document vault, and their pay behind a button that records the look. The id in the address is checked before it is used.
 */
export default function EmployeeProfilePage() {
  const id = asId(useParams().id || null)
  const q = useQuery({ queryKey: ['hrms', 'employee', id], queryFn: () => get<EmployeeDetail>(`/hrms/employees/${id}`), enabled: Boolean(id), retry: false })
  const e = q.data
  const back = (
    <Link to="/hrms/employees" className={buttonClass({ variant: 'secondary', size: 'md' })}><ArrowLeft className="h-4 w-4" aria-hidden /> All employees</Link>
  )
  if (!id) {
    return (
      <div className="page-in">
        <PageHeader kicker="Human Resources" title="Employee" actions={back} />
        <Panel><Empty title="That is not an employee page" icon={<UserRound className="h-6 w-6" />}>The address does not name an employee. Open one from the Employee Directory.</Empty></Panel>
      </div>
    )
  }
  return (
    <div className="page-in">
      <PageHeader
        kicker="Employee Directory"
        title={e?.name || 'Employee'}
        subtitle={e ? [e.title, e.branch?.name].filter(Boolean).join(' · ') || undefined : undefined}
        actions={back}
      />
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !e ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading the employee"><Skeleton className="h-40" /><Skeleton className="h-64" /></div>
      ) : (
        <div key={e.id} className="grid gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="min-w-0 space-y-5 [overflow-wrap:anywhere]">
            <Summary e={e} />
            <RecordForm key={`${e.profile.employeeCode}|${e.profile.department}|${e.profile.joinDate}|${e.profile.dob}`} e={e} />
            <PayBlock id={e.id} name={e.name} />
            <EmployeeAssetsBlock id={e.id} />
          </div>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <VaultView id={e.id} who={{ id: e.id, name: e.name, employeeCode: e.profile.employeeCode, title: e.title }} />
          </div>
        </div>
      )}
    </div>
  )
}

const STATUS = { active: { label: 'Active', tone: 'ok' }, invited: { label: 'Invited', tone: 'info' }, disabled: { label: 'Disabled', tone: 'neutral' } } as const

function Summary({ e }: { e: EmployeeDetail }) {
  const s = STATUS[e.status]
  return (
    <Panel>
      <div className="flex items-center gap-3">
        <Avatar name={e.name} size="lg" />
        <div className="min-w-0 flex-1">
          <b className="block break-words text-[17px]">{e.name}</b>
          <span className="block break-words text-[13px] text-dim">{e.title || 'No job title'}</span>
        </div>
        <Badge tone={s.tone}>{s.label}</Badge>
      </div>
      <dl className="mt-4 grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
        <Detail label="Email"><span className="[overflow-wrap:anywhere]">{e.email}</span></Detail>
        <Detail label="Phone">{e.phone || '—'}</Detail>
        <Detail label="Branch">{e.branch?.name || '—'}</Detail>
        <Detail label="Role">{e.role || '—'}</Detail>
        <Detail label="Reports to">{e.manager?.name || '—'}</Detail>
        <Detail label="Documents held">{e.documents.count}</Detail>
      </dl>
      {e.documents.expiry.length > 0 && (
        <ul className="mt-3 space-y-1" aria-label="Papers that run out">
          {e.documents.expiry.map((x) => (
            <li key={x.id} className="text-[13px]"><Badge tone={x.expiry === 'expired' ? 'bad' : 'warn'}>{x.expiry === 'expired' ? 'Expired' : 'Expires soon'}</Badge> {x.title}, valid until {fmtDay(x.validUntil)}</li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-faint">Name, email, phone, branch and job title are changed under Team. This page edits the details HR owns.</p>
    </Panel>
  )
}

/** The details HR owns. A save sends only what changed; the server keeps what it was and what it is now in the audit history. */
function RecordForm({ e }: { e: EmployeeDetail }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ employeeCode: e.profile.employeeCode || '', department: e.profile.department || '', joinDate: e.profile.joinDate || '', dob: e.profile.dob || '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')
  const today = ymd()
  const set = (k: keyof typeof f, v: string) => {
    setF((x) => ({ ...x, [k]: v }))
    setErrors((x) => (x[k] ? { ...x, [k]: '' } : x))
  }
  const before = { employeeCode: e.profile.employeeCode || '', department: e.profile.department || '', joinDate: e.profile.joinDate || '', dob: e.profile.dob || '' }
  const changed = (Object.keys(f) as (keyof typeof f)[]).filter((k) => f[k].trim() !== before[k])

  const save = useMutation({
    mutationFn: () => patch<EmployeeDetail>(`/hrms/employees/${e.id}/profile`, Object.fromEntries(changed.map((k) => [k, f[k].trim()]))),
    onSuccess: (r) => {
      toast.success('Saved. The change is in the audit history with what it was and what it is now.')
      setMessage('')
      qc.setQueryData(['hrms', 'employee', e.id], r)
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        // The duplicate-code refusal names the field (details.field); the request shape's refusals name theirs in fieldErrors.
        const fields = err.fieldErrors()
        if (err.details?.field && typeof err.details.field === 'string') fields[err.details.field] = err.message
        setErrors(fields)
        setMessage(Object.keys(fields).length ? '' : err.message)
      } else setMessage((err as Error).message)
    },
  })

  const submit = () => {
    const bad: Record<string, string> = {}
    const code = f.employeeCode.trim()
    if (code && !CODE.test(code)) bad.employeeCode = 'An employee code uses letters, digits and . _ / - (up to 30)'
    if (f.joinDate && (f.joinDate < '1950-01-01' || f.joinDate > addDays(today, 366 * 5))) bad.joinDate = 'Enter a real joining date'
    if (f.dob && (f.dob < '1900-01-01' || f.dob > today)) bad.dob = 'Enter a real date of birth, not in the future'
    setMessage('')
    setErrors(bad)
    if (!Object.keys(bad).length && changed.length) save.mutate()
  }

  return (
    <Panel title="HR record">
      <form className="space-y-4" noValidate onSubmit={(ev) => { ev.preventDefault(); submit() }} aria-label="HR record">
        <p className="text-xs text-dim">The details HR owns. <b>Every change is audited with before and after:</b> who changed it, when, what it was and what it is now.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Employee code" error={errors.employeeCode} hint="Printed on letters and payslips. One person each in the company.">
            <Input value={f.employeeCode} maxLength={30} onChange={(ev) => set('employeeCode', ev.target.value)} placeholder="e.g. EMP101" />
          </Field>
          <Field label="Department" error={errors.department} hint="Used in letters, for example in an appointment letter.">
            <Input value={f.department} maxLength={60} onChange={(ev) => set('department', ev.target.value)} placeholder="e.g. Sales" />
          </Field>
          <Field label="Joining date" error={errors.joinDate} hint={f.joinDate ? fmtDate(`${f.joinDate}T12:00:00Z`) : 'Not recorded yet'}>
            <Input type="date" value={f.joinDate} min="1950-01-01" max={addDays(today, 366 * 5)} onChange={(ev) => set('joinDate', ev.target.value)} />
          </Field>
          <Field label="Date of birth" error={errors.dob} hint={f.dob ? fmtDate(`${f.dob}T12:00:00Z`) : 'Not recorded yet'}>
            <Input type="date" value={f.dob} min="1900-01-01" max={today} onChange={(ev) => set('dob', ev.target.value)} />
          </Field>
        </div>
        {message && <Callout tone="bad" role="alert" title="It was not saved">{message}</Callout>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" loading={save.isPending} disabled={!changed.length}>Save the changes</Button>
          {changed.length > 0 && <Button type="button" variant="ghost" onClick={() => { setF(before); setErrors({}); setMessage('') }}>Undo my edits</Button>}
          <span className="text-xs text-faint" role="status">{changed.length ? `${changed.length} ${changed.length === 1 ? 'change' : 'changes'} not saved yet` : 'No unsaved changes'}</span>
        </div>
      </form>
    </Panel>
  )
}
