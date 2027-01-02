import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, get } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { useAuth } from '@/store/auth'

/**
 * What to tell a person after a login was given, an invitation sent again, or an address changed: in words that are true.
 *
 * The server answers every such request with what really happened to the email (backend services/account-mail.js): `emailDelivered`
 * is true only when a mail server accepted the message, `emailVia` says which mail carried it, `emailReason` says why not, `emailTo`
 * is the address with its middle hidden. Every screen that gives or resends a login, and every screen that changes an email, turns
 * that answer into a toast here, so the wording is the same everywhere and never claims more than the server said.
 *
 * Production never sends a link or a token: the only link a screen may show is `devInviteLink` (and its kin), which the server sends
 * outside production and only when nothing was delivered. It is shown where the screen showed it before (`devLink`).
 */
export type MailVia = 'platform' | 'company' | null
export type MailReason = 'NO_MAIL_CHANNEL' | 'RECIPIENT_REJECTED' | 'SEND_FAILED'

/** The answer of a request that emails a person (beside the record it made). */
export type MailReply = {
  emailDelivered?: boolean
  emailVia?: MailVia
  emailReason?: MailReason | null
  /** The address with its middle hidden: a***@gmail.com. */
  emailTo?: string | null
  devInviteLink?: string
  devVerifyLink?: string
  devResetLink?: string
}

/** The last invitation email of a login: what the lists show under its name (null: none is known). */
export type LastMail = { at: string; delivered: boolean; via: MailVia; reason: string | null } | null

/** One invitation email to a login a minute (the server refuses sooner with a 429). */
export const INVITE_GAP_MS = 60_000

