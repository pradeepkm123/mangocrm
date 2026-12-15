import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, Smartphone, X } from 'lucide-react'
import { del, get, put } from '@/lib/api'
import { ago, fmtDateTime } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { isApp } from '@/lib/app'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Select } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Tip } from '@/components/ui/tooltip'
import { errMsg } from '@/features/shared'
import { DeveloperDetails, RegisterDeviceDialog, SetupSteps } from './dialogs'
import { ThisPhonePanel } from './ThisPhone'
import { TRACK_OPTIONS, type Device, type Track } from './types'

export const useDevices = () => useQuery({ queryKey: ['calls', 'devices'], queryFn: () => get<Device[]>('/calls/devices') })

/** What automatic capture needs, stated plainly. */
export function CompanionNote({ compact, onSetup }: { compact?: boolean; onSetup?: () => void }) {
  if (compact)
    return (
      <div className="mb-4 flex flex-wrap items-center gap-3 rounded-panel border border-card-line bg-surface px-4 py-3 text-[13px] shadow-panel">
        <Smartphone className="h-5 w-5 shrink-0 text-accent" />
        <p className="min-w-0 flex-1 text-dim">
          <b className="text-fg">No phone is sending calls yet.</b> A web page cannot read a phone’s call log — automatic capture needs the Android app on each staff phone. Until then, log calls by hand.
        </p>
        {onSetup && <Button size="sm" variant="secondary" onClick={onSetup}>Set up a phone</Button>}
      </div>
    )
  return (
    <Panel title="How call capture works">
      <div className="space-y-2 text-[13px] text-dim">
        <p>
          Browsers cannot read a phone’s call history, so this page does not capture calls by itself. Automatic capture needs the <b className="text-fg">Android app</b> on each staff member’s phone. The app reads the phone’s call log and uploads new calls here.
        </p>
        <p>
          Calls with numbers that are not already a lead, customer or staff member — and at least as long as the minimum set in Settings — become <b className="text-fg">call leads</b> to add to leads or ignore (incoming calls, and outgoing calls when switched on). Calls with existing leads are marked “Already leads”. Missed calls wait under <b className="text-fg">“Missed — call back”</b> until someone calls the number back. All other calls are kept for the call report.
        </p>
        <p>Without the app, you can still log calls by hand.</p>
      </div>
    </Panel>
  )
}

type Group = { user: Device['user']; devices: Device[] }
const byPerson = (devices: Device[], me?: string): Group[] => {
  const m = new Map<string, Group>()
  for (const d of devices) {
    const g = m.get(d.user.id) ?? { user: d.user, devices: [] }
    g.devices.push(d)
    m.set(d.user.id, g)
  }
  return [...m.values()].sort((a, b) => Number(b.user.id === me) - Number(a.user.id === me) || (a.user.name || '').localeCompare(b.user.name || ''))
}

