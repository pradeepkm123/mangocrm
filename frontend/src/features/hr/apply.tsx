import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Building2, Check, House, Loader2, LocateFixed, MapPin, MapPinned, MapPinOff, Moon, Search, Store, Sun } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { getPosition, haversineKm, mapsLink, type GeoPoint } from '@/lib/geo'
import { cn, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import type { AttSettings, PersonRef, Rules, WorkingDays } from './types'
import { useRegister } from './register'
import { SLOT, WEEKDAYS, currentMonth, dayLabel, distText, fromMin, t12, toMin, useServerErrors } from './ui'

export type ApplyKind = 'leave' | 'permission' | 'weekoff'
type LeaveBalances = { year: string; userId: string; types: { type: string; paid: boolean; perYear: number | null; taken: number; pending: number; left: number | null }[] }
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay()
/** The usual week-offs (by the rules) in the Monday–Sunday week of a date. */
const offsInWeek = (rules: Rules, date: string) => {
  const mon = addDays(date, -((dow(date) + 6) % 7))
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i)).filter((d) => rules.weeklyOff.includes(dow(d)))
}
const pluralDay = (name: string) => `${name}s`
/** "Fri, 11 Dec 2026" */
const fullDay = (d: string) => dayLabel(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
const TITLE: Record<ApplyKind, string> = { leave: 'Apply for leave', permission: 'Apply for permission', weekoff: 'Take a different day off this week' }
const sectionTitle = 'text-[11px] font-bold uppercase tracking-wider text-faint'

/** What the date range costs: "Wed, 9 Dec 2026 · 1 working day (Sundays not counted)". */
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
      {fullDay(from)}{to !== from ? ` – ${fullDay(to)}` : ''} · {w.days ? `${w.days} working day${w.days === 1 ? '' : 's'}` : 'no working days — no leave needed'}
      {skipped.length > 0 && <span className="font-normal"> ({skipped.join('; ')})</span>}
    </p>
  )
}

/**
 * Apply for leave, a permission or a week-off change — for yourself, or (attendance managers)
 * for `person`. Leave types come from the organization; the shift and week-off from the person's
 * rules. One date carries across the three kinds (`date`: the day picked on the calendar, else today).
 */
