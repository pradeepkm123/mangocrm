import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { MapPin, Moon, Sun } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import type { GeoPoint } from '@/lib/geo'
import { cn, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import type { AttSettings, PersonRef, Rules, WorkingDays } from './types'
import { useRegister } from './register'
import { SLOT, WEEKDAYS, currentMonth, dayLabel, distText, fromMin, t12, toMin, useServerErrors } from './ui'

type Kind = 'leave' | 'permission' | 'weekoff'
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay()
/** The usual week-offs (by the rules) in the Monday–Sunday week of a date. */
const offsInWeek = (rules: Rules, date: string) => {
  const mon = addDays(date, -((dow(date) + 6) % 7))
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i)).filter((d) => rules.weeklyOff.includes(dow(d)))
}
const pluralDay = (name: string) => `${name}s`

/** What the date range costs: "Wed, 9 Dec · 1 working day (Sundays not counted)". */
function LeavePreview({ from, to, userId }: { from: string; to: string; userId?: string }) {
  const q = useQuery({
    queryKey: ['attendance', 'working-days', userId || 'me', from, to],
    queryFn: () => get<WorkingDays>(`/leave/working-days${qs({ from, to, userId })}`),
    enabled: !!from && !!to && to >= from,
  })
  if (!q.data) return null
  const w = q.data
  const skipped = [
    w.weeklyOff.length ? `${w.weeklyOff.map((d) => pluralDay(WEEKDAYS[d])).join(' and ')} not counted` : null,
    w.holidays.length ? `${w.holidays.length === 1 ? w.holidays[0].name : `${w.holidays.length} holidays`} not counted` : null,
    w.companyLeave ? `${w.companyLeave} day${w.companyLeave === 1 ? '' : 's'} of special leave` : null,
  ].filter(Boolean)
  return (
    <p className={cn('rounded-xl px-3 py-2 text-[13px] font-semibold', w.days ? 'bg-tint text-accent' : 'bg-warn-d text-warn')}>
      {dayLabel(from)}{to !== from ? ` – ${dayLabel(to)}` : ''} · {w.days ? `${w.days} working day${w.days === 1 ? '' : 's'}` : 'no working days — no leave needed'}
      {skipped.length > 0 && <span className="font-normal"> ({skipped.join('; ')})</span>}
    </p>
  )
}

/**
 * Apply for leave, a permission or a week-off change — for yourself, or (attendance managers)
 * for `person`. Leave types come from the organization; the shift and week-off from the person's rules.
 */
