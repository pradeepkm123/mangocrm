import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Building2, ChevronDown, ChevronRight, Copy, Crown, KeyRound, Lock, Plus, Search, Shield, ShieldCheck, ShieldOff, Trash2, UserPlus } from 'lucide-react'
import { del, get, patch, post, put } from '@/lib/api'
import type { Member, Role } from '@/lib/types'
import { ago, cn, fmtDateTime, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { useBranch } from '@/store/branch'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Checkbox, Segmented } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { applyServerErrors, errMsg } from '../shared'
import { useBranches } from '../settings/Branches'
import { MemberPayRules } from '../hr/MemberPayRules'
import { FeatureChecklist, RolesButton, useRoles } from './RolesDialog'
import { MemberFeatures } from './MemberFeatures'
import { RolePicker } from './RolePicker'
import { InviteLine, NoMailNotice, ResendInvite } from '@/components/ui/invite-mail'
import { announceMail, mailFail, type MailReply } from '@/lib/inviteOutcome'
import { useOpenerFocus } from '@/lib/useOpenerFocus'

type LoginEvent = { id: string; email: string; success: boolean; reason?: string; method?: string; ip?: string; userAgent?: string; createdAt: string }
type Tab = 'members' | 'branches' | 'roles' | 'usernames' | 'logins'
/** Starting values for Add member (from a branch card: "Add admin" / "Add staff"). */
type Preset = { roleKey?: string; branchId?: string }

/**
 * Admin-level roles: the Super Admin, anyone who runs a branch (Admin staff, Sales admin, or a custom
 * role that works like them), HR and Finance (and custom roles that work like them). Only the Super
 * Admin adds or manages them; the API enforces it.
 */
const OFFICE = ['hr', 'finance']
const isAdminRole = (r?: { key: string; scope: string; worksLike?: string | null } | null) =>
  !!r && (r.key === 'tenant_admin' || r.scope === 'branch' || OFFICE.includes(r.key) || OFFICE.includes(r.worksLike || ''))

/** What the signed-in person may do on this page (the API applies the same rules). */
function useTeamRights() {
  const me = useAuth((s) => s.profile)
  const can = useCan()
  const superAdmin = me?.role.key === 'tenant_admin'
  const locked = !!me?.branchLocked
  // Usernames and passwords are the Super Admin's to handle: HR (or a role that works like HR) neither sees that list nor resets passwords.
  const hr = me?.role.key === 'hr' || me?.role.worksLike === 'hr'
  return {
    me, superAdmin, locked, hr, can,
    /** May the caller change, reset or remove this member? */
    manages: (u: { id: string; roleId?: { key: string; scope: string; worksLike?: string | null } | null; role?: { key: string; scope?: string; worksLike?: string | null } | null }) => {
      const r = u.roleId || (u.role ? { key: u.role.key, scope: u.role.scope || '', worksLike: u.role.worksLike } : null)
      return superAdmin || !isAdminRole(r)
    },
    /** Roles the caller may give someone. */
    assignable: (r: Role) => (superAdmin || !isAdminRole(r)) && (!locked || r.scope !== 'all'),
  }
}

export default function TeamPage() {
  const [tab, setTab] = useState<Tab>('members')
  const { can, superAdmin, locked, hr, manages } = useTeamRights()
  const branches = (useBranches().data || []).filter((b) => b.active)
  const [edit, setEdit] = useState<Member | null>(null)
  const [add, setAdd] = useState<Preset | null>(null)
  const users = useQuery({ queryKey: ['users'], queryFn: () => get<Member[]>('/users') })
  const roles = useRoles()
  // From the hierarchy: open someone the caller may edit (admins only for the Super Admin).
  const open = (id: string) => { const m = users.data?.find((u) => u.id === id); if (m && can('team.edit') && manages(m)) setEdit(m) }
  const tabs: { value: Tab; label: string }[] = [
    { value: 'members', label: 'Members' },
    ...(branches.length ? [{ value: 'branches' as Tab, label: locked ? 'My branch' : 'Branches' }] : []),
    { value: 'roles', label: 'Roles & permissions' },
    ...(hr ? [] : [{ value: 'usernames' as Tab, label: 'Usernames & passwords' }]),
    { value: 'logins', label: 'Login activity' },
  ]
  return (
    <div className="page-in">
      <PageHeader
        kicker="People"
        title="Team"
        subtitle={superAdmin && branches.length ? 'You run every branch and create every account: each branch’s admin and its staff' : locked ? 'The people of your branch, their roles and their sign-ins' : 'Members, roles and permissions, and sign-in activity'}
        actions={<>
          {can('team.create') && <Button size="sm" onClick={() => setAdd({})}><UserPlus className="h-4 w-4" /> Add member</Button>}
          {can('roles.manage') && <RolesButton />}
        </>}
      />
      <div className="mb-4 overflow-x-auto">
        <Segmented value={tab} onChange={setTab} options={tabs} label="Team sections" />
      </div>
      {tab === 'members' && <Members users={users} onEdit={setEdit} />}
      {tab === 'branches' && <Hierarchy onAdd={setAdd} onOpen={open} />}
      {tab === 'roles' && <Roles editable={can('roles.manage')} />}
      {tab === 'usernames' && <Usernames />}
      {tab === 'logins' && <Logins />}
      <MemberForm
        open={edit !== null || add !== null}
        onOpenChange={(o) => { if (!o) { setEdit(null); setAdd(null) } }}
        member={edit}
        preset={add || {}}
        roles={roles.data?.roles || []}
        members={users.data || []}
      />
    </div>
  )
}

