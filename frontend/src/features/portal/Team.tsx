import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Lock, Plus, ShieldCheck, Trash2, UserPlus } from 'lucide-react'
import { del, get, patch, post } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { useAuth } from '@/store/auth'
import { InviteLine, NoMailNotice, ResendInvite } from '@/components/ui/invite-mail'
import { announceMail, mailFail, type LastMail, type MailReply } from '@/lib/inviteOutcome'
import { useOpenerFocus } from '@/lib/useOpenerFocus'

/**
 * A partner's own people and their roles (backend modules/partners/staff.js): its business
 * administrator, or anyone whose role may manage users, adds employees, gives each a role, and
 * shapes the roles by area. The API holds every portal page to the role's permissions.
 */
type Member = { id: string; name: string; email: string; phone: string; status: 'invited' | 'active' | 'disabled'; lastLoginAt: string | null; createdAt: string; twoFactor: boolean; you: boolean; role: { id: string | null; name: string; admin: boolean }; lastInviteMail?: LastMail }
type Role = { id: string; key: string; name: string; builtIn: boolean; admin: boolean; permissions: string[]; members: number }
type Area = { key: string; label: string; about: string; actions: { key: string; label: string }[] }
type TeamData = { members: Member[]; roles: Role[]; areas: Area[] }

const fail = (e: unknown) => toast.error((e as Error).message)
const STATUS: Record<Member['status'], [string, 'ok' | 'warn' | 'bad']> = { active: ['Active', 'ok'], invited: ['Invited', 'warn'], disabled: ['Switched off', 'bad'] }

