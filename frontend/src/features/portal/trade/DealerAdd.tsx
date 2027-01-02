import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, KeyRound, Mail, Search, Send, UserPlus, X } from 'lucide-react'
import { ApiError, get, post, qs } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { CREDIT_DAYS_HINT, REMINDED_PARTNER, creditDaysText } from '@/lib/credit'
import { rupeeInput } from '@/features/billing/kit'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { money } from '../ui'
import { InviteLine, NoMailNotice, ResendInvite } from '@/components/ui/invite-mail'
import { announceMail, mailFail, type LastMail, type MailReply } from '@/lib/inviteOutcome'
import { useOpenerFocus } from '@/lib/useOpenerFocus'

/**
 * A distributor adds its own dealers (docs/CHANNEL_NETWORK_PLAN.md, phase A). It types the dealer's
 * phone, email or GSTIN; the server says whether that is a new dealer (register it), a dealer with no
 * distributor (ask it to join), or one it cannot take (never saying whose it is). A dealer it
 * registered gets its logins from it; a dealer that joined by request keeps the company's.
 */
const fail = (e: unknown) => toast.error((e as Error).message)
const refresh = (qc: ReturnType<typeof useQueryClient>) => qc.invalidateQueries({ queryKey: ['portal', 'trade'] })

type CheckStatus = 'new' | 'yours' | 'unassigned' | 'invited' | 'unavailable'
type CheckResult = { status: CheckStatus; message: string; dealer?: { id: string; name: string; code: string } }
export type Invite = {
  id: string; state: 'pending' | 'accepted' | 'declined' | 'withdrawn'; creditDays: number; creditLimit: number; blockOverdue: boolean
  note: string; reason: string; createdAt: string; decidedAt: string | null
  distributor: { id: string; name: string }; dealer: { id: string; name: string }
}
type Login = { id: string; name: string; email: string; phone: string; status: 'invited' | 'active' | 'disabled'; lastLoginAt: string | null; createdAt: string; lastInviteMail?: LastMail }

const INVITE_STATE: Record<Invite['state'], [string, 'warn' | 'ok' | 'bad' | 'neutral']> = { pending: ['Waiting', 'warn'], accepted: ['Joined', 'ok'], declined: ['Declined', 'bad'], withdrawn: ['Withdrawn', 'neutral'] }
export const InviteBadge = ({ s }: { s: Invite['state'] }) => <Badge tone={INVITE_STATE[s][1]}>{INVITE_STATE[s][0]}</Badge>

const blankTerms = { creditDays: '30', creditLimit: '', blockOverdue: true }
const termsOut = (t: typeof blankTerms) => ({ creditDays: Number(t.creditDays || 0), creditLimit: Number(t.creditLimit || 0), blockOverdue: t.blockOverdue })

function Terms({ v, onChange }: { v: typeof blankTerms; onChange: (v: typeof blankTerms) => void }) {
  return (
    <>
      <Field label="Days to pay" hint={`${CREDIT_DAYS_HINT}. Sets each sale's due date`}>
        <Input inputMode="numeric" value={v.creditDays} onChange={(e) => onChange({ ...v, creditDays: creditDaysText(e.target.value) })} />
      </Field>
      <Field label="Credit limit (₹)" hint="0 = no limit">
        <Input inputMode="decimal" value={v.creditLimit} onChange={(e) => onChange({ ...v, creditLimit: rupeeInput(e.target.value) })} />
      </Field>
      <p className="text-xs text-dim sm:col-span-2">{REMINDED_PARTNER}</p>
      <Field className="sm:col-span-2">
        <Checkbox checked={v.blockOverdue} onChange={(blockOverdue) => onChange({ ...v, blockOverdue })} label="An overdue sale stops new credit until it is paid" />
      </Field>
    </>
  )
}

