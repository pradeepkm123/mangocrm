import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { toast } from 'sonner'
import { BellRing, CalendarClock, Check, CheckCircle2, FileText, MapPin, Plus, Target } from 'lucide-react'
import { post } from '@/lib/api'
import { announceMail, type MailReply } from '@/lib/inviteOutcome'
import { APP_NAME } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, PasswordInput } from '@/components/ui/form'
import { Logo } from '@/components/layout/AppShell'
import { BRAND_TAGLINE, Wordmark } from '@/components/layout/Brand'
import { LineArt } from '@/components/ui/art'
import { applyServerErrors } from '../shared'
import { useSession } from './session'
import { StoryFooter, WorkspaceStory } from './WorkspaceStory'
import { MobileHero } from './MobileHero'
import { SignupClosed, SignupHint } from './signup'
import { useSignupOpen } from './useSignupOpen'
import { CodeStep } from './TwoFactor'

const FEATURES = [
  { title: 'Never miss a follow-up', sub: 'Reminders for every lead', icon: Target, a: BellRing, b: Check },
  { title: 'Bill with GST in a minute', sub: 'Quotes, invoices, payments', icon: FileText, a: Check, b: Plus },
  { title: 'Know your team’s day', sub: 'Jobs, visits, attendance', icon: MapPin, a: CalendarClock, b: Check },
]

/** Sign-in style pages: full screen, edge to edge — brand panel on the left, form on the right. */
function AuthCard({ kicker, title, subtitle, children, footer }: { kicker?: string; title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="min-h-dvh bg-bg">
      <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <aside className="relative m-4 hidden flex-col justify-between gap-7 overflow-hidden rounded-[30px] bg-sb p-10 text-white lg:flex lg:px-[max(2.5rem,calc((100%_-_80rem)/2))] xl:p-14 xl:px-[max(3.5rem,calc((100%_-_80rem)/2))]">
          <div className="flex items-center gap-3">
            <Logo light size={46} />
            <div>
              <Wordmark onDark className="block text-[22px] leading-none" />
              <small className="mt-1.5 block text-[12px] font-semibold leading-none text-white">{BRAND_TAGLINE}</small>
            </div>
          </div>
          <div>
            <h2 className="max-w-xl text-[38px] font-extrabold leading-[1.12] tracking-tight xl:text-[46px] 2xl:text-[54px]">Everything your team does, in one place.</h2>
            <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-white 2xl:text-[17px]">Leads, service jobs, GST billing, attendance and team chat — on any phone or computer.</p>
          </div>
          <WorkspaceStory />
          <div className="grid grid-cols-3 gap-3 [@media(max-height:860px)]:hidden">
            {FEATURES.map((f) => (
              <div key={f.title} className="rounded-[22px] bg-white p-4 text-[#17173c] shadow-[0_16px_36px_rgba(20,20,70,0.22)] [--art:#17173c]">
                <LineArt icon={f.icon} a={f.a} b={f.b} className="mx-auto origin-top scale-[0.72] -mb-6" />
                <b className="block text-[13.5px] leading-tight">{f.title}</b>
                <small className="block text-[11.5px] text-[#5f6280]">{f.sub}</small>
              </div>
            ))}
          </div>
          <StoryFooter />
        </aside>
        <main className="relative flex flex-col lg:items-center lg:justify-center lg:overflow-hidden lg:bg-[linear-gradient(160deg,color-mix(in_srgb,var(--accent)_5%,var(--bg))_0%,color-mix(in_srgb,var(--accent)_15%,var(--bg))_100%)] lg:px-10 lg:py-10">
          <div aria-hidden className="pointer-events-none absolute inset-0 hidden lg:block">
            <div className="absolute right-[4%] top-[3%] h-72 w-72 rounded-full bg-[color-mix(in_srgb,var(--accent)_24%,transparent)] blur-2xl" />
            <div className="absolute bottom-[9%] left-[3%] h-36 w-36 rounded-full bg-[color-mix(in_srgb,var(--accent)_20%,transparent)] blur-[2px]" />
            <div className="absolute bottom-[5%] right-[5%] h-24 w-24 rounded-full bg-[color-mix(in_srgb,#f2a36b_24%,transparent)] blur-[1px]" />
            <div className="absolute left-1/2 top-1/2 h-[400px] w-[min(600px,92%)] -translate-x-1/2 -translate-y-1/2 -rotate-[14deg] rounded-[50%] border border-[color-mix(in_srgb,var(--accent)_16%,transparent)]" />
          </div>
          <MobileHero />
          {/* Phones: a sheet over the header's foot, with taller fields and 16px text (no zoom on focus). */}
          <div className="relative z-10 -mt-7 w-full flex-1 rounded-t-[28px] bg-bg px-5 pb-10 pt-8 max-lg:[&_input.h-10]:h-12 max-lg:[&_input]:text-base md:mx-auto md:mt-6 md:max-w-[440px] md:flex-none md:rounded-none md:px-0 lg:my-0 lg:max-w-[440px] lg:rounded-[30px] lg:border-2 lg:border-[color-mix(in_srgb,var(--surface)_88%,transparent)] lg:bg-[color-mix(in_srgb,var(--surface)_62%,transparent)] lg:p-9 lg:shadow-[0_30px_70px_color-mix(in_srgb,var(--accent)_16%,transparent)] lg:backdrop-blur-xl [&_input.h-10]:h-12 2xl:max-w-[460px]">
            {kicker && <p className="mb-2 text-[12.5px] font-extrabold uppercase tracking-[0.06em] text-accent">{kicker}</p>}
            <h1 className="text-[30px] font-extrabold leading-tight tracking-tight lg:text-[36px]">{title}</h1>
            {subtitle && <p className="mt-1.5 text-[14px] text-dim">{subtitle}</p>}
            <div className="mt-7">{children}</div>
            {footer && <div className="mt-6 text-[13px] text-dim lg:text-center lg:[&>p]:mx-auto lg:[&>p]:w-fit lg:[&>p]:max-w-[300px] lg:[&>p]:text-left">{footer}</div>}
          </div>
        </main>
      </div>
    </div>
  )
}

