import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Copy, Download, KeyRound, LogOut, ShieldCheck, Smartphone } from 'lucide-react'
import { api, get, post, put } from '@/lib/api'
import { connectSocket, disconnectSocket } from '@/lib/socket'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, PasswordInput, Segmented } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Logo } from '@/components/layout/AppShell'
import { useSession } from './session'

/**
 * Two-factor sign-in (backend services/twofactor.service.js): a 6-digit code from an authenticator app
 * after the password, with ten one-time recovery codes. Used on the staff and the portal profile, on
 * the sign-in page and, when the company requires it, as the only page until it is set up.
 */
export type TwoFactorStatus = { enabled: boolean; enabledAt: string | null; recoveryLeft: number; required: boolean; policy: 'off' | 'admins' | 'staff' | 'everyone' }
type Setup = { secret: string; otpauthUrl: string; qr: string }

const fail = (e: unknown) => toast.error((e as Error).message)
const fmt = (d?: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '')

/** A code box: 6 digits from the app, or a recovery code when `recovery` is set. */
function CodeInput({ value, onChange, recovery, id, autoFocus }: { value: string; onChange: (v: string) => void; recovery?: boolean; id: string; autoFocus?: boolean }) {
  return (
    <Input
      id={id}
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onChange(recovery ? e.target.value.toUpperCase().slice(0, 9) : e.target.value.replace(/\D/g, '').slice(0, 6))}
      inputMode={recovery ? 'text' : 'numeric'}
      autoComplete="one-time-code"
      placeholder={recovery ? 'XXXX-XXXX' : '123456'}
      className="font-mono tracking-[0.3em]"
      aria-label={recovery ? 'Recovery code' : 'Code from the app'}
    />
  )
}

/** The recovery codes, shown once, to copy or save. */
export function RecoveryCodes({ codes }: { codes: string[] }) {
  const text = `MangoFlo recovery codes (each works once)\n\n${codes.join('\n')}\n`
  const copy = () => navigator.clipboard.writeText(text).then(() => toast.success('Recovery codes copied'), () => toast.error('Could not copy'))
  const save = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    a.download = 'mangoflo-recovery-codes.txt'
    a.click()
    URL.revokeObjectURL(a.href)
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-dim">Keep these somewhere safe. Each one signs you in once if you lose your phone. They are not shown again.</p>
      <ul className="grid grid-cols-2 gap-2 rounded-xl bg-s2 p-4 font-mono text-sm">
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={copy}><Copy className="h-4 w-4" /> Copy</Button>
        <Button variant="secondary" size="sm" onClick={save}><Download className="h-4 w-4" /> Download</Button>
      </div>
    </div>
  )
}

/** Set-up: scan the QR code (or type the key), enter the code the app shows, keep the recovery codes. */
export function TwoFactorSetup({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const setup = useQuery({ queryKey: ['two-factor-setup'], queryFn: () => post<Setup>('/auth/two-factor/setup'), staleTime: Infinity, gcTime: 0, retry: false })
  const enable = useMutation({
    mutationFn: () => post<{ recoveryCodes: string[] }>('/auth/two-factor/enable', { code }),
    onSuccess: (r) => { setCodes(r.recoveryCodes); toast.success('Two-factor sign-in is on') },
    onError: fail,
  })
  if (codes) {
    return (
      <div className="space-y-4">
        <RecoveryCodes codes={codes} />
        <Button onClick={onDone}>I have saved them</Button>
      </div>
    )
  }
  if (setup.isLoading) return <SkeletonRows rows={3} />
  if (setup.error) return <ErrorState error={setup.error} onRetry={() => setup.refetch()} />
  const s = setup.data!
  const submit = (e: FormEvent) => { e.preventDefault(); if (code.length === 6) enable.mutate() }
  return (
    <form className="grid gap-5 sm:grid-cols-[auto_1fr]" onSubmit={submit}>
      <img src={s.qr} alt="QR code to scan with an authenticator app" width={180} height={180} className="rounded-xl border border-line bg-white p-2" />
      <div className="space-y-3 text-sm">
        <p>1. Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, Authy or another) and scan this code.</p>
        <p className="text-dim">Cannot scan it? Add an account by hand with this key: <span className="block select-all break-all font-mono text-fg">{s.secret}</span></p>
        <p>2. Enter the 6-digit code the app now shows.</p>
        <Field label="Code from the app" htmlFor="tf-setup-code">
          <CodeInput id="tf-setup-code" value={code} onChange={setCode} autoFocus />
        </Field>
        <Button type="submit" loading={enable.isPending} disabled={code.length !== 6}>Turn on</Button>
      </div>
    </form>
  )
}

