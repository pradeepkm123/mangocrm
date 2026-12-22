import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Crosshair, MapPin } from 'lucide-react'
import { get, put } from '@/lib/api'
import { getPosition } from '@/lib/geo'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import type { AttSettings, Office } from './types'
import { fromMin, t12, toMin, useServerErrors } from './ui'

const RADII = [50, 100, 200, 500, 1000]
const radiusText = (m: number) => (m >= 1000 ? `${m / 1000} km` : `${m} m`)

/** Reads "lat, lng" from a pasted Google Maps link (…/@lat,lng,…, ?q=lat,lng, !3dlat!4dlng) or plain text. */
export function parseLatLng(text: string): { lat: number; lng: number } | null {
  const s = decodeURIComponent(text.trim().replace(/\+/g, ' '))
  const num = '(-?\\d{1,3}(?:\\.\\d+)?)'
  const patterns = [
    new RegExp(`!3d${num}!4d${num}`),
    new RegExp(`@${num},\\s*${num}`),
    new RegExp(`[?&](?:q|query|ll|center|destination)=(?:loc:)?${num},\\s*${num}`),
    new RegExp(`^${num}\\s*[, ]\\s*${num}$`),
  ]
  for (const re of patterns) {
    const m = s.match(re)
    if (!m) continue
    const lat = Number(m[1])
    const lng = Number(m[2])
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
  }
  return null
}

type Draft = { office: Office; lateAfter: string }

/** Settings card for the main office: where it is, how far away a punch still counts, and when a check-in is late. */
export function OfficeLocationPanel() {
  const can = useCan()
  const attendance = useAuth((s) => !!s.profile && (s.profile.platformRole === 'superadmin' || s.profile.features.includes('attendance')))
  if (!attendance || !can('attendance.manage')) return null
  return <OfficeLocation />
}