/** GET /account-mail/status: can this company email an invitation now? Asked each time a dialog opens; nothing secret comes back. */
export function useAccountMailStatus(enabled: boolean, portal = false) {
  return useQuery({
    queryKey: ['account-mail', 'status', portal ? 'portal' : 'staff'],
    queryFn: () => get<{ canEmail: boolean; via: 'platform' | 'company' | null }>(portal ? '/portal/account-mail/status' : '/account-mail/status'),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
}

/** Where Mail › Settings is, for the person who may connect company email and can open that page; otherwise null. */
export function mailSettingsPath(): string | null {
  const p = useAuth.getState().profile
  if (!p || p.partner) return null
  const has = (x: string) => p.permissions.includes(x)
  if (!has('mail.manage') || !has('mail.use')) return null
  if (p.platformRole !== 'superadmin' && !(p.features || []).includes('whatsapp')) return null
  return '/mail?tab=settings'
}

/** Who can fix email that is not set up, for the signed-in person: the words, and where to go when they can go there. */
function whoFixes(again: string): { text: string; to: string | null } {
  const p = useAuth.getState().profile
  if (p?.permissions.includes('mail.manage')) return { text: `Connect your company email in Mail › Settings, then press ${again}.`, to: mailSettingsPath() }
  if (p?.partner) return { text: `Ask the company that runs this portal to connect its email, then press ${again}.`, to: null }
  return { text: `Ask your company administrator to connect company email, then press ${again}.`, to: null }
}

/** The calm notice at the top of a dialog that gives a login, when the company cannot email an invitation: said before anything is pressed. */
export function noMailNotice(): { text: string; to: string | null } {
  const p = useAuth.getState().profile
  const lead = 'Email is not set up yet, so the invitation will not be emailed.'
  if (p?.permissions.includes('mail.manage')) return { text: `${lead} Connect company email in Mail › Settings first.`, to: mailSettingsPath() }
  if (p?.partner) return { text: `${lead} Ask the company that runs this portal to connect its email first.`, to: null }
  return { text: `${lead} Ask your company administrator to connect company email first.`, to: null }
}

/** "Invitation emailed 1 Jan, 2:10 pm" / "Not emailed: email is not set up": the last send of a login, in words; null when none is known. */
export function lastMailLine(last: LastMail | undefined): { text: string; ok: boolean } | null {
  if (!last?.at) return null
  if (last.delivered) return { text: `Invitation emailed ${fmtDateTime(last.at)}`, ok: true }
  const why = last.reason === 'NO_MAIL_CHANNEL' ? 'email is not set up' : last.reason === 'RECIPIENT_REJECTED' ? 'the address was refused' : 'could not send'
  return { text: `Not emailed: ${why}`, ok: false }
}

/** How long a login still has to wait before its invitation can be sent again (0: now). Never more than the gap, whatever the clocks say. */
export function resendWait(last: LastMail | undefined, now = Date.now()): number {
  // Nothing went out when no email is set up, so the server counts nothing and there is nothing to wait for: the person connects the
  // company's email and presses Send again at once.
  if (last && !last.delivered && last.reason === 'NO_MAIL_CHANNEL') return 0
  const at = last?.at ? new Date(last.at).getTime() : 0
  if (!at || Number.isNaN(at)) return 0
  return Math.min(INVITE_GAP_MS, Math.max(0, at + INVITE_GAP_MS - now))
}

export type Announce = {
  /** Start of the sentence when something was made or saved along with the email: "The login was made". Left out when an email is only sent again. */
  lead?: string
  /** An invitation (the default), or the check of an email address. */
  kind?: 'invite' | 'verify'
  /** The address the person typed: used only when the server sent none. */
  to?: string
  /** Where a non-production link goes when nothing was delivered: into the toast, or the browser console, as the screen did before. */
  devLink?: 'toast' | 'console'
  /** Say what to do about email that is not set up. Off where the person cannot act on it (a company that has just registered). */
  advice?: boolean
  /** What sending it again is called on this screen. */
  again?: string
}

const isReason = (x: unknown): x is MailReason => x === 'NO_MAIL_CHANNEL' || x === 'RECIPIENT_REJECTED' || x === 'SEND_FAILED'

/** The headline of a not-sent email, by reason ("The login was made, but no email was sent: email is not set up."). */
function headline(reason: MailReason, lead: string | undefined): string {
  const why = reason === 'NO_MAIL_CHANNEL' ? 'no email was sent: email is not set up.' : reason === 'RECIPIENT_REJECTED' ? 'no email was sent: the mail server did not accept the address.' : 'the email could not be sent just now.'
  return lead ? `${lead}, but ${why}` : why.charAt(0).toUpperCase() + why.slice(1)
}

/**
 * Says what happened to the email a request sent. Delivered: one line naming the masked address. Not delivered: a warning that says no
 * email was sent, why, and what to do about it.
 */
export function announceMail(r: MailReply, o: Announce = {}): void {
  const verify = o.kind === 'verify'
  const again = o.again || 'Send again'
  if (r.emailDelivered) {
    const through = r.emailVia === 'company' ? 'Through the company mail.' : r.emailVia === 'platform' ? 'Through MangoFlo mail.' : ''
    const next = verify ? 'Open the link in it to verify the address.' : ''
    toast.success(`${verify ? 'Verification email sent' : 'Invitation emailed'} to ${r.emailTo || o.to || 'them'}`, { description: [through, next].filter(Boolean).join(' ') || undefined })
    return
  }
  const reason: MailReason = isReason(r.emailReason) ? r.emailReason : 'SEND_FAILED'
  const link = r.devInviteLink || r.devVerifyLink || r.devResetLink
  const inToast = Boolean(link) && o.devLink !== 'console'
  const fix = reason === 'NO_MAIL_CHANNEL' && o.advice !== false ? whoFixes(again) : null
  const id: string | number = toast.warning(headline(reason, o.lead), {
    duration: inToast ? 25000 : 14000,
    description: (
      <span className="block space-y-1.5">
        {fix && <span className="block">{fix.text}</span>}
        {reason === 'RECIPIENT_REJECTED' && <span className="block">Check that the address is spelled right. If it is, press {again} later.</span>}
        {reason === 'SEND_FAILED' && <span className="block">Press {again} in a minute.</span>}
        {fix?.to && (
          <Link to={fix.to} onClick={() => toast.dismiss(id)} className="inline-flex min-h-9 items-center font-bold underline">
            Open Mail › Settings
          </Link>
        )}
        {inToast && (
          <span className="block">
            Not a live server, so here is the link to share with them: <span className="break-all">{link}</span>
          </span>
        )}
      </span>
    ),
  })
  // A link a screen only wrote to the browser console before (a server outside production): it still is.
  if (link && o.devLink === 'console') console.info(`[dev] ${verify ? 'verify' : 'invite'} link:`, link)
}

/** A request that emails someone failed: the server's plain words (a 429 is a calm "wait a minute", not a red error). */
export function mailFail(e: unknown): void {
  const message = (e as Error)?.message || 'Something went wrong. Try again.'
  if (e instanceof ApiError && e.status === 429) toast.warning(message)
  else toast.error(message)
}
