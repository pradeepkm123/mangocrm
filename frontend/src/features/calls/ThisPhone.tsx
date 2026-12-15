import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, BatteryCharging, CheckCircle2, PhoneCall, RefreshCw, Settings2, Smartphone, X } from 'lucide-react'
import { ApiError, del, post } from '@/lib/api'
import { loadNative } from '@/lib/app'
import { ago, fmtDateTime } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Badge, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '@/features/shared'
import type { Device } from './types'

const BLOCKED =
  'MangoFlo is not allowed to read calls. Open Settings → Permissions → Call logs → Allow. If “Call logs” is greyed out (Android 13 or later), tap ⋮ → “Allow restricted settings” first.'

/**
 * Android app only: send this phone's call log to Call leads. The page registers the phone with the
 * signed-in person's session (POST /calls/devices) and gives the device token to the app, which
 * then sends calls by itself — a few seconds after each call, and every 15 minutes.
 */
export function ThisPhonePanel() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const me = useAuth((s) => s.profile?.user)
  const q = useQuery({
    queryKey: ['app', 'call-sync'],
    queryFn: async () => {
      const n = await loadNative()
      const [sync, perms, battery, info] = await Promise.all([n.CallSync.status(), n.CallSync.checkPermissions(), n.AppTools.batteryStatus(), n.appInfo()])
      return { sync, perms, battery, info }
    },
    refetchInterval: 10_000,
  })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['app', 'call-sync'] })
    qc.invalidateQueries({ queryKey: ['calls', 'devices'] })
  }

  const allow = async () => {
    const n = await loadNative()
    let perms = await n.CallSync.checkPermissions()
    if (perms.callLog !== 'granted') perms = await n.CallSync.requestPermissions({ permissions: ['callLog', 'phone'] })
    if (perms.callLog !== 'granted') throw new Error(BLOCKED)
    return n
  }

  const setup = useMutation({
    mutationFn: async () => {
      const n = await allow()
      const { model } = await n.appInfo()
      const name = `${me?.name || 'My phone'} · ${model}`.slice(0, 80)
      const r = await post<{ device: Device; token: string }>('/calls/devices', { name, deviceModel: model.slice(0, 80) })
      await n.CallSync.configure({ token: r.token, deviceId: r.device.id, deviceName: r.device.name, userName: r.device.user.name || me?.name })
    },
    onSuccess: () => toast.success('This phone now sends its calls to Call leads'),
    onError: errMsg,
    onSettled: refresh,
  })

  const sync = useMutation({
    mutationFn: async () => (await loadNative()).CallSync.syncNow(),
    onSuccess: (r) => {
      if (!r.ok) toast.error(r.error || 'The calls could not be sent')
      else toast.success(r.sent ? `Sent ${r.sent} call${r.sent === 1 ? '' : 's'} · ${r.created} new` : 'No new calls to send')
    },
    onError: errMsg,
    onSettled: refresh,
  })

  const stop = useMutation({
    // Stopping always works on the phone itself. The CRM entry is removed when the person signed in may
    // (the person it was set up for, or an administrator); otherwise it stays listed under Staff phones.
    mutationFn: async (deviceId: string | null) => {
      let removed = true
      if (deviceId) {
        await del(`/calls/devices/${deviceId}`).catch((e) => {
          if (!(e instanceof ApiError && (e.status === 404 || e.status === 403))) throw e
          removed = e.status === 404
        })
      }
      await (await loadNative()).CallSync.clear()
      return removed
    },
    onSuccess: (removed) =>
      removed
        ? toast.success('This phone no longer sends calls')
        : toast.success('This phone no longer sends calls', { description: 'It is still listed under Staff phones until the person it was set up for, or an administrator, removes it.' }),
    onError: errMsg,
    onSettled: refresh,
  })

  const askStop = async (deviceId: string | null) => {
    const r = await confirm({ title: 'Stop sending calls from this phone?', body: 'The phone is signed out in Call leads. Calls already received stay.', confirm: 'Stop sending', danger: true })
    if (r.ok) stop.mutate(deviceId)
  }

  const allowCalls = useMutation({ mutationFn: allow, onSuccess: () => toast.success('Call logs allowed'), onError: errMsg, onSettled: refresh })
  const openSettings = () => void loadNative().then((n) => n.AppTools.openAppSettings())
  const battery = () => void loadNative().then((n) => n.AppTools.openBatterySettings())

  const d = q.data
  const s = d?.sync
  return (
    <Panel title="This phone">
      {q.error ? (
        <p className="text-[13px] text-bad">{(q.error as Error).message}</p>
      ) : !d || !s ? (
        <SkeletonRows rows={2} />
      ) : !s.configured ? (
        <div className="space-y-3 text-[13px] text-dim">
          {s.revoked && (
            <p className="flex gap-2 rounded-xl bg-bad-d px-3 py-2 font-semibold text-bad">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> This phone was signed out in Call leads{s.lastError ? ` (${s.lastError})` : ''}. Set it up again to keep sending calls.
            </p>
          )}
          <div className="flex items-center gap-3 rounded-xl bg-s2 px-3 py-2.5">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-tint text-accent"><Smartphone className="h-4 w-4" /></div>
            <div className="min-w-0 text-xs text-faint">
              <p className="truncate text-[13.5px] font-bold text-fg">{d.info.model}</p>
              <p>Calls will be counted for {me?.name || 'you'}</p>
            </div>
          </div>
          <p>
            Send this phone’s calls to Call leads automatically. Calls from the <b className="text-fg">last 24 hours</b> are sent first; after that each call is sent a few seconds after it ends. The app asks to read <b className="text-fg">Call logs</b>, and <b className="text-fg">Phone</b> to tell SIM 1 from SIM 2.
          </p>
          <Button loading={setup.isPending} onClick={() => setup.mutate()}><PhoneCall className="h-4 w-4" /> Set up this phone</Button>
          {d.perms.callLog === 'denied' && (
            <Button variant="secondary" size="sm" onClick={openSettings}><Settings2 className="h-3.5 w-3.5" /> Open app settings</Button>
          )}
        </div>
      ) : (
        <div className="space-y-3 text-[13px] text-dim">
          <div className="flex items-start gap-3 rounded-xl bg-s2 px-3 py-2.5">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-tint text-accent"><Smartphone className="h-4 w-4" /></div>
            <div className="min-w-0 flex-1 text-xs text-faint">
              <p className="text-[13.5px] font-bold text-fg">{s.deviceName || d.info.model}</p>
              <p>Counted for {s.server?.user.name || s.userName || me?.name}</p>
              {s.lastSync ? (
                <>
                  <p title={fmtDateTime(new Date(s.lastSync.at).toISOString())}>Last checked {ago(new Date(s.lastSync.at).toISOString())}</p>
                  <p title={s.lastSync.sentAt ? fmtDateTime(new Date(s.lastSync.sentAt).toISOString()) : undefined}>
                    {s.lastSync.sentAt
                      ? `Last sent ${ago(new Date(s.lastSync.sentAt).toISOString())}: ${s.lastSync.received} call${s.lastSync.received === 1 ? '' : 's'} · ${s.lastSync.created} new`
                      : 'No calls sent yet'}
                  </p>
                </>
              ) : (
                <p>Waiting for the first sync…</p>
              )}
            </div>
            <Badge tone={s.lastError ? 'warn' : 'ok'}>{s.lastError ? 'Check' : 'Sending'}</Badge>
          </div>

          {s.lastError && (
            <p className="flex gap-2 rounded-xl bg-warn-d px-3 py-2 font-semibold text-warn"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {s.lastError}</p>
          )}

          <ul className="space-y-1.5">
            <li className="flex items-center gap-2">
              {d.perms.callLog === 'granted' ? <CheckCircle2 className="h-4 w-4 text-ok" /> : <AlertTriangle className="h-4 w-4 text-bad" />}
              <span className="flex-1">Call logs {d.perms.callLog === 'granted' ? 'allowed' : 'not allowed — no calls are sent'}</span>
              {d.perms.callLog !== 'granted' && (
                d.perms.callLog === 'denied'
                  ? <Button size="sm" variant="secondary" onClick={openSettings}>Settings</Button>
                  : <Button size="sm" variant="secondary" loading={allowCalls.isPending} onClick={() => allowCalls.mutate()}>Allow</Button>
              )}
            </li>
            <li className="flex items-center gap-2">
              {d.perms.phone === 'granted' ? <CheckCircle2 className="h-4 w-4 text-ok" /> : <AlertTriangle className="h-4 w-4 text-faint" />}
              <span className="flex-1">SIM names {d.perms.phone === 'granted' ? 'sent' : 'not sent (Phone permission is off)'}</span>
            </li>
            <li className="flex items-center gap-2">
              {d.battery.restricted ? <BatteryCharging className="h-4 w-4 text-warn" /> : <CheckCircle2 className="h-4 w-4 text-ok" />}
              <span className="flex-1">{d.battery.restricted ? 'Battery saver may delay calls' : 'Battery: no restrictions'}</span>
              {d.battery.restricted && <Button size="sm" variant="secondary" onClick={battery}>No restrictions</Button>}
            </li>
          </ul>

          {d.perms.callLog === 'denied' && <p className="text-xs">{BLOCKED}</p>}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" loading={sync.isPending} onClick={() => sync.mutate()}>{!sync.isPending && <RefreshCw className="h-3.5 w-3.5" />} Sync now</Button>
            <Button size="sm" variant="ghost" loading={stop.isPending} onClick={() => askStop(s.deviceId)}>{!stop.isPending && <X className="h-3.5 w-3.5" />} Stop sending calls</Button>
          </div>
          {s.server && (
            <p className="text-xs text-faint">
              Captured: {[s.server.capture.incoming && 'incoming', s.server.capture.outgoing && 'outgoing', s.server.capture.missed && 'missed'].filter(Boolean).join(', ') || 'none'} · calls of {Math.round(s.server.minCallSeconds / 60)}+ min become call leads · tracked: {s.server.trackSimSlot ? `SIM ${s.server.trackSimSlot}` : 'all SIMs'}
            </p>
          )}
        </div>
      )}
    </Panel>
  )
}
