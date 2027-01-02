import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bell, BellOff, Camera, Download, LogOut, Pencil, ShieldCheck, Trash2 } from 'lucide-react'
import { api, ApiError, get, patch, post, put } from '@/lib/api'
import { isApp } from '@/lib/app'
import { uploadPhoto } from '@/lib/files'
import { beforeSignOut, disablePush, enablePush, promptInstall, pushStatus, usePwa } from '@/lib/pwa'
import { playChime } from '@/lib/sound'
import { fmtDateTime } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'
import { disconnectSocket } from '@/lib/socket'
import type { Profile } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Segmented } from '@/components/ui/form'
import { Avatar, Badge, PageHeader, Panel } from '@/components/ui/misc'
import { applyServerErrors, errMsg } from '../shared'
import { useSession } from '../auth/session'
import { DeleteAccountPanel } from '../data/DataControls'
import { CalendarLinks } from '../tasks/CalendarLinks'
import { ListsPanel } from './Lists'
import { MyEmailPanel, useCanMail, VersionFooter } from './Extras'
import { ServiceTypesCard } from './ServiceTypes'
import { MangoVoicePanel } from './MangoPanels'
import { TwoFactorPanel } from '@/features/auth/TwoFactor'
import { announceMail, mailFail, type MailReply } from '@/lib/inviteOutcome'
import { useOpenerFocus } from '@/lib/useOpenerFocus'

type Sess = { id: string; ip?: string; userAgent?: string; createdAt: string }
type EmailChange = MailReply

/** Profile photo: tap it to upload (shrunk in the browser), or remove it. */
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
    <div className="relative shrink-0">
      <button type="button" disabled={busy} onClick={() => input.current?.click()} className="relative block rounded-full disabled:opacity-60" aria-label={src ? 'Change profile photo' : 'Add profile photo'}>
        <Avatar name={name} src={src} size="lg" className="h-20 w-20 text-2xl" />
        <span className="absolute -bottom-0.5 -right-0.5 grid h-7 w-7 place-items-center rounded-full border-2 border-surface bg-accent text-white shadow" aria-hidden>
          <Camera className="h-3.5 w-3.5" />
        </span>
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

