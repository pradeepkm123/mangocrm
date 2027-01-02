import { useRef } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { get } from '@/lib/api'
import { useAuth } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Badge, Empty, ErrorState, PageHeader, Panel, Skeleton } from '@/components/ui/misc'
import { fmtDateTime } from '@/lib/utils'
import { Callout } from '../assets/ui'
import { useAuditedRead } from '../audited'
import { Figure } from '../ui'
import { useRefocus } from '../policies/util'
import type { AccessOverview, AccessRole, Change, Holder } from './types'

const th = 'whitespace-nowrap px-3 py-2 text-left text-xs font-bold text-faint'
const td = 'px-3 py-2.5 align-top text-[13px] [overflow-wrap:anywhere]'

/** A table that is wider than a phone scrolls inside its own labelled, focusable region: the page itself never scrolls sideways. */
function Scroller({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // A region that scrolls must be reachable from the keyboard.
    <div role="region" aria-label={label} tabIndex={0} className="overflow-x-auto rounded-2xl border border-line outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]">
      {children}
    </div>
  )
}

const roleLine = (r: { name: string; worksLike: string | null }) => (r.worksLike ? `${r.name} (works like ${r.worksLike})` : r.name)

function HoldersTable({ holders }: { holders: Holder[] }) {
  if (!holders.length) return <Empty title="Nobody holds the HR rights">Every account is outside the lock. Only the Super Admin can give them to someone.</Empty>
  return (
    <Scroller label="People who hold the HR rights">
      <table className="w-full min-w-[34rem] border-collapse">
        <caption className="sr-only">People who hold the HR rights (hrms.manage), with their role, status, branch and last sign-in</caption>
        <thead className="bg-s2">
          <tr><th scope="col" className={th}>Name</th><th scope="col" className={th}>Role</th><th scope="col" className={th}>Status</th><th scope="col" className={th}>Branch</th><th scope="col" className={th}>Last sign-in</th></tr>
        </thead>
        <tbody className="divide-y divide-line">
          {holders.map((h) => (
            <tr key={h.id}>
              <th scope="row" className={`${td} text-left font-semibold`}>{h.name}</th>
              <td className={td}>{roleLine(h.role)}</td>
              <td className={td}><Badge tone={h.status === 'active' ? 'ok' : 'neutral'}>{h.status === 'active' ? 'Active' : h.status.charAt(0).toUpperCase() + h.status.slice(1)}</Badge></td>
              <td className={td}>{h.branch ? h.branch.name || 'A branch' : 'All branches'}</td>
              <td className={td}>{h.lastLoginAt ? fmtDateTime(h.lastLoginAt) : 'Has not signed in'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Scroller>
  )
}

function RolesTable({ roles }: { roles: AccessRole[] }) {
  return (
    <Scroller label="Roles of the company">
      <table className="w-full min-w-[40rem] border-collapse">
        <caption className="sr-only">Roles of the company: whether each is inside the HR lock, and how many people have it</caption>
        <thead className="bg-s2">
          <tr>
            <th scope="col" className={th}>Role</th><th scope="col" className={th}>The HR lock</th><th scope="col" className={th}>Its checklist lists</th><th scope="col" className={th}>People</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {roles.map((r) => (
            <tr key={r.id}>
              <th scope="row" className={`${td} text-left font-semibold`}>
                {r.name}
                {r.worksLike && <small className="block text-xs font-normal text-faint">Works like {r.worksLike}</small>}
                {r.system && <small className="block text-xs font-normal text-faint">Built in</small>}
              </th>
              <td className={td}><Badge tone={r.inLock ? 'ok' : 'neutral'}>{r.inLock ? 'Inside the lock' : 'Outside the lock'}</Badge></td>
              <td className={td}>{[r.listsManage && 'HR rights (hrms.manage)', r.listsSelf && 'Employee functions (hrms.self)'].filter(Boolean).join(', ') || 'Neither'}</td>
              <td className={td}>{r.members}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Scroller>
  )
}

const WHAT: Record<string, string> = { created: 'created', deleted: 'deleted', permissions: 'its features were changed', scope: 'what it may see was changed', worksLike: 'the role it works like was changed', renamed: 'renamed', reset: 'put back to its standard' }
/** The states the server records for a person: invited, active, disabled (switched off) and removed. */
const STATUS_WORD: Record<string, string> = { active: 'switched on', disabled: 'switched off', invited: 'invited', removed: 'removed' }
const VIA_WORD: Record<string, string> = { invite: 'accepted the invitation and was switched on', password_reset: 'was switched on when an administrator set a password for the invitation' }
const given = (v: unknown, what: string) => (v === 'given' ? `${what} given` : v === 'removed' ? `${what} taken away` : '')
const sentence = (parts: (string | false | undefined | null)[]) => parts.filter(Boolean).join('; ')
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** What one recorded change was, in words, from the ids, counts and words the server sends. A role or a person is named only when the page can tell from what the server sent; else it says "a role" or "a person". */
function describe(c: Change, roleName: (id: unknown) => string, personName: (id: string | null) => string) {
  const d = c.detail
  const counts = (added: unknown, removed: unknown) => (typeof added === 'number' || typeof removed === 'number' ? `${typeof added === 'number' ? added : 0} features added, ${typeof removed === 'number' ? removed : 0} taken away` : '')
  switch (c.action) {
    case 'hrms.access.assign': {
      const now = d.managesAfter === true
      const before = d.managesBefore === true
      return sentence([
        d.from ? `Changed the role of ${personName(c.entityId)} from ${roleName(d.from)} to ${roleName(d.to)}` : `Made an account for ${personName(c.entityId)} with the role ${roleName(d.to)}`,
        before !== now && (now ? 'now inside the HR lock' : 'no longer inside the HR lock'),
      ])
    }
    case 'hrms.access.status':
      return `${personName(c.entityId)} ${VIA_WORD[str(d.via)] || `was ${STATUS_WORD[str(d.status)] || (str(d.status) ? `marked ${str(d.status)}` : 'changed')}`}`
    case 'hrms.access.role':
      return sentence([
        `Role ${roleName(c.entityId)}: ${WHAT[str(d.what)] || 'changed'}`,
        given(d.manage, 'HR rights'),
        given(d.self, 'Employee functions'),
        counts(d.added, d.removed),
        d.insideLock === true ? 'it is inside the HR lock' : '',
      ])
    case 'hrms.access.grant':
      return sentence([
        `Personal features of ${personName(c.entityId)} ${d.reset ? 'put back to the role\'s' : 'changed'}`,
        given(d.manage, 'HR rights'),
        given(d.self, 'Employee functions'),
        typeof d.granted === 'number' || typeof d.removed === 'number' ? `${typeof d.granted === 'number' ? d.granted : 0} given, ${typeof d.removed === 'number' ? d.removed : 0} taken away` : '',
      ])
    case 'user.create':
      return `An account was made for ${personName(c.entityId)}`
    case 'user.delete':
      return 'An account was removed'
    case 'user.update':
      return sentence([`${personName(c.entityId)} was changed`, d.roleId ? `new role ${roleName(d.roleId)}` : '', str(d.status) ? `now ${STATUS_WORD[str(d.status)] || str(d.status)}` : ''])
    case 'user.features':
    case 'user.features_reset':
      return sentence([
        `Personal features of ${personName(c.entityId)} ${c.action === 'user.features_reset' ? 'put back to the role\'s' : 'changed'}`,
        given(d.manage, 'HR rights'),
        given(d.self, 'Employee functions'),
      ])
    case 'role.create':
      return `The role ${roleName(c.entityId)} was created`
    case 'role.delete':
      return 'A role was deleted'
    case 'roles.save':
      return 'Roles were saved'
    default:
      return 'A change to who may use what'
  }
}

function SavedRoles({ c, roleName }: { c: Change; roleName: (id: unknown) => string }) {
  if (c.action !== 'roles.save') return null
  const roles = Array.isArray(c.detail.roles) ? (c.detail.roles as Record<string, unknown>[]) : []
  return (
    <>
      {roles.length > 0 && (
        <ul className="mt-1 list-disc pl-5 text-xs text-dim">
          {roles.map((r, i) => (
            <li key={`${String(r.id)}-${i}`}>
              Role {roleName(r.id)}: {[r.created && 'created', r.deleted && 'deleted', r.renamed && 'renamed', r.reset && 'put back to its standard', typeof r.added === 'number' && `${r.added} features added`, typeof r.removed === 'number' && `${r.removed} taken away`].filter(Boolean).join(', ')}
            </li>
          ))}
        </ul>
      )}
      {c.detail.applyToExisting === true && <p className="mt-1 text-xs text-dim">It was applied to the people who already have those roles{typeof c.detail.peopleUpdated === 'number' ? ` (${c.detail.peopleUpdated} people)` : ''}.</p>}
    </>
  )
}

/**
 * Roles & Permissions (HR and the Super Admin): who holds the HR rights, proved from the company's people and roles as they are now. It is
 * read only and changes nothing: roles and people are changed in Team, by the Super Admin alone. Opening it is recorded in the audit
 * history first (the server refuses to answer if it cannot be recorded), so it is read once on opening and never refreshed in the background.
 */
export default function AccessPage() {
  const superAdmin = useAuth((s) => s.profile?.role.key === 'tenant_admin')
  const q = useAuditedRead({ queryKey: ['hr-access'], queryFn: () => get<AccessOverview>('/hrms/access') })
  const d = q.data
  // Every read of this page is a recorded look: one press is one request (a second refetch would cancel the first, which the server has already recorded).
  const again = useRef(false)
  const reread = () => {
    if (again.current) return
    again.current = true
    void q.refetch().finally(() => { again.current = false })
  }
  const button = useRef<HTMLButtonElement>(null)
  useRefocus(q.isFetching, button)
  const roleName = (id: unknown) => (typeof id === 'string' && d?.roles.find((r) => r.id === id)?.name) || 'a role that no longer exists'
  const personName = (id: string | null) => (id && d?.manage.holders.find((h) => h.id === id)?.name) || 'a person'

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Roles & Permissions"
        subtitle="Who holds the HR rights, and why nobody else does. This page only reads: it changes nothing."
        actions={d && <Button ref={button} variant="secondary" size="sm" className="min-h-9" onClick={reread} loading={q.isFetching}>Read it again</Button>}
      />
      {q.error && !d ? (
        <ErrorState error={q.error} onRetry={reread} />
      ) : !d ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading who holds the HR rights"><Skeleton className="h-24" /><Skeleton className="h-48" /><Skeleton className="h-48" /></div>
      ) : (
        <div className="space-y-5">
          <Callout tone="info" title="Read only">
            <p>{d.note}</p>
            <p className="mt-1">Opening this page is recorded in the audit history.</p>
            {superAdmin ? (
              <Link to="/team" className={`${buttonClass({ variant: 'secondary', size: 'sm' })} mt-2 min-h-9`}>Open Team, to change people and roles <ArrowRight className="h-4 w-4" aria-hidden /></Link>
            ) : (
              <p className="mt-1 font-semibold">Only the Super Admin gives anyone the HR rights or changes an HR or admin role. To change one, ask the Super Admin.</p>
            )}
          </Callout>
          {d.truncated && <Callout tone="warn" role="status" title="The list of people was cut short">The company has more people than this page reads, so the lists and counts below may be incomplete.</Callout>}

          <div className="grid gap-3 sm:grid-cols-3">
            <Figure label="People with the HR rights" value={d.manage.total} />
            <Figure label="Of them, switched on" value={d.manage.active} />
            <Figure label="Employees with the employee functions" value={d.self.total} />
          </div>

          <Panel title="People who hold the HR rights">
            <HoldersTable holders={d.manage.holders} />
          </Panel>

          <Panel title="Employees">
            <p className="mb-3 text-[13px] text-dim">Every employee has exactly these four functions, and no HR page:</p>
            <ul className="mb-4 list-disc space-y-0.5 pl-5 text-[13px]">
              {d.lock.employees.map((e) => <li key={e.key}>{e.label}</li>)}
            </ul>
            {d.self.byRole.length > 0 && (
              <Scroller label="Employees with the employee functions, by role">
                <table className="w-full min-w-[20rem] border-collapse">
                  <caption className="sr-only">Employees with the employee functions, by role</caption>
                  <thead className="bg-s2"><tr><th scope="col" className={th}>Role</th><th scope="col" className={th}>People</th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {d.self.byRole.map((r) => <tr key={r.roleKey}><th scope="row" className={`${td} text-left font-semibold`}>{r.roleName}</th><td className={td}>{r.count}</td></tr>)}
                  </tbody>
                </table>
              </Scroller>
            )}
          </Panel>

          <Panel title="The HR lock">
            <p className="text-[13px]"><b>{d.lock.label}</b> <span className="text-faint">({d.lock.permission})</span></p>
            <h3 className="mb-1 mt-4 text-xs font-extrabold uppercase tracking-wider text-faint">Who holds it</h3>
            <ul className="space-y-1.5 text-[13px]">
              {d.lock.grantedTo.map((g) => <li key={g.key} className="[overflow-wrap:anywhere]"><b>{g.name}.</b> <span className="text-dim">{g.why}</span></li>)}
            </ul>
            <h3 className="mb-1 mt-4 text-xs font-extrabold uppercase tracking-wider text-faint">Who gives it</h3>
            <p className="text-[13px] [overflow-wrap:anywhere]">{d.lock.assignedBy}</p>
            <h3 className="mb-1 mt-4 text-xs font-extrabold uppercase tracking-wider text-faint">Who does not hold it</h3>
            <ul className="list-disc space-y-0.5 pl-5 text-[13px] [overflow-wrap:anywhere]">{d.lock.notHeldBy.map((n) => <li key={n}>{n}</li>)}</ul>
            <h3 className="mb-1 mt-4 text-xs font-extrabold uppercase tracking-wider text-faint">The rules</h3>
            <ul className="list-disc space-y-1 pl-5 text-[13px] [overflow-wrap:anywhere]">{d.lock.rules.map((r) => <li key={r}>{r}</li>)}</ul>
          </Panel>

          <Panel title="Roles of the company">
            <RolesTable roles={d.roles} />
          </Panel>

          <Panel title="Recent changes">
            <p className="mb-3 text-xs text-dim">{d.recentChanges.note}</p>
            {!d.recentChanges.items.length ? (
              <Empty title="No change is recorded">Changes to who holds the HR rights, and to roles and people, are listed here as they happen.</Empty>
            ) : (
              <ol className="divide-y divide-line rounded-2xl border border-line" aria-label="Recent changes to roles and permissions">
                {d.recentChanges.items.map((c) => (
                  <li key={c.id} className="px-3.5 py-2.5 text-[13px] [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="w-36 shrink-0 text-xs text-faint">{fmtDateTime(c.at)}</span>
                      {c.touchesLock && <Badge tone="warn">HR lock</Badge>}
                      <span className="min-w-0 flex-1">{describe(c, roleName, personName)}</span>
                      <span className="text-xs font-semibold text-dim">{c.actor.name ? `by ${c.actor.name}` : 'by someone no longer in the company'}</span>
                    </div>
                    <SavedRoles c={c} roleName={roleName} />
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>
      )}
    </div>
  )
}
