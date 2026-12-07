import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import { api, del, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { fmtDate, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Segmented, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Pagination, Panel } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../../shared'
import { statusTone } from '../BillingPage'
import { DateRange, SearchBox, Stat, money, refName, refreshBilling, type Range } from '../kit'
import type { Purchase, VendorPayment } from '../types'

type Meta = Page<Purchase>['meta'] & { amount: number; paid: number }

/** Purchase bills from vendors (stock in, input GST) and payments made to vendors. */
export default function PurchasesTab() {
  const [view, setView] = useState<'bills' | 'payments'>('bills')
  return (
    <div className="space-y-3">
      <Segmented
        value={view}
        onChange={setView}
        options={[
          { value: 'bills', label: 'Purchase bills' },
          { value: 'payments', label: 'Payments to vendors' },
        ]}
      />
      {view === 'bills' ? <Bills /> : <Payments />}
    </div>
  )
}

function Bills() {
  const can = useCan()
  const navigate = useNavigate()
  const [f, setF] = useState({ q: '', status: '', from: '', to: '', page: 1 })
  const list = useQuery({
    queryKey: ['billing', 'purchases', f],
    queryFn: () => api<{ data: Purchase[]; meta: Meta }>(`/billing/purchases${qs({ ...f, limit: 25 })}`),
    placeholderData: keepPreviousData,
  })
  const columns = useMemo<Column<Purchase>[]>(
    () => [
      { key: 'number', header: 'Number', fixed: true, cell: (p) => <div><b>{p.number}</b>{p.billNo && <span className="block text-xs text-dim">Bill {p.billNo}</span>}</div> },
      { key: 'date', header: 'Date', cell: (p) => fmtDate(p.date) },
      { key: 'vendor', header: 'Vendor', fixed: true, cell: (p) => <div className="min-w-0"><b className="block truncate">{p.vendorSnapshot?.name}</b><span className="block truncate text-xs text-dim">{p.vendorSnapshot?.gstin || p.vendorSnapshot?.state}</span></div> },
      { key: 'status', header: 'Status', cell: (p) => <Badge tone={statusTone(p.status)}>{p.status}</Badge> },
      { key: 'gst', header: 'Input GST', className: 'text-right', cell: (p) => <span className="tabular-nums text-dim">{inr(p.totals.cgst + p.totals.sgst + p.totals.igst)}</span>, hidden: true },
      { key: 'total', header: 'Total', className: 'text-right', cell: (p) => <b className="tabular-nums">{inr(p.totals.grandTotal)}</b> },
      { key: 'balance', header: 'Balance', className: 'text-right', cell: (p) => (p.balance > 0 && p.status !== 'Cancelled' ? <b className="tabular-nums text-warn">{inr(p.balance)}</b> : <span className="text-faint">—</span>) },
      { key: 'due', header: 'Due', cell: (p) => fmtDate(p.dueDate), hidden: true },
    ],
    [],
  )
  const m = list.data?.meta
  return (
    <>
      {m && (
        <div className="grid grid-cols-3 gap-3">
          <Stat label="Purchased" value={money(m.amount)} sub="Matching the filters, excluding cancelled" />
          <Stat label="Paid" value={money(m.paid)} tone="ok" />
          <Stat label="Balance" value={money(m.amount - m.paid)} tone={m.amount - m.paid > 0 ? 'warn' : undefined} />
        </div>
      )}
      <Panel>
        {list.error ? (
          <ErrorState error={list.error} onRetry={list.refetch} />
        ) : (
          <>
            <DataTable
              id="billing-purchases"
              rows={list.data?.data}
              columns={columns}
              loading={list.isLoading}
              onRowClick={(p) => navigate(`/billing/purchases/${p.id}`)}
              toolbar={
                <div className="flex w-full flex-wrap items-end gap-2">
                  <SearchBox value={f.q} onChange={(q) => setF({ ...f, q, page: 1 })} placeholder="Search number, bill no. or vendor…" />
                  <Field label="Status" className="w-40">
                    <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value, page: 1 })}>
                      <option value="">Any status</option>
                      {['Unpaid', 'Partially Paid', 'Paid', 'Cancelled'].map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </Select>
                  </Field>
                  <DateRange allowAll value={f.from ? { from: f.from, to: f.to } : { from: '', to: '' }} onChange={(r: Range) => setF({ ...f, from: r.from, to: r.from ? r.to : '', page: 1 })} />
                  {can('purchases.create') && (
                    <Link to="/billing/purchases/new" className={buttonClass()}>
                      <Plus className="h-4 w-4" /> New purchase
                    </Link>
                  )}
                </div>
              }
              empty={<Empty title="No purchases found">Record supplier bills here: stock comes in and input GST is tracked.</Empty>}
            />
            {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(page) => setF({ ...f, page })} />}
          </>
        )}
      </Panel>
    </>
  )
}

function Payments() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [f, setF] = useState({ from: '', to: '', page: 1 })
  const list = useQuery({ queryKey: ['billing', 'vendor-payments', f], queryFn: () => api<Page<VendorPayment>>(`/billing/vendor-payments${qs({ ...f, limit: 25 })}`), placeholderData: keepPreviousData })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/billing/vendor-payments/${id}`),
    onSuccess: () => {
      toast.success('Payment deleted')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  const columns: Column<VendorPayment>[] = [
    { key: 'date', header: 'Date', cell: (p) => fmtDate(p.paidAt) },
    { key: 'vendor', header: 'Vendor', fixed: true, cell: (p) => <b>{refName(p.vendorId)}</b> },
    { key: 'bill', header: 'Against', cell: (p) => (p.purchaseId && typeof p.purchaseId === 'object' ? <Link className="font-semibold text-accent hover:underline" to={`/billing/purchases/${p.purchaseId.id}`} onClick={(e) => e.stopPropagation()}>{p.purchaseId.number}</Link> : <span className="text-dim">On account</span>) },
    { key: 'mode', header: 'Mode', cell: (p) => [p.mode, p.reference].filter(Boolean).join(' · ') },
    { key: 'account', header: 'Paid from', cell: (p) => refName(p.accountId) || '—' },
    { key: 'amount', header: 'Amount', className: 'text-right', cell: (p) => <b className="tabular-nums">{money(p.amount)}</b> },
    ...(can('purchases.edit')
      ? [
          {
            key: 'x',
            header: '',
            fixed: true,
            cell: (p: VendorPayment) => (
              <Button
                size="icon"
                variant="ghost"
                aria-label="Delete payment"
                onClick={async (e) => {
                  e.stopPropagation()
                  if ((await confirm({ title: 'Delete this payment?', body: 'The bill balance and the account balance will be restored.', confirm: 'Delete', danger: true })).ok) remove.mutate(p.id)
                }}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            ),
          },
        ]
      : []),
  ]
  return (
    <Panel>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : (
        <>
          <DataTable
            id="billing-vendor-payments"
            rows={list.data?.data}
            columns={columns}
            loading={list.isLoading}
            toolbar={<DateRange allowAll value={f.from ? { from: f.from, to: f.to } : { from: '', to: '' }} onChange={(r) => setF({ from: r.from, to: r.from ? r.to : '', page: 1 })} />}
            empty={<Empty title="No payments to vendors yet">Pay a bill from its page, or pay a vendor on account from the Vendors tab.</Empty>}
          />
          {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(page) => setF({ ...f, page })} />}
        </>
      )}
    </Panel>
  )
}
