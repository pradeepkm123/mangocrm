import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bell, BellOff, Camera, Download, LogOut, ShieldCheck, Trash2 } from 'lucide-react'
import { api, get, patch, post, put } from '@/lib/api'
import { uploadPhoto } from '@/lib/files'
import { disablePush, enablePush, promptInstall, pushStatus, usePwa } from '@/lib/pwa'
import { fmtDateTime } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'
import { disconnectSocket } from '@/lib/socket'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented } from '@/components/ui/form'
import { Avatar, Badge, PageHeader, Panel } from '@/components/ui/misc'
import { applyServerErrors, errMsg } from '../shared'
import { useSession } from '../auth/session'
import { DeleteAccountPanel } from '../data/DataControls'
import { CalendarLinks } from '../tasks/CalendarLinks'

type Sess = { id: string; ip?: string; userAgent?: string; createdAt: string }

/** Profile photo: upload (shrunk in the browser) and set, or remove. */
function PhotoControl({ name, src, onChanged }: { name: string; src?: string | null; onChanged: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
      await onChanged()
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="relative">
      <Avatar name={name} src={src} size="lg" />
      <button type="button" disabled={busy} onClick={() => input.current?.click()} className="absolute -bottom-1 -right-1 grid h-7 w-7 place-items-center rounded-full border-2 border-surface bg-accent text-white shadow disabled:opacity-60" aria-label="Change profile photo">
        <Camera className="h-3.5 w-3.5" />
      </button>
      {src && (
        <button type="button" disabled={busy} onClick={() => run(() => api('/users/me/photo', { method: 'DELETE' }))} className="absolute -left-1 -top-1 grid h-6 w-6 place-items-center rounded-full border-2 border-surface bg-bad text-white disabled:opacity-60" aria-label="Remove profile photo">
          <Trash2 className="h-3 w-3" />
        </button>
      )}
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        aria-label="Profile photo"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) run(async () => put('/users/me/photo', { fileId: (await uploadPhoto(f, 'user.photo')).id }))
        }}
      />
    </div>
  )
}