export function PortalTeam() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const q = useQuery({ queryKey: ['portal', 'team'], queryFn: () => get<TeamData>('/portal/team') })
  const me = useAuth((s) => s.profile?.partner?.role)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<Role | 'new' | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['portal', 'team'] })
  const update = useMutation({
    mutationFn: ({ m, body }: { m: Member; body: { roleId?: string; status?: 'active' | 'disabled' } }) => patch<Member>(`/portal/team/${m.id}`, body),
    onSuccess: (m) => { toast.success(`${m.name}: saved`); refresh() },
    onError: fail,
  })
  // Send again: the list is read again before the press is over, so the button already waits (lastInviteMail) when it is free again.
  const invite = useMutation({
    mutationFn: (m: Member) => post<MailReply>(`/portal/team/${m.id}/invite`),
    onSuccess: async (r, m) => {
      announceMail(r, { to: m.email, devLink: 'console' })
      await refresh()
    },
    onError: (e) => {
      mailFail(e)
      refresh()
    },
  })
  const removeRole = useMutation({ mutationFn: (r: Role) => del(`/portal/team/roles/${r.id}`), onSuccess: () => { toast.success('Role removed'); refresh() }, onError: fail })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={6} />
  const t = q.data
  // Someone who manages users without being an administrator works within their own role (the API checks the same).
  const viewer = me?.admin ? null : new Set(me?.can || [])
  const mine = t.members.find((m) => m.you)?.role.id
  const within = (r: Role) => !viewer || (!r.admin && r.permissions.every((x) => viewer.has(x)))
  const givable = t.roles.filter(within)
  const mayChange = (m: Member) => !m.you && (!viewer || (!m.role.admin && (!m.role.id || t.roles.some((r) => r.id === m.role.id && within(r)))))
  return (
    <div className="page-in">
      <PageHeader
        kicker="Partner portal"
        title="Team"
        subtitle="Your own people: who can sign in, and what each one’s role lets them see and do."
        actions={<Button onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> Add a person</Button>}
      />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <Panel title={`${t.members.length} ${t.members.length === 1 ? 'person' : 'people'}`}>
          <ul className="divide-y divide-line">
            {t.members.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 py-3 text-[13.5px]">
                <span className="min-w-[12rem] flex-1">
                  <b>{m.name}</b> {m.you && <span className="text-xs font-semibold text-faint">(you)</span>}
                  <span className="block truncate text-xs text-dim">{[m.email, m.phone].filter(Boolean).join(' · ')}</span>
                  <span className="block text-xs text-faint">{m.lastLoginAt ? `Last signed in ${fmtDateTime(m.lastLoginAt)}` : `Added ${fmtDate(m.createdAt)}, not signed in yet`}</span>
                  {m.status === 'invited' && <InviteLine last={m.lastInviteMail} />}
                </span>
                {m.twoFactor && <span title="Two-factor sign-in on" aria-label="Two-factor sign-in on"><ShieldCheck className="h-4 w-4 text-ok" /></span>}
                <Badge tone={STATUS[m.status][1]}>{STATUS[m.status][0]}</Badge>
                {!mayChange(m) ? (
                  <Badge tone={m.role.admin ? 'warn' : 'accent'}>{m.role.name}</Badge>
                ) : (
                  <Select
                    aria-label={`Role of ${m.name}`}
                    className="w-auto"
                    value={m.role.id || ''}
                    disabled={update.isPending}
                    onChange={(e) => update.mutate({ m, body: { roleId: e.target.value } })}
                  >
                    {!m.role.id && <option value="">No role</option>}
                    {givable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </Select>
                )}
                {!m.you && m.status === 'invited' && <ResendInvite last={m.lastInviteMail} name={m.name} send={() => invite.mutateAsync(m)} />}
                {mayChange(m) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      const off = m.status !== 'disabled'
                      if (off && !(await confirm({ title: `Switch off ${m.name}?`, body: 'They are signed out at once and cannot sign in until switched on again.', confirm: 'Switch off', danger: true })).ok) return
                      update.mutate({ m, body: { status: off ? 'disabled' : 'active' } })
                    }}
                  >
                    {m.status === 'disabled' ? 'Switch on' : 'Switch off'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Roles" actions={<Button size="sm" variant="secondary" onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> New role</Button>}>
          <ul className="divide-y divide-line">
            {t.roles.map((r) => (
              <li key={r.id} className="flex items-center gap-3 py-2.5 text-[13.5px]">
                <span className="min-w-0 flex-1">
                  <b>{r.name}</b> {r.builtIn && <span className="text-xs font-semibold text-faint">built in</span>}
                  <span className="block text-xs text-dim">{r.admin ? 'Everything, always' : r.permissions.length ? `${r.permissions.length} permission${r.permissions.length === 1 ? '' : 's'}` : 'Nothing allowed yet'} · {r.members} {r.members === 1 ? 'person' : 'people'}</span>
                </span>
                {r.admin || r.id === mine || !within(r) ? (
                  <span className="grid h-9 w-9 place-items-center text-faint" title={r.admin ? 'The business administrator can always do everything' : 'Only a business administrator can change this role'}><Lock className="h-4 w-4" /></span>
                ) : (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>Change</Button>
                    {!r.builtIn && <Button size="icon" variant="ghost" aria-label={`Remove ${r.name}`} disabled={r.members > 0} title={r.members ? 'Give its people another role first' : undefined} onClick={async () => (await confirm({ title: `Remove the role ${r.name}?`, confirm: 'Remove', danger: true })).ok && removeRole.mutate(r)}><Trash2 className="h-4 w-4" /></Button>}
                  </>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      </div>
      {adding && <AddPerson roles={givable} onClose={() => setAdding(false)} onDone={() => { setAdding(false); refresh() }} />}
      {editing && <RoleEditor role={editing === 'new' ? null : editing} areas={viewer ? t.areas.map((a) => ({ ...a, actions: a.actions.filter((x) => viewer.has(x.key)) })).filter((a) => a.actions.length) : t.areas} onClose={() => setEditing(null)} onDone={() => { setEditing(null); refresh() }} />}
    </div>
  )
}

function AddPerson({ roles, onClose, onDone }: { roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ name: '', email: '', phone: '', roleId: roles.find((r) => r.key === 'sales')?.id || roles[0]?.id || '' })
  const back = useOpenerFocus(true)
  const add = useMutation({
    mutationFn: () => post<{ login: { email: string } } & MailReply>('/portal/team', { name: v.name.trim(), email: v.email.trim(), phone: v.phone.trim() || undefined, roleId: v.roleId }),
    onSuccess: (r) => {
      announceMail(r, { lead: 'The person was added', to: r.login?.email || v.email.trim(), devLink: 'console' })
      onDone()
    },
    onError: fail,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      onCloseAutoFocus={back}
      title="Add a person"
      description="They get an email to set their password, and see only what their role allows."
      footer={<Button loading={add.isPending} disabled={v.name.trim().length < 2 || !v.email.trim() || !v.roleId} onClick={() => add.mutate()}><UserPlus className="h-4 w-4" /> Add</Button>}
    >
      <NoMailNotice open portal className="mb-3" />
      <div className="grid gap-3">
        <Field label="Name" htmlFor="tm-name"><Input id="tm-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={100} autoFocus /></Field>
        <Field label="Email" htmlFor="tm-email" hint="Their sign-in name"><Input id="tm-email" type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} maxLength={160} /></Field>
        <Field label="Phone" htmlFor="tm-phone"><Input id="tm-phone" inputMode="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} maxLength={20} /></Field>
        <Field label="Role" htmlFor="tm-role">
          <Select id="tm-role" value={v.roleId} onChange={(e) => setV({ ...v, roleId: e.target.value })}>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </Field>
      </div>
    </Dialog>
  )
}

/** A role's permissions, area by area. */
function RoleEditor({ role, areas, onClose, onDone }: { role: Role | null; areas: Area[]; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(role?.name || '')
  const [perms, setPerms] = useState<Set<string>>(new Set(role?.permissions || []))
  const toggle = (k: string) => setPerms((s) => {
    const next = new Set(s)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    // Changing, approving or exporting in an area needs seeing it.
    const [area, action] = k.split('.')
    if (next.has(k) && action !== 'view' && areas.find((a) => a.key === area)?.actions.some((x) => x.key === `${area}.view`)) next.add(`${area}.view`)
    if (!next.has(k) && action === 'view') for (const x of [...next]) if (x.startsWith(`${area}.`)) next.delete(x)
    return next
  })
  const save = useMutation({
    mutationFn: () => (role ? patch(`/portal/team/roles/${role.id}`, { ...(role.builtIn ? {} : { name: name.trim() }), permissions: [...perms] }) : post('/portal/team/roles', { name: name.trim(), permissions: [...perms] })),
    onSuccess: () => { toast.success(role ? 'Role saved: it counts from their next step' : 'Role made'); onDone() },
    onError: fail,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={role ? `Role: ${role.name}` : 'New role'}
      className="max-w-2xl"
      footer={<Button loading={save.isPending} disabled={!role?.builtIn && name.trim().length < 2} onClick={() => save.mutate()}>Save</Button>}
    >
      <div className="space-y-4">
        {!role?.builtIn && <Field label="Name" htmlFor="role-name"><Input id="role-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoFocus /></Field>}
        {areas.length ? (
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="py-1.5 pr-2 font-bold">Area</th>
                <th className="py-1.5 font-bold">Allowed</th>
              </tr>
            </thead>
            <tbody>
              {areas.map((a) => (
                <tr key={a.key} className="border-t border-line align-top">
                  <td className="py-2.5 pr-3">
                    <b>{a.label}</b>
                    <span className="block text-xs text-dim">{a.about}</span>
                  </td>
                  <td className="py-2.5">
                    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                      {a.actions.map((x) => (
                        <Checkbox key={x.key} checked={perms.has(x.key)} onChange={() => toggle(x.key)} label={x.label} />
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty title="No areas" />
        )}
      </div>
    </Dialog>
  )
}
