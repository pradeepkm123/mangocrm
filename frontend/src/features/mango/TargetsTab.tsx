import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ListTodo, Pencil, Plus, Target } from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import { cn, fmtDate, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg, usePeople } from '../shared'
import { useBranches } from '../settings/Branches'

/**
 * Objectives and sales targets, with progress worked out live from the records (invoices, payments,
 * won enquiries, new customers). "Plan it" asks Mango for to-dos to catch up; they wait in Approvals
 * and are given out only when a person approves.
 */
type Measure = 'sales' | 'collections' | 'won_leads' | 'new_customers' | 'custom'
type State = 'reached' | 'missed' | 'at_risk' | 'on_track' | 'not_started'
export type Objective = {
  id: string; title: string; measure: Measure; from: string; to: string; target: number; scope: 'company' | 'branch' | 'person'
  branchId: string | null; branchName: string | null; userId: string | null; userName: string | null; unit: string | null; note: string | null
  status: 'active' | 'closed'; createdByName: string | null; history: { at: string; byName?: string; what: string }[]
  progress: { actual: number; target: number; pct: number; timePct: number; daysLeft: number; remaining: number; perDay: number; money: boolean; state: State }
  canEdit: boolean; canPlan: boolean
}

const MEASURE: Record<Measure, string> = { sales: 'Sales (invoiced)', collections: 'Money collected', won_leads: 'Enquiries won', new_customers: 'New customers', custom: 'Something else (typed by hand)' }
const STATE: Record<State, { label: string; tone: Tone; bar: string }> = {
  reached: { label: 'Reached', tone: 'ok', bar: 'bg-ok' },
  on_track: { label: 'On track', tone: 'info', bar: 'bg-accent' },
  at_risk: { label: 'At risk', tone: 'bad', bar: 'bg-bad' },
  missed: { label: 'Missed', tone: 'bad', bar: 'bg-bad' },
  not_started: { label: 'Not started', tone: 'neutral', bar: 'bg-accent' },
}
const fig = (o: Objective, v: number) => (o.progress.money ? inr(v) : `${v.toLocaleString('en-IN')}${o.unit ? ` ${o.unit}` : ''}`)
const whose = (o: Objective) => (o.scope === 'branch' ? `${o.branchName || 'A branch'}` : o.scope === 'person' ? `${o.userName || 'One person'}` : 'Whole company')

export function TargetsTab({ focus }: { focus: string | null }) {
  const can = useCan()
  const [status, setStatus] = useState<'active' | 'closed' | 'all'>('active')
  const [editing, setEditing] = useState<Objective | 'new' | null>(null)
  const list = useQuery({ queryKey: ['objectives', status], queryFn: () => get<Objective[]>(`/objectives${qs({ status })}`) })
  const sets = can('settings.manage') || can('users.manage')
  return (
    <Panel title="Objectives" actions={sets ? <Button size="sm" onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> New objective</Button> : undefined}>
      <div className="mb-3 overflow-x-auto">
        <Segmented value={status} onChange={setStatus} label="Show" options={[{ value: 'active', label: 'Active' }, { value: 'closed', label: 'Closed' }, { value: 'all', label: 'All' }]} />
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : !list.data ? (
        <SkeletonRows rows={3} />
      ) : !list.data.length ? (
        <Empty title={status === 'active' ? 'No objectives yet' : 'Nothing here'} icon={<Target className="h-6 w-6" />}>
          {sets ? 'Set a target for the month — sales, collections, enquiries won or new customers — and see it fill up from the records.' : 'Your company’s, your branch’s and your own targets show here when they are set.'}
        </Empty>
      ) : (
        <ul className="grid gap-3" aria-label="Objectives">
          {list.data.map((o) => <ObjectiveCard key={o.id} o={o} focused={o.id === focus} onEdit={() => setEditing(o)} />)}
        </ul>
      )}
      <ObjectiveDialog value={editing} onClose={() => setEditing(null)} />
    </Panel>
  )
}