export function ApplyDialog({ onClose, person, initial = 'leave', date }: { onClose: () => void; person?: PersonRef | null; initial?: ApplyKind; date?: string }) {
  const qc = useQueryClient()
  const today = ymd()
  const start = date || today
  const settings = useQuery({ queryKey: ['attendance', 'settings'], queryFn: () => get<AttSettings>('/attendance/settings') })
  const reg = useRegister(person?.id, currentMonth())
  const rules = reg.data?.rules
  const [kind, setKind] = useState<ApplyKind>(initial)
  const [f, setF] = useState({ leaveType: '', half: '' as '' | 'first' | 'second', day: start, to: start, slot: 'morning' as 'morning' | 'evening', fromTime: '', toTime: '', workDate: '', reason: '' })
  const { errors, onError } = useServerErrors()
  const types = settings.data?.leaveTypes || []
  const leaveType = f.leaveType || types[0]?.name || ''
  const year = (f.day || start).slice(0, 4)
  const balances = useQuery({
    queryKey: ['attendance', 'leave-balances', person?.id || 'me', year],
    queryFn: () => get<LeaveBalances>(`/leave/balances${qs({ userId: person?.id, year })}`),
    enabled: kind === 'leave',
  })
  const balance = balances.data?.types.find((t) => t.type === leaveType)
  const slotTimes = (slot: 'morning' | 'evening') => {
    if (!rules) return { fromTime: '', toTime: '' }
    return slot === 'morning'
      ? { fromTime: rules.shiftStart, toTime: fromMin(toMin(rules.shiftStart) + 120) }
      : { fromTime: fromMin(toMin(rules.shiftEnd) - 120), toTime: rules.shiftEnd }
  }
  const times = f.fromTime ? { fromTime: f.fromTime, toTime: f.toTime } : slotTimes(f.slot)
  const offs = rules ? offsInWeek(rules, f.day) : []
  const workDate = f.workDate && offs.includes(f.workDate) ? f.workDate : offs[0] || ''
  const dayIsOff = offs.includes(f.day)
  const offNames = rules ? rules.weeklyOff.map((d) => WEEKDAYS[d]).join(' or ') : ''
  const setDay = (d: string) => setF({ ...f, day: d, to: f.to < d ? d : f.to, workDate: '' })
  const save = useMutation({
    mutationFn: () => {
      const who = person ? { userId: person.id } : {}
      if (kind === 'leave') return post('/leave', { kind, leaveType, from: f.day, ...(f.half ? { half: f.half } : { to: f.to }), reason: f.reason, ...who })
      if (kind === 'permission') return post('/leave', { kind, slot: f.slot, date: f.day, ...times, reason: f.reason, ...who })
      return post('/leave', { kind, date: f.day, workDate, reason: f.reason, ...who })
    },
    onSuccess: () => {
      toast.success(person ? `Sent for approval; ${person.name} is told` : 'Sent for approval')
      qc.invalidateQueries({ queryKey: ['attendance'] })
      onClose()
    },
    onError,
  })
  const ready = f.reason.trim().length >= 3 && !!f.day && (kind !== 'weekoff' || (!!workDate && !dayIsOff)) && (kind !== 'leave' || !!leaveType)
  const placeholder = kind === 'leave' ? 'e.g. Family function' : kind === 'permission' ? (f.slot === 'morning' ? 'e.g. Bank work in the morning' : 'e.g. Parent–teacher meeting at school') : `e.g. Family function on ${WEEKDAYS[dow(f.day)]}`
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={person ? `${TITLE[kind]} — ${person.name}` : TITLE[kind]}
      description={person ? 'Goes to the usual approvers; they are told it was applied on their behalf.' : 'Your approver is notified.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="apply-form" type="submit" loading={save.isPending} disabled={!ready}>Send for approval</Button></>}
    >
      <form id="apply-form" className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate() }}>
        <Segmented label="What to ask for" className="w-full [&>button]:flex-1" value={kind} onChange={setKind} options={[{ value: 'leave', label: 'Leave' }, { value: 'permission', label: 'Permission' }, { value: 'weekoff', label: 'Week off' }]} />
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
              {balance && (
                <p className="mt-1.5 text-[12.5px] text-dim" aria-live="polite">
                  {balance.left != null
                    ? `${balance.left} day${balance.left === 1 ? '' : 's'} of ${balance.type} left in ${year} (${balance.perYear} a year; ${balance.taken} taken${balance.pending ? `, ${balance.pending} waiting for approval` : ''})`
                    : `${balance.taken} day${balance.taken === 1 ? '' : 's'} of ${balance.type} taken in ${year}${balance.pending ? `, ${balance.pending} waiting for approval` : ''}`}
                </p>
              )}
            </Field>
            <Field label="How long?" error={errors.half}>
              <Segmented className="w-full [&>button]:flex-1" value={f.half || 'full'} onChange={(v) => setF({ ...f, half: v === 'full' ? '' : v })} options={[{ value: 'full', label: 'Full day' }, { value: 'first', label: 'First half' }, { value: 'second', label: 'Second half' }]} />
            </Field>
            {f.half ? (
              <>
                <Field label="Date" error={errors.from}><Input type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value, to: e.target.value })} /></Field>
                <p className="rounded-xl bg-tint px-3 py-2 text-[13px] font-semibold text-accent">{fullDay(f.day)} · half day ({f.half} half) · counts as ½ leave</p>
              </>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="From" error={errors.from}><Input type="date" value={f.day} onChange={(e) => setDay(e.target.value)} /></Field>
                  <Field label="To" error={errors.to}><Input type="date" value={f.to} min={f.day} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
                </div>
                {f.day && f.to >= f.day && <LeavePreview from={f.day} to={f.to} userId={person?.id} />}
              </>
            )}
          </>
        ) : kind === 'permission' ? (
          <>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Morning or evening">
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
            <Field label="Date" error={errors.date} hint={f.day ? fullDay(f.day) : undefined}><Input type="date" value={f.day} onChange={(e) => setDay(e.target.value)} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="From" error={errors.fromTime}><Input type="time" value={times.fromTime} onChange={(e) => setF({ ...f, ...times, fromTime: e.target.value })} /></Field>
              <Field label="To" error={errors.toTime} hint="Up to 4 hours"><Input type="time" value={times.toTime} onChange={(e) => setF({ ...f, ...times, toTime: e.target.value })} /></Field>
            </div>
            <p className="text-xs text-faint">Shift {t12(rules.shiftStart)} – {t12(rules.shiftEnd)}. A morning permission keeps a late check-in from counting as late.</p>
          </>
        ) : !rules.weeklyOff.length ? (
          <p className="rounded-xl bg-s2 px-3 py-2 text-[13px] text-dim">{person ? `${person.name} has` : 'You have'} no weekly off to move.</p>
        ) : (
          <>
            <p className="text-[13px] text-dim">
              {person ? `${person.name}’s` : 'Your'} usual week off is <b className="text-fg">{offNames}</b>. Pick the day {person ? 'they want' : 'you want'} off instead — that week’s {offNames} becomes a normal working day.
              {' '}Sent to {person ? 'the approvers' : 'your approver'} for approval; nothing is taken from leave.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={person ? 'Take the week off on' : 'Take my week off on'} error={errors.date}><Input type="date" value={f.day} onChange={(e) => setDay(e.target.value)} /></Field>
              {offs.length > 1 && (
                <Field label="Work on" error={errors.workDate}>
                  <Select value={workDate} onChange={(e) => setF({ ...f, workDate: e.target.value })}>
                    {offs.map((d) => <option key={d} value={d}>{dayLabel(d)}</option>)}
                  </Select>
                </Field>
              )}
            </div>
            {dayIsOff ? (
              <p className="rounded-xl bg-warn-d px-3 py-2 text-[13px] font-semibold text-warn">{fullDay(f.day)} is already a week off. Pick a working day.</p>
            ) : workDate && (
              <p className="rounded-xl bg-tint px-3 py-2 text-[13px] font-semibold text-accent">Off on {fullDay(f.day)} · work on {fullDay(workDate)} instead</p>
            )}
          </>
        )}
        <Field label="Reason" error={errors.reason}>
          <Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={500} rows={3} placeholder={placeholder} />
        </Field>
      </form>
    </Dialog>
  )
}