// ---------- Members ----------

function Members({ users, onEdit }: { users: UseQueryResult<Member[]>; onEdit: (m: Member) => void }) {
  const { can, me, locked, hr, manages } = useTeamRights()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const branches = (useBranches().data || []).filter((b) => b.active)
  const [q, setQ] = useState('')
  // The branch filter starts at the branch picked in the topbar switcher and follows it; a pick
  // made here holds until the switcher changes.
  const viewed = useBranch((s) => s.branchId)
  const [pick, setPick] = useState<{ under: string | null; value: string } | null>(null)
  const branch = pick && pick.under === viewed ? pick.value : viewed || ''
  const setBranch = (value: string) => setPick({ under: viewed, value })
  const [role, setRole] = useState('')
  const [temp, setTemp] = useState<{ name: string; username: string; password: string } | null>(null)
  const reset = useMutation({
    mutationFn: (u: Member) => post<{ temporaryPassword: string }>(`/users/${u.id}/reset-password`),
    onSuccess: (r, u) => setTemp({ name: u.name, username: u.email, password: r.temporaryPassword }),
    onError: errMsg,
  })
  // Send again: the list is read again before the press is over, so the button already waits (lastInviteMail) when it is free again.
  const resend = useMutation({
    mutationFn: (u: Member) => post<MailReply>(`/users/${u.id}/resend-invite`),
    onSuccess: async (r, u) => {
      announceMail(r, { to: u.email, devLink: 'console' })
      await qc.invalidateQueries({ queryKey: ['users'] })
    },
    onError: (e) => {
      mailFail(e)
      qc.invalidateQueries({ queryKey: ['users'] })
    },
  })
  const remove = useMutation({ mutationFn: (u: Member) => del(`/users/${u.id}`), onSuccess: () => { toast.success('Member removed'); qc.invalidateQueries({ queryKey: ['users'] }) }, onError: errMsg })
  // A lost phone: only the Super Admin resets someone's two-factor sign-in (the API checks it too).
  const superAdmin = me?.role.key === 'tenant_admin'
  const resetTwoFactor = useMutation({
    mutationFn: (u: Member) => post<{ reset: boolean }>(`/users/${u.id}/two-factor/reset`),
    onSuccess: (r, u) => { toast.success(r.reset ? `${u.name}'s two-factor sign-in is reset` : 'It was not on'); qc.invalidateQueries({ queryKey: ['users'] }) },
    onError: errMsg,
  })
  const plan = me?.tenant.planInfo
  const all = users.data || []
  const active = all.filter((u) => u.status !== 'disabled').length
  const roleNames = [...new Set(all.map((u) => u.roleId?.name).filter(Boolean))].sort() as string[]
  const term = q.trim().toLowerCase()
  const shown = all.filter((u) => (!branch || (branch === 'none' ? !u.branchId : u.branchId?.id === branch))
    && (!role || u.roleId?.name === role)
    && (!term || [u.name, u.email, u.phone, u.title].some((x) => x?.toLowerCase().includes(term))))

  if (users.error) return <ErrorState error={users.error} onRetry={users.refetch} />
  return (
    <Panel title={`${shown.length === all.length ? all.length : `${shown.length} of ${all.length}`} members`} actions={plan && <span className="text-xs text-faint">{active}/{plan.maxUsers} seats on {plan.name}</span>}>
      <div className="mb-3 flex flex-wrap gap-2">
        <label className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email or phone" className="pl-9" aria-label="Search members" />
        </label>
        {!locked && branches.length > 0 && (
          <Select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch" className="w-auto">
            <option value="">All branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            <option value="none">No branch</option>
          </Select>
        )}
        <Select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role" className="w-auto">
          <option value="">All roles</option>
          {roleNames.map((r) => <option key={r} value={r}>{r}</option>)}
        </Select>
      </div>
      {!users.data ? <SkeletonRows /> : !shown.length ? <Empty title="No one matches" /> : (
        <ul className="divide-y divide-line">
          {shown.map((u) => {
            const mine = manages(u)
            const admin = isAdminRole(u.roleId)
            return (
              <li key={u.id} className={cn('flex flex-wrap items-center gap-3 py-3', u.status === 'disabled' && 'opacity-50')}>
                <Avatar name={u.name} src={u.photoUrl} />
                <button className="min-w-[10rem] flex-1 text-left" onClick={() => can('team.edit') && mine && onEdit(u)} disabled={!can('team.edit') || !mine}>
                  <b className="block truncate">{u.name} {u.id === me?.user.id && <span className="text-xs font-semibold text-faint">(you)</span>}</b>
                  <span className="block truncate text-xs text-dim">{[u.title, u.email, u.phone, u.managerId && `reports to ${u.managerId.name}`].filter(Boolean).join(' · ')}</span>
                  {u.status === 'invited' && <InviteLine last={u.lastInviteMail} />}
                </button>
                <Badge tone={admin ? 'warn' : 'accent'}>{u.roleId?.key === 'tenant_admin' ? <Crown className="h-3 w-3" /> : admin ? <Shield className="h-3 w-3" /> : null}{u.roleId?.name}</Badge>
                {u.branchId && <Badge><Building2 className="h-3 w-3" />{u.branchId.name}</Badge>}
                {!!(u.permGrants?.length || u.permRevokes?.length) && <Badge>Own features</Badge>}
                {u.status === 'invited' && <Badge tone="warn">Invited</Badge>}
                {u.status === 'disabled' && <Badge tone="bad">Disabled</Badge>}
                {u.twoFactor?.enabled && <span title="Two-factor sign-in on" aria-label="Two-factor sign-in on"><ShieldCheck className="h-4 w-4 text-ok" /></span>}
                <span className="hidden w-28 text-right text-xs text-faint sm:block">{u.lastLoginAt ? `Seen ${ago(u.lastLoginAt)}` : 'Never signed in'}</span>
                <div className="flex gap-1">
                  {!mine && <span className="grid h-9 w-9 place-items-center text-faint" title="Only the Super Admin manages admins"><Lock className="h-4 w-4" /></span>}
                  {mine && can('team.create') && u.status === 'invited' && <ResendInvite last={u.lastInviteMail} name={u.name} send={() => resend.mutateAsync(u)} />}
                  {mine && !hr && can('team.edit') && u.id !== me?.user.id && <Button size="icon" variant="ghost" aria-label="Reset password" onClick={async () => (await confirm({ title: `Reset ${u.name}'s password?`, body: 'Their sessions are signed out and a temporary password is generated, shown to you once.', confirm: 'Reset' })).ok && reset.mutate(u)}><KeyRound className="h-4 w-4" /></Button>}
                  {superAdmin && u.twoFactor?.enabled && u.id !== me?.user.id && <Button size="icon" variant="ghost" aria-label="Reset two-factor sign-in" title="Reset two-factor sign-in" onClick={async () => (await confirm({ title: `Reset ${u.name}'s two-factor sign-in?`, body: 'For a lost phone. It is turned off and they are signed out everywhere. If the company requires it, they set it up again at their next sign-in.', confirm: 'Reset', danger: true })).ok && resetTwoFactor.mutate(u)}><ShieldOff className="h-4 w-4" /></Button>}
                  {mine && can('team.delete') && u.id !== me?.user.id && <Button size="icon" variant="ghost" aria-label="Remove" onClick={async () => (await confirm({ title: `Remove ${u.name}?`, body: 'Their records stay. Open jobs must be reassigned first. To keep history visible, disable instead.', confirm: 'Remove', danger: true })).ok && remove.mutate(u)}><Trash2 className="h-4 w-4" /></Button>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <TempPassword value={temp} onClose={() => setTemp(null)} />
    </Panel>
  )
}

/** The one-time temporary password after a reset, with copy buttons. Closing it hides it for good. */
function TempPassword({ value, onClose }: { value: { name: string; username: string; password: string } | null; onClose: () => void }) {
  const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`), () => toast.error('Could not copy'))
  return (
    <Dialog open={!!value} onOpenChange={(o) => !o && onClose()} title={value ? `New password for ${value.name}` : ''} description="Shown only this once. Share it privately; they sign in with it and change it in Profile."
      footer={<Button onClick={onClose}>Done</Button>}>
      {value && (
        <div className="grid gap-3">
          {[['Username', value.username], ['Temporary password', value.password]].map(([label, text]) => (
            <div key={label} className="flex items-center gap-3 rounded-2xl border border-line bg-s2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-faint">{label}</span>
                <code className="block truncate font-mono text-[15px] font-bold">{text}</code>
              </div>
              <Button size="icon" variant="ghost" aria-label={`Copy ${label.toLowerCase()}`} onClick={() => copy(text, label)}><Copy className="h-4 w-4" /></Button>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  )
}

// ---------- Add / edit a member ----------

function MemberForm({ open, onOpenChange, member, preset, roles, members }: { open: boolean; onOpenChange: (o: boolean) => void; member: Member | null; preset: Preset; roles: Role[]; members: Member[] }) {
  const qc = useQueryClient()
  const back = useOpenerFocus(open)
  const { can, superAdmin, locked, me, assignable } = useTeamRights()
  const rolesData = useRoles().data
  const catalog = rolesData?.catalog
  const branches = (useBranches().data || []).filter((b) => b.active)
  const home = me?.user.branchId || ''
  const [v, setV] = useState({ name: '', email: '', phone: '', dob: '', title: '', roleId: '', managerId: '', branchId: '', status: 'active', setPassword: false, password: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  // "What can they access?" (Add member, for people who manage roles): null = the role's usual set.
  const [access, setAccess] = useState<Set<string> | null>(null)
  const [accessOpen, setAccessOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    setErrors({})
    setAccess(null)
    setAccessOpen(false)
    const firstRole = roles.find((r) => r.key === (preset.roleKey || 'sales_executive') && assignable(r))?.id || roles.find(assignable)?.id || ''
    setV(member
      ? { name: member.name, email: member.email, phone: member.phone || '', dob: member.dob || '', title: member.title || '', roleId: member.roleId?.id || '', managerId: member.managerId?.id || '', branchId: member.branchId?.id || '', status: member.status === 'disabled' ? 'disabled' : 'active', setPassword: false, password: '' }
      : { name: '', email: '', phone: '', dob: '', title: '', roleId: firstRole, managerId: '', branchId: locked ? home : preset.branchId || '', status: 'active', setPassword: false, password: '' })
    // Not on every change of the role list: a role created from the Role field (or a refetch) keeps what was typed.
  }, [open, member, roles.length > 0, preset.roleKey, preset.branchId]) // eslint-disable-line react-hooks/exhaustive-deps
  const role = roles.find((r) => r.id === v.roleId)
  const runsBranch = role?.scope === 'branch'
  // Roles offered: the ones the caller may give, plus the member's current role.
  const offered = roles.filter((r) => assignable(r) || r.id === member?.roleId?.id)
  const admins = offered.filter(isAdminRole)
  const staff = offered.filter((r) => !isAdminRole(r))
  // A role typed in the Role field can be created as a new one that works like a built-in role the caller may give.
  const bases = (rolesData?.worksLike || []).map((k) => roles.find((r) => r.system && r.key === k)).filter((r): r is Role => !!r && assignable(r)).map((r) => ({ key: r.key, name: r.name }))
  const showAccess = !member && can('roles.manage') && !!catalog && !!role && role.key !== 'tenant_admin'
  const chosen = access ?? new Set(role?.permissions || [])

  const m = useMutation({
    mutationFn: async () => {
      const base = { name: v.name, phone: v.phone, title: v.title, roleId: v.roleId, managerId: v.managerId || null, ...(!locked && (branches.length || v.branchId) ? { branchId: v.branchId || null } : {}) }
      if (member) return patch(`/users/${member.id}`, { ...base, status: v.status, ...(v.dob !== (member.dob || '') ? { dob: v.dob || null } : {}) })
      const r = await post<{ user: { id: string } } & MailReply>('/users', { ...base, email: v.email, phone: v.phone || undefined, dob: v.dob || undefined, title: v.title || undefined, password: v.setPassword ? v.password : undefined })
      // Their own set of features, when it differs from the role's usual set.
      const usual = new Set(role?.permissions || [])
      if (access && (access.size !== usual.size || [...access].some((p) => !usual.has(p)))) {
        try { await put(`/users/${r.user.id}/features`, { permissions: [...access] }) } catch (e) { errMsg(e) }
      }
      return r
    },
    onSuccess: (r) => {
      if (member) toast.success('Member updated')
      else if (v.setPassword) toast.success('Member added — they can sign in now')
      else announceMail(r as MailReply, { lead: 'The member was added', to: v.email, devLink: 'console' })
      for (const k of ['users', 'people', 'branches', 'roles', 'user-logins', 'birthdays', 'holidays']) qc.invalidateQueries({ queryKey: [k] })
      onOpenChange(false)
    },
    onError: (e) => applyServerErrors(e, ((k: string, o: { message?: string }) => setErrors((x) => ({ ...x, [k]: o.message || '' }))) as never),
  })
  const s = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value })
  const needsBranch = runsBranch && !v.branchId
  const homeName = branches.find((b) => b.id === home)?.name
  return (
    <Dialog open={open} onOpenChange={onOpenChange} onCloseAutoFocus={back} title={member ? `Edit ${member.name}` : runsBranch ? 'Add a branch admin' : 'Add team member'}
      description={member ? undefined : `${runsBranch ? 'They run the branch you pick and add its staff. ' : ''}They get an email invitation to set their password, or you can set one now.`}
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={!v.name.trim() || !v.roleId || (!member && !v.email) || needsBranch} onClick={() => m.mutate()}>{member ? 'Save' : 'Add member'}</Button></>}>
      {!member && !v.setPassword && <NoMailNotice open={open} className="mb-4" />}
      <div className="grid grid-cols-2 gap-4">
        <Field label="Name" error={errors.name} className="col-span-2"><Input value={v.name} onChange={s('name')} autoFocus /></Field>
        <Field label="Email (their username)" error={errors.email}><Input type="email" value={v.email} onChange={s('email')} disabled={!!member} autoComplete="off" /></Field>
        <Field label="Mobile number" error={errors.phone} hint="Birthday wishes on WhatsApp go here"><Input value={v.phone} onChange={s('phone')} inputMode="tel" /></Field>
        <Field label="Date of birth" error={errors.dob} hint="For birthday wishes; colleagues see only the day and month"><Input type="date" value={v.dob} max={ymd()} onChange={s('dob')} /></Field>
        <Field label="Role" error={errors.roleId} hint={runsBranch ? 'Sees and manages only their branch' : role?.scope === 'all' ? 'Sees every branch' : undefined}>
          <RolePicker
            value={v.roleId}
            onChange={(roleId) => { setV((x) => ({ ...x, roleId })); setAccess(null) }}
            groups={[...(admins.length ? [{ label: superAdmin ? 'Admins (only you can add these)' : 'Admins', roles: admins }] : []), { label: 'Staff', roles: staff }]}
            taken={roles.map((r) => r.name)}
            bases={bases}
            canCreate={can('roles.manage')}
          />
        </Field>
        {locked ? (
          <Field label="Branch" hint="People you add join your branch"><Input value={homeName || '—'} disabled /></Field>
        ) : branches.length > 0 && (
          <Field label={runsBranch ? 'Branch they run' : 'Branch'} error={errors.branchId || (needsBranch ? 'Pick the branch this admin runs' : undefined)} hint={runsBranch ? undefined : 'Their new records are tagged with this branch'}>
            <Select value={v.branchId} onChange={s('branchId')}><option value="">—</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
          </Field>
        )}
        <Field label="Reports to" hint="Team leaders see their reports’ records"><Select value={v.managerId} onChange={s('managerId')}><option value="">—</option>{members.filter((x) => x.id !== member?.id && x.status === 'active').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
        <Field label="Job title"><Input value={v.title} onChange={s('title')} placeholder={runsBranch ? `Branch Admin, ${branches.find((b) => b.id === v.branchId)?.name || 'your branch'}` : undefined} /></Field>
        {member ? (
          <Field label="Status"><Select value={v.status} onChange={s('status')}><option value="active">Active</option><option value="disabled">Disabled (cannot sign in)</option></Select></Field>
        ) : (
          <div className="col-span-2 space-y-2">
            <Checkbox checked={v.setPassword} onChange={(c) => setV({ ...v, setPassword: c })} label="Set a password now instead of emailing an invitation" />
            {v.setPassword && <Field error={errors.password} hint="At least 8 characters with a letter and a number"><Input type="password" value={v.password} onChange={s('password')} autoComplete="new-password" /></Field>}
          </div>
        )}
        {showAccess && catalog && (
          <section className="col-span-2 rounded-2xl border border-line p-4">
            <button type="button" onClick={() => setAccessOpen(!accessOpen)} aria-expanded={accessOpen} className="flex w-full items-center gap-2 text-left">
              {accessOpen ? <ChevronDown className="h-4 w-4 text-faint" /> : <ChevronRight className="h-4 w-4 text-faint" />}
              <b className="flex-1 text-[13.5px]">What can they access?</b>
              <span className="text-xs text-faint">{chosen.size} on{access ? ' · changed for them' : ` · the usual ${role?.name} set`}</span>
            </button>
            {accessOpen && (
              <div className="mt-3">
                <div className="mb-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="soft" onClick={() => setAccess(null)}>Tick the usual set for this role</Button>
                  <Button size="sm" variant="ghost" onClick={() => setAccess(new Set())}>Clear all</Button>
                </div>
                <FeatureChecklist catalog={catalog} role={role} value={chosen} onToggle={(k, on) => { const n = new Set(chosen); if (on) n.add(k); else n.delete(k); setAccess(n) }} />
              </div>
            )}
          </section>
        )}
        {member && <MemberFeatures member={member} />}
      </div>
      {member && <MemberPayRules key={member.id} userId={member.id} hideDob />}
    </Dialog>
  )
}

// ---------- Branches: the hierarchy ----------

type TreePerson = { id: string; name: string; title: string | null; status: string; lastLoginAt: string | null; role: { name: string; key: string; scope: string } | null }
type TreeGroup = { admins: TreePerson[]; staff: TreePerson[]; byRole: { role: string; count: number }[]; total: number }
type Tree = { superAdmins: TreePerson[]; branches: (TreeGroup & { id: string; name: string; code: string | null; active: boolean })[]; unassigned: TreeGroup | null }

function Hierarchy({ onAdd, onOpen }: { onAdd: (p: Preset) => void; onOpen: (id: string) => void }) {
  const { can, superAdmin } = useTeamRights()
  const q = useQuery({ queryKey: ['users', 'hierarchy'], queryFn: () => get<Tree>('/users/hierarchy') })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows />
  const t = q.data
  const person = (p: TreePerson, admin = false) => (
    <li key={p.id}>
      <button type="button" onClick={() => onOpen(p.id)} className="flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-hover">
        <Avatar name={p.name} size="sm" />
        <span className="min-w-0 flex-1">
          <b className="block truncate text-[13px]">{p.name}</b>
          <span className="block truncate text-[11.5px] text-faint">{[p.title, p.lastLoginAt ? `seen ${ago(p.lastLoginAt)}` : 'never signed in'].filter(Boolean).join(' · ')}</span>
        </span>
        <Badge tone={admin ? 'warn' : 'neutral'}>{p.role?.name}</Badge>
      </button>
    </li>
  )
  return (
    <div className="grid gap-4">
      {t.superAdmins.length > 0 && (
        <Panel title={<span className="flex items-center gap-2"><Crown className="h-4 w-4 text-warn" /> Super Admin</span>} actions={<span className="text-xs text-faint">Runs every branch · the only one who adds and manages the branch admins</span>}>
          <ul className="grid gap-1 sm:grid-cols-2">{t.superAdmins.map((p) => person(p, true))}</ul>
        </Panel>
      )}
      <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        {t.branches.map((b) => (
          <BranchCard key={b.id} b={b} person={person}
            onAddAdmin={superAdmin ? () => onAdd({ roleKey: 'branch_admin', branchId: b.id }) : undefined}
            onAddStaff={can('team.create') ? () => onAdd({ roleKey: 'sales_executive', branchId: b.id }) : undefined} />
        ))}
      </div>
      {t.unassigned && t.unassigned.total > 0 && (
        <Panel title="Not in a branch" actions={<span className="text-xs text-faint">{t.unassigned.total} people · give them a branch so a branch admin can manage them</span>}>
          <ul className="grid gap-1 sm:grid-cols-2">{[...t.unassigned.admins, ...t.unassigned.staff].map((p) => person(p, isAdminRole(p.role)))}</ul>
        </Panel>
      )}
    </div>
  )
}

function BranchCard({ b, person, onAddAdmin, onAddStaff }: { b: Tree['branches'][number]; person: (p: TreePerson, admin?: boolean) => React.ReactNode; onAddAdmin?: () => void; onAddStaff?: () => void }) {
  const [open, setOpen] = useState(false)
  const sorted = useMemo(() => [...b.staff].sort((x, y) => (x.role?.name || '').localeCompare(y.role?.name || '') || x.name.localeCompare(y.name)), [b.staff])
  return (
    <Panel className={cn(!b.active && 'opacity-60')} title={<span className="flex items-center gap-2"><Building2 className="h-4 w-4 text-accent" />{b.name}{b.code && <Badge>{b.code}</Badge>}</span>}
      actions={<span className="text-xs font-semibold text-faint">{b.total} {b.total === 1 ? 'person' : 'people'}</span>}>
      <h4 className="mb-1 text-[10.5px] font-bold uppercase tracking-wider text-faint">Branch admins</h4>
      {b.admins.length ? <ul className="mb-3 grid gap-0.5">{b.admins.map((p) => person(p, true))}</ul> : (
        <p className="mb-3 rounded-xl bg-warn-d px-3 py-2 text-[12.5px] font-semibold text-warn">No admin yet{onAddAdmin ? ' — add one so this branch runs itself' : ''}</p>
      )}
      {b.byRole.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {b.byRole.map((r) => <Badge key={r.role} tone="accent">{r.count} {r.role}</Badge>)}
        </div>
      )}
      {sorted.length > 0 && (
        <>
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="mb-1 flex items-center gap-1 text-[12.5px] font-bold text-accent">
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}{open ? 'Hide staff' : `Show ${sorted.length} staff`}
          </button>
          {open && <ul className="grid max-h-80 gap-0.5 overflow-y-auto">{sorted.map((p) => person(p))}</ul>}
        </>
      )}
      {(onAddAdmin || onAddStaff) && (
        <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
          {onAddAdmin && <Button size="sm" variant="soft" onClick={onAddAdmin}><Shield className="h-4 w-4" /> Add admin</Button>}
          {onAddStaff && <Button size="sm" variant="ghost" onClick={onAddStaff}><UserPlus className="h-4 w-4" /> Add staff</Button>}
        </div>
      )}
    </Panel>
  )
}

// ---------- Usernames & passwords ----------

type LoginRow = { id: string; name: string; username: string; phone: string | null; status: 'invited' | 'active' | 'disabled'; lastLoginAt: string | null; locked: boolean; role: { name: string; key: string } | null; branch: { id: string; name: string; code: string | null } | null; canReset: boolean; lastInviteMail?: Member['lastInviteMail'] }

/**
 * Each member's username (their sign-in email) and whether they can sign in. Passwords are kept only
 * as one-way hashes, so they cannot be shown to anyone; Reset makes a temporary one, shown once.
 */
function Usernames() {
  const { can, me, locked: held } = useTeamRights()
  const confirm = useConfirm()
  const branches = (useBranches().data || []).filter((b) => b.active)
  const q = useQuery({ queryKey: ['user-logins'], queryFn: () => get<LoginRow[]>('/users/logins') })
  const [term, setTerm] = useState('')
  const [branch, setBranch] = useState('')
  const [temp, setTemp] = useState<{ name: string; username: string; password: string } | null>(null)
  const reset = useMutation({
    mutationFn: (u: LoginRow) => post<{ temporaryPassword: string }>(`/users/${u.id}/reset-password`),
    onSuccess: (r, u) => setTemp({ name: u.name, username: u.username, password: r.temporaryPassword }),
    onError: errMsg,
  })
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success('Username copied'), () => toast.error('Could not copy'))
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows />
  const t = term.trim().toLowerCase()
  const rows = q.data.filter((u) => (!branch || (branch === 'none' ? !u.branch : u.branch?.id === branch)) && (!t || [u.name, u.username, u.phone, u.role?.name].some((x) => x?.toLowerCase().includes(t))))
  const status = (u: LoginRow) => u.status === 'disabled' ? <Badge tone="bad">Cannot sign in</Badge>
    : u.status === 'invited' ? <Badge tone="warn">Invite not accepted</Badge>
      : u.locked ? <Badge tone="warn">Locked for a while (wrong passwords)</Badge>
        : <Badge tone="ok">Can sign in</Badge>
  return (
    <Panel pad={false}>
      <div className="flex flex-wrap items-start gap-3 border-b border-line p-4">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-tint text-accent"><Lock className="h-4 w-4" /></span>
        <p className="min-w-[16rem] flex-1 text-[13px] text-dim">
          <b className="text-fg">Every person signs in with their own username — their email.</b> Passwords are stored one-way encrypted, so no one can read them, not even the Super Admin.
          {can('team.edit') ? ' Reset makes a new temporary password that you see once and share privately; they change it in Profile.' : ''}
        </p>
      </div>
      <div className="flex flex-wrap gap-2 p-4 pb-2">
        <label className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search name, username or role" className="pl-9" aria-label="Search usernames" />
        </label>
        {!held && branches.length > 0 && (
          <Select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch" className="w-auto">
            <option value="">All branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            <option value="none">No branch</option>
          </Select>
        )}
      </div>
      {!rows.length ? <Empty title="No one matches" /> : (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="bg-s2 text-left text-[11px] font-bold uppercase tracking-wider text-faint">
              <tr><th className="px-4 py-2.5">Person</th><th className="px-4 py-2.5">Username</th><th className="px-4 py-2.5">Password</th><th className="px-4 py-2.5">Sign-in</th><th className="px-4 py-2.5">Last signed in</th><th className="px-4 py-2.5" /></tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id} className="border-t border-line">
                  <td className="px-4 py-2.5">
                    <b className="block">{u.name}</b>
                    <span className="text-xs text-faint">{[u.role?.name, u.branch?.name].filter(Boolean).join(' · ')}</span>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="inline-flex items-center gap-1">
                      <code className="font-mono text-[12.5px]">{u.username}</code>
                      <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Copy ${u.name}'s username`} onClick={() => copy(u.username)}><Copy className="h-3.5 w-3.5" /></Button>
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-faint" aria-label="Password hidden">••••••••</td>
                  <td className="px-4 py-2.5">{status(u)}{u.status === 'invited' && <InviteLine last={u.lastInviteMail} className="mt-1" />}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-dim">{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : 'Never'}</td>
                  <td className="px-4 py-2.5 text-right">
                    {can('team.edit') && u.canReset && u.status !== 'disabled' ? (
                      <Button size="sm" variant="soft" loading={reset.isPending && reset.variables?.id === u.id}
                        onClick={async () => (await confirm({ title: `Reset ${u.name}'s password?`, body: 'They are signed out everywhere and get a temporary password, shown to you once.', confirm: 'Reset password' })).ok && reset.mutate(u)}>
                        <KeyRound className="h-4 w-4" /> Reset
                      </Button>
                    ) : u.id === me?.user.id ? <span className="text-xs text-faint">You · change it in Profile</span>
                      : can('team.edit') && !u.canReset ? <span className="text-xs text-faint">Super Admin only</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <TempPassword value={temp} onClose={() => setTemp(null)} />
    </Panel>
  )
}

// ---------- Roles & permissions ----------

const ACTION_LABEL: Record<string, string> = { view: 'View', create: 'Create', edit: 'Edit', delete: 'Delete', assign: 'Assign', import: 'Import', export: 'Export', approve: 'Approve', manage: 'Manage' }

function Roles({ editable }: { editable: boolean }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { data, error, refetch } = useRoles()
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
            {r.key === 'tenant_admin' ? <Crown className="h-4 w-4 shrink-0" /> : <Shield className="h-4 w-4 shrink-0" />}<span className="flex-1 truncate">{r.name}</span><span className="text-xs text-faint">{r.users}</span>
          </button>
        ))}
        {editable && <Button variant="soft" size="sm" className="m-1 mt-2" onClick={() => create.mutate()}><Plus className="h-4 w-4" /> Custom role</Button>}
      </Panel>
      <Panel title={role.system ? `${role.name} · system role` : role.name} actions={!locked && <>
        {!role.system && <Button size="sm" variant="ghost" onClick={async () => (await confirm({ title: `Delete ${role.name}?`, confirm: 'Delete', danger: true })).ok && remove.mutate()}><Trash2 className="h-4 w-4" /></Button>}
        <Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>Save role</Button>
      </>}>
        {role.key === 'tenant_admin' && <p className="mb-4 rounded-xl bg-info-d p-3 text-[13px] text-info">The Super Admin role always has every permission, and only a Super Admin adds or manages admins.</p>}
        {role.scope === 'branch' && <p className="mb-4 rounded-xl bg-tint p-3 text-[13px] text-accent">Admins of this role see and manage only their own branch: its people, leads, customers, tickets and bills. Only the Super Admin can add, change or remove them.</p>}
        <div className="mb-5 grid gap-4 sm:grid-cols-2">
          <Field label="Role name"><Input value={draft.name} disabled={locked} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
          <Field label="Record visibility" hint="Which leads, tickets and to-dos members of this role can see">
            <Select value={draft.scope} disabled={locked} onChange={(e) => setDraft({ ...draft, scope: e.target.value as Role['scope'] })}>
              <option value="all">All records in the organization</option>
              <option value="branch">Their branch only (branch admins)</option>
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

// ---------- Login activity ----------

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
                <td className="px-4 py-2.5">{e.success ? <Badge tone="ok">{e.method === 'authenticator' ? 'Signed in with a code' : e.method === 'recovery_code' ? 'Signed in with a recovery code' : 'Signed in'}</Badge> : e.reason === 'code_needed' ? <Badge tone="info">Password right, code asked</Badge> : <Badge tone="bad">{e.reason === 'bad_code' ? 'wrong code' : (e.reason || 'failed').replace(/_/g, ' ')}</Badge>}</td>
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