/** On a profile page: whether it is on, setting it up, new recovery codes, and turning it off. */
export function TwoFactorPanel() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['two-factor'], queryFn: () => get<TwoFactorStatus>('/auth/two-factor') })
  const [mode, setMode] = useState<null | 'setup' | 'off' | 'codes'>(null)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [recovery, setRecovery] = useState(false)
  const [fresh, setFresh] = useState<string[] | null>(null)
  const refresh = () => { qc.invalidateQueries({ queryKey: ['two-factor'] }); qc.invalidateQueries({ queryKey: ['users'] }) }
  const close = () => { setMode(null); setPassword(''); setCode(''); setRecovery(false); setFresh(null) }
  const off = useMutation({
    mutationFn: () => post('/auth/two-factor/disable', { password, code }),
    onSuccess: () => { toast.success('Two-factor sign-in is off'); close(); refresh() },
    onError: fail,
  })
  const codes = useMutation({
    mutationFn: () => post<{ recoveryCodes: string[] }>('/auth/two-factor/recovery-codes', { code }),
    onSuccess: (r) => { setFresh(r.recoveryCodes); refresh() },
    onError: fail,
  })
  const s = q.data
  return (
    <Panel title="Two-factor sign-in" actions={s && (s.enabled ? <Badge tone="ok"><ShieldCheck className="h-3.5 w-3.5" /> On</Badge> : <Badge>Off</Badge>)}>
      {q.isLoading && <SkeletonRows rows={2} />}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {s && (
        <div className="space-y-3 text-sm">
          <p className="text-dim">After your password, a 6-digit code from an authenticator app on your phone. Someone who learns your password still cannot sign in.</p>
          {s.enabled ? (
            <>
              <p>On since {fmt(s.enabledAt)}. {s.recoveryLeft} recovery code{s.recoveryLeft === 1 ? '' : 's'} left.</p>
              {s.required && <p className="text-dim">Your company requires it, so it stays on. If you lose your phone, use a recovery code, or ask the Super Admin to reset it.</p>}
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={() => setMode('codes')}><KeyRound className="h-4 w-4" /> New recovery codes</Button>
                {!s.required && <Button variant="secondary" size="sm" onClick={() => setMode('off')}>Turn off</Button>}
              </div>
            </>
          ) : (
            <>
              {s.required && <p className="font-semibold">Your company requires two-factor sign-in.</p>}
              <Button size="sm" onClick={() => setMode('setup')}><Smartphone className="h-4 w-4" /> Set up</Button>
            </>
          )}
        </div>
      )}
      <Dialog open={mode === 'setup'} onOpenChange={(o) => !o && close()} title="Set up two-factor sign-in" className="max-w-2xl">
        {mode === 'setup' && <TwoFactorSetup onDone={() => { close(); refresh() }} />}
      </Dialog>
      <Dialog
        open={mode === 'off'}
        onOpenChange={(o) => !o && close()}
        title="Turn off two-factor sign-in"
        description="Your password and a code from the app (or a recovery code)."
        footer={<Button variant="danger" loading={off.isPending} disabled={!password || code.length < 6} onClick={() => off.mutate()}>Turn off</Button>}
      >
        <div className="space-y-4">
          <Field label="Password" htmlFor="tf-off-pw"><PasswordInput id="tf-off-pw" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></Field>
          <Field label={recovery ? 'Recovery code' : 'Code from the app'} htmlFor="tf-off-code"><CodeInput id="tf-off-code" value={code} onChange={setCode} recovery={recovery} /></Field>
          <button type="button" className="text-sm font-bold text-accent" onClick={() => { setRecovery(!recovery); setCode('') }}>{recovery ? 'Use a code from the app' : 'Use a recovery code instead'}</button>
        </div>
      </Dialog>
      <Dialog
        open={mode === 'codes'}
        onOpenChange={(o) => !o && close()}
        title="New recovery codes"
        description={fresh ? undefined : 'The old codes stop working. Enter a code from the app to make new ones.'}
        footer={fresh ? <Button onClick={close}>Done</Button> : <Button loading={codes.isPending} disabled={code.length !== 6} onClick={() => codes.mutate()}>Make new codes</Button>}
      >
        {fresh ? <RecoveryCodes codes={fresh} /> : <Field label="Code from the app" htmlFor="tf-codes"><CodeInput id="tf-codes" value={code} onChange={setCode} autoFocus /></Field>}
      </Dialog>
    </Panel>
  )
}