export type OutsideInfo = { distanceM: number; radius: number; office: string }
type Pin = { state: 'locating' | 'ok' | 'error'; point?: GeoPoint; error?: string }
type PickCustomer = { id: string; name: string; company?: string; phone?: string; city?: string }
/** Where the person worked. Only a customer site asks for the customer; another place asks for its name. */
type Where = 'office' | 'home' | 'customer' | 'other'
const WHERE = [
  { value: 'office' as const, label: <><Building2 className="h-3.5 w-3.5" aria-hidden /> Office</> },
  { value: 'home' as const, label: <><House className="h-3.5 w-3.5" aria-hidden /> Home</> },
  { value: 'customer' as const, label: <><Store className="h-3.5 w-3.5" aria-hidden /> Customer site</> },
  { value: 'other' as const, label: <><MapPinned className="h-3.5 w-3.5" aria-hidden /> Other place</> },
]
const REASON_EXAMPLE: Record<Where | '', string> = {
  '': 'e.g. Forgot to check in at the office',
  office: 'e.g. Forgot to check in at the office',
  home: 'e.g. Working from home on the app release',
  customer: 'e.g. Camera installation at customer site',
  other: 'e.g. Bank work for the office',
}
const DAYS_BACK = 30
const nowHM = () => new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const geoError = (e: unknown) => (e instanceof Error ? e.message : 'Your location is not available right now.')

/** Where the pin is against the nearest office: "2.3 km from Head office" / "inside Head office (45 m)". */
function pinLine(p: GeoPoint, offices: AttSettings['offices']) {
  if (!offices.length) return null
  const near = offices.map((o) => ({ o, m: haversineKm(p, o) * 1000 })).sort((a, b) => a.m - b.m)[0]
  return near.m <= near.o.radius + (p.accuracy || 0) ? `At ${near.o.name} (${distText(near.m)} away)` : `${distText(near.m)} from ${near.o.name}`
}

/**
 * Check in / out request: worked at the office (forgot to check in or out), from home, at a customer
 * site or another place. Sends the location pin, where they worked (a customer is asked for only at
 * a customer site: picked from the CRM when the person may see customers, else typed), the day (today
 * or the last 30 days) with a check-in and/or check-out time, and a reason. `outside` opens it from a
 * punch made beyond the office radius, with that pin and the time now filled in; `date` opens it on a day.
 */