export function ApplyDialog({ onClose, person, initial = 'leave' }: { onClose: () => void; person?: PersonRef | null; initial?: Kind }) {
  const qc = useQueryClient()
  const today = ymd()
  const settings = useQuery({ queryKey: ['attendance', 'settings'], queryFn: () => get<AttSettings>('/attendance/settings') })
  const reg = useRegister(person?.id, currentMonth())
  const rules = reg.data?.rules
  const [kind, setKind] = useState<Kind>(initial)
  const [f, setF] = useState({ leaveType: '', half: '' as '' | 'first' | 'second', from: today, to: today, date: today, slot: 'morning' as 'morning' | 'evening', fromTime: '', toTime: '', offDate: addDays(today, 1), workDate: '', reason: '' })
  const { errors, onError } = useServerErrors()
  const types = settings.data?.leaveTypes || []
  const leaveType = f.leaveType || types[0]?.name || ''
  const slotTimes = (slot: 'morning' | 'evening') => {
    if (!rules) return { fromTime: '', toTime: '' }
    return slot === 'morning'
      ? { fromTime: rules.shiftStart, toTime: fromMin(toMin(rules.shiftStart) + 120) }
      : { fromTime: fromMin(toMin(rules.shiftEnd) - 120), toTime: rules.shiftEnd }
  }
  const times = f.fromTime ? { fromTime: f.fromTime, toTime: f.toTime } : slotTimes(f.slot)
  const offs = rules ? offsInWeek(rules, f.offDate) : []
  const workDate = f.workDate && offs.includes(f.workDate) ? f.workDate : offs[0] || ''
  const offIsOff = offs.includes(f.offDate)
  const save = useMutation({
    mutationFn: () => {
      const who = person ? { userId: person.id } : {}
      if (kind === 'leave') return post('/leave', { kind, leaveType, from: f.from, ...(f.half ? { half: f.half } : { to: f.to }), reason: f.reason, ...who })
      if (kind === 'permission') return post('/leave', { kind, slot: f.slot, date: f.date, ...times, reason: f.reason, ...who })
      return post('/leave', { kind, date: f.offDate, workDate, reason: f.reason, ...who })
    },
    onSuccess: () => {
      toast.success(person ? `Sent for approval; ${person.name} is told` : 'Sent for approval')
      qc.invalidateQueries({ queryKey: ['attendance'] })
      onClose()
    },
    onError,
  })
  const ready = f.reason.trim().length >= 3 && (kind !== 'weekoff' || (!!workDate && !offIsOff)) && (kind !== 'leave' || !!leaveType)
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={person ? `Apply for ${person.name}` : 'Apply'}
      description={person ? 'Goes to the usual approvers; they are told it was applied on their behalf.' : 'Your approver is notified.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="apply-form" type="submit" loading={save.isPending} disabled={!ready}>Send for approval</Button></>}
    >
      <form id="apply-form" className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate() }}>
        <Segmented value={kind} onChange={setKind} options={[{ value: 'leave', label: 'Leave' }, { value: 'permission', label: 'Permission' }, { value: 'weekoff', label: 'Week off' }]} />
        {!rules || !settings.data ? <SkeletonRows rows={3} /> : kind === 'leave' ? (
          <>
            <Field label="Leave type" error={errors.leaveType}>
              <div className="flex flex-wrap gap-1.5" role="radiogroup">
                {types.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    role="radio"
                    aria-checked={leaveType === t.name}
                    onClick={() => setF({ ...f, leaveType: t.name })}
                    className={cn('h-8 rounded-full border px-3 text-xs font-bold transition', leaveType === t.name ? 'border-accent bg-tint text-accent' : 'border-line text-dim hover:bg-hover')}
                  >
                    {t.name}{t.paid ? '' : ' · unpaid'}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="How long" error={errors.half}>
              <Segmented value={f.half || 'full'} onChange={(v) => setF({ ...f, half: v === 'full' ? '' : v })} options={[{ value: 'full', label: 'Full day' }, { value: 'first', label: 'First half' }, { value: 'second', label: 'Second half' }]} />
            </Field>
            {f.half ? (
              <>
                <Field label="Date" error={errors.from}><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, to: e.target.value })} /></Field>
                <p className="rounded-xl bg-tint px-3 py-2 text-[13px] font-semibold text-accent">{dayLabel(f.from)} · half day ({f.half} half) · counts as ½ leave</p>
              </>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="From" error={errors.from}><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to })} /></Field>
                  <Field label="To" error={errors.to}><Input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
                </div>
                {f.from && f.to >= f.from && <LeavePreview from={f.from} to={f.to} userId={person?.id} />}
              </>
            )}
          </>
        ) : kind === 'permission' ? (
          <>
            <div className="grid grid-cols-2 gap-2" role="radiogroup">
              {(['morning', 'evening'] as const).map((s) => {
                const Icon = s === 'morning' ? Sun : Moon
                const on = f.slot === s
                return (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setF({ ...f, slot: s, fromTime: '', toTime: '' })}
                    className={cn('rounded-2xl border p-3 text-left transition', on ? 'border-accent bg-tint' : 'border-line hover:bg-hover')}
                  >
                    <Icon className="h-5 w-5" style={{ color: SLOT[s].color }} />
                    <b className="mt-1 block text-[13.5px]">{s === 'morning' ? 'Morning' : 'Evening'}</b>
                    <span className="text-xs text-dim">{s === 'morning' ? 'Come in late' : 'Leave early'}</span>
                  </button>
                )
              })}
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Field label="Date" error={errors.date} className="col-span-2 sm:col-span-1"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
              <Field label="From" error={errors.fromTime}><Input type="time" value={times.fromTime} onChange={(e) => setF({ ...f, ...times, fromTime: e.target.value })} /></Field>
              <Field label="To" error={errors.toTime} hint="Up to 4 hours"><Input type="time" value={times.toTime} onChange={(e) => setF({ ...f, ...times, toTime: e.target.value })} /></Field>
            </div>
            <p className="text-xs text-faint">Shift {t12(rules.shiftStart)} – {t12(rules.shiftEnd)}. A morning permission keeps a late check-in from counting as late.</p>
          </>
        ) : !rules.weeklyOff.length ? (
          <p className="rounded-xl bg-s2 px-3 py-2 text-[13px] text-dim">{person ? `${person.name} has` : 'You have'} no weekly off to move.</p>
        ) : (
          <>
            <p className="text-[13px] text-dim">Take a working day off and work the usual week off ({rules.weeklyOff.map((d) => WEEKDAYS[d]).join(', ')}) of the same week instead. Nothing is taken from leave.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Day off" error={errors.date}><Input type="date" value={f.offDate} onChange={(e) => setF({ ...f, offDate: e.target.value, workDate: '' })} /></Field>
              {offs.length > 1 && (
                <Field label="Work on" error={errors.workDate}>
                  <Select value={workDate} onChange={(e) => setF({ ...f, workDate: e.target.value })}>
                    {offs.map((d) => <option key={d} value={d}>{dayLabel(d)}</option>)}
                  </Select>
                </Field>
              )}
            </div>
            {offIsOff ? (
              <p className="rounded-xl bg-warn-d px-3 py-2 text-[13px] font-semibold text-warn">{dayLabel(f.offDate)} is already a week off. Pick a working day.</p>
            ) : workDate && (
              <p className="rounded-xl bg-tint px-3 py-2 text-[13px] font-semibold text-accent">Off on {dayLabel(f.offDate)} · work on {dayLabel(workDate)} instead</p>
            )}
          </>
        )}
        <Field label="Reason" error={errors.reason}>
          <Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={500} rows={3} placeholder="Required" />
        </Field>
      </form>
    </Dialog>
  )
}

