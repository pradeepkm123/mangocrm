import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { api, patch, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Input, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'

type T = { id: string; name: string; slug: string; status: 'active' | 'suspended'; plan: string; createdAt: string; usage: { users: number; leads: number; services: number; documents: number } }

/** Platform super admin: manage all tenant organizations (counts only — no tenant business data). */
export default function CompaniesPage() {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { data, error, refetch, isLoading } = useQuery({ queryKey: ['platform', q, page], queryFn: () => api<{ data: T[]; meta: { total: number; page: number; pages: number } }>(`/platform/tenants${qs({ q, page })}`), placeholderData: keepPreviousData })
  const upd = useMutation({ mutationFn: ({ id, ...b }: { id: string; status?: string; plan?: string }) => patch(`/platform/tenants/${id}`, b), onSuccess: () => { toast.success('Organization updated'); qc.invalidateQueries({ queryKey: ['platform'] }) }, onError: errMsg })
  return (
    <div className="page-in">
      <PageHeader kicker="Platform owner" title="Companies" subtitle={data ? `${data.meta.total} organizations on the platform` : undefined} />
      <Panel>
        <Input type="search" className="mb-3 max-w-sm" placeholder="Search organizations…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} />
        {error ? <ErrorState error={error} onRetry={refetch} /> : isLoading && !data ? <SkeletonRows /> : !data?.data.length ? <Empty title="No organizations" /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-left text-[11px] font-bold uppercase tracking-wider text-faint"><tr><th className="py-2">Organization</th><th className="py-2">Created</th><th className="py-2 text-right">Users</th><th className="py-2 text-right">Leads</th><th className="py-2 text-right">Tickets</th><th className="py-2 text-right">Docs</th><th className="py-2 pl-4">Plan</th><th className="py-2">Status</th></tr></thead>
              <tbody>
                {data.data.map((t) => (
                  <tr key={t.id} className="border-t border-line">
                    <td className="py-2.5"><b>{t.name}</b><span className="block text-xs text-faint">{t.slug}</span></td>
                    <td className="py-2.5">{fmtDate(t.createdAt)}</td>
                    <td className="py-2.5 text-right tabular-nums">{t.usage.users}</td>
                    <td className="py-2.5 text-right tabular-nums">{t.usage.leads}</td>
                    <td className="py-2.5 text-right tabular-nums">{t.usage.services}</td>
                    <td className="py-2.5 text-right tabular-nums">{t.usage.documents}</td>
                    <td className="py-2.5 pl-4"><Select className="h-8 w-auto text-xs" value={t.plan} onChange={(e) => upd.mutate({ id: t.id, plan: e.target.value })}>{['trial', 'starter', 'growth', 'enterprise'].map((p) => <option key={p} value={p}>{p}</option>)}</Select></td>
                    <td className="py-2.5">
                      <button onClick={async () => { const next = t.status === 'active' ? 'suspended' : 'active'; if ((await confirm({ title: `${next === 'suspended' ? 'Suspend' : 'Reactivate'} ${t.name}?`, body: next === 'suspended' ? 'All its users are blocked from signing in until reactivated.' : undefined, confirm: next === 'suspended' ? 'Suspend' : 'Reactivate', danger: next === 'suspended' })).ok) upd.mutate({ id: t.id, status: next }) }}>
                        <Badge tone={t.status === 'active' ? 'ok' : 'bad'}>{t.status}</Badge>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pagination page={data.meta.page} pages={data.meta.pages} total={data.meta.total} onPage={setPage} />
          </div>
        )}
      </Panel>
    </div>
  )
}