export function AttendanceRequestDialog({ onClose, outside, date }: { onClose: () => void; outside?: { type: 'in' | 'out'; point: GeoPoint; info: OutsideInfo }; date?: string }) {
  const qc = useQueryClient()
  const can = useCan()
  const today = ymd()
  const seesCustomers = can('customers.view')
  const [pin, setPin] = useState<Pin>(outside ? { state: 'ok', point: outside.point } : { state: 'locating' })
  // Nothing is picked for them: the office, home and a customer site are all common.
  const [where, setWhere] = useState<Where | ''>('')
  const [officePick, setOfficePick] = useState('')
  const [tried, setTried] = useState(false) // Send was pressed with something missing: say what
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [customer, setCustomer] = useState<PickCustomer | null>(null)
  const [f, setF] = useState({ place: '', date: date || today, checkIn: outside?.type === 'in' ? nowHM() : '', checkOut: outside?.type === 'out' ? nowHM() : '', reason: '' })
  const { errors, onError } = useServerErrors()
  const settings = useQuery({ queryKey: ['attendance', 'settings'], queryFn: () => get<AttSettings>('/attendance/settings') })
  const reg = useRegister(undefined, f.date.slice(0, 7))
  const day = reg.data?.days.find((d) => d.date === f.date) || null
  const customers = useQuery({ queryKey: ['customers', 'pick', dq], queryFn: () => get<PickCustomer[]>(`/customers/pick${qs({ q: dq || undefined })}`), enabled: seesCustomers && where === 'customer' })
  const offices = settings.data?.offices || []
  // The office: the one they pick, else the nearest to the pin.
  const nearest = pin.point && offices.length ? [...offices].sort((a, b) => haversineKm(pin.point!, a) - haversineKm(pin.point!, b))[0].name : offices[0]?.name || ''
  const office = officePick || nearest

  // The pin is taken as the dialog opens (already there when it opens from a punch outside the office).
  useEffect(() => {
    if (outside) return
    let live = true
    getPosition().then((p) => live && setPin({ state: 'ok', point: p }), (e) => live && setPin({ state: 'error', error: geoError(e) }))
    return () => { live = false }
  }, [outside])
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  const locate = async () => {
    setPin({ state: 'locating' })
    try {
      setPin({ state: 'ok', point: await getPosition() })
    } catch (e) {
      setPin({ state: 'error', error: geoError(e) })
    }
  }

  const when = f.date === today ? 'today' : `on ${dayLabel(f.date)}`
  const hasIn = !!day?.in, hasOut = !!day?.out
  const sendIn = !hasIn && !!f.checkIn
  const sendOut = !hasOut && !!f.checkOut
  const order = sendIn && sendOut && toMin(f.checkOut) <= toMin(f.checkIn)
  const note = !day ? null
    : hasIn && hasOut ? `You checked in at ${t12(day.in)} and out at ${t12(day.out)} ${when}. There is nothing to ask for.`
      : hasIn ? `You already checked in ${when} at ${t12(day.in)}. Fill only the check-out time.`
        : day.pending.includes('attendance') ? `A request for ${when} is already waiting for approval.`
          : 'Fill the check-in time, the check-out time, or both.'
  const save = useMutation({
    mutationFn: () => post('/attendance/requests', {
      date: f.date,
      ...(sendIn ? { checkIn: f.checkIn } : {}),
      ...(sendOut ? { checkOut: f.checkOut } : {}),
      lat: pin.point!.lat, lng: pin.point!.lng, ...(pin.point!.accuracy != null ? { accuracy: pin.point!.accuracy } : {}),
      where,
      ...(where === 'office' ? (office ? { place: office } : {})
        : where === 'home' ? {}
          : where === 'customer' && customer ? { customerId: customer.id }
            : { place: f.place.trim() }),
      ...(f.reason.trim() ? { reason: f.reason.trim() } : {}),
    }),
    onSuccess: () => {
      toast.success('Attendance request sent for approval')
      qc.invalidateQueries({ queryKey: ['attendance'] })
      onClose()
    },
    onError,
  })
  const placeOk = where === 'office' || where === 'home' || (where === 'customer' && !!customer) || ((where === 'customer' || where === 'other') && f.place.trim().length >= 2)
  // What is still missing. Send stays pressable and, when pressed, says what to fill (the reason is optional).
  const need = {
    pin: pin.state === 'locating' ? 'Wait for your location to be captured' : pin.state === 'error' ? 'Allow your location and press Get my location' : null,
    where: !where ? 'Pick where you worked: Office, Home, Customer site or Other place' : null,
    place: !where || placeOk ? null : where === 'other' ? 'Type where you were' : seesCustomers ? 'Pick the customer or type the place' : 'Type the customer’s name or area',
    time: !sendIn && !sendOut ? 'Fill the check-in time, the check-out time, or both' : null,
  }
  const firstMissing = need.pin ? 'pin' : need.where || need.place ? 'where' : need.time ? 'time' : null
  const ready = !firstMissing && !order
  const submit = () => {
    if (ready) return save.mutate()
    setTried(true)
    if (firstMissing) requestAnimationFrame(() => document.querySelector(`#site-form [data-part="${firstMissing}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
  }
  const shown = (msg: string | null) => (tried ? msg || undefined : undefined)
  const pinAt = pin.point ? pinLine(pin.point, settings.data?.offices || []) : null
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Check in / out request"
      description={outside
        ? `You are ${distText(outside.info.distanceM)} from ${outside.info.office} (allowed: ${distText(outside.info.radius)}). Your location pin and where you worked are sent to your approver.`
        : 'For a day you worked from home or at a customer site, or forgot to check in or out. Your location pin and where you worked are sent to your approver.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="site-form" type="submit" loading={save.isPending} disabled={hasIn && hasOut}>Send for approval</Button></>}
    >
      <form id="site-form" className="space-y-5" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <section className="space-y-2" aria-label="Your location pin" data-part="pin">
          <h3 className={sectionTitle}>1 · Your location pin</h3>
          <div className={cn('flex flex-wrap items-center gap-3 rounded-2xl border px-3 py-2.5', pin.state === 'ok' ? 'border-ok/40 bg-ok-d' : pin.state === 'error' ? 'border-bad/30 bg-bad-d' : 'border-line bg-s2')} role="status">
            {pin.state === 'locating' ? <Loader2 className="h-5 w-5 shrink-0 animate-spin text-accent" /> : pin.state === 'ok' ? <MapPin className="h-5 w-5 shrink-0 text-ok" /> : <MapPinOff className="h-5 w-5 shrink-0 text-bad" />}
            <div className="min-w-0 flex-1 text-[13px]">
              <b className={cn('block', pin.state === 'ok' ? 'text-ok' : pin.state === 'error' ? 'text-bad' : '')}>
                {pin.state === 'locating' ? 'Getting your location…' : pin.state === 'ok' ? 'Location captured' : 'Location not captured'}
              </b>
              {pin.state === 'ok' && pin.point && (
                <span className="block text-xs text-dim">
                  {pinAt ? `${pinAt} · ` : ''}{pin.point.accuracy ? `accurate to about ${pin.point.accuracy} m · ` : ''}
                  <a href={mapsLink(pin.point)} target="_blank" rel="noreferrer" className="font-bold text-accent hover:underline">View on map</a>
                </span>
              )}
              {pin.state === 'error' && <span className="block text-xs text-dim">{pin.error}</span>}
            </div>
            {pin.state !== 'locating' && (
              <Button size="sm" variant={pin.state === 'ok' ? 'ghost' : 'primary'} onClick={locate}><LocateFixed className="h-3.5 w-3.5" /> {pin.state === 'ok' ? 'Again' : 'Get my location'}</Button>
            )}
          </div>
          {shown(need.pin) && <p role="alert" className="text-xs font-semibold text-bad">{need.pin}</p>}
        </section>

        <section className="space-y-3" aria-label="Where you worked" data-part="where">
          <h3 className={sectionTitle}>2 · Where did you work?</h3>
          <Segmented<Where | ''>
            value={where}
            onChange={(w) => { setWhere(w); setF({ ...f, place: '' }); setCustomer(null) }}
            options={WHERE}
            label="Where did you work?"
            className={cn('grid w-full grid-cols-2 sm:flex [&>button]:justify-center [&>button]:whitespace-nowrap sm:[&>button]:grow', shown(need.where) && 'border-bad')}
          />
          {shown(need.where) && <p role="alert" className="-mt-1 text-xs font-semibold text-bad">{need.where}</p>}
          {where === 'office' && (offices.length > 1 ? (
            <Field label="Which office?">
              <Select value={office} onChange={(e) => setOfficePick(e.target.value)}>
                {offices.map((o) => <option key={o.name} value={o.name}>{o.name}</option>)}
              </Select>
            </Field>
          ) : (
            <p className="text-xs text-dim">Sent as {office ? <b className="text-fg">{office}</b> : 'the office'}. No customer needed.</p>
          ))}
          {where === 'home' && <p className="text-xs text-dim">Sent as <b className="text-fg">Home (work from home)</b>. No customer needed.</p>}
          {where === 'other' && (
            <Field label="Where were you?" error={errors.place || shown(need.place)}>
              <Input value={f.place} maxLength={120} onChange={(e) => setF({ ...f, place: e.target.value })} placeholder="e.g. Bank, Anna Salai" />
            </Field>
          )}
          {where === 'customer' && seesCustomers && (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
                <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search customer name, phone or area" aria-label="Search customer" />
              </div>
              <div className="scrollbar-thin max-h-48 overflow-y-auto rounded-2xl border border-line" role="radiogroup" aria-label="Customers" aria-busy={customers.isFetching}>
                {customers.isPending ? <div className="p-3"><SkeletonRows rows={3} /></div> : !customers.data?.length ? (
                  <p className="px-3 py-3 text-[13px] text-dim">{customers.error ? 'Could not load customers. Type the place below.' : dq ? `No customer matches “${dq}”. Type the place below.` : 'No customers yet. Type the place below.'}</p>
                ) : customers.data.map((c) => {
                  const on = customer?.id === c.id
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => { setCustomer(on ? null : c); setF({ ...f, place: '' }) }}
                      className={cn('flex w-full items-center gap-2 border-b border-line px-3 py-2 text-left last:border-b-0 transition', on ? 'bg-tint' : 'hover:bg-hover')}
                    >
                      <span className="min-w-0 flex-1">
                        <b className="block truncate text-[13px]">{c.name}{c.company && c.company !== c.name ? ` · ${c.company}` : ''}</b>
                        <span className="block truncate text-xs text-dim">{[c.phone, c.city].filter(Boolean).join(' · ') || '—'}</span>
                      </span>
                      {on && <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden />}
                    </button>
                  )
                })}
              </div>
            </>
          )}
          {where === 'customer' && (
            <Field label={seesCustomers ? 'Not in the list? Type the place / customer' : 'Which customer? (name or area)'} error={errors.place || shown(need.place)}>
              <Input value={f.place} maxLength={120} onChange={(e) => { setF({ ...f, place: e.target.value }); if (e.target.value) setCustomer(null) }} placeholder="e.g. New customer site, Srirangam" />
            </Field>
          )}
        </section>

        <section className="space-y-3" aria-label="Date and time" data-part="time">
          <h3 className={sectionTitle}>3 · Date &amp; time</h3>
          <Field label="Date" error={errors.date} hint={f.date ? fullDay(f.date) : undefined}>
            <Input type="date" value={f.date} min={addDays(today, -DAYS_BACK)} max={today} onChange={(e) => setF({ ...f, date: e.target.value || today })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Check-in time" error={errors.checkIn || (!hasIn ? shown(need.time && 'Fill the check-in or check-out time') : undefined)}>
              <Input type="time" value={hasIn ? day!.in! : f.checkIn} disabled={hasIn} onChange={(e) => setF({ ...f, checkIn: e.target.value })} />
            </Field>
            <Field label="Check-out time" error={errors.checkOut || (order ? 'Must be after the check-in' : hasIn ? shown(need.time && 'Fill the check-out time') : undefined)}>
              <Input type="time" value={hasOut ? day!.out! : f.checkOut} disabled={hasOut} onChange={(e) => setF({ ...f, checkOut: e.target.value })} />
            </Field>
          </div>
          {note && <p className={cn('text-xs', hasIn && hasOut ? 'font-semibold text-warn' : 'text-dim')}>{note}</p>}
        </section>

        <Field label="Reason (optional)" error={errors.reason}>
          <Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={300} rows={3} placeholder={REASON_EXAMPLE[where]} />
        </Field>
      </form>
    </Dialog>
  )
}
