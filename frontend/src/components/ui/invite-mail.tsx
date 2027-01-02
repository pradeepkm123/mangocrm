import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Loader2, MailWarning } from 'lucide-react'
import { cn } from '@/lib/utils'
import { lastMailLine, noMailNotice, resendWait, useAccountMailStatus, type LastMail } from '@/lib/inviteOutcome'
import { Button } from '@/components/ui/button'

/**
 * The pieces every screen that gives a login shares (lib/inviteOutcome.tsx has the words of the toasts):
 * the notice a dialog shows BEFORE anything is pressed when the company cannot email an invitation, the line under a login that says
 * what happened to its last invitation, and the Send again button that waits a minute after a send and never sends twice.
 */

/**
 * Under the words of a dialog that gives a login ("They get an email to set their password"): when the company cannot email one, say so
 * now, calmly, and where to fix it. It never blocks the button: the login can be made and emailed later with Send again.
 */
export function NoMailNotice({ open, portal = false, className }: { open: boolean; portal?: boolean; className?: string }) {
  const status = useAccountMailStatus(open, portal)
  if (status.data?.canEmail !== false) return null
  const n = noMailNotice()
  return (
    <div role="status" data-testid="no-mail-notice" className={cn('flex items-start gap-2.5 rounded-xl border border-warn/30 bg-warn-d px-3.5 py-2.5 text-[13px] text-warn', className)}>
      <MailWarning className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 break-words">
        <p>{n.text}</p>
        {n.to && (
          <Link to={n.to} className="mt-0.5 inline-flex min-h-9 items-center font-bold underline">
            Open Mail › Settings
          </Link>
        )}
      </div>
    </div>
  )
}

/** "Invitation emailed 1 Jan, 2:10 pm" or "Not emailed: email is not set up", under a login that has not joined yet. Nothing when none is known. */
export function InviteLine({ last, className }: { last: LastMail | undefined; className?: string }) {
  const line = lastMailLine(last)
  if (!line) return null
  return (
    <span data-testid="invite-line" className={cn('flex items-center gap-1 text-xs', line.ok ? 'text-dim' : 'font-semibold text-warn', className)}>
      {line.ok ? <Check className="h-3 w-3 shrink-0" aria-hidden /> : <MailWarning className="h-3 w-3 shrink-0" aria-hidden />}
      <span className="min-w-0 break-words">{line.text}</span>
    </span>
  )
}

/** Re-renders once when the wait after a send is over, so the button comes back without a reload. */
function useResendWait(last: LastMail | undefined): number {
  const [, tick] = useState(0)
  const left = resendWait(last)
  const at = last?.at
  useEffect(() => {
    if (left <= 0) return
    const t = window.setTimeout(() => tick((n) => n + 1), left + 60)
    return () => window.clearTimeout(t)
    // `left` is recomputed at each render; the timer is set again when a new send (a new `at`) starts a new wait.
  }, [at, left > 0]) // eslint-disable-line react-hooks/exhaustive-deps
  return left
}

/**
 * Send again, for a login that has not joined. One press sends ONE request (a second press while it is on its way does nothing), for a
 * minute after a send it does nothing (the server refuses sooner too) and says so: "Sent a moment ago" when the email went out, "Try
 * again in a minute" when it did not (it never says "sent" of an email that was not), and when it is done the focus is on it again. It is aria-disabled, not disabled, so a keyboard user's place is kept. `send` returns the request's promise.
 */
export function ResendInvite({ last, send, name, className }: { last: LastMail | undefined; send: () => Promise<unknown>; name: string; className?: string }) {
  const ref = useRef<HTMLButtonElement>(null)
  const sending = useRef(false)
  const [busy, setBusy] = useState(false)
  const waiting = useResendWait(last) > 0
  const press = () => {
    if (sending.current || waiting) return
    sending.current = true
    setBusy(true)
    // The failure is shown by the request's own onError; here it only has to end the wait.
    send()
      .catch(() => undefined)
      .finally(() => {
        sending.current = false
        setBusy(false)
        ref.current?.focus()
      })
  }
  const inactive = busy || waiting
  const waitLabel = last?.delivered ? 'Sent a moment ago' : 'Try again in a minute'
  return (
    <Button
      ref={ref}
      size="sm"
      variant="ghost"
      aria-disabled={inactive || undefined}
      aria-busy={busy || undefined}
      aria-label={`${busy ? 'Sending' : waiting ? waitLabel : 'Send again'}: invitation for ${name}`}
      className={cn('min-h-9 sm:h-9', inactive && 'cursor-default opacity-70 hover:bg-transparent hover:text-dim', className)}
      onClick={press}
    >
      {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
      {busy ? 'Sending…' : waiting ? waitLabel : 'Send again'}
    </Button>
  )
}
