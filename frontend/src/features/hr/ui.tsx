import { useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Camera, ChevronLeft, ChevronRight, Loader2, X } from 'lucide-react'
import { ApiError, post } from '@/lib/api'
import { uploadPhoto } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn, fmtDateTime, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge, type Tone } from '@/components/ui/misc'
import { Field } from '@/components/ui/form'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import type { DayCode, LeaveReq, PersonRef } from './types'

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
export const distText = (m?: number | null) => (m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`)
export const personOf = (u: PersonRef | string | undefined | null): PersonRef => (u && typeof u === 'object' ? u : { id: String(u || ''), name: 'Former member' })
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Day status colours and labels (register calendar, legend, badges). */
export const CODE: Record<DayCode, { label: string; short: string; color: string }> = {
  present: { label: 'Present', short: '', color: '#1f9255' },
  half: { label: 'Half day', short: 'Half', color: '#b07d0e' },
  absent: { label: 'Absent', short: 'Absent', color: '#d6322c' },
  leave: { label: 'Leave', short: 'Leave', color: '#7c4dff' },
  leave_half: { label: 'Half-day leave', short: '½ Leave', color: '#7c4dff' },
  holiday: { label: 'Holiday', short: 'Holiday', color: '#7a7891' },
  weekoff: { label: 'Week-off', short: 'Off', color: '#7a7891' },
  company_leave: { label: 'Company leave', short: 'Co. leave', color: '#0e8a8a' },
  today: { label: 'Not in yet', short: 'Today', color: '#c27a06' },
  future: { label: 'Upcoming', short: '', color: '' },
  na: { label: 'Not joined', short: '—', color: '' },
}
export const LEGEND: DayCode[] = ['present', 'half', 'absent', 'leave', 'leave_half', 'company_leave', 'holiday', 'weekoff']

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
    <div className="scrollbar-thin -mx-1 mb-4 overflow-x-auto px-1 pb-1">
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
    </div>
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

const STATUS_TONE: Record<LeaveReq['status'], Tone> = { pending: 'warn', approved: 'ok', rejected: 'bad', cancelled: 'neutral' }
export const reqTitle = (r: LeaveReq) => (r.kind === 'permission' ? 'Permission' : `${r.leaveType || 'Leave'}${r.half ? ` · ${r.half} half` : ''}`)
export const reqWhen = (r: LeaveReq) =>
  r.kind === 'permission' ? `${dayLabel(r.from)} · ${t12(r.fromTime)} – ${t12(r.toTime)}` : r.from === r.to ? dayLabel(r.from) : `${dayLabel(r.from)} – ${dayLabel(r.to)}`

/** A leave / permission request with the actions the caller may take. */
export function RequestCard({ r, showPerson }: { r: LeaveReq; showPerson?: boolean }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const done = (msg: string) => {
    toast.success(msg)
    qc.invalidateQueries({ queryKey: ['attendance'] })
  }
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown; msg: string }) => post(`/leave/${r.id}/${path}`, body),
    onSuccess: (_d, v) => done(v.msg),
    onError: errMsg,
  })
  const person = personOf(r.userId)
  const waitingCancel = r.status === 'approved' && !!r.cancelRequest?.at
  const decide = async (status: 'approved' | 'rejected') => {
    if (status === 'rejected') {
      const c = await confirm({ title: `Reject this ${r.kind}?`, body: `${person.name} · ${reqWhen(r)}`, confirm: 'Reject', danger: true, reason: { label: 'Reason (sent to the applicant)' } })
      if (c.ok) act.mutate({ path: 'decide', body: { status, note: c.reason }, msg: 'Rejected' })
    } else act.mutate({ path: 'decide', body: { status }, msg: 'Approved' })
  }
  const cancelDecide = async (approve: boolean) => {
    const c = await confirm({ title: approve ? 'Approve the cancellation?' : 'Keep this approved?', body: approve ? 'The days count as normal working days again.' : 'The leave stays approved.', confirm: approve ? 'Approve cancellation' : 'Keep it', reason: { label: 'Note (optional)' } })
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
  const color = r.kind === 'permission' ? '#2f6fe4' : '#7c4dff'
  return (
    <div className="rounded-2xl border border-line p-3">
      <div className="flex flex-wrap items-start gap-2">
        <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
        <div className="min-w-0 flex-1">
          <b className="block text-[13.5px]">{showPerson ? `${person.name} · ` : ''}{reqTitle(r)}</b>
          <span className="block text-xs text-dim">{reqWhen(r)}{r.kind === 'leave' ? ` · ${r.days} day${r.days === 1 ? '' : 's'}${r.paid ? '' : ' unpaid'}` : ''}</span>
        </div>
        <Badge tone={STATUS_TONE[r.status]} className="capitalize">{r.status}</Badge>
        {waitingCancel && <Badge tone="warn">Cancel requested</Badge>}
      </div>
      <p className="mt-1.5 break-words text-[13px]">{r.reason}</p>
      {waitingCancel && <p className="mt-1 text-xs text-warn">Cancel reason: {r.cancelRequest!.reason}</p>}
      {(r.decidedByName || r.cancelNote) && (
        <p className="mt-1 text-xs text-faint">
          {r.decidedByName && `${r.status === 'rejected' ? 'Rejected' : 'Decided'} by ${r.decidedByName}${r.decidedAt ? ` · ${fmtDateTime(r.decidedAt)}` : ''}${r.decisionNote ? ` — ${r.decisionNote}` : ''}`}
          {r.cancelNote && <span className="block">{r.cancelNote}</span>}
        </p>
      )}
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
            <Button size="sm" variant="secondary" disabled={act.isPending} onClick={() => cancelDecide(false)}>Keep leave</Button>
          </>
        )}
        {r.mine && (r.status === 'pending' || (r.status === 'approved' && !waitingCancel)) && (
          <Button size="sm" variant="ghost" disabled={act.isPending} onClick={cancel}>{r.status === 'pending' ? 'Cancel request' : 'Ask to cancel'}</Button>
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