/** One staff member: who they are, which SIM is tracked, and each of their phones. */
function StaffCard({ g, me, onRevoke, revoking }: { g: Group; me?: string; onRevoke: (d: Device) => void; revoking: string | null }) {
  const qc = useQueryClient()
  const can = useCan()
  const manage = can('calls.manage')
  const track = useMutation({
    mutationFn: (t: Track) => put<{ userId: string; track: Track }>(`/calls/track/${g.user.id}`, { track: t }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['calls', 'devices'] })
      toast.success(`${g.user.name || 'This person'}: call leads now come from ${TRACK_OPTIONS.find((o) => o.value === r.track)?.label}`)
    },
    onError: errMsg,
  })
  const name = g.user.id === me ? `${g.user.name || 'Me'} (me)` : g.user.name || 'Former member'
  const trackLabel = TRACK_OPTIONS.find((o) => o.value === g.user.track)?.label
  return (
    <li className="rounded-2xl border border-line p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Avatar name={g.user.name} src={g.user.photoUrl} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold">{name}</p>
          {g.user.role && <p className="text-xs text-faint">{g.user.role}</p>}
        </div>
        {manage ? (
          <label className="flex items-center gap-2 text-xs font-bold text-dim">
            Track
            <Select
              value={g.user.track}
              disabled={track.isPending}
              onChange={(e) => track.mutate(e.target.value as Track)}
              className="h-9 w-auto"
              aria-label={`SIM to track for ${g.user.name || 'this person'}`}
            >
              {TRACK_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </label>
        ) : (
          <p className="flex items-center gap-2 text-xs font-bold text-dim">Track <Badge tone="accent">{trackLabel}</Badge></p>
        )}
      </div>
      <ul className="mt-3 space-y-2">
        {g.devices.map((d) => (
          <li key={d.id} className="rounded-xl bg-s2 px-3 py-2.5">
            <div className="flex items-start gap-3">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-tint text-accent"><Smartphone className="h-4 w-4" /></div>
              <div className="min-w-0 flex-1 text-xs text-faint">
                <p className="text-[13.5px] font-bold text-fg">
                  {d.name} <span className="font-mono text-xs font-normal text-faint">…{d.tokenTail}</span>
                </p>
                <p>{d.deviceModel || 'Model not reported yet'} · {d.sims.length ? d.sims.join(', ') : 'SIM not reported yet'}</p>
                {d.lastSeenAt ? (
                  <p title={fmtDateTime(d.lastSeenAt)}>
                    Last sync {ago(d.lastSeenAt)}{d.lastBatch ? `: read ${d.lastBatch.received} call${d.lastBatch.received === 1 ? '' : 's'} · ${d.lastBatch.created} new` : ''}
                  </p>
                ) : (
                  <p>Registered {fmtDateTime(d.createdAt)} · waiting for the app’s first sync</p>
                )}
              </div>
              {(d.user.id === me || manage) && (
                <Tip label="Sign out this phone" side="top">
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Sign out ${d.name}`} onClick={() => onRevoke(d)} loading={revoking === d.id}>
                    {revoking !== d.id && <X className="h-4 w-4" />}
                  </Button>
                </Tip>
              )}
            </div>
            {d.stale && (
              <p className="mt-2 flex gap-2 rounded-xl bg-bad-d px-3 py-2 text-[12.5px] font-semibold text-bad">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                No sync for over a day — open the app on this phone, set battery to ‘No restrictions’, tap Sync now
              </p>
            )}
          </li>
        ))}
      </ul>
    </li>
  )
}

export function PhonesView() {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const me = useAuth((s) => s.profile?.user.id)
  const devices = useDevices()
  const [open, setOpen] = useState(false)
  const team = can('calls.view_team') || can('calls.manage') // the server returns their scope's phones; others get their own
  const revoke = useMutation({
    mutationFn: (id: string) => del(`/calls/devices/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['calls', 'devices'] }); toast.success('Phone signed out. Its token no longer works.') },
    onError: errMsg,
  })
  const ask = async (d: Device) => {
    const r = await confirm({ title: `Sign out “${d.name}”?`, body: 'The app on this phone stops uploading calls. Calls already received stay.', confirm: 'Sign out', danger: true })
    if (r.ok) revoke.mutate(d.id)
  }
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <div className="space-y-4">
        {isApp() && <ThisPhonePanel />}
        <Panel title={team ? 'Staff phones' : 'My phones'} actions={<Button size="sm" onClick={() => setOpen(true)}><Smartphone className="h-4 w-4" /> Register a phone</Button>}>
          {devices.error ? <ErrorState error={devices.error} onRetry={devices.refetch} /> : !devices.data ? <SkeletonRows rows={2} /> : !devices.data.length ? (
            <Empty title="No phones registered" icon={<Smartphone className="h-6 w-6" />}>
              Set up the Android app on a phone (see the steps), or register a phone here to get a token for it. No calls are captured until a phone is registered and its app is sending.
            </Empty>
          ) : (
            <ul className="space-y-3">
              {byPerson(devices.data, me).map((g) => (
                <StaffCard key={g.user.id} g={g} me={me} onRevoke={ask} revoking={revoke.isPending ? revoke.variables ?? null : null} />
              ))}
            </ul>
          )}
        </Panel>
        <CompanionNote />
      </div>
      <Panel title="Set up your phone">
        <SetupSteps />
        <div className="mt-4">
          <DeveloperDetails />
        </div>
      </Panel>
      <RegisterDeviceDialog open={open} onOpenChange={setOpen} />
    </div>
  )
}
