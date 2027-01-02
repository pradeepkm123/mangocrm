import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Archive, ExternalLink, Loader2, Search, X } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { fmtBytes } from '@/lib/files'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/form'
import { Empty, ErrorState, Pagination, SkeletonRows } from '@/components/ui/misc'
import { BlockedLink, FileIcon, FilterField, WRAP } from './ui'
import { extOf, fmtDay, groupOf, parseRupees, rupeesText, useKey, useOldMeta, useOpenFile, when } from './util'
import type { ArchiveRow, KindKey, Listed } from './types'

/**
 * The archive: the papers Finance filed, found by what was typed when they were filed (kind, party, date, reference, amount). A paper is
 * opened through the audited opener, never from a link kept on the page.
 */
const LIMIT = 25

type Filters = { q: string; kind: KindKey | ''; party: string; reference: string; from: string; to: string; amount: string }
const NONE: Filters = { q: '', kind: '', party: '', reference: '', from: '', to: '', amount: '' }

export function ArchiveTab() {
  const key = useKey()
  const meta = useOldMeta().data
  const opener = useOpenFile()
  const [f, setF] = useState<Filters>(NONE)
  const [d, setD] = useState<Filters>(NONE)
  const [page, setPage] = useState(1)

  // What is typed is searched for a moment after the last key.
  useEffect(() => {
    const t = setTimeout(() => setD(f), 300)
    return () => clearTimeout(t)
  }, [f])
  const set = (p: Partial<Filters>) => {
    setF((x) => ({ ...x, ...p }))
    setPage(1)
  }
  const amount = parseRupees(d.amount)
  const typed = parseRupees(f.amount)
  const amountError = typed.ok ? '' : typed.error
  const filtered = Object.values(f).some(Boolean)

  const list = useQuery({
    queryKey: key('archive', d.q, d.kind, d.party, d.reference, d.from, d.to, amount.ok ? amount.text : 'bad', page),
    queryFn: () => api<Listed<ArchiveRow>>(`/old-data/archive${qs({ q: d.q.trim(), kind: d.kind, party: d.party.trim(), reference: d.reference.trim(), from: d.from, to: d.to, amount: amount.ok ? amount.text : undefined, page, limit: LIMIT })}`),
    enabled: amount.ok,
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.data

  const openBtn = (r: ArchiveRow) => (
    <Button variant="secondary" size="sm" aria-label={`Open ${r.name}`} onClick={() => opener.open(r.uploadId, r.fileId)}>
      {opener.busy === r.fileId ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ExternalLink className="h-4 w-4" aria-hidden />} Open
    </Button>
  )

  return (
    <div className="space-y-4">
      <h2 id="od-archive-heading" tabIndex={-1} className="text-[17px] font-extrabold tracking-tight outline-none">Archive of filed papers</h2>
      <p className="-mt-2 text-[13px] text-dim">PDFs, pictures and other papers that were filed with their details typed in. Search by what was typed: nothing is read from the files themselves.</p>

      <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <FilterField label="Search" className="sm:col-span-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dim" aria-hidden />
            <Input aria-label="Search the archive" className="pl-9" value={f.q} maxLength={100} onChange={(e) => set({ q: e.target.value })} placeholder="Party, reference or note…" />
          </div>
        </FilterField>
        <FilterField label="Kind">
          <Select aria-label="Kind" value={f.kind} onChange={(e) => set({ kind: e.target.value as KindKey | '' })}>
            <option value="">Every kind</option>
            {meta?.kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
          </Select>
        </FilterField>
        <FilterField label="Exact amount (₹)" error={amountError}>
          <Input aria-label="Exact amount (₹)" inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: e.target.value })} placeholder="e.g. 15000.50" aria-invalid={Boolean(amountError)} />
        </FilterField>
        <FilterField label="Party">
          <Input aria-label="Party" value={f.party} maxLength={100} onChange={(e) => set({ party: e.target.value })} placeholder="Name on the paper" />
        </FilterField>
        <FilterField label="Reference">
          <Input aria-label="Reference" value={f.reference} maxLength={100} onChange={(e) => set({ reference: e.target.value })} placeholder="Reference number" />
        </FilterField>
        <FilterField label="Dated from">
          <Input type="date" aria-label="Dated from" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} />
        </FilterField>
        <FilterField label="Dated up to">
          <Input type="date" aria-label="Dated up to" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} />
        </FilterField>
      </div>
      {filtered && (
        <Button variant="ghost" size="sm" onClick={() => { setF(NONE); setD(NONE); setPage(1) }}>
          <X className="h-4 w-4" aria-hidden /> Clear the filters
        </Button>
      )}

      {opener.blocked && <BlockedLink link={opener.blocked} onClose={opener.clearBlocked} />}

      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !amount.ok ? null : !rows ? (
        <SkeletonRows rows={4} />
      ) : !rows.length ? (
        <Empty icon={<Archive className="h-6 w-6" />} title={filtered ? 'No filed paper matches' : 'Nothing has been filed yet'}>
          {filtered ? 'Change or clear the filters to see the others.' : 'Open an upload in the Inbox and file a paper with its date, party, amount and reference. It is found here.'}
        </Empty>
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-2xl border border-line md:block">
            <table className="w-full border-collapse text-left text-[13px]" aria-label="Filed papers" aria-busy={list.isFetching}>
              <thead className="bg-s2 text-[11px] font-extrabold uppercase tracking-wider text-dim">
                <tr>
                  <th scope="col" className="px-3 py-2.5">Paper</th>
                  <th scope="col" className="px-3 py-2.5">Date</th>
                  <th scope="col" className="px-3 py-2.5">Party</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Amount</th>
                  <th scope="col" className="px-3 py-2.5">Reference</th>
                  <th scope="col" className="px-3 py-2.5">Filed</th>
                  <th scope="col" className="px-3 py-2.5"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody className="bg-surface">
                {rows.map((r) => (
                  <tr key={`${r.uploadId}:${r.fileId}`} className="border-t border-line align-top">
                    <td className="max-w-64 px-3 py-2.5">
                      <span className="flex items-start gap-2">
                        <FileIcon meta={meta} name={r.name} className="mt-0.5 h-4 w-4" />
                        <span className="min-w-0">
                          <b className={cn('block', WRAP)}>{r.name}</b>
                          <span className="text-xs text-dim">{r.kindLabel} · {groupOf(meta, r.ext || extOf(r.name)) || 'File'} · {fmtBytes(r.size)}</span>
                        </span>
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">{fmtDay(r.docDate)}</td>
                    <td className={cn('max-w-48 px-3 py-2.5', WRAP)}>{r.linkedName || r.partyName || '—'}{r.linkedName && r.partyName && r.partyName !== r.linkedName ? <span className="block text-xs text-dim">{r.partyName}</span> : null}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{rupeesText(r.amount)}</td>
                    <td className={cn('max-w-40 px-3 py-2.5', WRAP)}>{r.reference || '—'}</td>
                    <td className="px-3 py-2.5 text-xs text-dim">{r.filedBy || '—'}<span className="block">{when(r.filedAt)}</span></td>
                    <td className="px-3 py-2.5 text-right">{openBtn(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-2 md:hidden" aria-label="Filed papers">
            {rows.map((r) => (
              <li key={`${r.uploadId}:${r.fileId}`} className="rounded-2xl border border-card-line bg-surface p-3 shadow-panel">
                <span className="flex items-start gap-2">
                  <FileIcon meta={meta} name={r.name} className="mt-0.5 h-4 w-4" />
                  <b className={cn('min-w-0 flex-1 text-[13.5px]', WRAP)}>{r.name}</b>
                </span>
                <p className="mt-0.5 text-xs text-dim">{r.kindLabel} · {fmtBytes(r.size)}</p>
                <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[13px]">
                  <div><dt className="text-[11px] font-bold uppercase tracking-wider text-dim">Date</dt><dd>{fmtDay(r.docDate)}</dd></div>
                  <div><dt className="text-[11px] font-bold uppercase tracking-wider text-dim">Amount</dt><dd className="tabular-nums">{rupeesText(r.amount)}</dd></div>
                  <div className="min-w-0"><dt className="text-[11px] font-bold uppercase tracking-wider text-dim">Party</dt><dd className={WRAP}>{r.linkedName || r.partyName || '—'}</dd></div>
                  <div className="min-w-0"><dt className="text-[11px] font-bold uppercase tracking-wider text-dim">Reference</dt><dd className={WRAP}>{r.reference || '—'}</dd></div>
                </dl>
                <div className="mt-2">{openBtn(r)}</div>
              </li>
            ))}
          </ul>
          <Pagination page={list.data!.meta.page} pages={list.data!.meta.pages} total={list.data!.meta.total} onPage={setPage} />
        </>
      )}
    </div>
  )
}