/** The sign-in's second step: the code from the app, or a recovery code. */
export function CodeStep({ challenge, onSignedIn, onBack }: { challenge: string; onSignedIn: (token: string) => Promise<void>; onBack: () => void }) {
  const [code, setCode] = useState('')
  const [recovery, setRecovery] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const r = await post<{ accessToken: string; method: string; recoveryLeft?: number }>('/auth/login/two-factor', { challenge, code })
      if (r.method === 'recovery_code') toast.info(`Signed in with a recovery code. ${r.recoveryLeft ?? 0} left: make new ones in your profile if you are running out.`)
      await onSignedIn(r.accessToken)
    } catch (err) {
      const m = (err as Error).message
      if (/expired/i.test(m)) { toast.error(m); onBack(); return }
      setError(m)
      setCode('')
    } finally {
      setBusy(false)
    }
  }
  const ready = recovery ? code.replace(/[^A-Z0-9]/g, '').length >= 8 : code.length === 6
  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      <p className="text-sm text-dim">{recovery ? 'Enter one of the recovery codes you saved when you set up two-factor sign-in.' : 'Open the authenticator app on your phone and enter the 6-digit code for MangoFlo.'}</p>
      <Field label={recovery ? 'Recovery code' : 'Code from the app'} error={error || undefined} htmlFor="tf-code">
        <CodeInput id="tf-code" value={code} onChange={setCode} recovery={recovery} autoFocus />
      </Field>
      <Button type="submit" size="lg" className="w-full" loading={busy} disabled={!ready}>Sign in <span aria-hidden>→</span></Button>
      <div className="flex justify-between text-sm">
        <button type="button" className="font-bold text-accent" onClick={() => { setRecovery(!recovery); setCode(''); setError('') }}>{recovery ? 'Use a code from the app' : 'Lost your phone? Use a recovery code'}</button>
        <button type="button" className="font-bold text-dim" onClick={onBack}>Back</button>
      </div>
    </form>
  )
}

/** The only page for someone the company requires to use two-factor sign-in, until they set it up. */
export function TwoFactorRequired() {
  const { reloadProfile } = useSession()
  const profile = useAuth((s) => s.profile)
  const clear = useAuth((s) => s.clear)
  const qc = useQueryClient()
  const signOut = async () => {
    await api('/auth/logout', { method: 'POST', body: {} }).catch(() => undefined)
    disconnectSocket()
    clear()
    qc.clear()
  }
  return (
    <div className="grid min-h-dvh place-items-center bg-bg p-4">
      <div className="w-full max-w-2xl space-y-5">
        <div className="flex items-center gap-3">
          <Logo size={40} />
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight">Set up two-factor sign-in</h1>
            <p className="text-sm text-dim">{profile?.tenant.name} requires it of {profile?.partner ? 'every login' : 'its staff'}. It takes a minute, with an authenticator app on your phone.</p>
          </div>
        </div>
        <Panel>
          <TwoFactorSetup onDone={() => reloadProfile().then(() => { const t = useAuth.getState().token; if (t) connectSocket(t, qc) }).catch(fail)} />
        </Panel>
        <Button variant="ghost" size="sm" onClick={signOut}><LogOut className="h-4 w-4" /> Sign out</Button>
      </div>
    </div>
  )
}

