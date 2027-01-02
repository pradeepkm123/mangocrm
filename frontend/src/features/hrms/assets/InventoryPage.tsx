import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { Boxes, Plus, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Checkbox, Field, Input, Segmented, Select } from '@/components/ui/form'
import { Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { useBranches } from '../../settings/Branches'
import { asId, plural, useDebounced, usePage } from '../util'
import { AssetSheet } from './AssetSheet'
import { PersonPicker } from './pickers'
import { RegisterDialog } from './RegisterDialog'
import type { Asset, AssetList, Listed, PickedPerson, Status } from './types'
import { ConditionBadge, MissingLink, SEG_TOUCH, StatusBadge, TableOrCards, WarrantyBadge } from './ui'
import { fmtDay, rupees, useOpenParam, who } from './util'
import { ymd } from '@/lib/utils'

const SORTS = [
  { value: 'tag', label: 'Asset number' },
  { value: 'newest', label: 'Newest first' },
  { value: 'warranty', label: 'Warranty ending first' },
  { value: 'purchase', label: 'Latest purchase first' },
  { value: 'name', label: 'Brand and model' },
]
const STATUS_ORDER: Status[] = ['available', 'assigned', 'under_repair', 'missing', 'quarantine', 'retired']
const asStatus = (v: string | null): 'all' | Status => (STATUS_ORDER.includes(v as Status) ? (v as Status) : 'all')

const columns: Column<Asset>[] = [
  { key: 'tag', header: 'Asset no.', fixed: true, cell: (a) => <b className="whitespace-nowrap">{a.tag}</b> },
  {
    key: 'asset', header: 'Asset', fixed: true,
    cell: (a) => (
      <span className="block min-w-0">
        <b className="block wrap-anywhere font-semibold">{a.name}</b>
        <small className="text-xs text-faint">{a.serial ? `Serial ${a.serial}` : a.categoryLabel}</small>
      </span>
    ),
  },
  { key: 'category', header: 'Category', cell: (a) => a.categoryLabel },
  { key: 'status', header: 'Status', cell: (a) => <span className="flex flex-wrap gap-1"><StatusBadge status={a.status} label={a.statusLabel} /><ConditionBadge condition={a.condition} label={a.conditionLabel} /></span> },
  { key: 'holder', header: 'Held by', cell: (a) => (a.assignedTo ? who(a.assignedTo) : <span className="text-faint">{a.status === 'missing' && a.lastAssignedTo ? `Last: ${a.lastAssignedTo.name}` : '—'}</span>) },
  { key: 'place', header: 'Branch and location', cell: (a) => [a.branch?.name, a.location].filter(Boolean).join(' · ') || '—' },
  { key: 'warranty', header: 'Warranty', cell: (a) => (a.warrantyExpiry ? <span className="flex flex-wrap items-center gap-1">{fmtDay(a.warrantyExpiry)}<WarrantyBadge warranty={a.warranty} /></span> : '—') },
  { key: 'value', header: 'Purchase value', hidden: true, cell: (a) => rupees(a.purchaseValuePaise) },
]

/**
 * Asset Inventory (HR and the Super Admin): the register of every company asset, with filters and the count of each status. A link from
 * elsewhere (?asset=<id>, ?status=, ?warranty=, ?overdue=1) opens that asset or starts with that filter.
 */
export default function InventoryPage() {
  const [params] = useSearchParams()
  const [status, setStatus] = useState<'all' | Status>(asStatus(params.get('status')))
  const [category, setCategory] = useState(params.get('category') || '')
  const [condition, setCondition] = useState('')
  const [branchId, setBranchId] = useState(asId(params.get('branch')) || '')
  const [warranty, setWarranty] = useState(['expiring', 'expired'].includes(params.get('warranty') || '') ? params.get('warranty')! : '')
  const [overdue, setOverdue] = useState(params.get('overdue') === '1')
  const [holder, setHolder] = useState<PickedPerson | null>(null)
  const [sort, setSort] = useState('tag')
  const [search, setSearch] = useState('')
  const [open, setOpenAsset, junkLink] = useOpenParam('asset')
  const [registering, setRegistering] = useState(false)
  const branches = useBranches()
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([status, category, condition, branchId, warranty, overdue, holder?.id, sort, q]))
  const list = useQuery({
    queryKey: ['hrms', 'assets', 'list', { status, category, condition, branchId, warranty, overdue, assigneeId: holder?.id, sort, q, page }],
    queryFn: () => api<Listed<AssetList>>(`/hrms/assets${qs({ status: status === 'all' ? '' : status, category, condition, branchId, warranty, overdue: overdue ? 'true' : '', assigneeId: holder?.id, sort, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const counts = d?.counts
  const options = d?.options
  const today = d?.today || ymd()
  const filtered = Boolean(category || condition || branchId || warranty || overdue || holder || q || status !== 'all')
  const clear = () => { setStatus('all'); setCategory(''); setCondition(''); setBranchId(''); setWarranty(''); setOverdue(false); setHolder(null); setSearch('') }
  const registerButton = <Button onClick={() => setRegistering(true)} disabled={!options}><Plus className="h-4 w-4" aria-hidden /> Register an asset</Button>

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Asset Inventory"
        subtitle="Every asset the company owns, what state it is in and who holds it. Only HR and the Super Admin see this page; employees have no asset page."
        actions={registerButton}
      />
      <div className="space-y-4">
        {junkLink && <MissingLink what="an asset" onDismiss={() => setOpenAsset(null)} />}
        <Segmented
          className={SEG_TOUCH}
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: `All${counts ? ` (${counts.total})` : ''}` },
            ...STATUS_ORDER.map((s) => ({ value: s, label: `${options?.statuses.find((x) => x.key === s)?.label || s}${counts ? ` (${counts[s]})` : ''}` })),
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Category">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {(options?.categories || []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Condition">
            <Select value={condition} onChange={(e) => setCondition(e.target.value)}>
              <option value="">Any condition</option>
              {(options?.conditions || []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Branch">
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">All branches</option>
              {(branches.data || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Warranty">
            <Select value={warranty} onChange={(e) => setWarranty(e.target.value)}>
              <option value="">Any</option>
              <option value="expiring">Ending soon</option>
              <option value="expired">Ended</option>
            </Select>
          </Field>
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Asset number, serial, brand or model" aria-label="Search the assets" className="pl-9" />
            </div>
          </Field>
          <Field label="Held by">
            <PersonPicker label="Search for the employee who holds it" value={holder} onChange={setHolder} onlyActive={false} />
          </Field>
          <Field label="Sort by">
            <Select value={sort} onChange={(e) => setSort(e.target.value)}>
              {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </Select>
          </Field>
          <div className="flex items-end pb-2">
            <Checkbox checked={overdue} onChange={setOverdue} label="Only assets overdue for return" />
          </div>
        </div>
        {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={5} /> : !d.items.length ? (
          <Panel>
            {counts?.total === 0 ? (
              <Empty title="No assets registered yet" icon={<Boxes className="h-6 w-6" />} action={registerButton}>
                Register the first one: choose its category, and the asset number (for example AST-LAP-001) is made for you.
              </Empty>
            ) : (
              <Empty title="No assets match" icon={<Search className="h-6 w-6" />} action={filtered ? <Button variant="secondary" onClick={clear}>Clear the filters</Button> : undefined}>
                {filtered ? 'Try fewer filters or other words.' : 'Nothing is registered in this group.'}
              </Empty>
            )}
          </Panel>
        ) : (
          <>
            <TableOrCards
              id="hrms-assets"
              label="Assets"
              rows={d.items}
              columns={columns}
              onOpen={(r) => setOpenAsset(r.id)}
              openLabel={(r) => `${r.tag}: ${r.name}, ${r.statusLabel.toLowerCase()}: open`}
              card={(r) => (
                <>
                  <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.tag}</b><StatusBadge status={r.status} label={r.statusLabel} /><ConditionBadge condition={r.condition} label={r.conditionLabel} /><WarrantyBadge warranty={r.warranty} /></span>
                  <b className="wrap-anywhere text-[14px]">{r.name}</b>
                  <span className="text-xs text-dim">{r.categoryLabel}{r.serial ? ` · Serial ${r.serial}` : ''}</span>
                  <span className="text-xs text-faint">{r.assignedTo ? `Held by ${who(r.assignedTo)}` : r.status === 'missing' && r.lastAssignedTo ? `Last held by ${r.lastAssignedTo.name}` : [r.branch?.name, r.location].filter(Boolean).join(' · ') || 'Not held'}</span>
                </>
              )}
            />
            {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'asset')} shown</p>
          </>
        )}
      </div>
      {open && <AssetSheet id={open} onClose={() => setOpenAsset(null)} onOpenAsset={setOpenAsset} />}
      {registering && options && <RegisterDialog asset={null} options={options} today={today} onClose={() => setRegistering(false)} onSaved={(a) => { setRegistering(false); setOpenAsset(a.id) }} onOpenAsset={setOpenAsset} />}
    </div>
  )
}
