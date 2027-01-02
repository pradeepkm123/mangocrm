import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { KeyRound, Mail, Power, UserPlus } from 'lucide-react'
import { get, patch, post } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { useConfirm } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Badge } from '@/components/ui/misc'
import { ResetTwoFactor } from '@/features/auth/TwoFactor'
import { InviteLine, NoMailNotice, ResendInvite } from '@/components/ui/invite-mail'
import { announceMail, mailFail, type LastMail, type MailReply } from '@/lib/inviteOutcome'

type Login = { id: string; name: string; email: string; phone: string; status: 'invited' | 'active' | 'disabled'; lastLoginAt: string | null; createdAt: string; twoFactor?: boolean; lastInviteMail?: LastMail }
type Access = { vendor: { id: string; name: string; blocked?: boolean }; partner: { id: string; status: 'active' | 'disabled' } | null; logins: Login[]; canManage: boolean }

const STATUS: Record<Login['status'], [string, 'ok' | 'warn' | 'neutral']> = { active: ['Active', 'ok'], invited: ['Invited', 'warn'], disabled: ['Off', 'neutral'] }

/**
 * The vendor's partner portal logins (backend modules/partners). Anyone who sees vendors sees who
 * can sign in; only the Super Admin gives a login, sends a new invitation or switches one off.
 */
export function PortalAccess({ vendorId }: { vendorId: string }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const key = ['partners', 'vendor', vendorId]
  const q = useQuery({ queryKey: key, queryFn: () => get<Access>(`/partners/vendor/${vendorId}`) })
  const [adding, setAdding] = useState(false)
  const give = useRef<HTMLButtonElement>(null)
  // The form takes the place of the Give a login button: when it closes, the button takes the keyboard's place back.
  const closeForm = () => {
    setAdding(false)
    setTimeout(() => give.current?.focus(), 0)
  }
  const [form, setForm] = useState({ name: '', email: '', phone: '' })
  const fail = (e: unknown) => toast.error((e as Error).message)
  const refresh = () => qc.invalidateQueries({ queryKey: key })
  const add = useMutation({
    mutationFn: () => post<{ login: Login } & MailReply>(`/partners/vendor/${vendorId}/logins`, { name: form.name.trim(), email: form.email.trim(), phone: form.phone.trim() || undefined }),
    onSuccess: (r) => {
      announceMail(r, { lead: 'The login was made', to: r.login.email, devLink: 'toast' })
      setForm({ name: '', email: '', phone: '' })
      closeForm()
      refresh()
    },
    onError: fail,
  })
  // Send again: the list is read again before the press is over, so the button already waits (lastInviteMail) when it is free again.
  const resend = useMutation({
    mutationFn: (l: Login) => post<MailReply>(`/partners/vendor/${vendorId}/logins/${l.id}/invite`),
    onSuccess: async (r, l) => {
      announceMail(r, { to: l.email, devLink: 'toast' })
      await refresh()
    },
    onError: (e) => {
      mailFail(e)
      refresh()
    },
  })
  const setLogin = useMutation({ mutationFn: ({ l, status }: { l: Login; status: 'active' | 'disabled' }) => patch(`/partners/vendor/${vendorId}/logins/${l.id}`, { status }), onSuccess: refresh, onError: fail })
  const setAll = useMutation({ mutationFn: (status: 'active' | 'disabled') => patch(`/partners/vendor/${vendorId}`, { status }), onSuccess: refresh, onError: fail })

  if (!q.data) return null
  const a = q.data
  const off = a.partner?.status === 'disabled'
  return (
    <section className="mt-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex-1 text-sm font-extrabold">Partner portal</h3>
        {off && <Badge>Switched off</Badge>}
        {a.canManage && a.partner && (
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              if (!off && !(await confirm({ title: `Switch off the portal for ${a.vendor.name}?`, body: 'Every login of this vendor is signed out and cannot sign in until you switch it back on.', confirm: 'Switch off', danger: true })).ok) return
              setAll.mutate(off ? 'active' : 'disabled')
            }}
          >
            <Power className="h-4 w-4" /> {off ? 'Switch on' : 'Switch off'}
          </Button>
        )}
        {a.canManage && !off && !adding && !a.vendor.blocked && (
          <Button ref={give} size="sm" variant="secondary" onClick={() => setAdding(true)}>
            <UserPlus className="h-4 w-4" /> Give a login
          </Button>
        )}
      </div>
      <p className="mt-1 text-xs text-dim">People at this vendor sign in to see the orders you send them, their bills, your payments and their statement. They see nothing else.</p>
      {a.canManage && a.vendor.blocked && <p className="mt-1 text-xs font-semibold text-warn">This vendor is blocked, so it cannot be given a login. Put it back in use first.</p>}
      {adding && (
        <form
          className="mt-3 grid gap-3 rounded-xl border border-line bg-s2 p-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault()
            add.mutate()
          }}
        >
          <NoMailNotice open={adding} className="sm:col-span-3" />
          <Field label="Name">
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={100} autoFocus />
          </Field>
          <Field label="Email">
            <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required maxLength={160} />
          </Field>
          <Field label="Phone (optional)">
            <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} inputMode="tel" maxLength={20} />
          </Field>
          <div className="flex gap-2 sm:col-span-3">
            <Button type="submit" size="sm" loading={add.isPending}>
              <Mail className="h-4 w-4" /> Send invitation
            </Button>
            <Button size="sm" variant="ghost" onClick={closeForm}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {a.logins.length ? (
        <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
          {a.logins.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[13px]">
              <KeyRound className="h-4 w-4 shrink-0 text-faint" aria-hidden />
              <span className="min-w-[10rem] flex-1">
                <b>{l.name}</b> <span className="break-all text-dim">{l.email}</span>
                <span className="block text-xs text-faint">{l.lastLoginAt ? `Last signed in ${fmtDateTime(l.lastLoginAt)}` : `Added ${fmtDate(l.createdAt)}, not signed in yet`}</span>
                {l.status === 'invited' && <InviteLine last={l.lastInviteMail} />}
              </span>
              <Badge tone={STATUS[l.status][1]}>{STATUS[l.status][0]}</Badge>
              <ResetTwoFactor login={l} onDone={refresh} />
              {a.canManage && !off && l.status === 'invited' && <ResendInvite last={l.lastInviteMail} name={l.name} send={() => resend.mutateAsync(l)} />}
              {a.canManage && (
                <Button size="sm" variant="ghost" onClick={() => setLogin.mutate({ l, status: l.status === 'disabled' ? 'active' : 'disabled' })}>
                  {l.status === 'disabled' ? 'Switch on' : 'Switch off'}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        !adding && <p className="mt-2 text-[13px] text-dim">{a.vendor.blocked ? 'No logins yet.' : a.canManage ? 'No logins yet. Give one to someone at this vendor.' : 'No logins yet. The Super Admin can give one.'}</p>
      )}
    </section>
  )
}
