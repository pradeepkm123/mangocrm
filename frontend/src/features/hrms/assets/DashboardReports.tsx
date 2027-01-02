import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { api, get, qs } from '@/lib/api'
import type { Column } from '@/components/ui/data-table'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Figure } from '../ui'
import { plural, useDebounced, usePage } from '../util'
import type { BookValueReport, ConditionReport, Listed, Option, PlanItem, ReplacementPlan, WarrantyReport } from './types'
import { Callout, ConditionBadge, EstimateBadge, SEG_TOUCH, StatusBadge, TableOrCards, WarrantyBadge } from './ui'
import { fmtDay, rupees, warrantyText, who } from './util'

type Scope = { branchId: string; category: string }

// ---------- Warranty ----------

type WarrantyShow = 'both' | 'expiring' | 'expired'

/** Assets whose warranty ends within a window, or has ended: the windows are the company's, from the settings. */
export function WarrantyTab({ scope, categories }: { scope: Scope; categories: Option[] }) {
  const go = useNavigate()
  const [show, setShow] = useState<WarrantyShow>('both')
  const [within, setWithin] = useState('')
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([show, within, q, scope]))
  const list = useQuery({
    queryKey: ['hrms', 'assets', 'warranty', { show, within, q, page, ...scope }],
    queryFn: () => api<Listed<WarrantyReport>>(`/hrms/assets/warranty${qs({ state: show === 'both' ? '' : show, within, q, page, ...scope })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const catName = (k: string) => categories.find((c) => c.key === k)?.label || k
  const columns: Column<WarrantyReport['items'][number]>[] = [
    { key: 'tag', header: 'Asset no.', fixed: true, cell: (a) => <b className="whitespace-nowrap">{a.tag}</b> },
    { key: 'asset', header: 'Asset', fixed: true, cell: (a) => <span className="block min-w-0"><b className="block wrap-anywhere font-semibold">{a.name}</b><small className="text-xs text-faint">{catName(a.category)}</small></span> },
    { key: 'status', header: 'Status', cell: (a) => <StatusBadge status={a.status} label={a.statusLabel} /> },
    { key: 'holder', header: 'Held by', cell: (a) => (a.assignedTo ? who(a.assignedTo) : '—') },
    { key: 'expiry', header: 'Warranty ends', cell: (a) => <span className="flex flex-wrap items-center gap-1">{fmtDay(a.warrantyExpiry)}<WarrantyBadge warranty={a.warranty} /></span> },
  ]
  return (
    <div className="space-y-4">
      <Callout>
        Warranty alerts reach HR <b>inside the app</b> (the bell), at the windows set under Settings. Nothing is sent by email, SMS or WhatsApp. Retired assets are not listed.
      </Callout>
      <div className="flex flex-wrap items-end gap-3">
        <Segmented
          className={SEG_TOUCH}
          label="Warranty"
          value={show}
          onChange={setShow}
          options={[
            { value: 'both', label: 'Ending soon and ended' },
            { value: 'expiring', label: `Ending soon${d ? ` (${d.counts.expiring})` : ''}` },
            { value: 'expired', label: `Ended${d ? ` (${d.counts.expired})` : ''}` },
          ]}
        />
        <Field label="Ending within">
          <Select value={within} onChange={(e) => setWithin(e.target.value)} disabled={show === 'expired'}>
            <option value="">{d ? `The widest window (${d.within} days)` : 'The widest window'}</option>
            {(d?.windows || []).map((w) => <option key={w} value={w}>{w} days</option>)}
          </Select>
        </Field>
        <Field label="Words">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Asset number, serial, brand" aria-label="Search the warranty list" className="pl-9" />
          </div>
        </Field>
      </div>
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
        <Panel><Empty title="No warranty to watch" icon={<Search className="h-6 w-6" />}>{show === 'expired' ? 'No asset has an ended warranty.' : 'No asset has a warranty ending in this window.'}</Empty></Panel>
      ) : (
        <>
          <TableOrCards
            id="hrms-assets-warranty"
            label="Warranties"
            rows={d.items}
            columns={columns}
            onOpen={(a) => go(`/hrms/assets/inventory?asset=${a.id}`)}
            openLabel={(a) => `${a.tag}: ${a.name}, ${warrantyText(a.warranty)}: open`}
            card={(a) => (
              <>
                <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{a.tag}</b><StatusBadge status={a.status} label={a.statusLabel} /></span>
                <b className="wrap-anywhere text-[14px]">{a.name}</b>
                <span className="text-xs text-dim">Warranty ends {fmtDay(a.warrantyExpiry)} · {warrantyText(a.warranty)}</span>
                <span className="text-xs text-faint">{a.assignedTo ? `Held by ${who(a.assignedTo)}` : 'Not held'}</span>
              </>
            )}
          />
          {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
        </>
      )}
    </div>
  )
}

// ---------- Replacement plan ----------

type Reason = '' | 'past_useful_life' | 'poor_condition' | 'repeated_repairs' | 'repair_cost'
const REASON_LABEL: Record<Exclude<Reason, ''>, string> = {
  past_useful_life: 'Past its useful life',
  poor_condition: 'In poor condition',
  repeated_repairs: 'Repaired many times',
  repair_cost: 'Repairs cost a lot',
}

/** Which assets to think of replacing, with the reasons in words. An estimate for planning, not a decision. */
export function PlanTab({ scope }: { scope: Scope }) {
  const go = useNavigate()
  const [reason, setReason] = useState<Reason>('')
  const [page, setPage] = usePage(JSON.stringify([reason, scope]))
  const list = useQuery({
    queryKey: ['hrms', 'assets', 'plan', { reason, page, ...scope }],
    queryFn: () => api<Listed<ReplacementPlan>>(`/hrms/assets/replacement-plan${qs({ reason, page, ...scope })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const columns: Column<PlanItem>[] = [
    { key: 'tag', header: 'Asset no.', fixed: true, cell: (a) => <b className="whitespace-nowrap">{a.tag}</b> },
    { key: 'asset', header: 'Asset', fixed: true, cell: (a) => <span className="block min-w-0"><b className="block wrap-anywhere font-semibold">{a.name}</b><small className="text-xs text-faint">{a.categoryLabel}</small></span> },
    { key: 'cond', header: 'Condition', cell: (a) => <ConditionBadge condition={a.condition} label={a.conditionLabel} /> },
    { key: 'why', header: 'Why it is listed', cell: (a) => <ul className="space-y-0.5 text-[13px]">{a.reasons.map((r) => <li key={r.key} className="wrap-anywhere">{r.text}</li>)}</ul> },
    { key: 'repairs', header: 'Finished repairs', cell: (a) => (a.repairs.count ? `${a.repairs.count} costing ${rupees(a.repairs.costPaise)}` : 'None') },
  ]
  return (
    <div className="space-y-4">
      <Callout tone="warn" title={<span className="flex items-center gap-2">Replacement plan <EstimateBadge /></span>}>
        {d?.note || 'A list to think about, not a decision: it shows which assets may need replacing and why. It is an estimate made from the useful life, the condition and the repairs.'}
      </Callout>
      {d && (
        <p className="text-xs text-dim">
          The rules, from the settings: repaired {d.thresholds.repeatRepairCount} or more times, or finished repairs costing {d.thresholds.repairCostPercent}% or more of the purchase value.
        </p>
      )}
      <Segmented
        className={SEG_TOUCH}
        label="Reason"
        value={reason}
        onChange={setReason}
        options={[
          { value: '', label: `All${d ? ` (${d.counts.total})` : ''}` },
          ...(Object.keys(REASON_LABEL) as Exclude<Reason, ''>[]).map((k) => ({ value: k, label: `${REASON_LABEL[k]}${d ? ` (${d.counts[k]})` : ''}` })),
        ]}
      />
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
        <Panel><Empty title="Nothing to replace yet" icon={<Search className="h-6 w-6" />}>No asset meets a reason to think of replacing it.</Empty></Panel>
      ) : (
        <>
          <TableOrCards
            id="hrms-assets-plan"
            label="Assets to think of replacing"
            rows={d.items}
            columns={columns}
            onOpen={(a) => go(`/hrms/assets/inventory?asset=${a.id}`)}
            openLabel={(a) => `${a.tag}: ${a.name}: open`}
            card={(a) => (
              <>
                <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{a.tag}</b><ConditionBadge condition={a.condition} label={a.conditionLabel} /></span>
                <b className="wrap-anywhere text-[14px]">{a.name}</b>
                <ul className="list-disc space-y-0.5 pl-4 text-xs text-dim">{a.reasons.map((r) => <li key={r.key} className="wrap-anywhere">{r.text}</li>)}</ul>
              </>
            )}
          />
          {d.truncated && <p className="text-xs text-warn">The register is very large: only the first assets were looked at. Choose a branch or a category to narrow it.</p>}
          {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
        </>
      )}
    </div>
  )
}

// ---------- Book value (an estimate) ----------

/**
 * Straight-line book value of the assets in use. It is an ESTIMATE for planning, never posted to the accounts: the tab, the totals and
 * the table say so.
 */
export function BookTab({ scope }: { scope: Scope }) {
  const go = useNavigate()
  const [page, setPage] = usePage(JSON.stringify(scope))
  const list = useQuery({
    queryKey: ['hrms', 'assets', 'book', { page, ...scope }],
    queryFn: () => api<Listed<BookValueReport>>(`/hrms/assets/book-value${qs({ page, ...scope })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const columns: Column<BookValueReport['items'][number]>[] = [
    { key: 'tag', header: 'Asset no.', fixed: true, cell: (a) => <b className="whitespace-nowrap">{a.tag}</b> },
    { key: 'asset', header: 'Asset', fixed: true, cell: (a) => <span className="block min-w-0"><b className="block wrap-anywhere font-semibold">{a.name}</b><small className="text-xs text-faint">{a.categoryLabel}</small></span> },
    { key: 'bought', header: 'Bought', cell: (a) => fmtDay(a.purchaseDate) },
    { key: 'cost', header: 'Purchase value', cell: (a) => rupees(a.bookValue.purchaseValuePaise) },
    { key: 'book', header: 'Estimated book value', cell: (a) => (a.bookValue.valuePaise === null ? <span className="text-faint" title={a.bookValue.reason}>Not estimated</span> : <b>{rupees(a.bookValue.valuePaise)}</b>) },
    { key: 'why', header: 'How', cell: (a) => <span className="text-xs text-dim">{a.bookValue.valuePaise === null ? a.bookValue.reason || '' : a.bookValue.fullyDepreciated ? 'Fully depreciated to its salvage value' : `${a.bookValue.usefulLifeYears} year life, ${a.bookValue.salvagePercent}% salvage`}</span> },
  ]
  return (
    <div className="space-y-4">
      <Callout tone="warn" title={<span className="flex items-center gap-2">Book value <EstimateBadge /></span>}>
        {d?.note || 'An estimate for planning: straight-line from the purchase value to the salvage value over the useful life. It is not posted to the accounts and is not accounting depreciation.'}
        {d && <> As of {fmtDay(d.asOf)}.</>}
      </Callout>
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : (
        <>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" role="group" aria-label="Estimated totals">
            <Figure label="Purchase value (estimated assets)" value={rupees(d.totals.purchasePaise)} />
            <Figure label="Estimated depreciation so far" value={rupees(d.totals.depreciationPaise)} />
            <Figure label="Estimated book value" value={rupees(d.totals.bookValuePaise)} tone="ok" />
            <Figure label={d.totals.notEstimated ? `Assets with an estimate (${d.totals.notEstimated} have no purchase date or value)` : 'Assets with an estimate'} value={`${d.totals.estimated} of ${d.totals.assets}`} tone={d.totals.notEstimated ? 'warn' : undefined} />
          </div>
          {d.byCategory.length > 0 && (
            <Panel title={<span className="flex items-center gap-2">By category <EstimateBadge /></span>} pad={false}>
              <div className="overflow-x-auto px-5 pb-5 md:px-6">
                <table className="w-full min-w-[30rem] text-left text-[13px]">
                  <caption className="sr-only">Estimated book value by category</caption>
                  <thead><tr className="text-xs text-faint"><th scope="col" className="py-1.5 pr-3">Category</th><th scope="col" className="pr-3">Assets</th><th scope="col" className="pr-3">Estimated</th><th scope="col" className="pr-3">Purchase value</th><th scope="col">Estimated book value</th></tr></thead>
                  <tbody>
                    {d.byCategory.map((c) => (
                      <tr key={c.key} className="border-t border-line"><th scope="row" className="py-1.5 pr-3 font-semibold">{c.label}</th><td className="pr-3">{c.assets}</td><td className="pr-3">{c.estimated}</td><td className="pr-3">{c.estimated ? rupees(c.purchasePaise) : <span className="text-faint">Not estimated</span>}</td><td className="font-bold">{c.estimated ? rupees(c.bookValuePaise) : <span className="font-normal text-faint">Not estimated</span>}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
          {!d.items.length ? <Panel><Empty title="No assets in use" icon={<Search className="h-6 w-6" />}>There is nothing to estimate yet.</Empty></Panel> : (
            <>
              <TableOrCards
                id="hrms-assets-book"
                label="Estimated book value of each asset"
                rows={d.items}
                columns={columns}
                onOpen={(a) => go(`/hrms/assets/inventory?asset=${a.id}`)}
                openLabel={(a) => `${a.tag}: ${a.name}, estimated book value ${rupees(a.bookValue.valuePaise)}: open`}
                card={(a) => (
                  <>
                    <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{a.tag}</b><EstimateBadge /></span>
                    <b className="wrap-anywhere text-[14px]">{a.name}</b>
                    <span className="text-xs text-dim">{a.bookValue.valuePaise === null ? `Not estimated: ${a.bookValue.reason || 'not enough is known'}` : `Estimated book value ${rupees(a.bookValue.valuePaise)}`}</span>
                    <span className="text-xs text-faint">{a.purchaseDate ? `Bought ${fmtDay(a.purchaseDate)}` : 'No purchase date'}{a.bookValue.purchaseValuePaise !== undefined ? ` for ${rupees(a.bookValue.purchaseValuePaise)}` : ''}</span>
                  </>
                )}
              />
              {d.truncated && <p className="text-xs text-warn">The register is very large: only the first assets were counted. Choose a branch or a category to narrow it.</p>}
              {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            </>
          )}
          <p className="text-xs text-faint">These figures are estimates for planning. The purchase value is shown for information and is never an amount to recover from anyone.</p>
        </>
      )}
    </div>
  )
}

// ---------- Condition ----------

/** How many assets of each category are in each condition (retired ones are out of use and not counted). */
export function ConditionTab({ scope }: { scope: Scope }) {
  const list = useQuery({
    queryKey: ['hrms', 'assets', 'condition', scope],
    queryFn: () => get<ConditionReport>(`/hrms/assets/condition-report${qs(scope)}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data
  return (
    <div className="space-y-4">
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.total ? (
        <Panel><Empty title="No assets to report on" icon={<Search className="h-6 w-6" />}>Register assets to see their condition here.</Empty></Panel>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" role="group" aria-label="Assets by condition">
            <Figure label="Assets in use" value={d.total} />
            {d.conditions.map((c) => <Figure key={c.key} label={c.label} value={d.totals[c.key] || 0} tone={c.key === 'poor' || c.key === 'damaged' ? ((d.totals[c.key] || 0) > 0 ? 'warn' : undefined) : undefined} />)}
          </div>
          <Panel title="By category" pad={false}>
            <div className="overflow-x-auto px-5 pb-5 md:px-6">
              <table className="w-full min-w-[32rem] text-left text-[13px]">
                <caption className="sr-only">Assets by category and condition</caption>
                <thead>
                  <tr className="text-xs text-faint">
                    <th scope="col" className="py-1.5 pr-3">Category</th>
                    <th scope="col" className="pr-3">Total</th>
                    {d.conditions.map((c) => <th key={c.key} scope="col" className="pr-3">{c.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {d.byCategory.map((c) => (
                    <tr key={c.key} className="border-t border-line">
                      <th scope="row" className="py-1.5 pr-3 font-semibold">{c.label}</th>
                      <td className="pr-3 font-bold">{c.total}</td>
                      {d.conditions.map((k) => <td key={k.key} className="pr-3">{c.byCondition[k.key] || 0}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <p className="text-xs text-dim">{d.needAttention ? `${plural(d.needAttention, 'asset')} in poor or damaged condition.` : 'No asset is in poor or damaged condition.'}</p>
        </>
      )}
    </div>
  )
}