export type OutsideInfo = { distanceM: number; radius: number; office: string }

/** Check-in / check-out from outside the office radius, sent for approval with the place and reason. */
export function SiteRequestDialog({ type, point, info, onClose }: { type: 'in' | 'out'; point: GeoPoint; info: OutsideInfo; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ place: '', phone: '', reason: '' })
  const { errors, onError } = useServerErrors()
  const save = useMutation({
    mutationFn: () => post('/attendance/requests', { type, lat: point.lat, lng: point.lng, accuracy: point.accuracy, place: f.place, phone: f.phone, reason: f.reason }),
    onSuccess: () => {
      toast.success('Attendance request sent for approval')
      qc.invalidateQueries({ queryKey: ['attendance'] })
      onClose()
    },
    onError,
  })
  const ready = f.place.trim().length >= 2 && f.reason.trim().length >= 3
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Ask to ${type === 'in' ? 'check in' : 'check out'} from here`}
      description={`You are ${distText(info.distanceM)} from ${info.office} (allowed: ${distText(info.radius)}). Your approver sees the place, your reason and the location pin.`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="site-form" type="submit" loading={save.isPending} disabled={!ready}>Send for approval</Button></>}
    >
      <form id="site-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate() }}>
        <p className="flex items-center gap-1.5 text-xs text-dim"><MapPin className="h-3.5 w-3.5 text-accent" /> Location recorded{point.accuracy != null ? `, accurate to about ${point.accuracy} m` : ''}.</p>
        <Field label="Where are you?" error={errors.place}><Input value={f.place} onChange={(e) => setF({ ...f, place: e.target.value })} maxLength={120} placeholder="Customer name or area" /></Field>
        <Field label="Contact phone (optional)" error={errors.phone}><Input type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} maxLength={20} placeholder="Customer or site number" /></Field>
        <Field label="Reason" error={errors.reason}><Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={300} rows={3} placeholder="e.g. Installation at the customer site from the morning" /></Field>
      </form>
    </Dialog>
  )
}
