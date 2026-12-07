import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Crosshair, Plus, Trash2, Users } from 'lucide-react'
import { get, post, put, qs } from '@/lib/api'
import { getPosition } from '@/lib/geo'
import { ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg, usePeople } from '../shared'
import type { AttSettings, LeaveReq, Office } from './types'
import { MonthNav, RequestCard, WEEKDAYS, currentMonth, dayLabel, t12, useServerErrors } from './ui'

// ---------- Requests to approve ----------
export function Requests() {
  const [view, setView] = useState<'waiting' | 'month'>('waiting')
  const [month, setMonth] = useState(currentMonth())
  const params = view === 'waiting' ? { scope: 'team', status: 'waiting' } : { scope: 'team', month }
  const q = useQuery({ queryKey: ['attendance', 'leave', 'team', view, view === 'month' ? month : ''], queryFn: () => get<LeaveReq[]>(`/leave${qs(params)}`) })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented value={view} onChange={setView} options={[{ value: 'waiting', label: 'Waiting for a decision' }, { value: 'month', label: 'All in a month' }]} />
        {view === 'month' && <MonthNav month={month} onChange={setMonth} />}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.length ? (
        <Empty title={view === 'waiting' ? 'Nothing waiting' : 'No requests this month'}>{view === 'waiting' ? 'New leave and permission requests from your team appear here.' : undefined}</Empty>
      ) : (
        <div className="grid gap-2 lg:grid-cols-2">
          {q.data.map((r) => <RequestCard key={r.id} r={r} showPerson />)}
        </div>
      )}
    </div>
  )
}

// ---------- Company leave / permission ----------
type Grant = {
  id: string
  kind: 'leave' | 'permission'
  from: string
  to: string
  fromTime?: string
  toTime?: string
  reason: string
  everyone: boolean
  status: 'active' | 'cancelled'
  createdByName?: string
  people: { id: string; name: string }[]
  cancelled: number
}

