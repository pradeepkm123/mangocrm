import { useEffect, useRef, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Download, Library, Loader2, Search, Undo2, X } from 'lucide-react'
import { ApiError, api, del, download, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Input, Segmented, Select } from '@/components/ui/form'
import { Empty, ErrorState, Pagination, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { Callout, FilterField, WRAP } from './ui'
import { useFocusTarget } from './hooks'
import { fmtDay, plural, refreshOld, rupeesText, useKey, useOldMeta, useSingle } from './util'
import type { Listed, RecordRow, Sums } from './types'

/**
 * The register of old records: the invoices, payment receipts and ledger lines read in from spreadsheets. It is READ ONLY and is not the live
 * books: no invoice, payment, stock level, GST filing, customer balance or account changes because of it. Every total on this page is
 * added up by the server over everything the filters match, never over the rows on screen. An import can be undone as a whole.
 */
const LIMIT = 50

type RegKind = 'invoice' | 'receipt' | 'ledger'
type Extra = { totals: Sums; byKind: Record<RegKind, Sums> }
type Filters = { kind: RegKind | 'all'; q: string; number: string; from: string; to: string; sort: 'date' | '-date' }
const NONE: Filters = { kind: 'all', q: '', number: '', from: '', to: '', sort: '-date' }

function Money({ sums, kind }: { sums: Sums; kind: RegKind | 'all' }) {
  if (kind === 'ledger') return <>debit {rupeesText(sums.debit)} · credit {rupeesText(sums.credit)}</>
  if (kind === 'all') return <>amount {rupeesText(sums.amount)} · debit {rupeesText(sums.debit)} · credit {rupeesText(sums.credit)}</>
  return <>{rupeesText(sums.amount)}</>
}

export function RecordsTab({ batchId, onBatch }: { batchId: string | null; onBatch: (id: string | null) => void }) {
  const qc = useQueryClient()
  const key = useKey()
  const confirm = useConfirm()
  const meta = useOldMeta().data
  const [f, setF] = useState<Filters>(NONE)
  const [d, setD] = useState<Filters>(NONE)
  const [page, setPage] = useState(1)
  const [exporting, setExporting] = useState(false)
  const exportRunning = useRef(false)
  const heading = useFocusTarget<HTMLHeadingElement>()

  useEffect(() => {
    const t = setTimeout(() => setD(f), 300)
    return () => clearTimeout(t)
  }, [f])
  const set = (p: Partial<Filters>) => {
    setF((x) => ({ ...x, ...p }))
    setPage(1)
  }
  const filters = { kind: d.kind === 'all' ? undefined : d.kind, q: d.q.trim(), number: d.number.trim(), from: d.from, to: d.to, batchId: batchId || undefined }
  const filtered = f.kind !== 'all' || f.q || f.number || f.from || f.to

  const list = useQuery({
    queryKey: key('records', filters.kind, filters.q, filters.number, filters.from, filters.to, filters.batchId, d.sort, page),
    queryFn: () => api<Listed<RecordRow, Extra>>(`/old-data/records${qs({ ...filters, sort: d.sort, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.data
  const totals = list.data?.meta.totals
  const byKind = list.data?.meta.byKind
  const regKinds = (meta?.kinds.filter((k) => k.reads === 'register') || []) as { key: RegKind; label: string }[]

  const exportCsv = async () => {
    if (exportRunning.current) return
    exportRunning.current = true
    setExporting(true)
    try {
      await download(`/old-data/records/export${qs({ ...filters })}`, 'old-records.csv')
      toast.success('The register was downloaded')
    } catch (e) {
      errMsg(e)
    } finally {
      exportRunning.current = false
      setExporting(false)
    }
  }

  const undo = useMutation({
    mutationFn: (v: { uploadId: string; batch: string }) => del(`/old-data/${v.uploadId}/import/${v.batch}`),
    onSuccess: () => {
      toast.success('The import was taken back out of the register')
      onBatch(null)
      refreshOld(qc)
      heading.focus()
    },
    onError: (e) => {
      errMsg(e)
      refreshOld(qc)
      if (e instanceof ApiError && e.status === 409) onBatch(null)
    },
  })
  const undoOnce = useSingle(undo.mutateAsync)
  const askUndo = async () => {
    const uploadId = rows?.[0]?.uploadId
    if (!uploadId || !batchId) return
    const r = await confirm({
      title: 'Undo this import?',
      body: `All ${plural(list.data?.meta.total ?? 0, 'record')} it added leave the register. The same spreadsheet can be read in again. Nothing in the live books changes either way.`,
      confirm: 'Undo the import',
      danger: true,
    })
    if (r.ok) undoOnce({ uploadId, batch: batchId })
  }

  const kindCards = (k: RegKind) => (byKind ? byKind[k] : undefined)

  return (
    <div className="space-y-4">
      <h2 ref={heading.ref} id="od-records-heading" tabIndex={-1} className="text-[17px] font-extrabold tracking-tight outline-none">Old records</h2>
      <Callout tone="info" title="A read-only register, not your live books">
        {meta?.liveBooks || 'The register of old records is read only. It never changes the live invoices, payments, stock, GST filings, customer balances or accounts.'}
      </Callout>

      {batchId && (
        <Callout tone="warn" role="status" title="Showing one import only">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-[14rem] flex-1">These are the records one spreadsheet added. You can take the whole import back out of the register.</span>
            <Button variant="secondary" size="sm" onClick={() => onBatch(null)}>Show all records</Button>
            {!!rows?.length && (
              <Button variant="secondary" size="sm" className={cn(undo.isPending && 'opacity-80')} aria-busy={undo.isPending} onClick={askUndo}>
                {undo.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Undo2 className="h-4 w-4" aria-hidden />} Undo this import
              </Button>
            )}
          </div>
        </Callout>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented<RegKind | 'all'>
          label="Kind of record"
          value={f.kind}
          onChange={(k) => set({ kind: k })}
          options={[{ value: 'all', label: 'All' }, ...regKinds.map((k) => ({ value: k.key, label: k.label }))]}
        />
        <Button variant="secondary" size="sm" className={cn(exporting && 'opacity-80')} aria-busy={exporting} onClick={exportCsv}>
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />} Download as CSV
        </Button>
      </div>

      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <FilterField label="Search" className="sm:col-span-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dim" aria-hidden />
            <Input aria-label="Search the register" className="pl-9" value={f.q} maxLength={100} onChange={(e) => set({ q: e.target.value })} placeholder="Party, number or description…" />
          </div>
        </FilterField>
        <FilterField label="Number">
          <Input aria-label="Number" value={f.number} maxLength={100} onChange={(e) => set({ number: e.target.value })} placeholder="Invoice or voucher number" />
        </FilterField>
        <FilterField label="Dated from">
          <Input type="date" aria-label="Dated from" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} />
        </FilterField>
        <FilterField label="Dated up to">
          <Input type="date" aria-label="Dated up to" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} />
        </FilterField>
        <FilterField label="Order">
          <Select aria-label="Order" value={f.sort} onChange={(e) => set({ sort: e.target.value as Filters['sort'] })}>
            <option value="-date">Newest first</option>
            <option value="date">Oldest first</option>
          </Select>
        </FilterField>
      </div>
      {filtered && (
        <Button variant="ghost" size="sm" onClick={() => { setF(NONE); setD(NONE); setPage(1) }}>
          <X className="h-4 w-4" aria-hidden /> Clear the filters
        </Button>
      )}

      {totals && byKind && (
        <section aria-label="Totals of what the filters match" className="rounded-2xl border border-line bg-s2 p-3">
          <p className="text-[11px] font-bold uppercase tracking-wider text-dim">Everything that matches the filters, added up by the server</p>
          <p className="mt-0.5 text-[14px] font-extrabold">
            <span data-testid="records-count">{totals.count.toLocaleString('en-IN')}</span> {totals.count === 1 ? 'record' : 'records'}
            {d.kind === 'all' ? null : <> · <span data-testid="records-sum"><Money sums={totals} kind={d.kind} /></span></>}
          </p>
          {d.kind === 'all' && (
            <dl className="mt-2 grid gap-2 sm:grid-cols-3">
              {regKinds.map((k) => {
                const s = kindCards(k.key)
                return (
                  <div key={k.key} className="rounded-xl bg-surface px-3 py-2">
                    <dt className="text-[11px] font-bold uppercase tracking-wider text-dim">{k.label}</dt>
                    <dd className="text-[13px]">
                      <b>{(s?.count ?? 0).toLocaleString('en-IN')}</b> · {s ? <Money sums={s} kind={k.key} /> : '—'}
                    </dd>
                  </div>
                )
              })}
            </dl>
          )}
          {!totals.exact && <p className="mt-2 text-xs font-semibold text-warn">These totals are too large to be exact.</p>}
        </section>
      )}

      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !rows ? (
        <SkeletonRows rows={4} />
      ) : !rows.length ? (
        <Empty icon={<Library className="h-6 w-6" />} title={batchId ? 'This import has nothing in the register now' : filtered ? 'No old record matches' : 'The register is empty'}>
          {batchId ? 'It was taken back out.' : filtered ? 'Change or clear the filters to see the others.' : 'Open an upload of invoices, payment receipts or a ledger in the Inbox, and read its spreadsheet in.'}
        </Empty>
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-2xl border border-line md:block">
            <table className="w-full border-collapse text-left text-[13px]" aria-label="Old records" aria-busy={list.isFetching}>
              <thead className="bg-s2 text-[11px] font-extrabold uppercase tracking-wider text-dim">
                <tr>
                  <th scope="col" className="px-3 py-2.5">Date</th>
                  <th scope="col" className="px-3 py-2.5">Kind</th>
                  <th scope="col" className="px-3 py-2.5">Number</th>
                  <th scope="col" className="px-3 py-2.5">Party</th>
                  <th scope="col" className="px-3 py-2.5">Description</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Amount</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Debit</th>
                  <th scope="col" className="px-3 py-2.5 text-right">Credit</th>
                  <th scope="col" className="px-3 py-2.5">Status</th>
                  {!batchId && <th scope="col" className="px-3 py-2.5"><span className="sr-only">Its import</span></th>}
                </tr>
              </thead>
              <tbody className="bg-surface">
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-line align-top">
                    <td className="whitespace-nowrap px-3 py-2.5">{fmtDay(r.date)}</td>
                    <td className="px-3 py-2.5">{r.kindLabel}</td>
                    <td className={cn('max-w-36 px-3 py-2.5', WRAP)}>{r.number || '—'}</td>
                    <td className={cn('max-w-44 px-3 py-2.5', WRAP)}>{r.partyName || '—'}</td>
                    <td className={cn('max-w-56 px-3 py-2.5', WRAP)}>{r.description || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{rupeesText(r.amount)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{rupeesText(r.debit)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{rupeesText(r.credit)}</td>
                    <td className={cn('max-w-28 px-3 py-2.5', WRAP)}>{r.status || '—'}</td>
                    {!batchId && (
                      <td className="px-3 py-2">
                        <Button variant="ghost" size="sm" aria-label={`Show only the import of ${r.kindLabel} row ${r.row ?? ''}`} onClick={() => onBatch(r.batchId)}>This import</Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-2 md:hidden" aria-label="Old records">
            {rows.map((r) => (
              <li key={r.id} className="rounded-2xl border border-card-line bg-surface p-3 shadow-panel">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <b className="text-[13.5px]">{fmtDay(r.date)}</b>
                  <span className="text-xs text-dim">{r.kindLabel}</span>
                </div>
                <p className={cn('mt-1 text-[13px]', WRAP)}>{[r.number, r.partyName].filter(Boolean).join(' · ') || '—'}</p>
                {r.description && <p className={cn('text-xs text-dim', WRAP)}>{r.description}</p>}
                <p className="mt-1 text-[13px] tabular-nums">
                  {r.amount !== null && <>Amount {rupeesText(r.amount)} </>}
                  {r.debit !== null && <>Debit {rupeesText(r.debit)} </>}
                  {r.credit !== null && <>Credit {rupeesText(r.credit)}</>}
                  {r.status ? <span className={cn('block text-xs text-dim', WRAP)}>{r.status}</span> : null}
                </p>
                {!batchId && (
                  <Button variant="ghost" size="sm" className="mt-1" aria-label={`Show only the import of ${r.kindLabel} row ${r.row ?? ''}`} onClick={() => onBatch(r.batchId)}>This import</Button>
                )}
              </li>
            ))}
          </ul>
          <Pagination page={list.data!.meta.page} pages={list.data!.meta.pages} total={list.data!.meta.total} onPage={setPage} />
        </>
      )}
    </div>
  )
}
