import { useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Truck } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { fmtDate, inr, inrShort, ymd } from '@/lib/utils'
import { Sheet } from '@/components/ui/dialog'
import { Field, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Empty, ErrorState, KV, Pagination, Panel } from '@/components/ui/misc'
import { DateRange, ExportButton, SearchBox, Stat, type Range } from '../../billing/kit'
import { KEY, count, groupText, type Dispatch, type Dispatches } from '../types'

type Sort = 'newest' | 'oldest' | 'value' | 'units'
type Filters = { q: string; customer: string; salesPerson: string; range: Range; sort: Sort; page: number }
const START: Filters = { q: '', customer: '', salesPerson: '', range: { from: '', to: ymd() }, sort: 'newest', page: 1 }

const Barcodes = ({ list, max = 1 }: { list: string[]; max?: number }) =>
  !list.length ? (
    <span className="text-faint">—</span>
  ) : (
    <span className="whitespace-nowrap font-mono text-xs">
      {list.slice(0, max).join(', ')}
      {list.length > max && <span className="ml-1 font-sans font-semibold text-accent">+{list.length - max} more</span>}
    </span>
  )

/** One dispatch line in full, with every barcode on it. */
function DispatchSheet({ d, onClose }: { d: Dispatch | null; onClose: () => void }) {
  return (
    <Sheet open={!!d} onOpenChange={(v) => !v && onClose()} title={d ? `Invoice ${d.invoiceNumber || '—'}` : ''} description={d ? `Dispatched ${fmtDate(d.dispatchDate)}` : undefined}>
      {d && (
        <div className="space-y-5">
          <dl className="grid grid-cols-2 gap-4">
            <KV k="Customer" v={d.customerName} />
            <KV k="Phone" v={d.phone} />
            <KV k="GSTIN" v={d.gstNo} />
            <KV k="Email" v={d.email} />
            <div className="col-span-2">
              <KV k="Address" v={<span className="whitespace-normal">{d.customerAddress || '—'}</span>} />
            </div>
            <KV k="Store" v={d.storeName} />
            <KV k="Sales person" v={d.salesPerson} />
            <KV k="Model" v={d.model} />
            <KV k="Group" v={groupText(d.subCategory, d.category)} />
            <KV k="Quantity" v={count(d.quantity)} />
            <KV k="Price" v={inr(d.price, { decimals: true })} />
            <KV k="Value" v={inr(d.value, { decimals: true })} />
            <KV k="Status" v={d.status} />
          </dl>
          {!d.quantity && <p className="rounded-xl bg-warn-d px-3 py-2 text-[13px] text-warn">This line has no quantity, so its value is the price once.</p>}
          <section>
            <h4 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-faint">
              Barcodes · {d.barcodes.length}
            </h4>
            {d.barcodes.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {d.barcodes.map((b, i) => (
                  <li key={`${b}-${i}`} className="rounded-lg bg-s2 px-2 py-1 font-mono text-xs">
                    {b}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-dim">No barcodes on this line.</p>
            )}
          </section>
        </div>
      )}
    </Sheet>
  )
}

/** The inventory software's invoices & dispatches: totals for the filter, the list, details and CSV export. */
export default function DispatchesTab() {
  const [f, setF] = useState<Filters>(START)
  const [open, setOpen] = useState<Dispatch | null>(null)
  const set = (patch: Partial<Filters>) => setF((x) => ({ ...x, ...patch, page: patch.page ?? 1 }))
  const filter = { q: f.q, customer: f.customer, salesPerson: f.salesPerson, from: f.range.from, to: f.range.to, sort: f.sort }
  const q = useQuery({
    queryKey: [KEY, 'dispatches', f],
    queryFn: () => get<Dispatches>(`/warehouse/dispatches${qs({ ...filter, page: f.page, limit: 25 })}`),
    placeholderData: keepPreviousData,
    retry: false,
  })
  const d = q.data
  const t = d?.totals
  const pages = d ? Math.max(1, Math.ceil(d.total / d.limit)) : 1
  const filtered = f.q || f.customer || f.salesPerson || f.range.from

  const columns = useMemo<Column<Dispatch>[]>(
    () => [
      {
        key: 'invoice',
        header: 'Invoice',
        fixed: true,
        cell: (r) => (
          <div className="min-w-0">
            <b className="block whitespace-nowrap">{r.invoiceNumber || '—'}</b>
            <span className="block whitespace-nowrap text-xs text-dim">{fmtDate(r.dispatchDate)}</span>
          </div>
        ),
      },
      {
        key: 'customer',
        header: 'Customer',
        cell: (r) => (
          <div className="min-w-0 max-w-64">
            <b className="block truncate">{r.customerName || '—'}</b>
            <span className="block truncate text-xs text-dim">{[r.phone, r.gstNo].filter(Boolean).join(' · ') || ' '}</span>
          </div>
        ),
      },
      { key: 'store', header: 'Store', cell: (r) => <span className="whitespace-nowrap text-dim">{r.storeName || '—'}</span> },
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
      {
        key: 'qty',
        header: 'Qty',
        className: 'text-right',
        cell: (r) => <span className={r.quantity ? 'tabular-nums' : 'tabular-nums text-warn'}>{count(r.quantity)}</span>,
      },
      { key: 'price', header: 'Price', className: 'text-right', cell: (r) => <span className="whitespace-nowrap tabular-nums">{inr(r.price)}</span> },
      { key: 'value', header: 'Value', className: 'text-right', cell: (r) => <b className="whitespace-nowrap tabular-nums">{inr(r.value)}</b> },
      { key: 'person', header: 'Sales person', cell: (r) => <span className="whitespace-nowrap">{r.salesPerson || '—'}</span> },
      { key: 'barcodes', header: 'Barcodes', cell: (r) => <Barcodes list={r.barcodes} /> },
    ],
    [],
  )

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Invoice lines" value={t ? count(t.invoices) : '–'} sub={filtered ? 'For these filters' : 'All dispatches'} />
        <Stat label="Value" value={t ? inrShort(t.value) : '–'} sub={t ? inr(t.value) : ' '} />
        <Stat label="Units" value={t ? count(t.units) : '–'} sub="Quantity dispatched" />
        <Stat label="Customers" value={t ? count(t.customers) : '–'} sub="Different customers" />
      </div>
      <Panel>
        {q.error ? (
          <ErrorState error={q.error} onRetry={q.refetch} />
        ) : (
          <>
            <DataTable
              id="warehouse-dispatches"
              rows={d?.items}
              columns={columns}
              loading={q.isLoading}
              onRowClick={setOpen}
              toolbar={
                <div className="flex w-full flex-col gap-2">
                  <div className="flex flex-wrap items-end gap-2">
                    <SearchBox value={f.q} onChange={(v) => set({ q: v })} placeholder="Search invoice, customer, model, barcode…" />
                    <Select value={f.sort} onChange={(e) => set({ sort: e.target.value as Sort })} aria-label="Sort" className="w-40">
                      <option value="newest">Newest first</option>
                      <option value="oldest">Oldest first</option>
                      <option value="value">Highest value</option>
                      <option value="units">Most units</option>
                    </Select>
                    <ExportButton path={`/warehouse/dispatches/export${qs(filter)}`} filename={`dispatches-${ymd()}.csv`} label="Export CSV" />
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label="Customer" className="w-52">
                      <Select value={f.customer} onChange={(e) => set({ customer: e.target.value })} aria-label="Customer">
                        <option value="">All customers</option>
                        {d?.customers.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} · {c.count}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Sales person" className="w-44">
                      <Select value={f.salesPerson} onChange={(e) => set({ salesPerson: e.target.value })} aria-label="Sales person">
                        <option value="">Everyone</option>
                        {d?.salesPeople.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} · {c.count}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <DateRange value={f.range} onChange={(range) => set({ range })} allowAll />
                  </div>
                </div>
              }
              empty={
                <Empty title={filtered ? 'No dispatch matches these filters' : 'No dispatches in the inventory software'} icon={<Truck className="h-6 w-6" />}>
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
      <DispatchSheet d={open} onClose={() => setOpen(null)} />
    </div>
  )
}
