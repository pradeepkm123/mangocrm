import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { LogOut, Smartphone } from 'lucide-react'
import { del, get } from '@/lib/api'
import { ago, fmtDateTime } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '@/features/shared'
import { RegisterDeviceDialog, SetupSteps } from './dialogs'
import type { Device } from './types'

export const useDevices = () => useQuery({ queryKey: ['calls', 'devices'], queryFn: () => get<Device[]>('/calls/devices') })

/** What automatic capture needs, stated plainly. */
export function CompanionNote({ compact, onSetup }: { compact?: boolean; onSetup?: () => void }) {
  if (compact)
    return (
      <div className="mb-4 flex flex-wrap items-center gap-3 rounded-panel border border-card-line bg-surface px-4 py-3 text-[13px] shadow-panel">
        <Smartphone className="h-5 w-5 shrink-0 text-accent" />
        <p className="min-w-0 flex-1 text-dim">
          <b className="text-fg">No phone is sending calls yet.</b> A web page cannot read a phone’s call log — automatic capture needs the companion app on each staff phone. Until then, log calls by hand.
        </p>
        {onSetup && <Button size="sm" variant="secondary" onClick={onSetup}>Set up a phone</Button>}
      </div>
    )
  return (
    <Panel title="How call capture works">
      <div className="space-y-2 text-[13px] text-dim">
        <p>
          Browsers cannot read a phone’s call history, so this page does not capture calls by itself. Automatic capture needs a separate <b className="text-fg">companion app</b> installed on each staff member’s Android phone. The app reads the phone’s call log and uploads new calls here using a device token.
        </p>
        <p>
          Incoming calls from numbers that are not already a lead, customer or staff member — and at least as long as the minimum set in Settings — become <b className="text-fg">call leads</b> to add to leads or ignore. Calls from existing leads are marked “Already leads”. All other calls are kept for the call report.
        </p>
        <p>The companion app is installed and set up outside this web app. Register the phone below to get its token. Without it, you can still log calls by hand.</p>
      </div>
    </Panel>
  )
}

export function PhonesView() {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const me = useAuth((s) => s.profile?.user.id)
  const devices = useDevices()
  const [open, setOpen] = useState(false)
  const revoke = useMutation({
    mutationFn: (id: string) => del(`/calls/devices/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['calls', 'devices'] }); toast.success('Phone signed out. Its token no longer works.') },
    onError: errMsg,
  })
  const ask = async (d: Device) => {
    const r = await confirm({ title: `Sign out “${d.name}”?`, body: 'The companion app on this phone stops uploading calls. Calls already received stay.', confirm: 'Sign out', danger: true })
    if (r.ok) revoke.mutate(d.id)
  }
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <div className="space-y-4">
        <Panel title="Registered phones" actions={<Button size="sm" onClick={() => setOpen(true)}><Smartphone className="h-4 w-4" /> Register a phone</Button>} pad={false}>
          {devices.error ? <div className="p-4"><ErrorState error={devices.error} onRetry={devices.refetch} /></div> : !devices.data ? <div className="p-4"><SkeletonRows rows={2} /></div> : !devices.data.length ? (
            <Empty title="No phones registered" icon={<Smartphone className="h-6 w-6" />}>Register a phone to get a token for the companion app. No calls are captured until a phone is registered and its app is sending.</Empty>
          ) : (
            <ul className="divide-y divide-line">
              {devices.data.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-tint text-accent"><Smartphone className="h-4 w-4" /></div>
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="font-bold">{d.name} <span className="font-mono text-xs font-normal text-faint">…{d.tokenTail}</span></p>
                    <p className="text-xs text-faint">{d.user.id === me ? 'My phone' : d.user.name} · registered {fmtDateTime(d.createdAt)}</p>
                  </div>
                  <div className="text-right text-xs">
                    {d.lastSeenAt ? (
                      <>
                        <Badge tone="ok">Last upload {ago(d.lastSeenAt)}</Badge>
                        <p className="mt-1 text-faint">{d.totalCalls} calls received{d.lastBatch ? ` · last batch ${d.lastBatch.created} new of ${d.lastBatch.received}` : ''}</p>
                      </>
                    ) : <Badge tone="warn">Waiting for the app’s first upload</Badge>}
                  </div>
                  {(d.user.id === me || can('calls.manage')) && (
                    <Button size="icon" variant="ghost" aria-label={`Sign out ${d.name}`} onClick={() => ask(d)} loading={revoke.isPending && revoke.variables === d.id}>
                      {!(revoke.isPending && revoke.variables === d.id) && <LogOut className="h-4 w-4" />}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <CompanionNote />
      </div>
      <Panel title="Setting up the app">
        <SetupSteps />
      </Panel>
      <RegisterDeviceDialog open={open} onOpenChange={setOpen} />
    </div>
  )
}