function ObjectiveCard({ o, focused, onEdit }: { o: Objective; focused: boolean; onEdit: () => void }) {
  const qc = useQueryClient()
  const p = o.progress
  const st = STATE[p.state]
  const [typed, setTyped] = useState('')
  const plan = useMutation({
    mutationFn: () => post<{ approvalId: string; created: boolean; todos: unknown[] }>(`/objectives/${o.id}/plan`),
    onSuccess: (r) => {
      toast.success(r.created ? `Plan with ${r.todos.length} to-do${r.todos.length === 1 ? '' : 's'} sent for approval` : 'This plan is already waiting for approval', { description: 'Nothing is given out until someone approves it in Approvals.' })
      qc.invalidateQueries({ queryKey: ['mango'] })
    },
    onError: errMsg,
  })
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => patch<Objective>(`/objectives/${o.id}`, body),
    onSuccess: () => { setTyped(''); qc.invalidateQueries({ queryKey: ['objectives'] }) },
    onError: errMsg,
  })
  return (
    <li className={cn('rounded-[20px] border border-card-line p-4', focused && 'ring-2 ring-accent')} aria-label={o.title}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2"><b className="text-[15px]">{o.title}</b><Badge tone={st.tone}>{st.label}</Badge>{o.status === 'closed' && <Badge>Closed</Badge>}</span>
          <span className="block text-[12.5px] text-dim">{MEASURE[o.measure]} · {whose(o)} · {fmtDate(`${o.from}T12:00:00+05:30`)} – {fmtDate(`${o.to}T12:00:00+05:30`)}</span>
        </div>
        {o.canEdit && <Button size="icon" variant="ghost" aria-label={`Edit ${o.title}`} onClick={onEdit}><Pencil className="h-4 w-4" /></Button>}
      </div>
      <div className="mt-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
          <span><b className="text-[16px] tabular-nums">{fig(o, p.actual)}</b> <span className="text-dim">of {fig(o, p.target)}</span></span>
          <span className="tabular-nums text-dim">{p.pct}% done · {p.timePct}% of the time gone</span>
        </div>
        <div className="relative mt-1.5 h-2 rounded-full bg-s2" role="meter" aria-label={`${o.title} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, p.pct)} aria-valuetext={`${p.pct}% done, ${p.timePct}% of the time gone`}>
          <div className={cn('h-2 rounded-full', st.bar)} style={{ width: `${Math.min(100, p.pct)}%` }} />
          {p.timePct > 0 && p.timePct < 100 && <span className="absolute -top-1 h-4 w-0.5 rounded bg-fg/60" style={{ left: `${p.timePct}%` }} title="Time gone" aria-hidden />}
        </div>
        <p className="mt-1.5 text-[12.5px] text-dim">
          {p.state === 'reached' ? 'Target reached.' : p.state === 'missed' ? `Ended ${fig(o, p.remaining)} short.` : `${fig(o, p.remaining)} still to do in ${p.daysLeft} day${p.daysLeft === 1 ? '' : 's'}${p.perDay ? ` — about ${fig(o, p.perDay)} a day` : ''}.`}
          {o.measure !== 'custom' && ' Worked out from the records just now.'}
        </p>
      </div>
      {o.note && <p className="mt-2 text-[13px]">{o.note}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {o.canPlan && p.state !== 'reached' && (
          <Button size="sm" variant={p.state === 'at_risk' ? 'primary' : 'secondary'} loading={plan.isPending} onClick={() => plan.mutate()}><ListTodo className="h-4 w-4" /> Plan it with Mango</Button>
        )}
        {o.canEdit && o.measure === 'custom' && o.status === 'active' && (
          <span className="flex items-center gap-2">
            <Input className="h-9 w-28" inputMode="decimal" value={typed} onChange={(e) => setTyped(e.target.value.replace(/[^0-9.]/g, ''))} placeholder={String(p.actual)} aria-label={`Progress of ${o.title}`} />
            <Button size="sm" variant="secondary" disabled={typed === ''} loading={save.isPending} onClick={() => save.mutate({ manual: Number(typed) })}>Update progress</Button>
          </span>
        )}
        {o.canEdit && <Button size="sm" variant="ghost" loading={save.isPending && !typed} onClick={() => save.mutate({ status: o.status === 'active' ? 'closed' : 'active' })}>{o.status === 'active' ? 'Close' : 'Reopen'}</Button>}
        {plan.data && <Link className="text-[13px] font-bold text-accent hover:underline" to={`/mango?tab=approvals&id=${plan.data.approvalId}`}>See the plan in Approvals</Link>}
      </div>
      {o.history.length > 0 && <p className="mt-2 text-[11.5px] text-faint">{o.history[0].what}{o.history[0].byName ? ` — ${o.history[0].byName}` : ''}, {fmtDate(o.history[0].at)}</p>}
    </li>
  )
}

const monthOf = () => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const [y, m] = today.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return { from: `${today.slice(0, 8)}01`, to: `${today.slice(0, 8)}${String(last).padStart(2, '0')}` }
}

function ObjectiveDialog({ value, onClose }: { value: Objective | 'new' | null; onClose: () => void }) {
  const qc = useQueryClient()
  const people = usePeople()
  const branches = useBranches()
  const editing = value && value !== 'new' ? value : null
  const [f, setF] = useState({ title: '', measure: 'sales' as Measure, from: '', to: '', target: '', scope: 'company' as Objective['scope'], branchId: '', userId: '', unit: '', note: '' })
  useEffect(() => {
    if (!value) return
    if (value === 'new') setF({ title: '', measure: 'sales', ...monthOf(), target: '', scope: 'company', branchId: '', userId: '', unit: '', note: '' })
    else setF({ title: value.title, measure: value.measure, from: value.from, to: value.to, target: String(value.progress.money ? value.target / 100 : value.target), scope: value.scope, branchId: value.branchId || '', userId: value.userId || '', unit: value.unit || '', note: value.note || '' })
  }, [value])
  const money = f.measure === 'sales' || f.measure === 'collections'
  const m = useMutation({
    mutationFn: () => {
      const body = { title: f.title, from: f.from, to: f.to, target: Number(f.target), scope: f.scope, branchId: f.scope === 'branch' ? f.branchId : null, userId: f.scope === 'person' ? f.userId : null, unit: f.unit || undefined, note: f.note || undefined }
      return editing ? patch<Objective>(`/objectives/${editing.id}`, body) : post<Objective>('/objectives', { ...body, measure: f.measure })
    },
    onSuccess: (o) => { toast.success(editing ? 'Objective saved' : `Objective set: ${o.title}`); qc.invalidateQueries({ queryKey: ['objectives'] }); onClose() },
    onError: errMsg,
  })
  const ready = f.title.trim().length >= 2 && Number(f.target) > 0 && f.from && f.to && f.to >= f.from && (f.scope !== 'branch' || f.branchId) && (f.scope !== 'person' || f.userId)
  return (
    <Dialog
      open={Boolean(value)}
      onOpenChange={(o) => !o && onClose()}
      title={editing ? 'Edit objective' : 'New objective'}
      description="Progress is worked out from the records; only a custom objective is updated by hand."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!ready} loading={m.isPending} onClick={() => m.mutate()}>{editing ? 'Save' : 'Set objective'}</Button></>}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={160} placeholder="e.g. December sales" /></Field>
        <Field label="What it counts" className="sm:col-span-2" hint={editing ? 'Set a new objective to count something else.' : undefined}>
          <Select value={f.measure} disabled={Boolean(editing)} onChange={(e) => setF({ ...f, measure: e.target.value as Measure })}>
            {(Object.keys(MEASURE) as Measure[]).map((k) => <option key={k} value={k}>{MEASURE[k]}</option>)}
          </Select>
        </Field>
        <Field label="From"><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
        <Field label="To"><Input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        <Field label={money ? 'Target (₹)' : 'Target'}><Input inputMode="decimal" value={f.target} onChange={(e) => setF({ ...f, target: e.target.value.replace(/[^0-9.]/g, '') })} /></Field>
        {f.measure === 'custom' && <Field label="Unit (optional)"><Input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} maxLength={30} placeholder="e.g. site surveys" /></Field>}
        <Field label="For" className="sm:col-span-2">
          <Segmented className="w-full [&>button]:flex-1" value={f.scope} onChange={(scope) => setF({ ...f, scope })} options={[{ value: 'company', label: 'Whole company' }, { value: 'branch', label: 'A branch', disabled: !branches.data?.length }, { value: 'person', label: 'One person' }]} />
        </Field>
        {f.scope === 'branch' && (
          <Field label="Branch" className="sm:col-span-2">
            <Select value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}>
              <option value="">Choose a branch</option>
              {(branches.data || []).filter((b) => b.active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        )}
        {f.scope === 'person' && (
          <Field label="Person" className="sm:col-span-2">
            <Select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}>
              <option value="">Choose a person</option>
              {(people.data || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Note (optional)" className="sm:col-span-2"><Textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={1000} /></Field>
      </div>
    </Dialog>
  )
}
