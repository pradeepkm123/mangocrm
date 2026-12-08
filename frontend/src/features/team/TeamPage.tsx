import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { KeyRound, MailPlus, Plus, Shield, Trash2, UserPlus } from 'lucide-react'
import { del, get, patch, post, put } from '@/lib/api'
import type { Member, Role } from '@/lib/types'
import { ago, cn, fmtDateTime } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Checkbox, Segmented } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { applyServerErrors, errMsg } from '../shared'
import { useBranches } from '../settings/Branches'
import { MemberPayRules } from '../hr/MemberPayRules'
import { RolesButton } from './RolesDialog'
import { MemberFeatures } from './MemberFeatures'

type RolesRes = { roles: Role[]; catalogue: Record<string, string[]> }
type LoginEvent = { id: string; email: string; success: boolean; reason?: string; ip?: string; userAgent?: string; createdAt: string }

export default function TeamPage() {
  const [tab, setTab] = useState<'members' | 'roles' | 'logins'>('members')
  const can = useCan()
  return (
    <div className="page-in">
      <PageHeader kicker="People" title="Team" subtitle="Members, roles and permissions, and sign-in activity" actions={<RolesButton />} />
      <Segmented
        className="mb-4"
        value={tab}
        onChange={setTab}
        options={[{ value: 'members', label: 'Members' }, { value: 'roles', label: 'Roles & permissions' }, { value: 'logins', label: 'Login activity' }]}
      />
      {tab === 'members' && <Members />}
      {tab === 'roles' && <Roles editable={can('roles.manage')} />}
      {tab === 'logins' && <Logins />}
    </div>
  )
}