const pw = z.string().min(8, 'At least 8 characters').regex(/[A-Za-z]/, 'Include a letter').regex(/[0-9]/, 'Include a number')

export function LoginPage() {
  const { start } = useSession()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const schema = z.object({ email: z.string().trim().email('Enter your email'), password: z.string().min(1, 'Enter your password') })
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } })
  // Two-factor sign-in on: the password was right and the code comes next, against this challenge.
  const [challenge, setChallenge] = useState<string | null>(null)
  const signedIn = async (token: string) => {
    await start(token)
    navigate(params.get('next') || '/', { replace: true })
  }
  const submit = handleSubmit(async (v) => {
    try {
      const r = await post<{ accessToken?: string; twoFactor?: boolean; challenge?: string }>('/auth/login', v)
      if (r.twoFactor && r.challenge) setChallenge(r.challenge)
      else if (r.accessToken) await signedIn(r.accessToken)
    } catch (e) {
      applyServerErrors(e, setError)
    }
  })
  if (challenge) {
    return (
      <AuthCard kicker="Two-factor sign-in" title="Enter your code." subtitle="Your password was right. One more step.">
        <CodeStep challenge={challenge} onSignedIn={signedIn} onBack={() => setChallenge(null)} />
      </AuthCard>
    )
  }
  return (
    <AuthCard
      kicker="Your connected workspace"
      title="Welcome back."
      subtitle={`Sign in to your ${APP_NAME} account.`}
      footer={<SignupHint />}
    >
      <form className="space-y-4" onSubmit={submit} noValidate>
        <Field label="Email address" error={errors.email?.message} htmlFor="email">
          <Input id="email" type="email" autoComplete="username" placeholder="Enter your email" autoFocus {...register('email')} aria-invalid={!!errors.email} />
        </Field>
        <Field
          label={
            <span className="flex justify-between">
              Password
              <Link to="/forgot-password" className="font-bold text-accent">
                Forgot?
              </Link>
            </span>
          }
          error={errors.password?.message}
          htmlFor="password"
        >
          <PasswordInput id="password" autoComplete="current-password" placeholder="Enter your password" {...register('password')} aria-invalid={!!errors.password} />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
          Sign in <span aria-hidden>→</span>
        </Button>
      </form>
    </AuthCard>
  )
}