/** This browser: install as an app, and push notifications when the app is closed. */
function DevicePanel() {
  const installEvent = usePwa((s) => s.installEvent)
  const installed = usePwa((s) => s.installed)
  const status = useQuery({ queryKey: ['push-status'], queryFn: pushStatus })
  const toggle = useMutation({
    mutationFn: async () => (status.data?.subscribed ? disablePush() : enablePush()),
    onSuccess: () => {
      toast.success(status.data?.subscribed ? 'Push notifications turned off on this device' : 'Push notifications are on for this device')
      status.refetch()
    },
    onError: (e) => toast.error((e as Error).message),
  })
  const test = useMutation({
    mutationFn: () => post<{ sent: number; configured: boolean }>('/push/test'),
    onSuccess: (r) => (r.sent ? toast.success('Test notification sent') : toast.error('No device received it. Turn notifications on first.')),
    onError: errMsg,
  })
  const s = status.data
  return (
    <Panel title="This device">
      <div className="grid gap-4 text-[13px]">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <b className="block">Install the app</b>
            <span className="text-dim">{installed ? 'Installed on this device.' : installEvent ? 'Add it to your home screen or desktop for quick access.' : 'Use your browser menu → “Install app” or “Add to Home screen”.'}</span>
          </div>
          {installEvent && !installed && (
            <Button size="sm" variant="secondary" onClick={() => promptInstall()}>
              <Download className="h-4 w-4" /> Install
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <b className="block">Push notifications</b>
            <span className="text-dim">
              {!s
                ? 'Checking…'
                : !s.supported
                  ? 'This browser does not support push notifications.'
                  : !s.configured
                    ? 'Not available yet: push is not set up on the server.'
                    : s.permission === 'denied'
                      ? 'Blocked in your browser settings for this site.'
                      : s.subscribed
                        ? 'On — you get reminders and alerts even when the app is closed.'
                        : 'Off on this device.'}
            </span>
          </div>
          {s?.supported && s.configured && s.permission !== 'denied' && (
            <Button size="sm" variant={s.subscribed ? 'secondary' : 'primary'} loading={toggle.isPending} onClick={() => toggle.mutate()}>
              {s.subscribed ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
              {s.subscribed ? 'Turn off' : 'Turn on'}
            </Button>
          )}
          {s?.subscribed && (
            <Button size="sm" variant="ghost" loading={test.isPending} onClick={() => test.mutate()}>
              Send a test
            </Button>
          )}
        </div>
      </div>
    </Panel>
  )
}

export default function ProfilePage() {
  const profile = useAuth((s) => s.profile)!
  const clear = useAuth((s) => s.clear)
  const { theme, setTheme } = useUi()
  const { reloadProfile } = useSession()
  const navigate = useNavigate()
  const [v, setV] = useState({ name: '', phone: '', title: '' })
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' })
  const [pwErr, setPwErr] = useState<Record<string, string>>({})
  useEffect(() => setV({ name: profile.user.name, phone: profile.user.phone || '', title: profile.user.title || '' }), [profile.user])
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => get<Sess[]>('/auth/sessions') })
  const save = useMutation({ mutationFn: () => patch('/users/me', v), onSuccess: async () => { toast.success('Profile saved'); await reloadProfile() }, onError: errMsg })
  const change = useMutation({
    mutationFn: () => post('/auth/change-password', { current: pw.current, next: pw.next }),
    onSuccess: () => { toast.success('Password changed'); setPw({ current: '', next: '', confirm: '' }); setPwErr({}) },
    onError: (e) => applyServerErrors(e, ((k: string, o: { message?: string }) => setPwErr((x) => ({ ...x, [k]: o.message || '' }))) as never),
  })
  const resend = useMutation({ mutationFn: () => post<{ emailDelivered?: boolean; devVerifyLink?: string }>('/auth/resend-verification'), onSuccess: (r) => { toast.success(r.emailDelivered ? 'Verification email sent' : 'Email is not configured on this server — nothing was sent'); if (r.devVerifyLink) console.info('[dev] verify link:', r.devVerifyLink) }, onError: errMsg })
  const logoutAll = useMutation({ mutationFn: () => post('/auth/logout-all'), onSuccess: () => { disconnectSocket(); clear(); navigate('/login') }, onError: errMsg })
  const setThemePref = (t: 'light' | 'dark' | 'system') => { setTheme(t); patch('/users/me', { prefs: { theme: t } }).catch(() => undefined) }

  return (
    <div className="page-in">
      <PageHeader kicker="Account" title="Profile" />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="About you">
          <div className="mb-5 flex items-center gap-4">
            <PhotoControl name={profile.user.name} src={profile.user.photoUrl} onChanged={reloadProfile} />
            <div>
              <b className="block text-lg">{profile.user.name}</b>
              <span className="text-[13px] text-dim">{profile.user.email}</span>
              <div className="mt-1 flex gap-1.5"><Badge tone="accent">{profile.role.name}</Badge>{profile.user.emailVerified ? <Badge tone="ok">Email verified</Badge> : <button onClick={() => resend.mutate()}><Badge tone="warn">Unverified · resend</Badge></button>}</div>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" className="sm:col-span-2"><Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
            <Field label="Phone"><Input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
            <Field label="Job title"><Input value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
          </div>
          <div className="mt-4 flex items-center justify-between gap-3">
            <Segmented value={theme} onChange={setThemePref} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'system', label: 'System' }]} />
            <Button loading={save.isPending} disabled={v.name.trim().length < 2} onClick={() => save.mutate()}>Save</Button>
          </div>
        </Panel>
        <Panel title="Change password">
          <div className="grid gap-4">
            <Field label="Current password" error={pwErr.current}><Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
            <Field label="New password" error={pwErr.next} hint="At least 8 characters with a letter and a number"><Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
            <Field label="Confirm new password" error={pw.confirm && pw.confirm !== pw.next ? 'Passwords do not match' : undefined}><Input type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></Field>
            <Button className="justify-self-end" loading={change.isPending} disabled={!pw.current || !pw.next || pw.next !== pw.confirm} onClick={() => change.mutate()}>Change password</Button>
          </div>
        </Panel>
        <DevicePanel />
        <Panel title="Active sessions" className="lg:col-span-2" actions={<Button size="sm" variant="secondary" loading={logoutAll.isPending} onClick={() => logoutAll.mutate()}><LogOut className="h-4 w-4" /> Sign out everywhere</Button>}>
          <ul className="divide-y divide-line">
            {sessions.data?.map((s) => (
              <li key={s.id} className="flex items-center gap-3 py-2.5 text-[13px]">
                <ShieldCheck className="h-4 w-4 text-ok" />
                <span className="min-w-0 flex-1 truncate" title={s.userAgent}>{s.userAgent || 'Unknown device'}</span>
                <span className="text-dim">{s.ip}</span>
                <span className="w-40 text-right text-faint">{fmtDateTime(s.createdAt)}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <CalendarLinks />
        <DeleteAccountPanel />
      </div>
    </div>
  )
}
