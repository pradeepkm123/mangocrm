import { Link } from 'react-router-dom'
import { ShieldCheck } from 'lucide-react'
import { useSignupOpen } from './useSignupOpen'

/** Under the sign-in form: the way to a new organization when sign-up is open, otherwise who creates accounts. */
export function SignupHint() {
  const open = useSignupOpen()
  if (open === undefined) return null
  if (open) {
    return (
      <>
        New here?{' '}
        <Link to="/register" className="font-bold text-accent">
          Create an organization
        </Link>
      </>
    )
  }
  return (
    <p className="flex items-start gap-2">
      <ShieldCheck className="mt-px h-4 w-4 shrink-0 text-accent" aria-hidden />
      <span>Need an account? Your Super Admin creates it and shares your sign-in.</span>
    </p>
  )
}

/** In place of the sign-up form while sign-up is closed. */
export function SignupClosed() {
  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3 rounded-2xl border border-line bg-surface p-4 text-[13.5px] leading-relaxed">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
          <ShieldCheck className="h-5 w-5" aria-hidden />
        </span>
        <p>
          New accounts are created only by your company’s <b>Super Admin</b>. Ask them to add you in <b>Team</b>: you’ll get an email invitation or a password to sign in with.
        </p>
      </div>
      <Link
        to="/login"
        className="flex h-12 w-full items-center justify-center rounded-2xl bg-accent px-6 text-sm font-bold text-accent-fg shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_30%,transparent)] transition-colors hover:brightness-110"
      >
        Back to sign in
      </Link>
    </div>
  )
}