export function RegisterPage() {
  const { start } = useSession()
  const navigate = useNavigate()
  const open = useSignupOpen()
  const schema = z.object({
    organization: z.string().trim().min(2, 'Enter your business name').max(120),
    name: z.string().trim().min(2, 'Enter your name').max(100),
    email: z.string().trim().email('Enter a valid email'),
    phone: z.string().trim().regex(/^(\+?[0-9\s-]{6,20})?$/, 'Enter a valid phone'),
    password: pw,
  })
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm({ resolver: zodResolver(schema), defaultValues: { organization: '', name: '', email: '', phone: '', password: '' } })
  const submit = handleSubmit(async (v) => {
    try {
      const r = await post<{ accessToken: string } & MailReply>('/auth/register', { ...v, phone: v.phone || undefined })
      await start(r.accessToken)
      // Then what happened to the email that checks the address: true either way (no advice: a company that has just registered cannot act on it yet).
      if (r.emailDelivered) toast.success('Your organization is ready', { description: `Check your inbox at ${r.emailTo || v.email} to verify your email.` })
      else announceMail(r, { kind: 'verify', lead: 'Your organization is ready', to: v.email, advice: false, devLink: 'console' })
      navigate('/dashboard', { replace: true })
    } catch (e) {
      applyServerErrors(e, setError)
    }
  })
  if (open !== true) {
    // Closed (the usual case): accounts come from the Super Admin. Asking: hold the form back.
    return open === false ? (
      <AuthCard title="Accounts come from your Super Admin" subtitle="This workspace doesn’t take sign-ups.">
        <SignupClosed />
      </AuthCard>
    ) : (
      <AuthCard title="Create your organization">
        <div className="h-64 animate-pulse rounded-2xl bg-s2" />
      </AuthCard>
    )
  }
  return (
    <AuthCard
      title="Create your organization"
      subtitle="You’ll be the Super Admin. Add your branches and their admins after signing up."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="font-bold text-accent">
            Sign in
          </Link>
        </>
      }
    >
      <form className="space-y-4" onSubmit={submit} noValidate>
        <Field label="Business name" error={errors.organization?.message}>
          <Input autoFocus {...register('organization')} aria-invalid={!!errors.organization} />
        </Field>
        <Field label="Your name" error={errors.name?.message}>
          <Input autoComplete="name" {...register('name')} aria-invalid={!!errors.name} />
        </Field>
        <Field label="Work email" error={errors.email?.message}>
          <Input type="email" autoComplete="email" {...register('email')} aria-invalid={!!errors.email} />
        </Field>
        <Field label="Phone (optional)" error={errors.phone?.message}>
          <Input inputMode="tel" {...register('phone')} />
        </Field>
        <Field label="Password" error={errors.password?.message} hint="At least 8 characters with a letter and a number">
          <PasswordInput autoComplete="new-password" {...register('password')} aria-invalid={!!errors.password} />
        </Field>
        <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
          Create organization
        </Button>
      </form>
    </AuthCard>
  )
}

