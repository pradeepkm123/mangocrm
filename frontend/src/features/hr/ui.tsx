import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { CalendarSync, Camera, ChevronLeft, ChevronRight, Loader2, MapPin, MapPinned, Palmtree, Phone, Sunrise, Sunset, Trash2, X } from 'lucide-react'
import { ApiError, del, post } from '@/lib/api'
import { mapsLink } from '@/lib/geo'
import { uploadPhoto } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn, fmtDateTime, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Avatar, Badge, ScrollRow, type Tone } from '@/components/ui/misc'
import { Field } from '@/components/ui/form'
import { useConfirm } from '@/components/ui/dialog'
import { BranchChip } from '../settings/Branches'
import { errMsg } from '../shared'
import type { DayCode, LeaveReq, PersonRef, Rules } from './types'

export const currentMonth = () => ymd().slice(0, 7)
export const addMonths = (m: string, n: number) => {
  const [y, mm] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7)
}
export const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
export const dayLabel = (d: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { ...opts, timeZone: 'UTC' })
/** 24-hour "HH:MM" → "9:05 am". */
export const t12 = (hm?: string | null) => {
  if (!hm) return '—'
  const [h, m] = hm.split(':').map(Number)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}
export const hm = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(Math.round(minutes % 60)).padStart(2, '0')}m`
export const toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m }
export const fromMin = (n: number) => { const c = Math.max(0, Math.min(Math.round(n), 1439)); return `${String(Math.floor(c / 60)).padStart(2, '0')}:${String(c % 60).padStart(2, '0')}` }
export const distText = (m?: number | null) => (m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`)
export const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))
export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`
export const personOf = (u: PersonRef | string | undefined | null): PersonRef => (u && typeof u === 'object' ? u : { id: String(u || ''), name: 'Former member' })
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const daysUntil = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5)
export const inDaysText = (n: number) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 0 ? `in ${n} days` : `${-n} days ago`)

/** "10:00 am – 8:00 pm · late after 10:10 am · Week off: Sunday" */
export const rulesLine = (r: Pick<Rules, 'shiftStart' | 'shiftEnd' | 'lateAfter' | 'weeklyOff'>) =>
  `${t12(r.shiftStart)} – ${t12(r.shiftEnd)} · late after ${t12(r.lateAfter)} · ${r.weeklyOff.length ? `Week off: ${r.weeklyOff.map((d) => WEEKDAYS[d]).join(', ')}` : 'No week off'}`

/** Current time, ticking. */
export function useClock(everyMs = 15_000) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), everyMs)
    return () => clearInterval(t)
  }, [everyMs])
  return now
}
/** Time in India (the attendance clock). */
export const istTime = (d: Date, seconds = false) => d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hour12: true })

/** Day status colours and labels (calendar, legend, badges). */
export const CODE: Record<DayCode, { label: string; short: string; color: string }> = {
  present: { label: 'Present', short: '', color: '#1f9255' },
  half: { label: 'Half day', short: 'Half', color: '#b07d0e' },
  absent: { label: 'Absent', short: 'Absent', color: '#d6322c' },
  leave: { label: 'Leave', short: 'Leave', color: '#7c4dff' },
  leave_half: { label: 'Half-day leave', short: '½ Leave', color: '#7c4dff' },
  holiday: { label: 'Holiday', short: 'Holiday', color: '#7a7891' },
  weekoff: { label: 'Week off', short: 'Off', color: '#7a7891' },
  company_leave: { label: 'Special leave', short: 'Special', color: '#0e8a8a' },
  today: { label: 'Not in yet', short: 'Today', color: '#c27a06' },
  future: { label: 'Upcoming', short: '', color: '' },
  na: { label: 'Not joined', short: '—', color: '' },
}
export const LATE = '#d6322c'
export const WAITING = '#c27a06'
export const SLOT = {
  morning: { label: 'Morning permission', short: 'M', color: '#2f6fe4', hint: 'come in late' },
  evening: { label: 'Evening permission', short: 'E', color: '#0e8a8a', hint: 'leave early' },
} as const

export function MonthNav({ month, onChange, max }: { month: string; onChange: (m: string) => void; max?: string }) {
  return (
    <div className="flex items-center gap-1 rounded-xl border border-line bg-surface p-1">
      <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Previous month" onClick={() => onChange(addMonths(month, -1))}>
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <b className="min-w-[8.5rem] text-center text-[13.5px]">{monthLabel(month)}</b>
      <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="Next month" disabled={!!max && month >= max} onClick={() => onChange(addMonths(month, 1))}>
        <ChevronRight className="h-4 w-4" />
      </Button>
    </div>
  )
}

/** Horizontally scrollable tab strip (fits phones). */
export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[] }) {
  return (
    <ScrollRow className="mb-4">
      <div className="inline-flex rounded-xl border border-line bg-s2 p-1" role="tablist">
        {items.map((o) => (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={value === o.value}
            onClick={() => onChange(o.value)}
            className={cn('flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-bold text-dim transition', value === o.value && 'bg-surface text-fg shadow-panel')}
          >
            {o.label}
          </button>
        ))}
      </div>
    </ScrollRow>
  )
}

export function Stat({ label, value, color, sub }: { label: string; value: ReactNode; color?: string; sub?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-surface px-3 py-2.5">
      <b className="block text-[20px] font-extrabold leading-tight tracking-tight" style={color ? { color } : undefined}>{value}</b>
      <small className="block truncate text-[11.5px] font-bold text-dim">{label}</small>
      {sub && <small className="block truncate text-[11px] text-faint">{sub}</small>}
    </div>
  )
}

/** Avatar, name and the role / branch chips of a person. */
export function PersonLine({ p, sub, size = 'md', right }: { p: PersonRef; sub?: ReactNode; size?: 'sm' | 'md'; right?: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <Avatar name={p.name} src={p.photoUrl} size={size} />
      <span className="min-w-0 flex-1">
        <b className="block truncate text-[13.5px]">{p.name}</b>
        <span className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-dim">
          {sub ?? <>{p.role && <Badge className="px-1.5 py-0 text-[10.5px]">{p.role}</Badge>}<BranchChip id={p.branchId} className="px-1.5 py-0 text-[10.5px]" /></>}
        </span>
      </span>
      {right}
    </span>
  )
}

const STATUS_TONE: Record<LeaveReq['status'], Tone> = { pending: 'warn', approved: 'ok', rejected: 'bad', cancelled: 'neutral' }
const STATUS_LABEL: Record<LeaveReq['status'], string> = { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled' }
export const reqColor = (r: LeaveReq) =>
  r.kind === 'permission' ? SLOT[r.slot || 'morning'].color : r.kind === 'weekoff' ? CODE.weekoff.color : r.kind === 'attendance' ? '#c2410c' : CODE.leave.color
export const reqTitle = (r: LeaveReq) =>
  r.kind === 'permission'
    ? r.slot ? SLOT[r.slot].label : 'Permission'
    : r.kind === 'weekoff'
      ? 'Week-off change'
      : r.kind === 'attendance'
        ? `Attendance request · ${PUNCH[r.site?.type || 'in']}`
        : `${r.leaveType || 'Leave'}${r.half ? ` · ${r.half} half` : ''}`
const PUNCH = { in: 'check-in', out: 'check-out', both: 'check-in & check-out' } as const
export const reqWhen = (r: LeaveReq) => {
  if (r.kind === 'permission') return `${dayLabel(r.from)} · ${t12(r.fromTime)} – ${t12(r.toTime)}`
  if (r.kind === 'weekoff') return `Off ${dayLabel(r.from)} · work ${r.workDate ? dayLabel(r.workDate) : '—'} instead`
  if (r.kind === 'attendance') return r.site?.type === 'both' ? `${dayLabel(r.from)} · in ${t12(r.site.time)} · out ${t12(r.site.outTime)}` : `${dayLabel(r.from)} · ${t12(r.site?.time)}`
  return r.from === r.to ? dayLabel(r.from) : `${dayLabel(r.from)} – ${dayLabel(r.to)}`
}
/** Leave, morning / evening permission, week-off change, attendance request. */
export function ReqIcon({ r, className }: { r: LeaveReq; className?: string }) {
  if (r.kind === 'permission') return r.slot === 'evening' ? <Sunset className={className} aria-hidden /> : <Sunrise className={className} aria-hidden />
  if (r.kind === 'weekoff') return <CalendarSync className={className} aria-hidden />
  if (r.kind === 'attendance') return <MapPinned className={className} aria-hidden />
  return <Palmtree className={className} aria-hidden />
}

/** A leave / permission / week-off / attendance request with the actions the caller may take. */
export function RequestCard({ r, showPerson }: { r: LeaveReq; showPerson?: boolean }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const can = useCan()
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown; msg: string }) => (path === 'delete' ? del(`/leave/${r.id}`) : post(`/leave/${r.id}/${path}`, body)),
    onSuccess: (_d, v) => {
      toast.success(v.msg)
      qc.invalidateQueries({ queryKey: ['attendance'] })
    },
    onError: errMsg,
  })
  const person = personOf(r.userId)
  const what = reqTitle(r).toLowerCase()
  const waitingCancel = r.status === 'approved' && !!r.cancelRequest?.at
  const decide = async (status: 'approved' | 'rejected') => {
    if (status === 'rejected') {
      const c = await confirm({ title: `Reject this ${what}?`, body: `${person.name} · ${reqWhen(r)}`, confirm: 'Reject', danger: true, reason: { label: 'Reason (sent to the person)' } })
      if (c.ok) act.mutate({ path: 'decide', body: { status, note: c.reason }, msg: 'Rejected' })
    } else act.mutate({ path: 'decide', body: { status }, msg: r.kind === 'attendance' ? 'Approved — the punch is on their day' : 'Approved' })
  }
  const cancelDecide = async (approve: boolean) => {
    const c = await confirm({ title: approve ? 'Approve the cancellation?' : 'Keep this approved?', body: approve ? 'The days count as normal working days again.' : 'The request stays approved.', confirm: approve ? 'Approve cancellation' : 'Keep it', reason: { label: 'Note (optional)' } })
    if (c.ok) act.mutate({ path: 'cancel-decide', body: { approve, note: c.reason }, msg: approve ? 'Cancellation approved' : 'Kept as approved' })
  }
  const cancel = async () => {
    if (r.status === 'pending') {
      const c = await confirm({ title: 'Cancel this request?', confirm: 'Cancel request', danger: true })
      if (c.ok) act.mutate({ path: 'cancel', body: {}, msg: 'Request cancelled' })
    } else {
      const c = await confirm({ title: 'Ask to cancel this approved request?', body: 'Your approver must agree before it is cancelled.', confirm: 'Send', reason: { label: 'Why do you want to cancel it?', required: true } })
      if (c.ok) act.mutate({ path: 'cancel', body: { reason: c.reason }, msg: 'Cancellation sent for approval' })
    }
  }
  const remove = async () => {
    const c = await confirm({
      title: `Delete this ${what}?`,
      body: r.status === 'approved' ? (r.kind === 'attendance' ? 'The punch it created is removed from the day. The person is told.' : 'It stops counting on their calendar. The person is told.') : 'The person is told.',
      confirm: 'Delete',
      danger: true,
    })
    if (c.ok) act.mutate({ path: 'delete', body: null, msg: 'Request deleted' })
  }
  const s = r.site
  return (
    <div className="rounded-2xl border border-line p-3">
      <div className="flex flex-wrap items-start gap-2">
        {showPerson ? <Avatar name={person.name} src={person.photoUrl} size="sm" /> : (
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in srgb, ${reqColor(r)} 13%, var(--surface))`, color: reqColor(r) }}>
            <ReqIcon r={r} className="h-[18px] w-[18px]" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <b className="block text-[13.5px]">{showPerson ? `${person.name} · ` : ''}<span style={showPerson ? { color: `color-mix(in srgb, ${reqColor(r)} 60%, var(--text))` } : undefined}>{reqTitle(r)}</span></b>
          <span className="block text-xs text-dim">
            {reqWhen(r)}
            {r.kind === 'leave' ? ` · ${r.half ? '½ day' : plural(r.days, 'working day')}${r.paid ? '' : ' unpaid'}` : ''}
          </span>
        </div>
        <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
        {waitingCancel && <Badge tone="warn">Cancel requested</Badge>}
      </div>
      {s && (
        <div className="mt-2 space-y-0.5 rounded-xl bg-s2 px-3 py-2 text-[12.5px]">
          <span className="flex items-center gap-1.5 font-semibold"><MapPin className="h-3.5 w-3.5 shrink-0 text-accent" /><span className="min-w-0 break-words">{s.place}</span></span>
          {s.customerId && can('customers.view') && <Link to={`/customers/${s.customerId}`} className="block font-bold text-accent hover:underline">Open customer</Link>}
          {s.distanceM != null && <span className="block text-dim">Pin {distText(s.distanceM)} from {s.officeName || 'the office'}{s.outside === false ? ' (inside the office radius)' : ''}</span>}
          {s.phone && <a href={`tel:${s.phone}`} className="flex items-center gap-1.5 text-dim hover:text-accent"><Phone className="h-3 w-3" />{s.phone}</a>}
          {s.lat != null && s.lng != null && (
            <a href={mapsLink({ lat: s.lat, lng: s.lng })} target="_blank" rel="noreferrer" className="block font-bold text-accent hover:underline">
              View location pin on map{s.accuracy != null ? ` (±${Math.round(s.accuracy)} m)` : ''}
            </a>
          )}
        </div>
      )}
      <p className="mt-1.5 break-words text-[13px]">{r.reason}</p>
      {waitingCancel && <p className="mt-1 text-xs text-warn">Cancel reason: {r.cancelRequest!.reason}</p>}
      <p className="mt-1 text-xs text-faint">
        Sent {fmtDateTime(r.createdAt)}{r.appliedByName ? ` · applied by ${r.appliedByName}` : ''}
        {r.decidedByName && (
          <span className="block">
            {r.status === 'rejected' ? 'Rejected' : 'Approved'} by {r.decidedByName}{r.decidedAt ? ` · ${fmtDateTime(r.decidedAt)}` : ''}{r.decisionNote ? ` — ${r.decisionNote}` : ''}
          </span>
        )}
        {r.cancelNote && <span className="block">{r.cancelNote}</span>}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {r.canDecide && r.status === 'pending' && (
          <>
            <Button size="sm" loading={act.isPending} onClick={() => decide('approved')}>Approve</Button>
            <Button size="sm" variant="secondary" disabled={act.isPending} onClick={() => decide('rejected')}>Reject</Button>
          </>
        )}
        {r.canDecide && waitingCancel && (
          <>
            <Button size="sm" loading={act.isPending} onClick={() => cancelDecide(true)}>Approve cancellation</Button>
            <Button size="sm" variant="secondary" disabled={act.isPending} onClick={() => cancelDecide(false)}>Keep it</Button>
          </>
        )}
        {r.mine && (r.status === 'pending' || (r.status === 'approved' && !waitingCancel && r.kind !== 'attendance')) && (
          <Button size="sm" variant="ghost" disabled={act.isPending} onClick={cancel}>{r.status === 'pending' ? 'Cancel request' : 'Ask to cancel'}</Button>
        )}
        {r.canDelete && (
          <Button size="sm" variant="ghost" className="ml-auto text-bad" disabled={act.isPending} onClick={remove}><Trash2 className="h-3.5 w-3.5" /> Delete</Button>
        )}
      </div>
    </div>
  )
}