export function CompanyLeave() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const thisYear = Number(ymd().slice(0, 4))
  const [year, setYear] = useState(thisYear)
  const [give, setGive] = useState(false)
  const [some, setSome] = useState<Grant | null>(null)
  const q = useQuery({ queryKey: ['attendance', 'company', year], queryFn: () => get<{ year: number; items: Grant[] }>(`/company-leave${qs({ year })}`) })
  const cancel = useMutation({
    mutationFn: ({ g, userIds }: { g: Grant; userIds?: string[] }) => post<{ cancelled: number }>(`/company-leave/${g.id}/cancel`, userIds ? { userIds } : {}),
    onSuccess: (r) => {
      toast.success(`Cancelled for ${r.cancelled} ${r.cancelled === 1 ? 'person' : 'people'}`)
      setSome(null)
      qc.invalidateQueries({ queryKey: ['attendance'] })
    },
    onError: errMsg,
  })
  const when = (g: Grant) => (g.kind === 'permission' ? `${dayLabel(g.from)} · ${t12(g.fromTime)} – ${t12(g.toTime)}` : g.from === g.to ? dayLabel(g.from) : `${dayLabel(g.from)} – ${dayLabel(g.to)}`)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Year" className="w-32">
          <Select value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {[thisYear - 1, thisYear, thisYear + 1].map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        </Field>
        <span className="flex-1" />
        <Button onClick={() => setGive(true)}><Plus className="h-4 w-4" /> Give leave or permission</Button>
      </div>
      <p className="text-[13px] text-dim">Company leave (a festival, a power cut, an office event) is not taken from anyone’s own leave and is not loss of pay.</p>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title={`No company leave in ${year}`} /> : (
        <div className="grid gap-2 lg:grid-cols-2">
          {q.data.items.map((g) => (
            <div key={g.id} className="rounded-2xl border border-line p-3">
              <div className="flex flex-wrap items-start gap-2">
                <div className="min-w-0 flex-1">
                  <b className="block text-[13.5px]">{g.reason}</b>
                  <span className="block text-xs text-dim">{g.kind === 'leave' ? 'Leave' : 'Permission'} · {when(g)}</span>
                </div>
                <Badge tone={g.status === 'active' ? 'ok' : 'neutral'}>{g.status === 'active' ? 'Active' : 'Cancelled'}</Badge>
              </div>
              <p className="mt-1.5 flex items-center gap-1 text-xs text-dim">
                <Users className="h-3.5 w-3.5" />
                {g.everyone ? `Everyone (${g.people.length})` : g.people.map((p) => p.name).join(', ') || 'Nobody left'}
                {g.cancelled > 0 && ` · cancelled for ${g.cancelled}`}
              </p>
              {g.createdByName && <p className="text-xs text-faint">Given by {g.createdByName}</p>}
              {g.status === 'active' && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" disabled={cancel.isPending} onClick={async () => (await confirm({ title: `Cancel “${g.reason}” for everyone?`, body: 'These days become normal working days again and everyone is notified.', confirm: 'Cancel for everyone', danger: true })).ok && cancel.mutate({ g })}>Cancel for everyone</Button>
                  {g.people.length > 1 && <Button size="sm" variant="ghost" onClick={() => setSome(g)}>Cancel for some people</Button>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {give && <GiveDialog onClose={() => setGive(false)} />}
      {some && <CancelSomeDialog g={some} busy={cancel.isPending} onClose={() => setSome(null)} onConfirm={(ids) => cancel.mutate({ g: some, userIds: ids })} />}
    </div>
  )
}

function PeoplePicker({ value, onChange, people }: { value: string[]; onChange: (v: string[]) => void; people: { id: string; name: string; title?: string }[] }) {
  const all = people.length > 0 && value.length === people.length
  return (
    <div className="rounded-xl border border-line">
      <div className="border-b border-line px-3 py-2">
        <Checkbox checked={all} indeterminate={!all && value.length > 0} onChange={(v) => onChange(v ? people.map((p) => p.id) : [])} label={<b>{value.length} selected</b>} />
      </div>
      <div className="max-h-56 space-y-1.5 overflow-y-auto px-3 py-2">
        {people.map((p) => (
          <Checkbox key={p.id} className="flex" checked={value.includes(p.id)} onChange={(v) => onChange(v ? [...value, p.id] : value.filter((x) => x !== p.id))} label={<span>{p.name}{p.title && <span className="text-faint"> · {p.title}</span>}</span>} />
        ))}
      </div>
    </div>
  )
}

function CancelSomeDialog({ g, busy, onClose, onConfirm }: { g: Grant; busy: boolean; onClose: () => void; onConfirm: (ids: string[]) => void }) {
  const [ids, setIds] = useState<string[]>([])
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Cancel “${g.reason}” for some people`}
      description="The people you pick are notified; it stays for everyone else."
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="danger" loading={busy} disabled={!ids.length} onClick={() => onConfirm(ids)}>Cancel for {ids.length || ''} selected</Button></>}
    >
      <Field label="People">
        <PeoplePicker value={ids} onChange={setIds} people={g.people} />
      </Field>
    </Dialog>
  )
}

function GiveDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const people = usePeople()
  const today = ymd()
  const [f, setF] = useState({ kind: 'leave' as 'leave' | 'permission', from: today, to: today, fromTime: '16:00', toTime: '18:30', reason: '', everyone: true, userIds: [] as string[] })
  const { errors, onError } = useServerErrors()
  const save = useMutation({
    mutationFn: () =>
      post<{ count: number }>('/company-leave', {
        kind: f.kind,
        from: f.from,
        reason: f.reason,
        everyone: f.everyone,
        ...(f.kind === 'leave' ? { to: f.to } : { fromTime: f.fromTime, toTime: f.toTime }),
        ...(f.everyone ? {} : { userIds: f.userIds }),
      }),
    onSuccess: (r) => {
      toast.success(`Given to ${r.count} ${r.count === 1 ? 'person' : 'people'}; they have been notified`)
      qc.invalidateQueries({ queryKey: ['attendance'] })
      onClose()
    },
    onError,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Give company leave or permission"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="give-form" type="submit" loading={save.isPending} disabled={!f.everyone && !f.userIds.length}>Give</Button></>}
    >
      <form id="give-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Field label="What">
          <Segmented value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={[{ value: 'leave', label: 'Leave (full days)' }, { value: 'permission', label: 'Permission (hours)' }]} />
        </Field>
        {f.kind === 'leave' ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="From" error={errors.from}><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to })} /></Field>
            <Field label="To" error={errors.to}><Input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label="Date" error={errors.from} className="col-span-2 sm:col-span-1"><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
            <Field label="From" error={errors.fromTime}><Input type="time" value={f.fromTime} onChange={(e) => setF({ ...f, fromTime: e.target.value })} /></Field>
            <Field label="To" error={errors.toTime}><Input type="time" value={f.toTime} onChange={(e) => setF({ ...f, toTime: e.target.value })} /></Field>
          </div>
        )}
        <Field label="Reason (shown to staff)" error={errors.reason}>
          <Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={300} placeholder="e.g. Office pooja — leave early" />
        </Field>
        <Field label="Who">
          <Segmented value={f.everyone ? 'all' : 'some'} onChange={(v) => setF({ ...f, everyone: v === 'all' })} options={[{ value: 'all', label: 'Everyone' }, { value: 'some', label: 'Chosen people' }]} />
        </Field>
        {!f.everyone && (
          <Field label="People" error={errors.userIds}>
            {people.data ? <PeoplePicker value={f.userIds} onChange={(userIds) => setF({ ...f, userIds })} people={people.data} /> : <SkeletonRows rows={3} />}
          </Field>
        )}
      </form>
    </Dialog>
  )
}

// ---------- Attendance settings ----------
export function SettingsForm() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['attendance', 'settings'], queryFn: () => get<AttSettings>('/attendance/settings') })
  const [s, setS] = useState<AttSettings | null>(null)
  const [locating, setLocating] = useState<number | null>(null)
  const { errors, onError } = useServerErrors()
  useEffect(() => {
    if (q.data && !s) setS(q.data)
  }, [q.data, s])
  const save = useMutation({
    mutationFn: (v: AttSettings) => put<AttSettings>('/attendance/settings', v),
    onSuccess: (v) => {
      toast.success('Attendance settings saved')
      setS(v)
      qc.invalidateQueries({ queryKey: ['attendance'] })
    },
    onError,
  })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!s) return <SkeletonRows />
  const setOffice = (i: number, o: Partial<Office>) => setS({ ...s, offices: s.offices.map((x, j) => (j === i ? { ...x, ...o } : x)) })
  const locate = async (i: number) => {
    setLocating(i)
    try {
      const p = await getPosition()
      setOffice(i, { lat: Number(p.lat.toFixed(6)), lng: Number(p.lng.toFixed(6)) })
      toast.success(`Location set (accurate to about ${p.accuracy} m)`)
    } catch (e) {
      errMsg(e)
    } finally {
      setLocating(null)
    }
  }
  const setType = (i: number, t: Partial<AttSettings['leaveTypes'][number]>) => setS({ ...s, leaveTypes: s.leaveTypes.map((x, j) => (j === i ? { ...x, ...t } : x)) })
  const fieldErr = (prefix: string) => Object.entries(errors).find(([k]) => k.startsWith(prefix))?.[1]
  return (
    <form className="grid gap-4 xl:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(s) }}>
      <Panel title="Offices and location" className="xl:col-span-2" actions={<Button size="sm" variant="secondary" onClick={() => setS({ ...s, offices: [...s.offices, { name: '', lat: 0, lng: 0, radius: 200 }] })}><Plus className="h-4 w-4" /> Add office</Button>}>
        {!s.offices.length && <p className="mb-3 text-[13px] text-dim">No office set. Punches record the location when the browser allows it, but nobody is checked against an office.</p>}
        <div className="space-y-3">
          {s.offices.map((o, i) => (
            <div key={o.id || `new-${i}`} className="grid grid-cols-2 items-end gap-2 rounded-2xl border border-line p-3 sm:grid-cols-[minmax(0,2fr)_1fr_1fr_110px_auto_auto]">
              <Field label="Office name" className="col-span-2 sm:col-span-1"><Input value={o.name} onChange={(e) => setOffice(i, { name: e.target.value })} maxLength={80} /></Field>
              <Field label="Latitude"><Input type="number" step="any" value={o.lat} onChange={(e) => setOffice(i, { lat: Number(e.target.value) })} /></Field>
              <Field label="Longitude"><Input type="number" step="any" value={o.lng} onChange={(e) => setOffice(i, { lng: Number(e.target.value) })} /></Field>
              <Field label="Radius (m)"><Input type="number" min={20} max={5000} value={o.radius} onChange={(e) => setOffice(i, { radius: Number(e.target.value) })} /></Field>
              <Button variant="secondary" loading={locating === i} onClick={() => locate(i)}><Crosshair className="h-4 w-4" /> Use my location</Button>
              <Button size="icon" variant="ghost" aria-label={`Remove ${o.name || 'office'}`} onClick={() => setS({ ...s, offices: s.offices.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
        {fieldErr('offices') && <p className="mt-2 text-xs font-semibold text-bad" role="alert">{fieldErr('offices')}</p>}
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Punch outside the office radius" hint={s.geofence === 'block' ? 'The punch is refused with the distance shown.' : 'The punch is saved and flagged for review.'}>
            <Segmented value={s.geofence} onChange={(geofence) => setS({ ...s, geofence })} options={[{ value: 'flag', label: 'Allow and flag' }, { value: 'block', label: 'Block' }]} />
          </Field>
          <Field label="Selfie with each punch">
            <Segmented value={s.selfie} onChange={(selfie) => setS({ ...s, selfie })} options={[{ value: 'off', label: 'Off' }, { value: 'optional', label: 'Optional' }, { value: 'required', label: 'Required' }]} />
          </Field>
        </div>
      </Panel>
      <Panel title="Shift and week-offs">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Shift starts" error={errors.shiftStart}><Input type="time" value={s.shiftStart} onChange={(e) => setS({ ...s, shiftStart: e.target.value })} /></Field>
          <Field label="Shift ends" error={errors.shiftEnd}><Input type="time" value={s.shiftEnd} onChange={(e) => setS({ ...s, shiftEnd: e.target.value })} /></Field>
          <Field label="Grace (minutes)" error={errors.graceMinutes} hint="Late after shift start + grace"><Input type="number" min={0} max={240} value={s.graceMinutes} onChange={(e) => setS({ ...s, graceMinutes: Number(e.target.value) })} /></Field>
          <Field label="Half day below (hours)" error={errors.halfDayHours} hint="0 turns this off"><Input type="number" min={0} max={12} step={0.5} value={s.halfDayHours} onChange={(e) => setS({ ...s, halfDayHours: Number(e.target.value) })} /></Field>
        </div>
        <Field label="Weekly off" className="mt-4" error={errors.weeklyOff}>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {WEEKDAYS.map((d, i) => (
              <Checkbox key={d} checked={s.weeklyOff.includes(i)} onChange={(v) => setS({ ...s, weeklyOff: v ? [...s.weeklyOff, i] : s.weeklyOff.filter((x) => x !== i) })} label={d} />
            ))}
          </div>
        </Field>
      </Panel>
      <Panel title="Leave types" actions={<Button size="sm" variant="secondary" onClick={() => setS({ ...s, leaveTypes: [...s.leaveTypes, { name: '', paid: true }] })}><Plus className="h-4 w-4" /> Add type</Button>}>
        <div className="space-y-2">
          {s.leaveTypes.map((t, i) => (
            <div key={i} className="flex items-end gap-2">
              <Field label={i === 0 ? 'Name' : undefined} className="min-w-0 flex-1"><Input value={t.name} onChange={(e) => setType(i, { name: e.target.value })} maxLength={60} aria-label="Leave type name" /></Field>
              <Field className="pb-2"><Checkbox checked={t.paid} onChange={(paid) => setType(i, { paid })} label="Paid" /></Field>
              <Button size="icon" variant="ghost" aria-label={`Remove ${t.name || 'leave type'}`} disabled={s.leaveTypes.length <= 1} onClick={() => setS({ ...s, leaveTypes: s.leaveTypes.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
        {fieldErr('leaveTypes') && <p className="mt-2 text-xs font-semibold text-bad" role="alert">{fieldErr('leaveTypes')}</p>}
        <p className="mt-3 text-xs text-faint">Unpaid leave counts as loss of pay in payroll. Renaming a type does not change requests already made.</p>
      </Panel>
      <div className="xl:col-span-2 flex flex-wrap gap-2">
        <Button type="submit" loading={save.isPending}>Save settings</Button>
        <Button variant="ghost" onClick={() => q.data && setS(q.data)}>Discard changes</Button>
      </div>
    </form>
  )
}

