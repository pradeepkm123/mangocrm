import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarOff, Clock3, Crosshair, Plus, Trash2, UserRound, X } from 'lucide-react'
import { get, post, put, qs } from '@/lib/api'
import { getPosition } from '@/lib/geo'
import { cn, fmtDateTime, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg, usePeople } from '../shared'
import type { AttSettings, Grant, LeaveReq, Office } from './types'
import { MonthNav, RequestCard, WEEKDAYS, currentMonth, dayLabel, monthLabel, plural, t12, useServerErrors } from './ui'

// ---------- Requests to approve ----------
function RequestList({ params, empty }: { params: Record<string, string>; empty: ReactNode }) {
  const q = useQuery({ queryKey: ['attendance', 'leave', 'team', params], queryFn: () => get<LeaveReq[]>(`/leave${qs(params)}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={3} />
  if (!q.data.length) return <>{empty}</>
  return <div className="grid gap-2 lg:grid-cols-2">{q.data.map((r) => <RequestCard key={r.id} r={r} showPerson />)}</div>
}

/** Waiting requests to decide, then everything in a month. Only HR and the Super Admin decide them. */
export function Requests({ onMine }: { onMine: () => void }) {
  const can = useCan()
  const [month, setMonth] = useState(currentMonth())
  return (
    <div className="space-y-4">
      {!can('leave.approve') && (
        <p className="rounded-xl bg-tint px-3 py-2 text-[13px] text-dim">HR or the Super Admin approves these requests. You can see them here.</p>
      )}
      <Panel title="Waiting">
        <RequestList
          params={{ scope: 'team', status: 'waiting' }}
          empty={<Empty title="Nothing waiting" action={<Button size="sm" variant="secondary" onClick={onMine}><UserRound className="h-4 w-4" /> My attendance</Button>}>Leave, permission, week-off and attendance requests from your team appear here.</Empty>}
        />
      </Panel>
      <Panel title={`All · ${monthLabel(month)}`} actions={<MonthNav month={month} onChange={setMonth} />}>
        <RequestList params={{ scope: 'team', month }} empty={<Empty title="No requests this month" />} />
      </Panel>
    </div>
  )
}

// ---------- Special leave given by the company ----------
const grantWhen = (g: Grant) => {
  const days = g.from === g.to ? dayLabel(g.from) : `${dayLabel(g.from)} – ${dayLabel(g.to)}`
  return g.kind === 'permission' ? `${days} · ${t12(g.fromTime)} – ${t12(g.toTime)}` : days
}

/** Year list of special leave / permission given to everyone or chosen people, with cancel per person or for all. */
export function SpecialLeaveDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const manage = can('attendance.manage')
  const thisYear = Number(ymd().slice(0, 4))
  const [year, setYear] = useState(thisYear)
  const [give, setGive] = useState(false)
  const q = useQuery({ queryKey: ['attendance', 'company', year], queryFn: () => get<{ year: number; items: Grant[] }>(`/company-leave${qs({ year })}`) })
  const cancel = useMutation({
    mutationFn: ({ g, userIds }: { g: Grant; userIds?: string[] }) => post<{ cancelled: number }>(`/company-leave/${g.id}/cancel`, userIds ? { userIds } : {}),
    onSuccess: (r) => {
      toast.success(`Cancelled for ${plural(r.cancelled, 'person', 'people')}; they are told`)
      qc.invalidateQueries({ queryKey: ['attendance'] })
    },
    onError: errMsg,
  })
  const cancelFor = async (g: Grant, p?: { id: string; name: string }) => {
    const c = await confirm({
      title: p ? `Cancel “${g.reason}” for ${p.name}?` : `Cancel “${g.reason}” for everyone?`,
      body: p ? `It becomes a normal working day for ${p.name}, who is told.` : 'It becomes a normal working day again and everyone is told.',
      confirm: p ? 'Cancel for this person' : 'Cancel for all',
      danger: true,
    })
    if (c.ok) cancel.mutate({ g, userIds: p ? [p.id] : undefined })
  }
  return (
    <>
      <Dialog
        open={!give}
        onOpenChange={(o) => !o && onClose()}
        title="Special leave given"
        description="Leave or a permission given by the company. It is not taken from anyone's own leave and is not loss of pay."
        className="max-w-2xl"
      >
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Segmented value={String(year)} onChange={(v) => setYear(Number(v))} options={[thisYear - 1, thisYear, thisYear + 1].map((y) => ({ value: String(y), label: String(y) }))} />
          <span className="flex-1" />
          {manage && <Button size="sm" onClick={() => setGive(true)}><Plus className="h-4 w-4" /> Give leave / permission</Button>}
        </div>
        {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={3} /> : !q.data.items.length ? <Empty title={`No special leave in ${year}`} /> : (
          <ul className="space-y-2">
            {q.data.items.map((g) => {
              const Icon = g.kind === 'leave' ? CalendarOff : Clock3
              const active = g.status === 'active'
              return (
                <li key={g.id} className={cn('rounded-2xl border border-line p-3', !active && 'opacity-60')}>
                  <div className="flex items-start gap-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-tint text-accent"><Icon className="h-4 w-4" /></span>
                    <div className="min-w-0 flex-1">
                      <b className="block break-words text-[13.5px]">{g.reason}</b>
                      <span className="block text-xs text-dim">{g.kind === 'leave' ? 'Full-day leave' : 'Permission'} · {grantWhen(g)}</span>
                      <span className="block text-xs text-faint">
                        {g.createdByName ? `Given by ${g.createdByName}` : 'Given'}{g.createdAt ? ` · ${fmtDateTime(g.createdAt)}` : ''} · {g.everyone ? 'everyone, ' : ''}{plural(g.people.length, 'person', 'people')}{g.cancelled ? ` · cancelled for ${g.cancelled}` : ''}
                      </span>
                    </div>
                    {!active && <Badge>Cancelled</Badge>}
                  </div>
                  {g.people.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {g.people.map((p) => (
                        <span key={p.id} className="inline-flex items-center gap-1.5 rounded-full bg-s2 py-0.5 pl-0.5 pr-2 text-xs font-semibold">
                          <Avatar name={p.name} src={p.photoUrl} size="sm" className="h-5 w-5 text-[8px]" />
                          {p.name}
                          {manage && active && (
                            <button type="button" className="text-faint hover:text-bad" aria-label={`Cancel for ${p.name}`} disabled={cancel.isPending} onClick={() => cancelFor(g, p)}>
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                  {manage && active && (
                    <Button size="sm" variant="ghost" className="mt-2 text-bad" disabled={cancel.isPending} onClick={() => cancelFor(g)}>Cancel for all</Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Dialog>
      {give && <GiveDialog onClose={() => setGive(false)} />}
    </>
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

/** Give full-day leave or a permission to everyone or chosen people; they get a notification. */
export function GiveDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const people = usePeople()
  const today = ymd()
  const [f, setF] = useState({ kind: 'leave' as 'leave' | 'permission', from: today, to: '', fromTime: '16:30', toTime: '18:30', reason: '', everyone: true, userIds: [] as string[] })
  const { errors, onError } = useServerErrors()
  const save = useMutation({
    mutationFn: () =>
      post<{ count: number; notified: number }>('/company-leave', {
        kind: f.kind,
        from: f.from,
        to: f.to,
        reason: f.reason,
        everyone: f.everyone,
        ...(f.kind === 'permission' ? { fromTime: f.fromTime, toTime: f.toTime } : {}),
        ...(f.everyone ? {} : { userIds: f.userIds }),
      }),
    onSuccess: (r) => {
      toast.success(`Given to ${plural(r.count, 'person', 'people')}; ${r.notified === r.count ? 'they have been notified' : `${r.notified} of them notified in the app`}`)
      qc.invalidateQueries({ queryKey: ['attendance'] })
      onClose()
    },
    onError,
  })
  const ready = f.reason.trim().length >= 3 && !!f.from && (f.everyone || f.userIds.length > 0)
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Give leave or permission"
      description="For a festival, an office event or a power cut. Not counted in anyone's own leave."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="give-form" type="submit" loading={save.isPending} disabled={!ready}>Give &amp; notify</Button></>}
    >
      <form id="give-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate() }}>
        <Segmented value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={[{ value: 'leave', label: 'Full-day leave' }, { value: 'permission', label: 'Permission (time)' }]} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date" error={errors.from}><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, to: f.to && f.to < e.target.value ? '' : f.to })} /></Field>
          <Field label="Till (optional)" error={errors.to}><Input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        </div>
        {f.kind === 'permission' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="From" error={errors.fromTime}><Input type="time" value={f.fromTime} onChange={(e) => setF({ ...f, fromTime: e.target.value })} /></Field>
            <Field label="To" error={errors.toTime}><Input type="time" value={f.toTime} onChange={(e) => setF({ ...f, toTime: e.target.value })} /></Field>
          </div>
        )}
        <Field label="Reason (shown to staff)" error={errors.reason}>
          <Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={300} placeholder="e.g. Office pooja — leave early" />
        </Field>
        <Field label="Who">
          <Segmented value={f.everyone ? 'all' : 'some'} onChange={(v) => setF({ ...f, everyone: v === 'all' })} options={[{ value: 'all', label: 'Everyone' }, { value: 'some', label: 'Choose people' }]} />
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
const GEOFENCE_HINT: Record<AttSettings['geofence'], string> = {
  flag: 'The check-in or check-out is saved at once, with no approval, and flagged. HR and the Super Admin get a notification with the distance.',
  request: 'The person sends an attendance request with where they worked; it becomes the punch once HR or the Super Admin approves it.',
  block: 'The punch is refused with the distance shown.',
}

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
          <Field label="Punch outside the office radius" hint={GEOFENCE_HINT[s.geofence]}>
            <Segmented value={s.geofence} onChange={(geofence) => setS({ ...s, geofence })} options={[{ value: 'flag', label: 'Allow and flag' }, { value: 'request', label: 'Ask for approval' }, { value: 'block', label: 'Block' }]} />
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
        <p className="mt-3 text-xs text-faint">One person's own shift and week off can be set from their calendar (Edit shift).</p>
      </Panel>
      <Panel title="Leave types" actions={<Button size="sm" variant="secondary" onClick={() => setS({ ...s, leaveTypes: [...s.leaveTypes, { name: '', paid: true }] })}><Plus className="h-4 w-4" /> Add type</Button>}>
        <div className="space-y-2">
          {s.leaveTypes.map((t, i) => (
            <div key={i} className="flex items-end gap-2">
              <Field label={i === 0 ? 'Name' : undefined} className="min-w-0 flex-1"><Input value={t.name} onChange={(e) => setType(i, { name: e.target.value })} maxLength={60} aria-label="Leave type name" /></Field>
              <Field label={i === 0 ? 'Days a year' : undefined} className="w-28">
                <Input type="number" min={0} max={366} value={t.perYear ?? ''} onChange={(e) => setType(i, { perYear: e.target.value === '' ? null : Math.max(0, Math.min(366, Number(e.target.value))) })} placeholder="No limit" aria-label={`Days a year of ${t.name || 'leave type'}`} />
              </Field>
              <Field className="pb-2"><Checkbox checked={t.paid} onChange={(paid) => setType(i, { paid })} label="Paid" /></Field>
              <Button size="icon" variant="ghost" aria-label={`Remove ${t.name || 'leave type'}`} disabled={s.leaveTypes.length <= 1} onClick={() => setS({ ...s, leaveTypes: s.leaveTypes.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
        {fieldErr('leaveTypes') && <p className="mt-2 text-xs font-semibold text-bad" role="alert">{fieldErr('leaveTypes')}</p>}
        <p className="mt-3 text-xs text-faint">Unpaid leave counts as loss of pay in payroll. Days a year limits what people can ask for themselves in a calendar year (blank = no limit). Renaming a type does not change requests already made.</p>
      </Panel>
      <div className="xl:col-span-2 flex flex-wrap gap-2">
        <Button type="submit" loading={save.isPending}>Save settings</Button>
        <Button variant="ghost" onClick={() => q.data && setS(q.data)}>Discard changes</Button>
      </div>
    </form>
  )
}

