import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { HandCoins, Search, Settings2 } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Field, Input, Segmented } from '@/components/ui/form'
import { Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Figure } from '../ui'
import { useDebounced, usePage } from '../util'
import { ReadyCases } from './ReadyCases'
import { SettingsSheet } from './SettingsSheet'
import { SettlementSheet } from './SettlementSheet'
import type { Listed, SettlementList, SettlementRow, Status } from './types'
import { Callout, SEG_TOUCH, StatusBadge, TableOrCards } from './ui'
import { STATUS_TABS, closedUnpaid, fmtDay, plural, rowStatusLabel, useParam, useSettlementMeta, useUrlId, who } from './util'

type Tab = (typeof STATUS_TABS)[number]

/**
 * Full & Final Settlement (HR and the Super Admin only): the settlements of leavers, where each stands, and the approved resignations that can have
 * one started. The list carries no amounts (the server gives none); the amounts are in the settlement panel, which opens from a row or from a link in
 * a notification (?settlement=<id>). Every count, date and status is the server's: this page shows them and does not work them out.
 */
export default function SettlementsPage() {
  const [tab, setTab] = useParam<Tab>('status', STATUS_TABS, 'all')
  const [open, setOpen] = useUrlId('settlement')
  const [search, setSearch] = useState('')
  const [settings, setSettings] = useState(false)
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([tab, q]))
  const list = useQuery({
    queryKey: ['hrms', 'settlement', 'list', { tab, q, page }],
    queryFn: () => api<Listed<SettlementList>>(`/hrms/settlements${qs({ status: tab === 'all' ? '' : tab, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  // The tabs count what the words typed in the search match; the figures above count every settlement, whatever is typed.
  const c = d?.counts
  const g = useSettlementMeta().data?.counts
  const statusLabel = (s: Status) => d?.statuses.find((x) => x.key === s)?.label || s
  const filtered = Boolean(q || tab !== 'all')
  const clear = () => { setTab('all'); setSearch('') }
  // A panel opened by an address, or by a button that is gone once its settlement exists (Start the settlement), has nothing to give focus back to: it goes to the chosen status tab, a steady control next to the list, and the page does not move.
  const closePanel = () => {
    setOpen(null)
    setTimeout(() => {
      const on = document.activeElement
      if (!on || on === document.body) document.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus({ preventScroll: true })
    }, 120)
  }

  const columns: Column<SettlementRow>[] = [
    { key: 'no', header: 'Settlement', fixed: true, cell: (r) => <span className="block min-w-0"><b className="block">{r.settlementNo}</b><small className="text-xs text-dim">{r.caseNo}{r.sample ? ' · Sample data' : ''}</small></span> },
    { key: 'employee', header: 'Employee', fixed: true, cell: (r) => <span className="block min-w-0"><b className="block wrap-anywhere font-semibold">{r.employee?.name || 'A former employee'}</b><small className="text-xs text-dim">{[r.employee?.employeeCode, r.employee?.title].filter(Boolean).join(' · ')}</small></span> },
    { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} label={rowStatusLabel(r)} /> },
    { key: 'last', header: 'Last working day', cell: (r) => fmtDay(r.lastDay) },
    { key: 'confirmed', header: 'Confirmations', cell: (r) => `${r.confirmations.done} of ${r.confirmations.of}` },
    { key: 'prepared', header: 'Prepared by', cell: (r) => <span className="wrap-anywhere">{r.preparedBy?.name || '—'}</span> },
    { key: 'paid', header: 'Paid or closed on', cell: (r) => fmtDay(r.paidOn) },
  ]

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Full & Final Settlement"
        subtitle="Work out what a leaver is owed and what they owe, check every line against its source, confirm it in three steps, have it approved, record the payment and keep the statement. Only HR and the Super Admin see these pages."
        actions={<Button variant="secondary" onClick={() => setSettings(true)}><Settings2 className="h-4 w-4" aria-hidden /> Settings</Button>}
      />
      <div className="space-y-4">
        <Callout title="Private to HR and the Super Admin">
          The employee has no page for their own settlement and is told nothing. The only thing that reaches them is the release of the statement: when HR releases it from Employee Documents, they are told in the app that a document is ready with HR. HR and the Super Admin are told in the app; nothing here is sent by email, text or WhatsApp. MangoFlo records the payment and does not move money. The figures come from MangoFlo’s records and are not legal advice: deductions and benefits must be checked against the contract, the law and the company policy.
        </Callout>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" role="group" aria-label="Settlement counts">
          <Figure label="Drafts" value={g ? g.draft : '…'} />
          <Figure label="Waiting for HR approval" value={g ? g.verified : '…'} tone={g?.verified ? 'warn' : undefined} />
          <Figure label="Waiting for the Super Admin" value={g ? g.hr_approved : '…'} tone={g?.hr_approved ? 'warn' : undefined} />
          <Figure label="Waiting for payment" value={g ? g.approved : '…'} tone={g?.approved ? 'warn' : undefined} />
          <Figure label="Paid" value={g ? g.paid : '…'} />
        </div>

        <ReadyCases onOpen={setOpen} />

        <Segmented
          className={SEG_TOUCH}
          tabs
          label="Status"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'all', label: `All${c ? ` (${c.all})` : ''}` },
            ...STATUS_TABS.filter((s): s is Status => s !== 'all').map((s) => ({ value: s as Tab, label: `${statusLabel(s)}${c ? ` (${c[s]})` : ''}` })),
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, code or number" aria-label="Search the settlements" className="pl-9" maxLength={100} />
            </div>
          </Field>
        </div>
        {list.error && !d ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
          <Panel>
            {!filtered && c?.all === 0 ? (
              <Empty title="No settlement has been started yet" icon={<HandCoins className="h-6 w-6" />}>
                When a resignation is approved, start its settlement from the list above. Until then, open Resignations to record, review and approve one.
              </Empty>
            ) : (
              <Empty title="No settlement matches" icon={<Search className="h-6 w-6" />} action={filtered ? <Button variant="secondary" onClick={clear}>Clear the filters</Button> : undefined}>
                {filtered ? 'Try another status or other words.' : 'Nothing is in this group.'}
              </Empty>
            )}
          </Panel>
        ) : (
          <>
            <TableOrCards
              id="hrms-settlements"
              label="Settlements"
              rows={d.items}
              columns={columns}
              onOpen={(r) => setOpen(r.id)}
              openLabel={(r) => `${r.settlementNo}, ${r.employee?.name || 'a former employee'}, ${rowStatusLabel(r)}, ${r.confirmations.done} of ${r.confirmations.of} confirmed: open`}
              card={(r) => (
                <>
                  <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.settlementNo}</b><StatusBadge status={r.status} label={rowStatusLabel(r)} />{r.sample && <small className="text-xs text-dim">Sample data</small>}</span>
                  <b className="wrap-anywhere text-[14px]">{who(r.employee, 'A former employee')}</b>
                  <span className="text-xs text-dim">Last working day {fmtDay(r.lastDay)} · {r.confirmations.done} of {r.confirmations.of} confirmed{r.paidOn ? ` · ${closedUnpaid(r) ? 'closed' : 'paid'} on ${fmtDay(r.paidOn)}` : ''}</span>
                </>
              )}
            />
            {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'settlement')} shown</p>
          </>
        )}
      </div>
      {open && <SettlementSheet key={open} id={open} onClose={closePanel} />}
      {settings && <SettingsSheet onClose={() => setSettings(false)} />}
    </div>
  )
}