type Coverage = { policy: TwoFactorStatus['policy']; staff: { total: number; on: number }; partners: { total: number; on: number } }
const POLICY_LABEL: Record<TwoFactorStatus['policy'], string> = { off: 'No one', admins: 'Super Admins', staff: 'All staff', everyone: 'Everyone' }

/** Settings: who must use two-factor sign-in (the Super Admin's to set), and how many have it on. */
export function SecurityPanel({ superAdmin }: { superAdmin: boolean }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['security'], queryFn: () => get<Coverage>('/settings/security') })
  const save = useMutation({
    mutationFn: (twoFactor: Coverage['policy']) => put<{ twoFactor: Coverage['policy'] }>('/settings/security', { twoFactor }),
    onSuccess: (r) => { toast.success(`Two-factor sign-in: ${POLICY_LABEL[r.twoFactor].toLowerCase()} must use it`); qc.invalidateQueries({ queryKey: ['security'] }); qc.invalidateQueries({ queryKey: ['two-factor'] }) },
    onError: fail,
  })
  const c = q.data
  return (
    <Panel title="Sign-in security">
      {q.isLoading && <SkeletonRows rows={2} />}
      {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      {c && (
        <div className="space-y-3 text-sm">
          <p className="text-dim">Who must sign in with a code from an authenticator app after the password. Anyone it covers who has not set it up is asked to, and can do nothing else until they have.</p>
          <div role="group" aria-label="Two-factor sign-in required of">
            <Segmented<Coverage['policy']>
              label="Two-factor sign-in required of"
              value={c.policy}
              onChange={(v) => save.mutate(v)}
              options={(Object.keys(POLICY_LABEL) as Coverage['policy'][]).map((k) => ({ value: k, label: POLICY_LABEL[k], disabled: !superAdmin || save.isPending }))}
            />
          </div>
          <p className="text-dim">{c.policy === 'everyone' ? 'Everyone includes the logins of vendors, distributors and dealers.' : 'Super Admins are those with the Super Admin role.'}{!superAdmin && ' Only the Super Admin changes this.'}</p>
          <p>Have it on: {c.staff.on} of {c.staff.total} staff{c.partners.total ? `, ${c.partners.on} of ${c.partners.total} partner logins` : ''}.</p>
        </div>
      )}
    </Panel>
  )
}

/** The Super Admin resets a portal login's two-factor sign-in (a lost phone); shown only when it is on. */
export function ResetTwoFactor({ login, onDone }: { login: { id: string; name: string; twoFactor?: boolean }; onDone: () => void }) {
  const superAdmin = useAuth((s) => s.profile?.role.key === 'tenant_admin')
  const confirm = useConfirm()
  const reset = useMutation({
    mutationFn: () => post<{ reset: boolean }>(`/users/${login.id}/two-factor/reset`),
    onSuccess: () => { toast.success(`${login.name}'s two-factor sign-in is reset`); onDone() },
    onError: fail,
  })
  if (!login.twoFactor) return null
  if (!superAdmin) return <span title="Two-factor sign-in on" aria-label="Two-factor sign-in on"><ShieldCheck className="h-4 w-4 text-ok" /></span>
  const ask = async () => {
    const r = await confirm({ title: `Reset ${login.name}'s two-factor sign-in?`, body: 'For a lost phone. It is turned off and they are signed out everywhere. If the company requires it, they set it up again at their next sign-in.', confirm: 'Reset', danger: true })
    if (r.ok) reset.mutate()
  }
  return (
    <Button size="sm" variant="ghost" loading={reset.isPending} onClick={ask} title="Two-factor sign-in on: reset it">
      <ShieldCheck className="h-4 w-4 text-ok" /> Reset 2FA
    </Button>
  )
}
