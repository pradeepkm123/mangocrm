import { useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { FilePlus2, ScrollText, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Callout, SEG_TOUCH, TableOrCards } from '../assets/ui'
import { asId, plural, useDebounced, usePage } from '../util'
import { NewPolicyDialog } from './PolicyDialogs'
import { PolicySheet } from './PolicySheet'
import { PolicyTabs } from './PolicyTabs'
import type { Listed, Policy, PolicyList, Status } from './types'
import { STATUS, STATUS_ORDER, asStatus, fmtDay } from './util'

const columns: Column<Policy>[] = [
  {
    key: 'title', header: 'Policy', fixed: true,
    cell: (p) => (
      <span className="block min-w-0">
        <b className="block wrap-anywhere font-semibold">{p.title}</b>
        {p.summary && <small className="line-clamp-2 wrap-anywhere text-xs text-faint">{p.summary}</small>}
      </span>
    ),
  },
  { key: 'category', header: 'Category', cell: (p) => p.categoryLabel },
  { key: 'status', header: 'Status', cell: (p) => <Badge tone={STATUS[p.status].tone}>{p.statusLabel}</Badge> },
  { key: 'versions', header: 'Versions', cell: (p) => plural(p.versionCount, 'version') },
  {
    key: 'latest', header: 'Latest version',
    cell: (p) => (p.latestVersion ? <span className="wrap-anywhere">Version {p.latestVersion.n}, from {fmtDay(p.latestVersion.effectiveFrom)}</span> : <span className="text-faint">No paper yet</span>),
  },
  { key: 'updated', header: 'Changed', cell: (p) => fmtDate(p.updatedAt) },
]

/**
 * The policy library (HR and the Super Admin): every policy of the company, its status and versions. The panel of one policy opens from a
 * row or from the address (?policy=<id>): the address is what says which policy is open, so a link to this same page switches it. An
 * employee sees nothing of this page: a policy reaches them only through a Company News announcement that HR writes.
 */
export default function PoliciesPage() {
  const [params, setParams] = useSearchParams()
  const open = asId(params.get('policy'))
  const status: '' | Status = asStatus(params.get('status'))
  const [category, setCategory] = useState('')
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const newButton = useRef<HTMLButtonElement>(null)
  const words = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([status, category, words]))
  const list = useQuery({
    queryKey: ['hrms', 'policies', 'list', { status, category, q: words, page }],
    queryFn: () => api<Listed<PolicyList>>(`/hrms/policies${qs({ status, category, q: words, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const counts = d?.counts
  const filtered = Boolean(status || category || words)

  const setStatus = (s: '' | Status) =>
    setParams((p) => {
      const n = new URLSearchParams(p)
      if (s) n.set('status', s)
      else n.delete('status')
      return n
    }, { replace: true })
  const setOpen = (id: string | null) =>
    setParams((p) => {
      const n = new URLSearchParams(p)
      if (id) n.set('policy', id)
      else n.delete('policy')
      return n
    })
  const clear = () => { setStatus(''); setCategory(''); setSearch('') }
  // A panel that was opened by Create (its opener is gone) or by an address has nowhere to give focus back to: it goes to the page's own button, not the top of the page.
  // The closing panel still holds focus until its animation ends, so focus inside a panel that is closing counts as lost too.
  const closeSheet = () => {
    setOpen(null)
    setTimeout(() => {
      const on = document.activeElement
      if (!on || on === document.body || on.closest('[data-state=closed]')) newButton.current?.focus()
    }, 60)
  }

  const newPolicy = <Button ref={newButton} onClick={() => setCreating(true)} disabled={!d}><FilePlus2 className="h-4 w-4" aria-hidden /> New policy</Button>

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Policies"
        subtitle="The company's HR policies and every version of each. Only HR and the Super Admin see this page; employees have no policy page."
        actions={newPolicy}
      />
      <div className="space-y-4">
        <PolicyTabs />
        <Callout tone="info" title="How a policy reaches employees">
          <p>{d?.reach || 'Employees read a policy only through a Company News announcement that HR writes. Adding or changing a policy here tells nobody.'}</p>
        </Callout>
        <Segmented
          className={SEG_TOUCH}
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: '', label: `All${counts ? ` (${counts.all})` : ''}` },
            ...STATUS_ORDER.map((s) => ({ value: s, label: `${d?.statuses.find((x) => x.key === s)?.label || STATUS[s].label}${counts ? ` (${counts[s]})` : ''}` })),
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Category">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">All categories</option>
              {(d?.categories || []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Words in the title">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} maxLength={100} placeholder="Search the policy titles" aria-label="Search the policy titles" className="pl-9" />
            </div>
          </Field>
        </div>
        {list.error && !d ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : !d ? (
          <SkeletonRows rows={5} />
        ) : !d.items.length ? (
          <Panel>
            {counts?.all === 0 ? (
              <Empty title="No policy written yet" icon={<ScrollText className="h-6 w-6" />} action={newPolicy}>
                Write the first one: give it a title and a category, and add its paper (a PDF or a Word file) as the first version.
              </Empty>
            ) : (
              <Empty title="No policy matches" icon={<Search className="h-6 w-6" />} action={filtered ? <Button variant="secondary" onClick={clear}>Clear the filters</Button> : undefined}>
                {filtered ? 'Try another status, another category or other words.' : 'Nothing is in this group.'}
              </Empty>
            )}
          </Panel>
        ) : (
          <>
            <TableOrCards
              id="hrms-policies"
              label="Policies"
              rows={d.items}
              columns={columns}
              onOpen={(r) => setOpen(r.id)}
              openLabel={(r) => `${r.title}, ${r.statusLabel.toLowerCase()}, ${plural(r.versionCount, 'version')}: open`}
              card={(r) => (
                <>
                  <span className="flex flex-wrap items-center gap-1.5"><Badge tone={STATUS[r.status].tone}>{r.statusLabel}</Badge><Badge tone="accent">{r.categoryLabel}</Badge></span>
                  <b className="wrap-anywhere text-[14px]">{r.title}</b>
                  {r.summary && <span className="line-clamp-2 wrap-anywhere text-xs text-dim">{r.summary}</span>}
                  <span className="text-xs text-faint">
                    {r.latestVersion ? `${plural(r.versionCount, 'version')} · latest from ${fmtDay(r.latestVersion.effectiveFrom)}` : 'No paper yet'}
                  </span>
                </>
              )}
            />
            {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'policy', 'policies')} shown</p>
          </>
        )}
      </div>
      {open && <PolicySheet key={open} id={open} fallback={d} onClose={closeSheet} />}
      {creating && (
        <NewPolicyDialog
          meta={d}
          onClose={() => setCreating(false)}
          onCreated={(p) => { setCreating(false); setOpen(p.id) }}
        />
      )}
    </div>
  )
}
