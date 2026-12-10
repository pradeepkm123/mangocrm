import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { api, patch, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Plus, Settings2 } from 'lucide-react'
import { Input } from '@/components/ui/form'
import { Button } from '@/components/ui/button'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { DeletionActions, NewCompanyDialog } from '../data/DataControls'
import { ManagePlanDialog, PlanSettingsSheet, RenewalRequests, planSummary, type Entitlement } from './PlanAdmin'

type T = {
  id: string; name: string; slug: string; status: 'active' | 'suspended' | 'deletion_requested'; deletionRequestedAt?: string; plan: string; createdAt: string
  entitlement: Entitlement; subscription?: { until?: string; seats?: number; modules?: string[] }
  usage: { users: number; leads: number; services: number; documents: number }
}
/** plans: plans & billing on for the platform (off: no plan column, paid count or renewals). */
type Totals = { companies: number; activeUsers: number; paid: number; plans: boolean }

/** Platform super admin: manage all tenant organizations (counts only — no tenant business data). */
export default function CompaniesPage() {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [manage, setManage] = useState<T | null>(null)
  const [settings, setSettings] = useState(false)
  const [newCo, setNewCo] = useState(false)
  const { data, error, refetch, isLoading } = useQuery({ queryKey: ['platform', q, page], queryFn: () => api<{ data: T[]; totals: Totals; meta: { total: number; page: number; pages: number } }>(`/platform/tenants${qs({ q, page })}`), placeholderData: keepPreviousData })
  const upd = useMutation({ mutationFn: ({ id, ...b }: { id: string; status?: string; plan?: string }) => patch(`/platform/tenants/${id}`, b), onSuccess: () => { toast.success('Organization updated'); qc.invalidateQueries({ queryKey: ['platform'] }) }, onError: errMsg })
  const totals = data?.totals
  // Plans & billing switched on for the platform (Sign-up & plans); off while the CRM runs one company.
  const selling = totals?.plans === true
  return (
    <div className="page-in">
      <PageHeader
        kicker="Platform owner"
        title="Companies"
        subtitle={selling ? 'Every company on the platform — users, plan and status.' : 'Every company on the platform — users and status.'}
        actions={<><Button variant="secondary" onClick={() => setSettings(true)}><Settings2 className="h-4 w-4" /> Sign-up & plans</Button><Button onClick={() => setNewCo(true)}><Plus className="h-4 w-4" /> New company</Button></>}
      />
      {totals && (
        <div className={`mb-4 grid gap-2.5 ${selling ? 'grid-cols-3' : 'grid-cols-2'}`}>
          {([['Companies', totals.companies], ['Active users', totals.activeUsers], ...(selling ? [['Paid companies', totals.paid]] : [])] as [string, number][]).map(([k, v]) => (
            <div key={k} className="rounded-[18px] border border-line bg-surface px-3.5 pb-3.5 pt-3">
              <small className="block text-[11.5px] font-bold text-dim">{k}</small>
              <b className="mt-0.5 block text-[22px] font-extrabold leading-tight tracking-tight tabular-nums">{v}</b>
            </div>
          ))}
        </div>
      )}
      {selling && <RenewalRequests />}
      <Panel>
        <Input type="search" className="mb-3 max-w-sm" placeholder="Search organizations…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} />
        {error ? <ErrorState error={error} onRetry={refetch} /> : isLoading && !data ? <SkeletonRows /> : !data?.data.length ? <Empty title="No organizations" /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-left text-[11px] font-bold uppercase tracking-wider text-faint"><tr><th className="py-2">Organization</th><th className="py-2">Created</th><th className="py-2 text-right">Users</th><th className="py-2 text-right">Leads</th><th className="py-2 text-right">Tickets</th><th className="py-2 text-right">Docs</th>{selling && <th className="py-2 pl-4">Plan</th>}<th className="py-2 pl-4">Status</th></tr></thead>
              <tbody>
                {data.data.map((t) => (
                  <tr key={t.id} className="border-t border-line">
                    <td className="py-2.5"><b>{t.name}</b><span className="block text-xs text-faint">{t.slug}</span></td>
                    <td className="py-2.5">{fmtDate(t.createdAt)}</td>
                    <td className="py-2.5 text-right tabular-nums">{t.usage.users}</td>
                    <td className="py-2.5 text-right tabular-nums">{t.usage.leads}</td>
                    <td className="py-2.5 text-right tabular-nums">{t.usage.services}</td>
                    <td className="py-2.5 text-right tabular-nums">{t.usage.documents}</td>
                    {selling && (
                    <td className="py-2.5 pl-4">
                      <button className="text-left hover:text-accent" onClick={() => setManage(t)} aria-label={`Manage plan of ${t.name}`}>
                        <b className="block text-[12.5px] capitalize">{t.plan}</b>
                        <span className={`block text-xs ${t.entitlement.expired ? 'text-bad' : 'text-faint'}`}>{planSummary(t.entitlement)}</span>
                      </button>
                    </td>
                    )}
                    <td className="py-2.5 pl-4">
                      {t.status === 'deletion_requested' ? <DeletionActions tenant={t} /> : (
                      <button onClick={async () => { const next = t.status === 'active' ? 'suspended' : 'active'; if ((await confirm({ title: `${next === 'suspended' ? 'Suspend' : 'Reactivate'} ${t.name}?`, body: next === 'suspended' ? 'All its users are blocked from signing in until reactivated.' : undefined, confirm: next === 'suspended' ? 'Suspend' : 'Reactivate', danger: next === 'suspended' })).ok) upd.mutate({ id: t.id, status: next }) }}>
                        <Badge tone={t.status === 'active' ? 'ok' : 'bad'}>{t.status}</Badge>
                      </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pagination page={data.meta.page} pages={data.meta.pages} total={data.meta.total} onPage={setPage} />
          </div>
        )}
      </Panel>
      {manage && <ManagePlanDialog tenant={manage} onClose={() => setManage(null)} />}
      <PlanSettingsSheet open={settings} onOpenChange={setSettings} />
      <NewCompanyDialog open={newCo} onOpenChange={setNewCo} />
    </div>
  )
}
