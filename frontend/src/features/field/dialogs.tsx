import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, get, post, put } from '@/lib/api'
import { MapPin } from 'lucide-react'
import type { FileRef } from '@/lib/types'
import { addDays, cn, inr, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { PhotoPicker } from '@/components/media'
import { errMsg } from '../shared'
import { LocationStatus, TargetPicker, usePosition, type Picked } from './parts'
import { startTracking, stopTracking, flushTrack } from './tracker'
import type { DayView, FieldMeta, FieldSettings, Plan, Target, Visit } from './types'
import { fmtMin, fmtTime } from './types'

type Open = { open: boolean; onOpenChange: (o: boolean) => void }
const gps = (p: { lat: number; lng: number; accuracy?: number } | null) => (p ? { lat: p.lat, lng: p.lng, accuracy: p.accuracy } : {})
const useRefresh = () => {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['field'] })
}

export function StartDayDialog({ open, onOpenChange, meta }: Open & { meta: FieldMeta }) {
  const loc = usePosition(open)
  const [photo, setPhoto] = useState<FileRef[]>([])
  const [odo, setOdo] = useState('')
  const refresh = useRefresh()
  useEffect(() => { if (open) { setPhoto([]); setOdo('') } }, [open])
  const m = useMutation({
    mutationFn: () => post<DayView>('/field/day/start', { ...gps(loc.pos), photoId: photo[0]?.id, odometer: odo ? Number(odo) : undefined }),
    onSuccess: () => {
      startTracking(meta.settings.trackingIntervalSec)
      toast.success('Day started — your route is being recorded')
      refresh()
      onOpenChange(false)
    },
    onError: errMsg,
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Start your field day" description="Kilometres count from here. Start when you leave home or the office."
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={!loc.pos} onClick={() => m.mutate()}>Start day</Button></>}>
      <div className="space-y-4">
        <LocationStatus {...loc} minAccuracy={meta.settings.minAccuracyM} />
        <Field label="Odometer reading (optional)" hint="The bike or car meter, to compare with the GPS distance.">
          <Input value={odo} onChange={(e) => setOdo(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" placeholder="e.g. 18240" />
        </Field>
        <Field label="Odometer photo (optional)">
          <PhotoPicker value={photo} onChange={setPhoto} purpose="field.photo" max={1} label="Meter photo" />
        </Field>
      </div>
    </Dialog>
  )
}

export function CheckInDialog({ open, onOpenChange, meta, plan }: Open & { meta: FieldMeta; plan?: Plan | null }) {
  const loc = usePosition(open)
  const [picked, setPicked] = useState<Picked>(null)
  const [purpose, setPurpose] = useState('')
  const [photos, setPhotos] = useState<FileRef[]>([])
  const [dups, setDups] = useState(false)
  const refresh = useRefresh()
  useEffect(() => { if (open) { setPicked(null); setPurpose(''); setPhotos([]); setDups(false) } }, [open])
  const needPhoto = meta.settings.requireCheckinPhoto
  const m = useMutation({
    mutationFn: (allowDuplicate?: boolean) => {
      const base = { ...gps(loc.pos), purpose: purpose || undefined, photoIds: photos.map((p) => p.id) }
      if (plan) return post<Visit>('/field/visits', { ...base, planId: plan.id })
      if (picked?.mode === 'existing') return post<Visit>('/field/visits', { ...base, target: { kind: picked.target.kind, id: picked.target.id } })
      const r = picked!.mode === 'new' ? picked!.record : null
      return post<Visit>('/field/visits', { ...base, create: { kind: r!.kind, name: r!.name.trim(), company: r!.company.trim() || undefined, phone: r!.phone.trim() || undefined, address: r!.address.trim() || undefined, allowDuplicate } })
    },
    onSuccess: (v) => {
      toast.success(`Checked in at ${v.target.label}`)
      refresh()
      onOpenChange(false)
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && e.details?.duplicates) return setDups(true)
      errMsg(e)
    },
  })
  const ready = !!loc.pos && (plan || picked?.mode === 'existing' || (picked?.mode === 'new' && picked.record.name.trim())) && (!needPhoto || photos.length > 0)
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Check in" description="Your location and the time are stamped on the visit." className="max-w-xl"
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={!ready} onClick={() => m.mutate(undefined)}>Check in</Button></>}>
      <div className="space-y-4">
        <LocationStatus {...loc} minAccuracy={meta.settings.minAccuracyM} />
        {plan ? (
          <div className="rounded-xl border border-line bg-s2 px-3 py-2">
            <b className="block text-[13.5px]">Planned visit · {plan.target.label}</b>
            <span className="block text-xs text-dim">{[plan.target.phone, plan.target.address, plan.note].filter(Boolean).join(' · ')}</span>
          </div>
        ) : (
          <Field label="Customer or lead">
            <TargetPicker value={picked} onChange={(p) => { setPicked(p); setDups(false) }} allowCreate />
          </Field>
        )}
        {dups && (
          <div className="rounded-xl bg-warn-d px-3 py-2 text-[13px] text-warn" role="alert">
            This phone number already belongs to someone in the CRM. Pick them above, or
            <Button size="sm" variant="secondary" className="ml-2" onClick={() => m.mutate(true)}>Create anyway</Button>
          </div>
        )}
        <Field label="Purpose (optional)">
          <Select value={purpose} onChange={(e) => setPurpose(e.target.value)}>
            <option value="">—</option>
            {meta.purposes.map((p) => <option key={p}>{p}</option>)}
          </Select>
        </Field>
        <Field label={needPhoto ? 'Photo (required)' : 'Photo (optional)'} hint="The shop front or the site.">
          <PhotoPicker value={photos} onChange={setPhotos} purpose="field.photo" max={6} />
        </Field>
      </div>
    </Dialog>
  )
}