/** Edit name, phone, email and job title. A new email needs the current password and is verified again. */
function EditDetailsDialog({ user, onClose }: { user: Profile['user']; onClose: () => void }) {
  const { reloadProfile } = useSession()
  const back = useOpenerFocus(true)
  const [v, setV] = useState({ name: user.name, phone: user.phone || '', email: user.email, title: user.title || '', currentPassword: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const emailChanged = v.email.trim().toLowerCase() !== user.email.toLowerCase()
  const canSave = v.name.trim().length >= 2 && !!v.email.trim() && (!emailChanged || !!v.currentPassword)
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setV({ ...v, [k]: e.target.value })
    if (errors[k]) setErrors({ ...errors, [k]: '' })
  }
  const save = useMutation({
    mutationFn: () =>
      patch<{ emailChange?: EmailChange }>('/users/me', {
        name: v.name.trim(),
        phone: v.phone.trim(),
        title: v.title.trim(),
        ...(emailChanged ? { email: v.email.trim(), currentPassword: v.currentPassword } : {}),
      }),
    onSuccess: async (r) => {
      const c = r?.emailChange
      if (c) announceMail(c, { kind: 'verify', lead: 'Saved', again: 'resend', to: v.email.trim(), devLink: 'console' })
      else toast.success('Profile saved')
      await reloadProfile()
      onClose()
    },
    onError: (e) => {
      if (e instanceof ApiError) setErrors(e.fieldErrors())
      applyServerErrors(e)
    },
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      onCloseAutoFocus={back}
      title="Edit your details"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} disabled={!canSave} onClick={() => save.mutate()}>Save</Button>
        </>
      }
    >
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (canSave && !save.isPending) save.mutate() }}>
        <Field label="Name" error={errors.name} className="sm:col-span-2"><Input value={v.name} onChange={set('name')} maxLength={100} autoComplete="name" autoFocus /></Field>
        <Field label="Phone" error={errors.phone}><Input type="tel" value={v.phone} onChange={set('phone')} autoComplete="tel" /></Field>
        <Field label="Job title" error={errors.title}><Input value={v.title} onChange={set('title')} maxLength={80} /></Field>
        <Field label="Email" error={errors.email} className="sm:col-span-2" hint={emailChanged ? 'You sign in with this email. We send a link to the new address to verify it, and tell your old address about the change.' : 'You sign in with this email.'}>
          <Input type="email" value={v.email} onChange={set('email')} autoComplete="email" />
        </Field>
        {emailChanged && (
          <Field label="Current password" error={errors.currentPassword} hint="Needed to change your email." className="sm:col-span-2">
            <Input type="password" value={v.currentPassword} onChange={set('currentPassword')} autoComplete="current-password" />
          </Field>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

/** Notification sound: a short chime when a notification arrives while the app is open. Saved to the profile. */
function SoundPanel() {
  const profile = useAuth((s) => s.profile)!
  const { reloadProfile } = useSession()
  const on = profile.user.prefs?.notifySound !== false
  const m = useMutation({
    mutationFn: (value: boolean) => patch('/users/me', { prefs: { notifySound: value } }),
    onSuccess: async (_r, value) => {
      if (value) playChime()
      await reloadProfile()
    },
    onError: errMsg,
  })
  return (
    <Panel title="Notification sound">
      <div className="flex flex-wrap items-center gap-3">
        <p id="sound-label" className="min-w-0 flex-1 text-[13px] text-dim">Play a chime when something new arrives</p>
        <div role="group" aria-labelledby="sound-label" className={m.isPending ? 'pointer-events-none opacity-60' : undefined}>
          <Segmented value={on ? 'on' : 'off'} onChange={(v) => v !== (on ? 'on' : 'off') && m.mutate(v === 'on')} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
        </div>
      </div>
    </Panel>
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
                  ? isApp()
                    ? 'Not available in this version of the app (phone notifications are not set up in it).'
                    : 'This browser does not support push notifications.'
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
  const canMail = useCanMail()
  const { theme, setTheme } = useUi()
  const { reloadProfile } = useSession()
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' })
  const [pwErr, setPwErr] = useState<Record<string, string>>({})
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => get<Sess[]>('/auth/sessions') })
  const change = useMutation({
    mutationFn: () => post('/auth/change-password', { current: pw.current, next: pw.next }),
    onSuccess: () => { toast.success('Password changed'); setPw({ current: '', next: '', confirm: '' }); setPwErr({}) },
    onError: (e) => applyServerErrors(e, ((k: string, o: { message?: string }) => setPwErr((x) => ({ ...x, [k]: o.message || '' }))) as never),
  })
  const resend = useMutation({
    mutationFn: () => post<MailReply & { alreadyVerified?: boolean }>('/auth/resend-verification'),
    onSuccess: (r) => {
      if (r.alreadyVerified) toast.success('Your email is already verified')
      else announceMail(r, { kind: 'verify', again: 'resend', to: profile.user.email, devLink: 'console' })
    },
    onError: mailFail,
  })
  // One press sends ONE request: a second press while it is on its way does nothing (the ref answers before the next render).
  const resending = useRef(false)
  const pressResend = () => {
    if (resending.current) return
    resending.current = true
    resend.mutate(undefined, { onSettled: () => { resending.current = false } })
  }
  const logoutAll = useMutation({ mutationFn: async () => { await beforeSignOut(); return post('/auth/logout-all') }, onSuccess: () => { disconnectSocket(); clear(); navigate('/login') }, onError: errMsg })
  const setThemePref = (t: 'light' | 'dark' | 'system') => { setTheme(t); patch('/users/me', { prefs: { theme: t } }).catch(() => undefined) }
  const u = profile.user

  return (
    <div className="page-in">
      <PageHeader kicker="Account" title="Profile" subtitle={`${u.name} · ${profile.role.name} · ${profile.tenant.name}`} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Your details">
          <div className="mb-5 flex items-center gap-4">
            <PhotoControl name={u.name} src={u.photoUrl} onChanged={reloadProfile} />
            <div className="min-w-0">
              <b className="block truncate text-lg">{u.name}</b>
              <span className="text-[13px] text-dim">{u.photoUrl ? 'Tap the photo to change it' : 'Tap the photo to add your profile photo'}</span>
            </div>
          </div>
          <dl className="grid gap-x-4 gap-y-3 text-[13.5px] sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Name</dt>
              <dd className="mt-0.5 flex items-center gap-2 font-semibold">
                <span className="truncate">{u.name}</span>
                <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-1 text-xs font-bold text-accent hover:underline" aria-label="Edit your details"><Pencil className="h-3 w-3" aria-hidden /> Edit</button>
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Role</dt>
              <dd className="mt-0.5"><Badge tone="accent">{profile.role.name}</Badge></dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Company</dt>
              <dd className="mt-0.5 truncate font-semibold">{profile.tenant.name}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Job title</dt>
              <dd className="mt-0.5 truncate font-semibold">{u.title || '—'}</dd>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Username / email</dt>
              <dd className="mt-0.5 flex flex-wrap items-center gap-2 font-semibold">
                <span className="min-w-0 break-all">{u.email}</span>
                {u.emailVerified ? <Badge tone="ok">Verified</Badge> : <button type="button" onClick={pressResend} aria-disabled={resend.isPending || undefined} aria-busy={resend.isPending || undefined} aria-label={resend.isPending ? 'Sending the verification email' : 'Email unverified: send the verification email again'} className="inline-flex min-h-9 items-center"><Badge tone="warn">{resend.isPending ? 'Sending…' : 'Unverified · resend'}</Badge></button>}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Phone</dt>
              <dd className="mt-0.5 truncate font-semibold">{u.phone || '—'}</dd>
            </div>
          </dl>
          <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <span id="theme-label" className="flex-1 text-[13px] font-bold">Theme</span>
            <div role="group" aria-labelledby="theme-label">
              <Segmented value={theme} onChange={setThemePref} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'system', label: 'System' }]} />
            </div>
          </div>
        </Panel>
        <div className="grid content-start gap-4">
          <SoundPanel />
          <Panel title="Change password">
            <div className="grid gap-4">
              <Field label="Current password" error={pwErr.current}><Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
              <Field label="New password" error={pwErr.next} hint="At least 8 characters with a letter and a number"><Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
              <Field label="Confirm new password" error={pw.confirm && pw.confirm !== pw.next ? 'Passwords do not match' : undefined}><Input type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></Field>
              <Button className="justify-self-end" loading={change.isPending} disabled={!pw.current || !pw.next || pw.next !== pw.confirm} onClick={() => change.mutate()}>Change password</Button>
            </div>
          </Panel>
          <TwoFactorPanel />
        </div>
        {/* The lists everyone picks from: Edit shows for admins and staff given “Settings lists”. */}
        <ListsPanel className="lg:col-span-2" />
        <ServiceTypesCard kind="issue" className="lg:col-span-2" />
        <ServiceTypesCard kind="job" className="lg:col-span-2" />
        {canMail && <MyEmailPanel />}
        <DevicePanel />
        <MangoVoicePanel />
        <CalendarLinks />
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
        <DeleteAccountPanel />
        <VersionFooter className="lg:col-span-2" />
      </div>
      {editing && <EditDetailsDialog user={u} onClose={() => setEditing(false)} />}
    </div>
  )
}