/** Check the details, then register a new dealer or ask an unassigned one to join. */
export function AddDealerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const back = useOpenerFocus(open)
  const [contact, setContact] = useState({ phone: '', email: '', gstin: '' })
  const [result, setResult] = useState<CheckResult | null>(null)
  const [form, setForm] = useState({ name: '', company: '', address: '', city: '', state: '', pincode: '' })
  const [terms, setTerms] = useState(blankTerms)
  const [note, setNote] = useState('')
  const [withLogin, setWithLogin] = useState(true)
  const [login, setLogin] = useState({ name: '', email: '' })
  useEffect(() => {
    if (open) {
      setContact({ phone: '', email: '', gstin: '' })
      setResult(null)
      setForm({ name: '', company: '', address: '', city: '', state: '', pincode: '' })
      setTerms(blankTerms)
      setNote('')
      setWithLogin(true)
      setLogin({ name: '', email: '' })
    }
  }, [open])
  const typed = { phone: contact.phone.trim() || undefined, email: contact.email.trim() || undefined, gstin: contact.gstin.trim() || undefined }
  const check = useMutation({ mutationFn: () => get<CheckResult>(`/portal/trade/dealers/check${qs(typed)}`), onSuccess: setResult, onError: fail })
  const done = () => {
    refresh(qc)
    onOpenChange(false)
  }
  const register = useMutation({
    mutationFn: () =>
      post<{ dealer: { name: string; code: string }; login?: Login } & MailReply>('/portal/trade/dealers', {
        ...typed, ...form, ...termsOut(terms),
        login: withLogin && login.email.trim() ? { name: login.name.trim() || form.name.trim(), email: login.email.trim() } : undefined,
      }),
    onSuccess: (r) => {
      toast.success(`${r.dealer.name} (${r.dealer.code}) is now your dealer`)
      if (r.login) announceMail(r, { lead: 'The login was made', to: r.login.email, devLink: 'toast' })
      done()
    },
    onError: (e) => {
      // Someone registered the same details a moment ago: show what the server now says.
      if (e instanceof ApiError && e.code === 'DEALER_EXISTS') check.mutate()
      fail(e)
    },
  })
  const ask = useMutation({
    mutationFn: () => post<Invite>('/portal/trade/dealer-invites', { ...typed, ...termsOut(terms), note: note.trim() || undefined }),
    onSuccess: (r) => {
      toast.success(`Request sent to ${r.dealer.name}. It accepts or declines in its portal.`)
      done()
    },
    onError: fail,
  })
  const anyContact = !!(typed.phone || typed.email || typed.gstin)
  const changeContact = (k: keyof typeof contact, val: string) => {
    setContact({ ...contact, [k]: val })
    setResult(null)
  }
  const s = result?.status
  const canRegister = s === 'new' && form.name.trim().length >= 2 && !!typed.phone && (!withLogin || !login.email.trim() || login.email.includes('@'))
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={back}
      title="Add a dealer"
      description="Type the dealer's phone, email or GSTIN first: you will see whether it is new, already registered with no distributor, or not available."
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {!s ? (
            <Button disabled={!anyContact} loading={check.isPending} onClick={() => check.mutate()}>
              <Search className="h-4 w-4" /> Check
            </Button>
          ) : s === 'new' ? (
            <Button disabled={!canRegister} loading={register.isPending} onClick={() => register.mutate()}>
              <UserPlus className="h-4 w-4" /> Register dealer
            </Button>
          ) : s === 'unassigned' ? (
            <Button loading={ask.isPending} onClick={() => ask.mutate()}>
              <Send className="h-4 w-4" /> Send request
            </Button>
          ) : null}
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Phone">
            <Input value={contact.phone} onChange={(e) => changeContact('phone', e.target.value)} inputMode="tel" maxLength={20} autoFocus />
          </Field>
          <Field label="Email">
            <Input type="email" value={contact.email} onChange={(e) => changeContact('email', e.target.value)} maxLength={160} />
          </Field>
          <Field label="GSTIN">
            <Input value={contact.gstin} onChange={(e) => changeContact('gstin', e.target.value.toUpperCase())} maxLength={15} />
          </Field>
        </div>
        {result && (
          <p role="status" className={`rounded-xl border px-3 py-2.5 text-[13px] ${s === 'unavailable' ? 'border-bad/40 text-bad' : 'border-line'}`}>
            {result.dealer && (
              <b className="mr-1">
                {result.dealer.name}
                {result.dealer.code ? ` (${result.dealer.code})` : ''}:
              </b>
            )}
            {result.message}
          </p>
        )}
        {s === 'new' && (
          <div className="grid gap-4 sm:grid-cols-2">
            {!typed.phone && <p className="text-xs font-semibold text-bad sm:col-span-2">A phone number is needed to register a dealer.</p>}
            <Field label="Dealer name">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={140} />
            </Field>
            <Field label="Business name (optional)">
              <Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} maxLength={140} />
            </Field>
            <Field label="Address (optional)" className="sm:col-span-2">
              <Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} maxLength={500} />
            </Field>
            <Field label="City">
              <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} maxLength={80} />
            </Field>
            <Field label="State">
              <Input value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} maxLength={80} />
            </Field>
            <Field label="Pincode">
              <Input inputMode="numeric" value={form.pincode} onChange={(e) => setForm({ ...form, pincode: e.target.value.replace(/\D/g, '').slice(0, 6) })} />
            </Field>
            <span className="hidden sm:block" />
            <Terms v={terms} onChange={setTerms} />
            <Field className="sm:col-span-2">
              <Checkbox checked={withLogin} onChange={setWithLogin} label="Give the dealer a portal login now" />
            </Field>
            {withLogin && (
              <>
                <NoMailNotice open={open} portal className="sm:col-span-2" />
                <Field label="Login name" hint="Defaults to the dealer name">
                  <Input value={login.name} onChange={(e) => setLogin({ ...login, name: e.target.value })} maxLength={100} />
                </Field>
                <Field label="Login email" hint="They get an email to set their password">
                  <Input type="email" value={login.email} onChange={(e) => setLogin({ ...login, email: e.target.value })} maxLength={160} />
                </Field>
              </>
            )}
            <p className="text-xs text-dim sm:col-span-2">The company is told about every dealer you register.</p>
          </div>
        )}
        {s === 'unassigned' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Terms v={terms} onChange={setTerms} />
            <Field label="Note to the dealer (optional)" className="sm:col-span-2">
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={2} />
            </Field>
          </div>
        )}
      </div>
    </Dialog>
  )
}