export function CheckOutDialog({ open, onOpenChange, meta, visit }: Open & { meta: FieldMeta; visit: Visit }) {
  const can = useCan()
  const loc = usePosition(open)
  const [outcome, setOutcome] = useState('')
  const [notes, setNotes] = useState('')
  const [photos, setPhotos] = useState<FileRef[]>([])
  const [next, setNext] = useState<'none' | 'followup' | 'task'>('none')
  const [date, setDate] = useState(addDays(ymd(), 1))
  const [title, setTitle] = useState('')
  const refresh = useRefresh()
  useEffect(() => { if (open) { setOutcome(''); setNotes(''); setPhotos([]); setNext('none'); setDate(addDays(ymd(), 1)); setTitle('') } }, [open])
  const nextOptions = [
    { value: 'none' as const, label: 'None' },
    ...(visit.target.kind === 'lead' && can('leads.edit') ? [{ value: 'followup' as const, label: 'Follow-up date' }] : []),
    ...(can('tasks.create') ? [{ value: 'task' as const, label: 'To-do' }] : []),
  ]
  const m = useMutation({
    mutationFn: () => post<Visit>(`/field/visits/${visit.id}/checkout`, {
      ...gps(loc.pos), outcome, notes: notes.trim() || undefined, photoIds: photos.map((p) => p.id),
      nextStep: next === 'none' ? null : { kind: next, date, title: next === 'task' ? title.trim() || undefined : undefined },
    }),
    onSuccess: (v) => {
      toast.success(`Checked out · ${fmtMin(v.minutes)} on site`)
      refresh()
      onOpenChange(false)
    },
    onError: errMsg,
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`Check out · ${visit.target.label}`} description={`In since ${fmtTime(visit.checkIn.at)} · ${fmtMin(visit.minutes)}`} className="max-w-xl"
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={!loc.pos || !outcome} onClick={() => m.mutate()}>Check out</Button></>}>
      <div className="space-y-4">
        <LocationStatus {...loc} minAccuracy={meta.settings.minAccuracyM} />
        <Field label="How did it go?">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Outcome">
            {meta.outcomes.map((o) => (
              <button key={o} type="button" role="radio" aria-checked={outcome === o} onClick={() => setOutcome(o)}
                className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition ${outcome === o ? 'border-accent bg-accent text-accent-fg' : 'border-line text-dim hover:bg-hover'}`}>{o}</button>
            ))}
          </div>
        </Field>
        <Field label="Notes">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} placeholder="What was discussed, what they need, who you met" />
        </Field>
        <Field label="Photos (optional)">
          <PhotoPicker value={photos} onChange={setPhotos} purpose="field.photo" max={6} />
        </Field>
        {nextOptions.length > 1 && (
          <Field label="Next step">
            <Segmented value={next} onChange={setNext} options={nextOptions} />
          </Field>
        )}
        {next !== 'none' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={next === 'followup' ? 'Follow-up on the lead' : 'To-do date'}>
              <Input type="date" value={date} min={ymd()} onChange={(e) => setDate(e.target.value)} />
            </Field>
            {next === 'task' && (
              <Field label="To-do">
                <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={`Follow up: ${visit.target.label}`} />
              </Field>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}

export function EndDayDialog({ open, onOpenChange, meta, view }: Open & { meta: FieldMeta; view: DayView }) {
  const loc = usePosition(open)
  const [km, setKm] = useState('')
  const [reason, setReason] = useState('')
  const [odo, setOdo] = useState('')
  const [photo, setPhoto] = useState<FileRef[]>([])
  const refresh = useRefresh()
  useEffect(() => { if (open) { setKm(''); setReason(''); setOdo(''); setPhoto([]) } }, [open])
  const startOdo = view.day?.startOdometer
  const odoKm = startOdo != null && odo ? Number(odo) - startOdo : null
  const m = useMutation({
    mutationFn: async () => {
      await flushTrack()
      return post<DayView>('/field/day/end', { ...gps(loc.pos), manualKm: km ? Number(km) : undefined, reason: km ? reason.trim() : undefined, odometer: odo ? Number(odo) : undefined, photoId: photo[0]?.id })
    },
    onSuccess: (v) => {
      stopTracking(false)
      toast.success(`Day ended · ${v.day?.km ?? 0} km · ${inr(v.day?.allowance)}`)
      refresh()
      onOpenChange(false)
    },
    onError: errMsg,
  })
  const needReason = !!km && reason.trim().length < 3
  const added = view.day?.addedKm ?? 0
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="End your field day" description={`GPS distance so far: ${view.day?.trackKm ?? 0} km${added ? ` · noted by hand: ${added} km` : ''}`}
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={needReason} onClick={() => m.mutate()}>End day</Button></>}>
      <div className="space-y-4">
        <LocationStatus {...loc} minAccuracy={meta.settings.minAccuracyM} />
        {loc.error && <p className="text-xs text-faint">You can still end the day without a location; the last recorded point is used.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Odometer reading (optional)" hint={odoKm != null && odoKm >= 0 ? `${odoKm.toFixed(1)} km on the meter today` : undefined}>
            <Input value={odo} onChange={(e) => setOdo(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" />
          </Field>
          <Field label="Odometer photo (optional)">
            <PhotoPicker value={photo} onChange={setPhoto} purpose="field.photo" max={1} label="Meter photo" />
          </Field>
        </div>
        <Field label="Kilometres to claim instead of GPS (optional)" hint={`Only if the GPS distance is wrong, e.g. the phone lost signal.${added ? ' This replaces the GPS distance and the km you added.' : ''}`}>
          <Input value={km} onChange={(e) => setKm(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" placeholder={`GPS: ${view.day?.trackKm ?? 0}`} />
        </Field>
        {km && (
          <Field label="Why is it different?" error={needReason ? 'Give a short reason' : undefined}>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Phone switched off from 2 to 4 pm" />
          </Field>
        )}
      </div>
    </Dialog>
  )
}

export function ManualKmDialog({ open, onOpenChange, view }: Open & { view: DayView }) {
  const d = view.day!
  const [km, setKm] = useState('')
  const [reason, setReason] = useState('')
  const refresh = useRefresh()
  useEffect(() => { if (open) { setKm(d.manualKm != null ? String(d.manualKm) : ''); setReason(d.manualReason || '') } }, [open, d.manualKm, d.manualReason])
  const m = useMutation({
    mutationFn: (clear: boolean) => post(`/field/days/${d.id}/manual-km`, clear ? { km: null } : { km: Number(km), reason: reason.trim() }),
    onSuccess: () => { toast.success('Kilometres saved'); refresh(); onOpenChange(false) },
    onError: errMsg,
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`Kilometres for ${view.user.name}`} description={`GPS track: ${d.trackKm} km${d.addedKm ? ` · added by hand during the day: ${d.addedKm} km` : ''}. The travel claim follows the kilometres that count.`}
      footer={<>{d.manualKm != null && <Button variant="ghost" onClick={() => m.mutate(true)}>Use GPS km</Button>}<Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={!km || reason.trim().length < 3} onClick={() => m.mutate(false)}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Kilometres"><Input value={km} onChange={(e) => setKm(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" /></Field>
        <Field label="Reason" hint="Saved with the day and shown in reports."><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
      </div>
    </Dialog>
  )
}

/** Kilometres noted by hand while the day is running (e.g. the phone lost GPS); they add to the GPS distance. */
export function AddKmDialog({ open, onOpenChange, view }: Open & { view: DayView }) {
  const d = view.day!
  const [km, setKm] = useState('')
  const [note, setNote] = useState('')
  const refresh = useRefresh()
  useEffect(() => { if (open) { setKm(''); setNote('') } }, [open])
  const n = Number(km)
  const bad = !!km && !(n >= 0.1 && n <= 1000)
  const m = useMutation({
    mutationFn: () => post<DayView>('/field/day/km', { km: n, note: note.trim() || undefined }),
    onSuccess: (v) => { toast.success(`Added ${n} km · ${v.day?.km ?? 0} km counted today`); refresh(); onOpenChange(false) },
    onError: errMsg,
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Add km" description={`GPS so far: ${d.trackKm} km${d.addedKm ? ` · noted by hand: ${d.addedKm} km` : ''}. Added km count on top of the GPS distance.`}
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={!km || bad} onClick={() => m.mutate()}>Add km</Button></>}>
      <div className="space-y-4">
        <Field label="Kilometres" hint="From the bike or car meter, e.g. for a stretch when the phone lost GPS." error={bad ? 'Enter between 0.1 and 1000 km' : undefined}>
          <Input value={km} onChange={(e) => setKm(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" autoFocus />
        </Field>
        <Field label="Note (optional)" hint="Shown with the day's kilometres.">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. GPS off from Guindy to Velachery" />
        </Field>
      </div>
    </Dialog>
  )
}

export function SettingsDialog({ open, onOpenChange, settings }: Open & { settings: FieldSettings }) {
  const [f, setF] = useState({ rate: '', petrol: '', acc: '', speed: '', interval: '', photo: false })
  const refresh = useRefresh()
  useEffect(() => {
    if (open) setF({ rate: String(settings.ratePerKm / 100), petrol: String((settings.petrolPerKm || 0) / 100), acc: String(settings.minAccuracyM), speed: String(settings.maxSpeedKmh), interval: String(settings.trackingIntervalSec), photo: settings.requireCheckinPhoto })
  }, [open, settings])
  const m = useMutation({
    mutationFn: () => put('/field/settings', { ratePerKm: Number(f.rate || 0), petrolPerKm: Number(f.petrol || 0), minAccuracyM: Number(f.acc), maxSpeedKmh: Number(f.speed), trackingIntervalSec: Number(f.interval), requireCheckinPhoto: f.photo }),
    onSuccess: () => { toast.success('Field visit settings saved'); refresh(); onOpenChange(false) },
    onError: errMsg,
  })
  const num = (v: string) => v.replace(/[^\d.]/g, '')
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Field visit settings" description="Travel allowance, petrol and GPS rules for everyone."
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} onClick={() => m.mutate()}>Save</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Travel allowance per km (₹)" hint="Allowance = km × this rate. Ended days keep the rate they ended with."><Input value={f.rate} onChange={(e) => setF({ ...f, rate: num(e.target.value) })} inputMode="decimal" /></Field>
        <Field label="Petrol per km (₹)" hint="Added to the travel claim: km × this amount. 0 = off."><Input value={f.petrol} onChange={(e) => setF({ ...f, petrol: num(e.target.value) })} inputMode="decimal" /></Field>
        <Field label="Worst GPS accuracy accepted (m)" hint="Fixes less accurate than this are left out of the route (10–5000)."><Input value={f.acc} onChange={(e) => setF({ ...f, acc: num(e.target.value) })} inputMode="numeric" /></Field>
        <Field label="Highest believable speed (km/h)" hint="A jump faster than this is treated as a GPS glitch (20–400)."><Input value={f.speed} onChange={(e) => setF({ ...f, speed: num(e.target.value) })} inputMode="numeric" /></Field>
        <Field label="Send route every (seconds)" hint="How often phones upload their route (15–900)."><Input value={f.interval} onChange={(e) => setF({ ...f, interval: num(e.target.value) })} inputMode="numeric" /></Field>
        <Field className="sm:col-span-2"><Checkbox checked={f.photo} onChange={(v) => setF({ ...f, photo: v })} label="Require a photo at every check-in" /></Field>
      </div>
    </Dialog>
  )
}

/**
 * Assign a visit to a field person (they see it in their day, check in from it and are notified).
 * The person list shows how many visits each already has planned on the chosen date. With `target`
 * the customer / lead is fixed (e.g. from a lead).
 */
export function PlanDialog({ open, onOpenChange, meta, defaultUser, target }: Open & { meta: FieldMeta; defaultUser?: string; target?: Target }) {
  const me = useAuth((s) => s.profile?.user.id)
  const [userId, setUserId] = useState('')
  const [date, setDate] = useState(ymd())
  const [picked, setPicked] = useState<Picked>(null)
  const [note, setNote] = useState('')
  const refresh = useRefresh()
  useEffect(() => { if (open) { setUserId(defaultUser || ''); setDate(ymd()); setPicked(null); setNote('') } }, [open, defaultUser])
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= ymd()
  const planned = useQuery({ queryKey: ['field', 'plans', date, 'planned'], queryFn: () => get<Plan[]>(`/field/plans?date=${date}&status=planned`), enabled: open && valid, staleTime: 30_000 })
  const count = (id: string) => (planned.data || []).filter((p) => p.user.id === id).length
  const self = !!userId && userId === me
  const m = useMutation({
    mutationFn: () => post<Plan>('/field/plans', { userId, date, note: note.trim() || undefined, target: target ? { kind: target.kind, id: target.id } : picked?.mode === 'existing' ? { kind: picked.target.kind, id: picked.target.id } : undefined }),
    onSuccess: (p) => { toast.success(p.user.id === me ? 'Visit planned for you' : `Visit assigned to ${p.user.name ?? 'them'} — they have been notified`); refresh(); onOpenChange(false) },
    onError: errMsg,
  })
  const today = ymd()
  const quick: [string, string][] = [['Today', today], ['Tomorrow', addDays(today, 1)]]
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={<span className="flex items-center gap-2"><MapPin className="h-5 w-5 text-accent" aria-hidden /> Assign field visit</span>} description="They see it in their day, check in from it and get a notification."
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={!userId || !valid || (!target && picked?.mode !== 'existing')} onClick={() => m.mutate()}>{self ? 'Plan visit' : 'Assign & notify'}</Button></>}>
      <div className="space-y-4">
        <Field label="Field sales person" hint={meta.staff.length ? undefined : 'Nobody in your team uses field visits yet.'}>
          <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Choose…</option>
            {meta.staff.map((s) => {
              const n = count(s.id)
              return <option key={s.id} value={s.id}>{s.id === me ? `${s.name} (you)` : s.name}{s.title ? ` · ${s.title}` : ''}{planned.data ? ` · ${n} planned` : ''}</option>
            })}
          </Select>
        </Field>
        <div>
          <Field label="Date"><Input type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} /></Field>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Quick dates">
            {quick.map(([label, d]) => (
              <button key={label} type="button" onClick={() => setDate(d)} aria-pressed={date === d}
                className={cn('h-8 rounded-[10px] border px-3 text-xs font-bold transition', date === d ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-dim hover:text-fg')}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {target ? (
          <div className="rounded-xl border border-line bg-s2 px-3 py-2">
            <b className="block text-[13.5px]">{target.kind === 'lead' ? 'Lead' : 'Customer'} · {target.label}</b>
            <span className="block text-xs text-dim">{[target.phone, target.address].filter(Boolean).join(' · ') || 'No phone or address on record'}</span>
          </div>
        ) : (
          <Field label="Customer or lead"><TargetPicker value={picked} onChange={setPicked} /></Field>
        )}
        <Field label={<>Note for them <span className="font-semibold text-faint">(optional)</span></>}><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="e.g. Show the camera demo, meet the owner after 11 am" className="min-h-16" /></Field>
      </div>
    </Dialog>
  )
}