/** Field-level server errors for plain (non react-hook-form) forms; the toast comes from errMsg. */
export function useServerErrors() {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const onError = (e: unknown) => {
    setErrors(e instanceof ApiError ? e.fieldErrors() : {})
    errMsg(e)
  }
  return { errors, onError, clear: () => setErrors({}) }
}

/** Front-camera selfie for check-in/out, uploaded as an `attendance.selfie` file. */
export function SelfieCapture({ value, onChange, required }: { value: FileRef | null; onChange: (f: FileRef | null) => void; required?: boolean }) {
  const [busy, setBusy] = useState(false)
  const pick = async (file?: File) => {
    if (!file) return
    setBusy(true)
    try {
      onChange(await uploadPhoto(file, 'attendance.selfie'))
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Field label={required ? 'Selfie (required)' : 'Selfie (optional)'} hint="Opens the front camera on phones.">
      {value ? (
        <div className="relative inline-block">
          <img src={value.url} alt="Your selfie" className="h-24 w-24 rounded-2xl border border-line object-cover" />
          <Button size="icon" variant="secondary" className="absolute -right-2 -top-2 h-7 w-7 rounded-full" aria-label="Remove selfie" onClick={() => onChange(null)}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      ) : (
        <label className={cn('flex h-24 w-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-line text-xs font-bold text-dim hover:bg-hover', busy && 'pointer-events-none opacity-60')}>
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Camera className="h-5 w-5" />}
          {busy ? 'Uploading' : 'Take selfie'}
          <input type="file" accept="image/*" capture="user" className="sr-only" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      )}
    </Field>
  )
}