/** The requests a distributor sent: waiting ones can be withdrawn. */
export function SentRequests() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['portal', 'trade', 'dealer-invites'], queryFn: () => get<{ items: Invite[] }>('/portal/trade/dealer-invites') })
  const withdraw = useMutation({ mutationFn: (id: string) => post(`/portal/trade/dealer-invites/${id}/withdraw`), onSuccess: () => refresh(qc), onError: fail })
  const recent = (q.data?.items || []).filter((x) => x.state === 'pending' || Date.now() - new Date(x.decidedAt || x.createdAt).getTime() < 30 * 864e5)
  if (!recent.length) return null
  return (
    <section className="mt-5">
      <h3 className="mb-2 text-sm font-extrabold">Requests you sent</h3>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {recent.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[13px]">
            <span className="min-w-0 flex-1">
              <b>{x.dealer.name}</b> <InviteBadge s={x.state} />
              <span className="block text-xs text-dim">
                Sent {fmtDate(x.createdAt)} · {x.creditDays} days{x.creditLimit ? ` · limit ${money(x.creditLimit)}` : ''}
                {x.reason ? ` · ${x.reason}` : ''}
              </span>
            </span>
            {x.state === 'pending' && (
              <Button size="sm" variant="ghost" loading={withdraw.isPending && withdraw.variables === x.id} onClick={() => withdraw.mutate(x.id)}>
                <X className="h-4 w-4" /> Withdraw
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

const LOGIN: Record<Login['status'], [string, 'ok' | 'warn' | 'neutral']> = { active: ['Active', 'ok'], invited: ['Invited', 'warn'], disabled: ['Off', 'neutral'] }

/** The logins of a dealer the distributor registered: add one, send an invitation again. */
export function DealerLoginsDialog({ dealer, onOpenChange }: { dealer: { id: string; name: string } | null; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const back = useOpenerFocus(!!dealer)
  const q = useQuery({ queryKey: ['portal', 'trade', 'dealer-logins', dealer?.id], queryFn: () => get<{ items: Login[] }>(`/portal/trade/dealers/${dealer!.id}/logins`), enabled: !!dealer })
  const [v, setV] = useState({ name: '', email: '', phone: '' })
  useEffect(() => {
    if (dealer) setV({ name: '', email: '', phone: '' })
  }, [dealer])
  const add = useMutation({
    mutationFn: () => post<{ login: Login } & MailReply>(`/portal/trade/dealers/${dealer!.id}/logins`, { name: v.name.trim(), email: v.email.trim(), phone: v.phone.trim() || undefined }),
    onSuccess: (r) => {
      announceMail(r, { lead: 'The login was made', to: r.login.email, devLink: 'toast' })
      setV({ name: '', email: '', phone: '' })
      qc.invalidateQueries({ queryKey: ['portal', 'trade', 'dealer-logins'] })
    },
    onError: fail,
  })
  // Send again: the list is read again before the press is over, so the button already waits (lastInviteMail) when it is free again.
  const resend = useMutation({
    mutationFn: (l: Login) => post<MailReply>(`/portal/trade/dealers/${dealer!.id}/logins/${l.id}/invite`),
    onSuccess: async (r, l) => {
      announceMail(r, { to: l.email, devLink: 'toast' })
      await qc.invalidateQueries({ queryKey: ['portal', 'trade', 'dealer-logins'] })
    },
    onError: (e) => {
      mailFail(e)
      qc.invalidateQueries({ queryKey: ['portal', 'trade', 'dealer-logins'] })
    },
  })
  return (
    <Dialog open={!!dealer} onOpenChange={onOpenChange} onCloseAutoFocus={back} title={`Logins of ${dealer?.name || ''}`} description="People at the dealer who sign in to its portal. Only the company can switch a login off.">
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <SkeletonRows rows={2} />
      ) : (
        <div className="space-y-4">
          {q.data.items.length ? (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {q.data.items.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[13px]">
                  <KeyRound className="h-4 w-4 shrink-0 text-faint" aria-hidden />
                  <span className="min-w-[10rem] flex-1">
                    <b>{l.name}</b> <span className="break-all text-dim">{l.email}</span>
                    <span className="block text-xs text-faint">{l.lastLoginAt ? `Last signed in ${fmtDateTime(l.lastLoginAt)}` : `Added ${fmtDate(l.createdAt)}, not signed in yet`}</span>
                    {l.status === 'invited' && <InviteLine last={l.lastInviteMail} />}
                  </span>
                  <Badge tone={LOGIN[l.status][1]}>{LOGIN[l.status][0]}</Badge>
                  {l.status === 'invited' && <ResendInvite last={l.lastInviteMail} name={l.name} send={() => resend.mutateAsync(l)} />}
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No logins yet" />
          )}
          <NoMailNotice open={!!dealer} portal />
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Name">
              <Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={100} />
            </Field>
            <Field label="Email">
              <Input type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} maxLength={160} />
            </Field>
            <Field label="Phone (optional)">
              <Input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} inputMode="tel" maxLength={20} />
            </Field>
          </div>
          <div className="flex justify-end">
            <Button disabled={v.name.trim().length < 2 || !v.email.includes('@')} loading={add.isPending} onClick={() => add.mutate()}>
              <Mail className="h-4 w-4" /> Send invitation
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

/** A dealer's waiting requests from distributors: accept one (it becomes its distributor) or decline. */
export function DealerRequests() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const q = useQuery({ queryKey: ['portal', 'trade', 'dealer-invites'], queryFn: () => get<{ items: Invite[] }>('/portal/trade/dealer-invites') })
  const [declining, setDeclining] = useState<Invite | null>(null)
  const [reason, setReason] = useState('')
  const decide = useMutation({
    mutationFn: ({ id, accept, reason }: { id: string; accept: boolean; reason?: string }) => post<{ state: string; distributor?: { name: string } }>(`/portal/trade/dealer-invites/${id}/decide`, { accept, reason }),
    onSuccess: (r) => {
      toast.success(r.state === 'accepted' ? `${r.distributor?.name} is now your distributor` : 'Request declined')
      setDeclining(null)
      refresh(qc)
    },
    onError: fail,
  })
  const waiting = (q.data?.items || []).filter((x) => x.state === 'pending')
  if (!waiting.length) return null
  return (
    <section className="mb-5">
      <h3 className="mb-2 text-sm font-extrabold">Distributors asking you to join</h3>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {waiting.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[13px]">
            <span className="min-w-0 flex-1">
              <b>{x.distributor.name}</b>
              <span className="block text-xs text-dim">
                Credit {x.creditDays} days{x.creditLimit ? `, up to ${money(x.creditLimit)}` : ''}
                {x.blockOverdue ? ' · overdue stops new credit' : ''} · sent {fmtDate(x.createdAt)}
              </span>
              {x.note && <span className="block text-xs text-faint">“{x.note}”</span>}
            </span>
            <Button
              size="sm"
              loading={decide.isPending && decide.variables?.id === x.id && decide.variables.accept}
              onClick={async () => {
                if (!(await confirm({ title: `Join ${x.distributor.name}?`, body: 'It becomes your one distributor: you buy from it on these terms, and from the company too. Other requests close.', confirm: 'Join' })).ok) return
                decide.mutate({ id: x.id, accept: true })
              }}
            >
              <Check className="h-4 w-4" /> Accept
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setReason(''); setDeclining(x) }}>
              Decline
            </Button>
          </li>
        ))}
      </ul>
      <Dialog
        open={!!declining}
        onOpenChange={(o) => !o && setDeclining(null)}
        title={`Decline ${declining?.distributor.name || ''}?`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeclining(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={decide.isPending} onClick={() => decide.mutate({ id: declining!.id, accept: false, reason: reason.trim() || undefined })}>
              Decline
            </Button>
          </>
        }
      >
        <Field label="Reason (optional)" hint="The distributor sees it">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} autoFocus />
        </Field>
      </Dialog>
    </section>
  )
}
