import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, qs } from '@/lib/api'
import type { Page, Payment } from '@/lib/types'
import { addDays, fmtDateTime, inr, ymd } from '@/lib/utils'
import { Input, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel } from '@/components/ui/misc'

type R = Page<Payment> & { meta: Page<Payment>['meta'] & { byMode: { _id: string; total: number; n: number }[] } }
const ref = <T,>(v: unknown) => (v && typeof v === 'object' ? (v as T) : null)

export default function PaymentsPage() {
  const [from, setFrom] = useState(addDays(ymd(), -30))
  const [to, setTo] = useState(ymd())
  const [mode, setMode] = useState('')
  const [page, setPage] = useState(1)
  const params = { from: `${from}T00:00:00+05:30`, to: `${addDays(to, 1)}T00:00:00+05:30`, mode, page, limit: 25 }
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['payments', params], queryFn: () => api<R>(`/payments${qs(params)}`), placeholderData: keepPreviousData })
  const total = data?.meta.byMode.reduce((a, m) => a + m.total, 0) || 0
  const columns = useMemo<Column<Payment>[]>(
    () => [
      { key: 'when', header: 'Received', cell: (p) => fmtDateTime(p.receivedAt) },
      { key: 'customer', header: 'Customer', fixed: true, cell: (p) => { const c = ref<{ id: string; name: string; phone?: string }>(p.customerId); return c ? <Link onClick={(e) => e.stopPropagation()} className="font-bold hover:text-accent" to={`/customers/${c.id}`}>{c.name}</Link> : '—' } },
      { key: 'for', header: 'Against', cell: (p) => { const d = ref<{ id: string; number: string }>(p.docId); const s = ref<{ id: string; ticketNo: number }>(p.serviceId); return d ? <Link className="text-accent" to={`/billing/${d.id}`}>{d.number}</Link> : s ? <Link className="text-accent" to={`/services/${s.id}`}>Ticket #{s.ticketNo}</Link> : '—' } },
      { key: 'mode', header: 'Mode', cell: (p) => <Badge>{p.mode}</Badge> },
      { key: 'ref', header: 'Reference', cell: (p) => p.reference || '—' },
      { key: 'by', header: 'Received by', cell: (p) => ref<{ name: string }>(p.receivedBy)?.name || '—', hidden: true },
      { key: 'amount', header: 'Amount', fixed: true, className: 'text-right', cell: (p) => <b className="tabular-nums text-ok">{inr(p.amount, { decimals: true })}</b> },
    ],
    [],
  )
  return (
    <div className="page-in">
      <PageHeader kicker="Payments" title="Payments received" subtitle={data ? `${inr(total)} from ${data.meta.total} payment(s) in this period` : undefined} />
      {data && data.meta.byMode.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {data.meta.byMode.map((m) => (
            <div key={m._id} className="rounded-2xl border border-line bg-surface px-4 py-2.5 shadow-panel">
              <p className="text-xs font-bold text-dim">{m._id} · {m.n}</p>
              <p className="text-lg font-extrabold tabular-nums">{inr(m.total)}</p>
            </div>
          ))}
        </div>
      )}
      <Panel>
        {error ? <ErrorState error={error} onRetry={refetch} /> : (
          <>
            <DataTable
              id="payments"
              rows={data?.data}
              columns={columns}
              loading={isLoading}
              toolbar={<>
                <Input type="date" className="w-auto" value={from} max={to} onChange={(e) => { setFrom(e.target.value); setPage(1) }} aria-label="From" />
                <span className="text-faint">→</span>
                <Input type="date" className="w-auto" value={to} min={from} onChange={(e) => { setTo(e.target.value); setPage(1) }} aria-label="To" />
                <Select className="w-auto" value={mode} onChange={(e) => { setMode(e.target.value); setPage(1) }} aria-label="Mode">
                  <option value="">All modes</option>
                  {['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'].map((m) => <option key={m}>{m}</option>)}
                </Select>
              </>}
              empty={<Empty title="No payments in this period" />}
            />
            {data && <Pagination page={data.meta.page} pages={data.meta.pages} total={data.meta.total} onPage={setPage} />}
          </>
        )}
      </Panel>
    </div>
  )
}