function Members() {
  const can = useCan()
  const me = useAuth((s) => s.profile)
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [edit, setEdit] = useState<Member | 'new' | null>(null)
  const users = useQuery({ queryKey: ['users'], queryFn: () => get<Member[]>('/users') })
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => get<RolesRes>('/roles') })
  const reset = useMutation({
    mutationFn: (u: Member) => post<{ temporaryPassword: string }>(`/users/${u.id}/reset-password`),
    onSuccess: (r, u) => toast.success(`Temporary password for ${u.name}`, { description: r.temporaryPassword + ' — share it securely; it is shown only once.', duration: 30000 }),
    onError: errMsg,
  })
  const resend = useMutation({ mutationFn: (u: Member) => post<{ emailDelivered: boolean; devInviteLink?: string }>(`/users/${u.id}/resend-invite`), onSuccess: (r) => { toast.success(r.emailDelivered ? 'Invitation sent' : 'Email is not configured — invitation link was not emailed'); if (r.devInviteLink) console.info('[dev] invite link:', r.devInviteLink) }, onError: errMsg })
  const remove = useMutation({ mutationFn: (u: Member) => del(`/users/${u.id}`), onSuccess: () => { toast.success('Member removed'); qc.invalidateQueries({ queryKey: ['users'] }) }, onError: errMsg })
  const plan = me?.tenant.planInfo
  const active = users.data?.filter((u) => u.status !== 'disabled').length ?? 0

  if (users.error) return <ErrorState error={users.error} onRetry={users.refetch} />
  return (
    <Panel title={`${users.data?.length ?? ''} members`} actions={<>
      {plan && <span className="text-xs text-faint">{active}/{plan.maxUsers} seats on {plan.name}</span>}
      {can('team.create') && <Button size="sm" onClick={() => setEdit('new')}><UserPlus className="h-4 w-4" /> Add member</Button>}
    </>}>
      {!users.data ? <SkeletonRows /> : (
        <ul className="divide-y divide-line">
          {users.data.map((u) => (
            <li key={u.id} className={cn('flex flex-wrap items-center gap-3 py-3', u.status === 'disabled' && 'opacity-50')}>
              <Avatar name={u.name} src={u.photoUrl} />
              <button className="min-w-0 flex-1 text-left" onClick={() => can('team.edit') && setEdit(u)} disabled={!can('team.edit')}>
                <b className="block truncate">{u.name} {u.id === me?.user.id && <span className="text-xs font-semibold text-faint">(you)</span>}</b>
                <span className="block truncate text-xs text-dim">{[u.email, u.phone, u.branchId?.name, u.managerId && `reports to ${u.managerId.name}`].filter(Boolean).join(' · ')}</span>
              </button>
              <Badge tone="accent">{u.roleId?.name}</Badge>
              {!!(u.permGrants?.length || u.permRevokes?.length) && <Badge>Own features</Badge>}
              {u.status === 'invited' && <Badge tone="warn">Invited</Badge>}
              {u.status === 'disabled' && <Badge tone="bad">Disabled</Badge>}
              <span className="hidden w-28 text-right text-xs text-faint sm:block">{u.lastLoginAt ? `Seen ${ago(u.lastLoginAt)}` : 'Never signed in'}</span>
              <div className="flex gap-1">
                {can('team.create') && u.status === 'invited' && <Button size="icon" variant="ghost" aria-label="Resend invite" onClick={() => resend.mutate(u)}><MailPlus className="h-4 w-4" /></Button>}
                {can('team.edit') && u.id !== me?.user.id && <Button size="icon" variant="ghost" aria-label="Reset password" onClick={async () => (await confirm({ title: `Reset ${u.name}'s password?`, body: 'Their sessions are signed out and a temporary password is generated.', confirm: 'Reset' })).ok && reset.mutate(u)}><KeyRound className="h-4 w-4" /></Button>}
                {can('team.delete') && u.id !== me?.user.id && <Button size="icon" variant="ghost" aria-label="Remove" onClick={async () => (await confirm({ title: `Remove ${u.name}?`, body: 'Their records stay. Open jobs must be reassigned first. To keep history visible, disable instead.', confirm: 'Remove', danger: true })).ok && remove.mutate(u)}><Trash2 className="h-4 w-4" /></Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <MemberForm open={edit !== null} onOpenChange={(o) => !o && setEdit(null)} member={edit === 'new' ? null : edit} roles={roles.data?.roles || []} members={users.data || []} />
    </Panel>
  )
}

function MemberForm({ open, onOpenChange, member, roles, members }: { open: boolean; onOpenChange: (o: boolean) => void; member: Member | null; roles: Role[]; members: Member[] }) {
  const qc = useQueryClient()
  const branches = (useBranches().data || []).filter((b) => b.active)
  const [v, setV] = useState({ name: '', email: '', phone: '', title: '', roleId: '', managerId: '', branchId: '', status: 'active', setPassword: false, password: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!open) return
    setErrors({})
    setV(member ? { name: member.name, email: member.email, phone: member.phone || '', title: member.title || '', roleId: member.roleId?.id || '', managerId: member.managerId?.id || '', branchId: member.branchId?.id || '', status: member.status === 'disabled' ? 'disabled' : 'active', setPassword: false, password: '' } : { name: '', email: '', phone: '', title: '', roleId: roles.find((r) => r.key === 'sales_executive')?.id || '', managerId: '', branchId: '', status: 'active', setPassword: false, password: '' })
  }, [open, member, roles])
  const m = useMutation({
    mutationFn: () => {
      const base = { name: v.name, phone: v.phone, title: v.title, roleId: v.roleId, managerId: v.managerId || null, ...(branches.length || v.branchId ? { branchId: v.branchId || null } : {}) }
      return member ? patch(`/users/${member.id}`, { ...base, status: v.status }) : post<{ emailDelivered?: boolean; devInviteLink?: string }>('/users', { ...base, email: v.email, phone: v.phone || undefined, title: v.title || undefined, password: v.setPassword ? v.password : undefined })
    },
    onSuccess: (r) => {
      const res = r as { emailDelivered?: boolean; devInviteLink?: string }
      toast.success(member ? 'Member updated' : v.setPassword ? 'Member added' : res.emailDelivered ? 'Invitation emailed' : 'Member added — email is not configured, so no invitation was emailed')
      if (res?.devInviteLink) console.info('[dev] invite link:', res.devInviteLink)
      qc.invalidateQueries({ queryKey: ['users'] })
      qc.invalidateQueries({ queryKey: ['people'] })
      onOpenChange(false)
    },
    onError: (e) => applyServerErrors(e, ((k: string, o: { message?: string }) => setErrors((x) => ({ ...x, [k]: o.message || '' }))) as never),
  })
  const s = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value })
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={member ? `Edit ${member.name}` : 'Add team member'} description={member ? undefined : 'They get an email invitation to set their password, or you can set one now.'}
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={!v.name.trim() || !v.roleId || (!member && !v.email)} onClick={() => m.mutate()}>{member ? 'Save' : 'Add member'}</Button></>}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Name" error={errors.name} className="col-span-2"><Input value={v.name} onChange={s('name')} autoFocus /></Field>
        <Field label="Email" error={errors.email}><Input type="email" value={v.email} onChange={s('email')} disabled={!!member} /></Field>
        <Field label="Phone" error={errors.phone}><Input value={v.phone} onChange={s('phone')} inputMode="tel" /></Field>
        <Field label="Role" error={errors.roleId}><Select value={v.roleId} onChange={s('roleId')}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
        {branches.length > 0 && (
          <Field label="Branch" hint="Their new records are tagged with this branch"><Select value={v.branchId} onChange={s('branchId')}><option value="">—</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        )}
        <Field label="Reports to" hint="Team leaders see their reports’ records"><Select value={v.managerId} onChange={s('managerId')}><option value="">—</option>{members.filter((x) => x.id !== member?.id && x.status === 'active').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
        <Field label="Job title"><Input value={v.title} onChange={s('title')} /></Field>
        {member ? (
          <Field label="Status"><Select value={v.status} onChange={s('status')}><option value="active">Active</option><option value="disabled">Disabled (cannot sign in)</option></Select></Field>
        ) : (
          <div className="col-span-2 space-y-2">
            <Checkbox checked={v.setPassword} onChange={(c) => setV({ ...v, setPassword: c })} label="Set a password now instead of emailing an invitation" />
            {v.setPassword && <Field error={errors.password} hint="At least 8 characters with a letter and a number"><Input type="password" value={v.password} onChange={s('password')} autoComplete="new-password" /></Field>}
          </div>
        )}
        {member && <MemberFeatures member={member} />}
      </div>
      {member && <MemberPayRules key={member.id} userId={member.id} />}
    </Dialog>
  )
}

const ACTION_LABEL: Record<string, string> = { view: 'View', create: 'Create', edit: 'Edit', delete: 'Delete', assign: 'Assign', import: 'Import', export: 'Export', approve: 'Approve', manage: 'Manage' }

function Roles({ editable }: { editable: boolean }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { data, error, refetch } = useQuery({ queryKey: ['roles'], queryFn: () => get<RolesRes>('/roles') })
  const [sel, setSel] = useState<string | null>(null)
  const [draft, setDraft] = useState<{ name: string; scope: Role['scope']; permissions: Set<string> } | null>(null)
  const role = data?.roles.find((r) => r.id === sel) || data?.roles[0]
  useEffect(() => {
    if (role) setDraft({ name: role.name, scope: role.scope, permissions: new Set(role.permissions) })
  }, [role?.id, data]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({ mutationFn: () => put(`/roles/${role!.id}`, { name: draft!.name, scope: draft!.scope, permissions: [...draft!.permissions] }), onSuccess: () => { toast.success('Role saved — takes effect immediately'); qc.invalidateQueries({ queryKey: ['roles'] }) }, onError: errMsg })
  const create = useMutation({ mutationFn: () => post<Role>('/roles', { name: 'New role', scope: 'own', permissions: ['dashboard.view'] }), onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['roles'] }); setSel(r.id) }, onError: errMsg })
  const remove = useMutation({ mutationFn: () => del(`/roles/${role!.id}`), onSuccess: () => { toast.success('Role deleted'); setSel(null); qc.invalidateQueries({ queryKey: ['roles'] }) }, onError: errMsg })
  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (!data || !role || !draft) return <SkeletonRows />
  const locked = !editable || role.key === 'tenant_admin'
  const toggle = (p: string, on: boolean) => { const n = new Set(draft.permissions); if (on) n.add(p); else n.delete(p); setDraft({ ...draft, permissions: n }) }
  return (
    <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
      <Panel pad={false} className="h-fit p-2">
        {data.roles.map((r) => (
          <button key={r.id} onClick={() => setSel(r.id)} className={cn('flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] font-bold', r.id === role.id ? 'bg-tint text-accent' : 'hover:bg-hover')}>
            <Shield className="h-4 w-4 shrink-0" /><span className="flex-1 truncate">{r.name}</span><span className="text-xs text-faint">{r.users}</span>
          </button>
        ))}
        {editable && <Button variant="soft" size="sm" className="m-1 mt-2" onClick={() => create.mutate()}><Plus className="h-4 w-4" /> Custom role</Button>}
      </Panel>
      <Panel title={role.system ? `${role.name} · system role` : role.name} actions={!locked && <>
        {!role.system && <Button size="sm" variant="ghost" onClick={async () => (await confirm({ title: `Delete ${role.name}?`, confirm: 'Delete', danger: true })).ok && remove.mutate()}><Trash2 className="h-4 w-4" /></Button>}
        <Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>Save role</Button>
      </>}>
        {role.key === 'tenant_admin' && <p className="mb-4 rounded-xl bg-info-d p-3 text-[13px] text-info">The Tenant Admin role always has every permission.</p>}
        <div className="mb-5 grid gap-4 sm:grid-cols-2">
          <Field label="Role name"><Input value={draft.name} disabled={locked} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
          <Field label="Record visibility" hint="Which leads, tickets and to-dos members of this role can see">
            <Select value={draft.scope} disabled={locked} onChange={(e) => setDraft({ ...draft, scope: e.target.value as Role['scope'] })}>
              <option value="all">All records in the organization</option>
              <option value="team">Own + their team’s records</option>
              <option value="own">Only records assigned to them</option>
            </Select>
          </Field>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <tbody>
              {Object.entries(data.catalogue).map(([mod, acts]) => (
                <tr key={mod} className="border-t border-line">
                  <td className="w-40 py-2.5 pr-3 font-bold capitalize">{mod}</td>
                  <td className="py-2.5">
                    <div className="flex flex-wrap gap-x-5 gap-y-2">
                      {acts.map((a) => <Checkbox key={a} checked={draft.permissions.has(`${mod}.${a}`)} onChange={(on) => !locked && toggle(`${mod}.${a}`, on)} label={ACTION_LABEL[a] || a} />)}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  )
}

function Logins() {
  const { data, error, refetch } = useQuery({ queryKey: ['logins'], queryFn: () => get<LoginEvent[]>('/auth/login-history?all=1') })
  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return <SkeletonRows />
  if (!data.length) return <Empty title="No sign-ins recorded yet" />
  return (
    <Panel pad={false}>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="bg-s2 text-left text-[11px] font-bold uppercase tracking-wider text-faint"><tr><th className="px-4 py-2.5">When</th><th className="px-4 py-2.5">Account</th><th className="px-4 py-2.5">Result</th><th className="px-4 py-2.5">IP</th><th className="px-4 py-2.5">Device</th></tr></thead>
          <tbody>
            {data.map((e) => (
              <tr key={e.id} className="border-t border-line">
                <td className="whitespace-nowrap px-4 py-2.5">{fmtDateTime(e.createdAt)}</td>
                <td className="px-4 py-2.5">{e.email}</td>
                <td className="px-4 py-2.5">{e.success ? <Badge tone="ok">Signed in</Badge> : <Badge tone="bad">{(e.reason || 'failed').replace(/_/g, ' ')}</Badge>}</td>
                <td className="px-4 py-2.5 text-dim">{e.ip}</td>
                <td className="max-w-xs truncate px-4 py-2.5 text-dim" title={e.userAgent}>{e.userAgent}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  )
}
