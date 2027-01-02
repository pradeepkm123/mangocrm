import { useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { FileText, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Field, Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import type { DocList } from '../docs/types'
import { useDebounced, usePage } from '../util'
import { LettersSheet } from './LettersSheet'
import type { ExitList, ExitRow, LetterState, LetterType, Listed } from './types'
import { Callout, ProgressBar, SEG_TOUCH, StatusBadge, TableOrCards } from './ui'
import { LETTER_LABEL, LETTER_STATE, LETTER_TYPES, fmtDay, plural, useParam, useUrlId, who } from './util'

const TABS = ['approved', 'completed'] as const
type Tab = (typeof TABS)[number]
const RANK: Record<LetterState['state'], number> = { missing: 0, revoked: 1, draft: 2, approved: 3, released: 4 }

/** What the vault knows about one letter of a case: found among the documents read, or not found among the first hundred (then the case says). */
type Found = LetterState['state'] | 'unknown'

/**
 * Relieving & Experience Letters (HR and the Super Admin only): the resignations that are approved (and the completed ones), with the state of each
 * of the two letters. The letters are made from an approved template as drafts, then approved by another person and released in Employee documents;
 * this page says where each one stands. The state here is read from the documents vault; the case's own panel is the one to trust when it matters.
 */
export default function LettersPage() {
  const [tab, setTab] = useParam<Tab>('status', TABS, 'approved')
  const [open, setOpen] = useUrlId('case')
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([tab, q]))
  const list = useQuery({
    queryKey: ['hrms', 'exit', 'letters', { tab, q, page }],
    queryFn: () => api<Listed<ExitList>>(`/hrms/exits${qs({ status: tab, q, page })}`),
    placeholderData: keepPreviousData,
  })
  // The letters of these people, from the documents vault: one read per kind of letter (the newest hundred), matched to each case below.
  const docs = useQuery({
    queryKey: ['hrms', 'exit', 'letter-docs'],
    queryFn: async () => {
      const [a, b] = await Promise.all(LETTER_TYPES.map((type) => api<Listed<DocList>>(`/hrms/documents${qs({ type, limit: 100 })}`)))
      return { relieving_letter: a, experience_certificate: b }
    },
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const counts = d?.counts
  const found = useMemo(() => {
    const out = new Map<string, Record<LetterType, Found>>()
    for (const r of d?.items || []) {
      const row = {} as Record<LetterType, Found>
      for (const t of LETTER_TYPES) {
        const res = docs.data?.[t]
        if (!res) { row[t] = 'unknown'; continue }
        const mine = res.data.items.filter((x) => x.userId === r.employee?.id && new Date(x.createdAt).getTime() >= new Date(r.recordedAt).getTime())
        const best = mine.sort((x, y) => RANK[y.status] - RANK[x.status])[0]
        row[t] = best ? best.status : res.meta.total > res.data.items.length ? 'unknown' : 'missing'
      }
      out.set(r.id, row)
    }
    return out
  }, [d, docs.data])

  const letterCell = (r: ExitRow, t: LetterType) => {
    const f = found.get(r.id)?.[t] ?? 'unknown'
    if (f === 'unknown') return <Badge tone="neutral">{docs.isLoading ? 'Reading…' : 'Open the case to see'}</Badge>
    const s = LETTER_STATE[f]
    return <Badge tone={s.tone}>{s.label}</Badge>
  }
  const columns: Column<ExitRow>[] = [
    { key: 'employee', header: 'Employee', fixed: true, cell: (r) => <span className="block min-w-0"><b className="block wrap-anywhere font-semibold">{r.employee?.name || 'A former employee'}</b><small className="text-xs text-faint">{[r.employee?.employeeCode, r.caseNo].filter(Boolean).join(' · ')}</small></span> },
    { key: 'last', header: 'Last working day', cell: (r) => fmtDay(r.lastWorkingDay) },
    { key: 'clearance', header: 'Clearance', cell: (r) => (r.clearance ? <ProgressBar p={r.clearance} compact /> : '—') },
    { key: 'relieving', header: 'Relieving letter', fixed: true, cell: (r) => letterCell(r, 'relieving_letter') },
    { key: 'experience', header: 'Experience certificate', fixed: true, cell: (r) => letterCell(r, 'experience_certificate') },
    { key: 'status', header: 'Case', cell: (r) => <StatusBadge status={r.status} label={r.statusLabel} /> },
  ]
  const words = (r: ExitRow) => LETTER_TYPES.map((t) => {
    const f = found.get(r.id)?.[t] ?? 'unknown'
    return `${LETTER_LABEL[t].toLowerCase()} ${f === 'unknown' ? 'not read' : LETTER_STATE[f].label.toLowerCase()}`
  }).join(', ')

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Relieving & Experience Letters"
        subtitle="Make the relieving letter and the experience certificate once the resignation is approved and the clearance is complete. Only HR and the Super Admin see this page."
      />
      <div className="space-y-4">
        <Callout title="How the letters are made">
          A letter is made as a draft from an approved template, with the last working day filled in from the case. Another HR person or the Super Admin then approves it, and it is released in Employee documents. Nothing is emailed or texted from this page; releasing a letter puts a "document is ready with HR" notice in the employee's own notifications in the app.
        </Callout>
        <Segmented
          className={SEG_TOUCH}
          tabs
          label="Cases"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'approved', label: `Approved${counts ? ` (${counts.approved})` : ''}` },
            { value: 'completed', label: `Completed${counts ? ` (${counts.completed})` : ''}` },
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, employee code or case number" aria-label="Search the cases" className="pl-9" maxLength={100} />
            </div>
          </Field>
        </div>
        {docs.error && <ErrorState error={docs.error} onRetry={() => void docs.refetch()} />}
        {list.error && !d ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !d ? <SkeletonRows rows={5} /> : !d.items.length ? (
          <Panel>
            <Empty title={q ? 'No case matches' : tab === 'approved' ? 'No approved resignation' : 'No completed exit'} icon={<FileText className="h-6 w-6" />} action={q ? <Button variant="secondary" onClick={() => setSearch('')}>Clear the search</Button> : undefined}>
              {q ? 'Try other words.' : tab === 'approved' ? 'Letters are made once the Super Admin has approved a resignation.' : 'Completed exits are listed here.'}
            </Empty>
          </Panel>
        ) : (
          <>
            <TableOrCards
              id="hrms-exit-letters"
              label="Cases and their letters"
              rows={d.items}
              columns={columns}
              onOpen={(r) => setOpen(r.id)}
              openLabel={(r) => `${r.employee?.name || 'A former employee'}, ${r.caseNo}, ${words(r)}: open the letters`}
              card={(r) => (
                <>
                  <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.caseNo}</b><StatusBadge status={r.status} label={r.statusLabel} /></span>
                  <b className="wrap-anywhere text-[14px]">{who(r.employee, 'A former employee')}</b>
                  <span className="flex flex-wrap items-center gap-1.5 text-xs text-dim">Relieving letter {letterCell(r, 'relieving_letter')}</span>
                  <span className="flex flex-wrap items-center gap-1.5 text-xs text-dim">Experience certificate {letterCell(r, 'experience_certificate')}</span>
                  {r.clearance && <ProgressBar p={r.clearance} />}
                </>
              )}
            />
            {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'case')} shown</p>
          </>
        )}
      </div>
      {open && <LettersSheet key={open} id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
