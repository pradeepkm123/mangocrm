import { useEffect, useRef, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, CheckCircle2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { get, qs } from '@/lib/api'
import { Field, Segmented, Select } from '@/components/ui/form'
import { ErrorState, PageHeader, Panel, Skeleton } from '@/components/ui/misc'
import { useBranches } from '../../settings/Branches'
import { asId, plural } from '../util'
import { BookTab, ConditionTab, PlanTab, WarrantyTab } from './DashboardReports'
import { SettingsPanel } from './SettingsPanel'
import type { Dashboard, Status } from './types'
import { SEG_TOUCH } from './ui'
import { useAssetMeta } from './util'

type Tab = 'category' | 'warranty' | 'plan' | 'book' | 'condition' | 'settings'
const TABS: Tab[] = ['category', 'warranty', 'plan', 'book', 'condition', 'settings']

const STATUS_WORDS: Record<Status, string> = { available: 'Available', assigned: 'Assigned', under_repair: 'Under repair', missing: 'Missing', quarantine: 'Quarantine', retired: 'Retired' }

function Tile({ to, label, value, tone, hint }: { to: string; label: string; value: number | undefined; tone?: 'warn' | 'bad'; hint?: string }) {
  return (
    <Link to={to} className="group block min-h-11 min-w-0 rounded-2xl border border-line bg-surface px-3.5 py-3 hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
      <b className={cn('block text-[26px] font-extrabold leading-tight tracking-tight', tone === 'warn' && value && 'text-warn', tone === 'bad' && value && 'text-bad')}>{value ?? '—'}</b>
      <span className="block text-[13px] font-bold leading-tight">{label}</span>
      {hint && <small className="block text-[11.5px] leading-tight text-faint">{hint}</small>}
    </Link>
  )
}

function Attention({ d, branch }: { d: Dashboard; branch: string }) {
  const b = branch ? `branch=${branch}` : ''
  const a = d.attention
  const rows: { n: number; text: (n: number) => ReactNode; to: string }[] = [
    { n: a.returnsWaitingApproval, text: (n) => `${plural(n, 'returned asset')} waiting for approval`, to: '/hrms/assets/returns?tab=waiting' },
    { n: a.overdueReturns, text: (n) => `${plural(n, 'asset')} not returned by the expected date`, to: '/hrms/assets/assignments?overdue=1' },
    { n: a.handoversNotAcknowledged, text: (n) => `${plural(n, 'handover')} not yet acknowledged`, to: '/hrms/assets/assignments?unacknowledged=1' },
    { n: a.openRepairs, text: (n) => `${plural(n, 'repair')} open`, to: '/hrms/assets/repairs' },
    { n: a.missing, text: (n) => `${plural(n, 'asset')} reported missing`, to: `/hrms/assets/inventory?status=missing${b ? `&${b}` : ''}` },
    { n: a.quarantine, text: (n) => `${plural(n, 'asset')} in quarantine, kept aside`, to: `/hrms/assets/inventory?status=quarantine${b ? `&${b}` : ''}` },
    { n: d.warranty.expiring, text: (n) => `${plural(n, 'warranty', 'warranties')} ending soon`, to: '/hrms/assets?tab=warranty' },
    { n: a.openAudits, text: (n) => `${plural(n, 'audit')} still open`, to: '/hrms/assets/audits' },
  ]
  const live = rows.filter((r) => r.n > 0)
  return (
    <Panel title="Needs attention">
      {!live.length ? (
        <p className="flex items-center gap-2 text-[13.5px] text-dim"><CheckCircle2 className="h-4 w-4 text-ok" aria-hidden /> Nothing needs attention right now.</p>
      ) : (
        <ul className="divide-y divide-line" aria-label="Things that need attention">
          {live.map((r) => (
            <li key={r.to}>
              <Link to={r.to} className="flex min-h-11 items-center justify-between gap-3 py-2 text-[13.5px] font-semibold hover:text-accent">
                <span className="min-w-0 wrap-anywhere">{r.text(r.n)}</span>
                <ArrowRight className="h-4 w-4 shrink-0 text-faint" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function ByCategory({ d, branch }: { d: Dashboard; branch: string }) {
  if (!d.byCategory.length) return <Panel><p className="text-[13.5px] text-dim">No asset is registered yet. Register the first one on the Asset Inventory page.</p></Panel>
  const statuses = (Object.keys(STATUS_WORDS) as Status[]).filter((s) => d.byCategory.some((c) => c.byStatus[s]))
  return (
    <Panel title="Assets by category" pad={false}>
      <div className="overflow-x-auto px-5 pb-5 md:px-6">
        <table className="w-full min-w-[32rem] text-left text-[13px]">
          <caption className="sr-only">Assets by category and status</caption>
          <thead>
            <tr className="text-xs text-faint">
              <th scope="col" className="py-1.5 pr-3">Category</th>
              <th scope="col" className="pr-3">Total</th>
              {statuses.map((s) => <th key={s} scope="col" className="pr-3">{STATUS_WORDS[s]}</th>)}
            </tr>
          </thead>
          <tbody>
            {d.byCategory.map((c) => (
              <tr key={c.key} className="border-t border-line">
                <th scope="row" className="py-1.5 pr-3 font-semibold"><Link className="hover:text-accent hover:underline" to={`/hrms/assets/inventory?category=${c.key}${branch ? `&branch=${branch}` : ''}`}>{c.label}</Link></th>
                <td className="pr-3 font-bold">{c.total}</td>
                {statuses.map((s) => <td key={s} className="pr-3">{c.byStatus[s] || 0}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  )
}

/**
 * Asset Dashboard (HR and the Super Admin). Every figure is read from the register; a tile opens the list behind it. Links from a notice
 * (?asset=<id> or ?assignment=<id>) go on to the page that shows that asset or return.
 */
export default function DashboardPage() {
  const [params, setParams] = useSearchParams()
  const asset = asId(params.get('asset'))
  const assignment = asId(params.get('assignment'))
  const tab = (TABS.includes(params.get('tab') as Tab) ? params.get('tab') : 'category') as Tab
  const branch = asId(params.get('branch')) || ''
  const branches = useBranches()
  const meta = useAssetMeta()
  const dash = useQuery({
    queryKey: ['hrms', 'assets', 'dashboard', { branch }],
    queryFn: () => get<Dashboard>(`/hrms/assets/dashboard${qs({ branchId: branch })}`),
    enabled: !asset && !assignment,
  })
  // The reports are under the counts: a link to one of them (`?tab=warranty`) brings it into view, once the counts above have their height.
  const tabsBox = useRef<HTMLDivElement>(null)
  const tabPressed = useRef(false)
  const tabParam = params.get('tab')
  const ready = Boolean(dash.data)
  useEffect(() => {
    if (tabPressed.current) {
      tabPressed.current = false
      return
    }
    if (TABS.includes(tabParam as Tab) && ready) tabsBox.current?.scrollIntoView({ block: 'start' })
  }, [tabParam, ready])
  if (asset) return <Navigate to={`/hrms/assets/inventory?open=${asset}`} replace />
  if (assignment) return <Navigate to={`/hrms/assets/returns?open=${assignment}`} replace />

  const d = dash.data
  const setParam = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v && !(k === 'tab' && v === 'category')) n.set(k, v); else n.delete(k); return n }, { replace: true })
  const inv = (s: string) => {
    const p = [s, branch && `branch=${branch}`].filter(Boolean).join('&')
    return `/hrms/assets/inventory${p ? `?${p}` : ''}`
  }
  const scope = { branchId: branch, category: '' }
  const categories = meta.data?.options.categories || []
  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Asset Dashboard"
        subtitle="The company's assets at a glance. Only HR and the Super Admin see the asset pages; employees have none."
        actions={
          <Field label="Branch" className="min-w-44">
            <Select value={branch} onChange={(e) => setParam('branch', e.target.value)}>
              <option value="">All branches</option>
              {(branches.data || []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Select>
          </Field>
        }
      />
      {dash.error && !d ? <ErrorState error={dash.error} onRetry={dash.refetch} /> : !d ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" aria-busy="true" aria-label="Loading the dashboard">{Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" role="group" aria-label="Asset counts">
            <Tile to={inv('')} label="Total assets" value={d.counts.total} hint={`${d.holding} with employees`} />
            <Tile to={inv('status=assigned')} label="Assigned" value={d.counts.assigned} />
            <Tile to={inv('status=available')} label="Available" value={d.counts.available} />
            <Tile to={inv('status=under_repair')} label="Under repair" value={d.counts.under_repair} />
            <Tile to={inv('status=missing')} label="Missing" value={d.counts.missing} tone="bad" />
            <Tile to={inv('status=quarantine')} label="Quarantine" value={d.counts.quarantine} tone="warn" />
            <Tile to={inv('status=retired')} label="Retired" value={d.counts.retired} />
            <Tile to={inv('warranty=expiring')} label="Warranty ending soon" value={d.warranty.expiring} tone="warn" hint={d.warranty.windows.length ? `within ${Math.max(...d.warranty.windows.map((w) => w.days))} days` : undefined} />
            <Tile to="/hrms/assets/assignments?overdue=1" label="Returns overdue" value={d.attention.overdueReturns} tone="bad" />
            <Tile to="/hrms/assets/returns?tab=waiting" label="Returns to approve" value={d.attention.returnsWaitingApproval} tone="warn" />
          </div>
          <Attention d={d} branch={branch} />
        </div>
      )}
      <div ref={tabsBox} className="mt-6 scroll-mt-24 space-y-4">
        <Segmented
          className={SEG_TOUCH}
          tabs
          label="Asset reports"
          value={tab}
          onChange={(t) => { tabPressed.current = t !== tab; setParam('tab', t) }}
          options={[
            { value: 'category', label: 'By category' },
            { value: 'warranty', label: 'Warranty' },
            { value: 'plan', label: 'Replacement plan' },
            { value: 'book', label: 'Book value (estimate)' },
            { value: 'condition', label: 'Condition report' },
            { value: 'settings', label: 'Settings' },
          ]}
        />
        <div role="tabpanel" aria-label="Report">
          {tab === 'category' && (d ? <ByCategory d={d} branch={branch} /> : <Skeleton className="h-40" />)}
          {tab === 'warranty' && <WarrantyTab scope={scope} categories={categories} />}
          {tab === 'plan' && <PlanTab scope={scope} />}
          {tab === 'book' && <BookTab scope={scope} />}
          {tab === 'condition' && <ConditionTab scope={scope} />}
          {tab === 'settings' && <SettingsPanel />}
        </div>
      </div>
    </div>
  )
}