export function ForgotPage() {
  const [sent, setSent] = useState<string | null>(null)
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm({ resolver: zodResolver(z.object({ email: z.string().trim().email('Enter your email') })), defaultValues: { email: '' } })
  const submit = handleSubmit(async (v) => {
    try {
      const r = await post<{ message: string; devResetLink?: string }>('/auth/forgot-password', v)
      if (r.devResetLink) console.info('[dev] reset link:', r.devResetLink)
      setSent(r.message)
    } catch (e) {
      applyServerErrors(e)
    }
  })
  return (
    <AuthCard title="Reset your password" subtitle="We’ll email you a link to choose a new password." footer={<Link to="/login" className="font-bold text-accent">Back to sign in</Link>}>
      {sent ? (
        <p className="flex gap-2 rounded-xl bg-ok-d p-3 text-[13.5px] font-semibold text-ok">
          <CheckCircle2 className="h-5 w-5 shrink-0" /> {sent}
        </p>
      ) : (
        <form className="space-y-4" onSubmit={submit} noValidate>
          <Field label="Email" error={errors.email?.message}>
            <Input type="email" autoFocus {...register('email')} />
          </Field>
          <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
            Send reset link
          </Button>
        </form>
      )}
    </AuthCard>
  )
}

function SetPasswordPage({ mode }: { mode: 'reset' | 'invite' }) {
  const [params] = useSearchParams()
  const token = params.get('token') || ''
  const navigate = useNavigate()
  const { start } = useSession()
  const schema = z.object({ password: pw, confirm: z.string() }).refine((v) => v.password === v.confirm, { message: 'Passwords do not match', path: ['confirm'] })
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm({ resolver: zodResolver(schema), defaultValues: { password: '', confirm: '' } })
  const submit = handleSubmit(async (v) => {
    try {
      if (mode === 'reset') {
        await post('/auth/reset-password', { token, password: v.password })
        toast.success('Password changed. Please sign in.')
        navigate('/login', { replace: true })
      } else {
        const r = await post<{ accessToken: string }>('/auth/accept-invite', { token, password: v.password })
        await start(r.accessToken)
        navigate('/', { replace: true })
      }
    } catch (e) {
      applyServerErrors(e)
    }
  })
  return (
    <AuthCard title={mode === 'reset' ? 'Choose a new password' : 'Join your team'} subtitle={mode === 'invite' ? 'Set a password to activate your account.' : undefined}>
      {!token ? (
        <p className="text-[13.5px] text-bad">This link is missing its token. Open the link from your email again.</p>
      ) : (
        <form className="space-y-4" onSubmit={submit} noValidate>
          <Field label="New password" error={errors.password?.message} hint="At least 8 characters with a letter and a number">
            <PasswordInput autoComplete="new-password" autoFocus {...register('password')} />
          </Field>
          <Field label="Confirm password" error={errors.confirm?.message}>
            <PasswordInput autoComplete="new-password" {...register('confirm')} />
          </Field>
          <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
            {mode === 'reset' ? 'Change password' : 'Activate account'}
          </Button>
        </form>
      )}
    </AuthCard>
  )
}
export const ResetPage = () => <SetPasswordPage mode="reset" />
export const AcceptInvitePage = () => <SetPasswordPage mode="invite" />

export function VerifyEmailPage() {
  const [params] = useSearchParams()
  const [state, setState] = useState<'pending' | 'ok' | 'error'>('pending')
  const [msg, setMsg] = useState('')
  useEffect(() => {
    const token = params.get('token')
    if (!token) {
      setState('error')
      setMsg('This link is missing its token.')
      return
    }
    post('/auth/verify-email', { token })
      .then(() => setState('ok'))
      .catch((e) => {
        setState('error')
        setMsg(e.message)
      })
  }, [params])
  return (
    <AuthCard title="Email verification" footer={<Link to="/" className="font-bold text-accent">Continue to the app</Link>}>
      {state === 'pending' && <p className="text-dim">Verifying…</p>}
      {state === 'ok' && <p className="font-semibold text-ok">Your email is verified. Thank you!</p>}
      {state === 'error' && <p className="font-semibold text-bad">{msg}</p>}
    </AuthCard>
  )
}
