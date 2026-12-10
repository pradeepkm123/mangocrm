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
import { Segmented } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Pagination, Panel } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../../shared'
import { statusTone } from '../BillingPage'
import { DateRange, SearchBox, money, refName, refreshBilling } from '../kit'
import { VendorPayDialog } from '../VendorPayDialog'
import type { VendorPayment } from '../types'
import { PURCHASE_STATUSES, PURCHASE_TABS, type ListPage, type ListPurchase } from '../doclist/config'
import { useListState } from '../doclist/useListState'
import { StatusTabs } from '../doclist/StatusTabs'
import { FilterChips, FilterPanel } from '../doclist/FilterPanel'
import { ListFooter } from '../doclist/ListFooter'
import { AmountCell, DateCell, DueNote, NumberCell, PartyCell, PeriodSelect } from '../doclist/cells'
import { PurchaseRowActions } from '../doclist/RowActions'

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

/** Under the status badge: how late an unpaid bill is, or when it is due. */
function PurchaseStatus({ p }: { p: ListPurchase }) {
  const payable = p.status === 'Unpaid' || p.status === 'Partially Paid'
  return (
    <div className="whitespace-nowrap">
      <Badge tone={statusTone(p.status)}>{p.status}</Badge>
      {payable && <DueNote due={p.dueDate} />}
    </div>
  )
}

function Bills() {
  const can = useCan()
  const navigate = useNavigate()
  const { s, set, range, custom, panelCount } = useListState()
  const show = PURCHASE_TABS.some((t) => t.key === s.show) ? s.show : 'all'
  const params = { q: s.q, from: range.from, to: range.to, tab: show, amountMin: s.amountMin, amountMax: s.amountMax, status: s.status, number: s.number, vendor: s.party }
  const list = useQuery({
    queryKey: ['billing', 'purchases', 'list', params, s.sort, s.page],
    queryFn: () => api<ListPage<ListPurchase>>(`/billing/purchases${qs({ ...params, sort: s.sort, page: s.page, limit: 25, summary: 'true' })}`),
    placeholderData: keepPreviousData,
  })
  const [paying, setPaying] = useState<ListPurchase | null>(null)
  const columns = useMemo<Column<ListPurchase>[]>(
    () => [
      { key: 'amount', header: 'Amount', sort: 'amount', fixed: true, className: 'text-right', cell: (p) => <AmountCell total={p.totals.grandTotal} due={p.status === 'Cancelled' ? undefined : p.balance} /> },
      { key: 'status', header: 'Status', sort: 'status', cell: (p) => <PurchaseStatus p={p} /> },
      { key: 'number', header: 'Bill #', sort: 'number', fixed: true, cell: (p) => <NumberCell number={p.number} sub={p.billNo ? `Vendor bill ${p.billNo}` : undefined} by={p.createdByName} /> },
      { key: 'vendor', header: 'Vendor', sort: 'vendor', fixed: true, cell: (p) => <PartyCell name={p.vendorSnapshot?.name} phone={p.vendorSnapshot?.phone} /> },
      { key: 'date', header: 'Date', sort: 'date', cell: (p) => <DateCell date={p.date} createdAt={p.createdAt} /> },
      { key: 'gstin', header: 'GSTIN', hidden: true, cell: (p) => <span className="text-dim">{p.vendorSnapshot?.gstin || '—'}</span> },
      { key: 'gst', header: 'Input GST', className: 'text-right', cell: (p) => <span className="tabular-nums text-dim">{inr(p.totals.cgst + p.totals.sgst + p.totals.igst)}</span>, hidden: true },
      { key: 'due', header: 'Due date', cell: (p) => fmtDate(p.dueDate), hidden: true },
      { key: 'actions', header: <span className="sr-only">Actions</span>, fixed: true, className: 'text-right', cell: (p) => <PurchaseRowActions p={p} onPay={setPaying} /> },
    ],
    [setPaying],
  )
  const meta = list.data?.meta
  const sums = meta?.sums || {}
  const narrowed = !!(s.q || panelCount || show !== 'all')
  const create = can('purchases.create') ? (
    <Link to="/billing/purchases/new" className={buttonClass()}>
      <Plus className="h-4 w-4" /> Create purchase
    </Link>
  ) : undefined
  return (
    <Panel>
      <StatusTabs label="Purchases by status" tabs={PURCHASE_TABS} value={show} counts={meta?.tabs} onChange={(k) => set({ show: k })} />
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : (
        <>
          <FilterChips value={s} onChange={set} party="Vendor" />
          <DataTable
            id="billing-list-purchases"
            rows={list.data?.data}
            columns={columns}
            loading={list.isLoading}
            sort={s.sort || '-date'}
            onSort={(v) => set({ sort: v === '-date' ? '' : v })}
            onRowClick={(p) => navigate(`/billing/purchases/${p.id}`)}
            toolbar={
              <div className="flex w-full flex-wrap items-center gap-2">
                <SearchBox value={s.q} onChange={(q) => set({ q })} placeholder="Search number, vendor or phone…" />
                <PeriodSelect value={s.period} custom={custom} onChange={(period) => set({ period, from: '', to: '' })} />
                <FilterPanel value={s} onApply={(f) => set(f)} statuses={PURCHASE_STATUSES} party="Vendor" count={panelCount} />
                {create}
              </div>
            }
            empty={
              <Empty title="No purchases here." action={create}>
                {narrowed ? 'Nothing matches this tab, search, period and filters.' : 'Record supplier bills here: stock comes in and input GST is tracked.'}
              </Empty>
            }
          />
          <ListFooter
            pills={[
              { label: 'Total', value: sums.total || 0 },
              { label: 'Paid', value: sums.paid || 0, tone: 'ok' },
              { label: 'Due', value: sums.due || 0, tone: sums.due ? 'warn' : undefined },
            ]}
            meta={meta}
            onPage={(page) => set({ page })}
          />
        </>
      )}
      <VendorPayDialog open={!!paying} onOpenChange={(o) => !o && setPaying(null)} purchaseId={paying?.id} vendorName={paying?.vendorSnapshot?.name} max={paying?.balance} />
    </Panel>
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
