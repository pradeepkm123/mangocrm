import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { AlertTriangle, ChartColumn } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { fmtDate, inr, inrShort, ymd } from '@/lib/utils'
import { Field, Segmented, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Pagination, Panel } from '@/components/ui/misc'
import { DateRange, ExportButton, Stat, type Range } from '../../billing/kit'
import { KEY, count, type Report, type ReportKind, type ReportRow } from '../types'

const KINDS: { value: ReportKind; label: string; about: string; file: string }[] = [
  { value: 'inward', label: 'Inward', about: 'Stock taken in at the warehouse', file: 'inward' },
  { value: 'outward', label: 'Outward', about: 'Dispatches from the warehouse to customers and stores', file: 'outward' },
  { value: 'sales', label: 'Store sales', about: 'What the warehouse accounts sold on to their customers', file: 'store-sales' },
]
type Filters = { range: Range; brand: string; category: string; page: number }
const START: Filters = { range: { from: '', to: ymd() }, brand: '', category: '', page: 1 }

function Table({ kind }: { kind: ReportKind }) {
  const [f, setF] = useState<Filters>(START)
  const set = (patch: Partial<Filters>) => setF((x) => ({ ...x, ...patch, page: patch.page ?? 1 }))
  const filter = { from: f.range.from, to: f.range.to, brand: f.brand, category: f.category }
  const q = useQuery({
    queryKey: [KEY, 'report', kind, f],
    queryFn: () => get<Report>(`/warehouse/reports/${kind}${qs({ ...filter, page: f.page, limit: 25 })}`),
    placeholderData: keepPreviousData,
    retry: false,
  })
  const d = q.data
  const t = d?.totals
  const pages = d ? Math.max(1, Math.ceil(d.total / d.limit)) : 1
  const meta = KINDS.find((k) => k.value === kind)!
  const inward = kind === 'inward'
  const filtered = f.range.from || f.brand || f.category

  const columns = useMemo<Column<ReportRow>[]>(
    () => [
      { key: 'at', header: 'Date', fixed: true, cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.at)}</span> },
      { key: 'location', header: inward ? 'Location' : 'Store', cell: (r) => <span className="whitespace-nowrap text-dim">{r.location || '—'}</span> },
      ...(inward
        ? []
        : [
            { key: 'party', header: 'Customer', cell: (r: ReportRow) => <span className="block max-w-56 truncate">{r.party || '—'}</span> },
            { key: 'ref', header: kind === 'outward' ? 'Invoice' : 'Reference', cell: (r: ReportRow) => <span className="whitespace-nowrap">{r.ref || '—'}</span> },
          ]),
      { key: 'brand', header: 'Brand', cell: (r) => <span className="whitespace-nowrap">{r.brand || '—'}</span> },
      {
        key: 'model',
        header: 'Model',
        cell: (r) => (
          <div className="min-w-0">
            <b className="block whitespace-nowrap">{r.model || '—'}</b>
            <span className="block whitespace-nowrap text-xs text-dim">{r.subCategory || r.category}</span>
          </div>
        ),
      },
      { key: 'category', header: 'Category', hidden: true, cell: (r) => <span className="whitespace-nowrap">{r.category || '—'}</span> },
      {
        key: 'qty',
        header: 'Qty',
        className: 'text-right',
        cell: (r) =>
          r.odd ? (
            <span className="inline-flex flex-col items-end">
              <span className="tabular-nums text-faint line-through">{count(r.quantity)}</span>
              <Badge tone="warn">Check quantity</Badge>
            </span>
          ) : (
            <span className="tabular-nums">{count(r.quantity)}</span>
          ),
      },
      ...(inward ? [{ key: 'stock', header: 'Stock', className: 'text-right', cell: (r: ReportRow) => <span className="tabular-nums text-dim">{r.stock == null ? '—' : count(r.stock)}</span> }] : []),
      { key: 'price', header: 'Price', className: 'text-right', cell: (r) => <span className="whitespace-nowrap tabular-nums">{inr(r.price)}</span> },
      { key: 'value', header: 'Value', className: 'text-right', cell: (r) => (r.value == null ? <span className="text-faint">—</span> : <b className="whitespace-nowrap tabular-nums">{inr(r.value)}</b>) },
      ...(inward ? [] : [{ key: 'person', header: 'Sales person', cell: (r: ReportRow) => <span className="whitespace-nowrap">{r.person || '—'}</span> }]),
    ],
    [inward, kind],
  )

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Stat label="Entries" value={t ? count(t.entries) : '–'} sub={meta.about} />
        <Stat label="Quantity" value={t ? count(t.quantity) : '–'} sub={t?.left ? `${t.left} entr${t.left === 1 ? 'y' : 'ies'} left out` : 'Units in all'} tone={t?.left ? 'warn' : undefined} />
        <Stat label="Value" value={t ? inrShort(t.value) : '–'} sub={t ? inr(t.value) : ' '} className="col-span-2 lg:col-span-1" />
      </div>
      {!!t?.left && d && (
        <div className="flex gap-2 rounded-2xl border border-warn/30 bg-warn-d px-4 py-3 text-[13px]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-hidden />
          <div className="min-w-0">
            <p>
              {t.left === 1 ? 'One entry has' : `${t.left} entries have`} a quantity over 10 lakh, which looks like a scanning or typing mistake in the inventory software. {t.left === 1 ? 'It is' : 'They are'} left out of the quantity and value above and marked “Check quantity” below.
            </p>
            <p className="mt-1 text-dim">{d.odd.map((r) => `${r.model || 'No model'} (${fmtDate(r.at)}, quantity ${count(r.quantity)})`).join(' · ')}</p>
          </div>
        </div>
      )}
      <Panel>
        {q.error ? (
          <ErrorState error={q.error} onRetry={q.refetch} />
        ) : (
          <>
            <DataTable
              id={`warehouse-report-${kind}`}
              rows={d?.items}
              columns={columns}
              loading={q.isLoading}
              toolbar={
                <div className="flex w-full flex-wrap items-end gap-2">
                  <DateRange value={f.range} onChange={(range) => set({ range })} allowAll />
                  <Field label="Brand" className="w-44">
                    <Select value={f.brand} onChange={(e) => set({ brand: e.target.value })} aria-label="Brand">
                      <option value="">All brands</option>
                      {d?.brands.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Category" className="w-44">
                    <Select value={f.category} onChange={(e) => set({ category: e.target.value })} aria-label="Category">
                      <option value="">All categories</option>
                      {d?.categories.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <ExportButton path={`/warehouse/reports/${kind}/export${qs(filter)}`} filename={`${meta.file}-${ymd()}.csv`} label="Export CSV" />
                </div>
              }
              empty={
                <Empty title={filtered ? 'Nothing matches these filters' : `No ${meta.label.toLowerCase()} entries in the inventory software`} icon={<ChartColumn className="h-6 w-6" />}>
                  {filtered && (
                    <button type="button" className="text-accent underline" onClick={() => setF({ ...START, range: { from: '', to: ymd() } })}>
                      Clear the filters
                    </button>
                  )}
                </Empty>
              }
            />
            {d && <Pagination page={d.page} pages={pages} total={d.total} onPage={(page) => set({ page })} />}
          </>
        )}
      </Panel>
    </div>
  )
}

const kindOf = (s: string | null): ReportKind | null => KINDS.find((k) => k.value === s)?.value ?? null

/** Inward, outward and store-sales reports from the inventory software (`?report=sales` opens one, as Help links do). */
export default function ReportsTab() {
  const [sp] = useSearchParams()
  const linked = kindOf(sp.get('report'))
  const [kind, setKind] = useState<ReportKind>(linked || 'inward')
  // Another link while the tab is open: show that report instead.
  const [seen, setSeen] = useState(linked)
  if (linked !== seen) {
    setSeen(linked)
    if (linked) setKind(linked)
  }
  return (
    <div className="space-y-4">
      <Segmented label="Report" value={kind} onChange={setKind} options={KINDS.map((k) => ({ value: k.value, label: k.label }))} />
      <Table key={kind} kind={kind} />
    </div>
  )
}