function OfficeLocation() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['attendance', 'settings'], queryFn: () => get<AttSettings>('/attendance/settings') })
  const [d, setD] = useState<Draft | null>(null)
  const [link, setLink] = useState('')
  const [linkErr, setLinkErr] = useState('')
  const [locating, setLocating] = useState(false)
  const { errors, onError } = useServerErrors()
  const fromSettings = (s: AttSettings): Draft => ({
    office: s.offices[0] || { name: '', lat: 0, lng: 0, radius: 200 },
    lateAfter: fromMin(toMin(s.shiftStart) + s.graceMinutes),
  })
  useEffect(() => {
    if (q.data && !d) setD(fromSettings(q.data))
  }, [q.data, d])
  const save = useMutation({
    mutationFn: (v: { offices: Office[]; graceMinutes: number }) => put<AttSettings>('/attendance/settings', v),
    onSuccess: (s) => {
      toast.success('Office location saved')
      setD(fromSettings(s))
      qc.invalidateQueries({ queryKey: ['attendance'] })
    },
    onError,
  })
  if (q.error) return <Panel title="Office location"><ErrorState error={q.error} onRetry={q.refetch} /></Panel>
  if (!q.data || !d) return <Panel title="Office location"><SkeletonRows rows={4} /></Panel>
  const s = q.data
  const o = d.office
  const placed = !(o.lat === 0 && o.lng === 0)
  const grace = toMin(d.lateAfter) - toMin(s.shiftStart)
  const graceErr = grace < 0 ? `Pick ${t12(s.shiftStart)} (shift start) or later` : grace > 240 ? 'Keep it within 4 hours of the shift start' : errors.graceMinutes
  const setOffice = (p: Partial<Office>) => setD({ ...d, office: { ...o, ...p } })
  const readLink = () => {
    if (!link.trim()) return
    if (/goo\.gl|maps\.app/i.test(link)) return setLinkErr('Short links can’t be read here. Open the link, then copy the full address from the browser bar — or paste "lat, lng".')
    const p = parseLatLng(link)
    if (!p) return setLinkErr('No location found. Paste a Google Maps link or "lat, lng", e.g. 13.0827, 80.2707.')
    setLinkErr('')
    setLink('')
    setOffice(p)
  }
  const locate = async () => {
    setLocating(true)
    try {
      const p = await getPosition()
      setOffice({ lat: Number(p.lat.toFixed(6)), lng: Number(p.lng.toFixed(6)) })
      toast.success(`Location set (accurate to about ${p.accuracy} m)`)
    } catch (e) {
      errMsg(e)
    } finally {
      setLocating(false)
    }
  }
  const submit = () => {
    if (graceErr && grace < 0) return
    if (!placed) return setLinkErr('Set the office location first: paste a link or use your current location.')
    save.mutate({ offices: [o, ...s.offices.slice(1)], graceMinutes: grace })
  }
  const officeErr = Object.entries(errors).find(([k]) => k.startsWith('offices'))?.[1]
  const radii = RADII.includes(o.radius) ? RADII : [...RADII, o.radius].sort((a, b) => a - b)
  return (
    <Panel title={<span className="inline-flex items-center gap-2"><MapPin className="h-4 w-4 text-accent" /> Office location</span>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <p className="text-[13px] text-dim">Check-ins are matched to this spot. {s.geofence === 'block' ? 'Punches farther away are blocked.' : s.geofence === 'request' ? 'Punches farther away go to HR or the Super Admin for approval.' : 'Punches farther away are saved without approval and flagged, and HR and the Super Admin are told.'}</p>
        {placed ? (
          <iframe
            title={`Map of ${o.name || 'the office'}`}
            src={`https://maps.google.com/maps?q=${o.lat},${o.lng}&z=16&output=embed`}
            className="h-56 w-full rounded-2xl border border-line bg-s2"
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
          />
        ) : (
          <div className="grid h-32 place-items-center rounded-2xl border border-dashed border-line bg-s2 px-4 text-center text-[13px] text-dim">No office location yet. Paste a Google Maps link or use your current location.</div>
        )}
        <Field label="Office name" error={officeErr && !o.name.trim() ? officeErr : undefined}>
          <Input value={o.name} onChange={(e) => setOffice({ name: e.target.value })} maxLength={80} placeholder="e.g. Head office" />
        </Field>
        <Field label={'Google Maps link or "lat, lng"'} error={linkErr} hint={placed ? `Now: ${o.lat}, ${o.lng}` : undefined}>
          <div className="flex gap-2">
            <Input value={link} onChange={(e) => { setLink(e.target.value); setLinkErr('') }} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), readLink())} placeholder="https://www.google.com/maps/…  or  13.0827, 80.2707" />
            <Button variant="secondary" disabled={!link.trim()} onClick={readLink}>Use</Button>
          </div>
        </Field>
        <Button variant="secondary" loading={locating} onClick={locate}><Crosshair className="h-4 w-4" /> Use my current location</Button>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Allowed distance" hint="How far from the office a check-in still counts.">
            <Select value={o.radius} onChange={(e) => setOffice({ radius: Number(e.target.value) })}>
              {radii.map((r) => <option key={r} value={r}>{radiusText(r)}</option>)}
            </Select>
          </Field>
          <Field label="Late after (check-in time)" error={graceErr} hint={!graceErr ? `Shift starts ${t12(s.shiftStart)}${grace ? ` · ${grace} min grace` : ''}` : undefined}>
            <Input type="time" value={d.lateAfter} onChange={(e) => e.target.value && setD({ ...d, lateAfter: e.target.value })} />
          </Field>
        </div>
        {officeErr && o.name.trim() && <p className="text-xs font-semibold text-bad" role="alert">{officeErr}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" loading={save.isPending} disabled={grace < 0 || grace > 240}>Save</Button>
          {s.offices.length > 1 && <span className="text-xs text-dim">{s.offices.length - 1} more office{s.offices.length > 2 ? 's' : ''} in <Link to="/attendance?tab=settings" className="font-bold text-accent hover:underline">Attendance settings</Link></span>}
        </div>
      </form>
    </Panel>
  )
}
