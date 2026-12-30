import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, Plus, ShieldAlert, X } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
import { DOC_LABEL, type DocType } from '@/lib/types'
import { fmtDate, fmtDateTime, inr, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Textarea } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Panel } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../../shared'
import { statusTone } from '../BillingPage'
import { ExportButton, SearchBox, money, refreshBilling } from '../kit'
import { PaymentDialog } from '../PaymentDialog'
import type { CreditApproval } from '../types'
import { DOC_PLURAL, DOC_STATUSES, DOC_TABS, deliveryOf, type ListDoc, type ListPage } from '../doclist/config'
import { useListState } from '../doclist/useListState'
import { StatusTabs } from '../doclist/StatusTabs'
import { FilterChips, FilterPanel } from '../doclist/FilterPanel'
import { ListFooter, type Pill } from '../doclist/ListFooter'
import { AmountCell, DateCell, DueNote, NumberCell, PartyCell, PeriodSelect } from '../doclist/cells'
import { DocRowActions } from '../doclist/RowActions'

const PAYABLE = ['Unpaid', 'Partially Paid']

/** Under the status badge: how late an unpaid invoice is, or until when a quotation holds. */
function StatusCell({ d }: { d: ListDoc }) {
  return (
    <div className="whitespace-nowrap">
      <Badge tone={statusTone(d.status)}>{d.status}</Badge>
      {d.type === 'invoice' && PAYABLE.includes(d.status) ? (
        <DueNote due={d.dueDate} />
      ) : d.type === 'quotation' && d.status === 'Sent' && d.validUntil ? (
        <span className="mt-0.5 block text-xs text-faint">Valid till {fmtDate(d.validUntil)}</span>
      ) : null}
    </div>
  )
}

/**
 * One document type's list: status tabs with live counts, search, period, the filter panel,
 * sortable columns, row actions, and the totals of everything in view under it.
 */
export default function DocsTab({ type }: { type: DocType }) {
  const [sp] = useSearchParams()
  const navigate = useNavigate()
  const can = useCan()
  const { s, set, range, custom, panelCount } = useListState()
  const tabs = DOC_TABS[type]
  const show = tabs.some((t) => t.key === s.show) ? s.show : 'all'
  const withDelivery = type === 'invoice' || type === 'challan'
  const params = {
    type,
    q: s.q,
    from: range.from,
    to: range.to,
    tab: show,
    amountMin: s.amountMin,
    amountMax: s.amountMax,
    status: s.status,
    number: s.number,
    customer: s.party,
    delivery: withDelivery ? s.delivery : '',
  }
  const docs = useQuery({
    queryKey: ['billing', 'docs', type, 'list', params, s.sort, s.page],
    queryFn: () => api<ListPage<ListDoc>>(`/billing/docs${qs({ ...params, sort: s.sort, page: s.page, limit: 25, summary: 'true' })}`),
    placeholderData: keepPreviousData,
  })
  const [approvals, setApprovals] = useState(sp.get('approvals') === '1')
  const [paying, setPaying] = useState<ListDoc | null>(null)
  const label = DOC_LABEL[type].toLowerCase()

  const columns = useMemo<Column<ListDoc>[]>(
    () => [
      { key: 'amount', header: 'Amount', sort: 'amount', fixed: true, className: 'text-right', cell: (d) => <AmountCell total={d.totals.grandTotal} due={d.type === 'invoice' && PAYABLE.includes(d.status) ? d.balance : undefined} /> },
      { key: 'status', header: 'Status', sort: 'status', cell: (d) => <StatusCell d={d} /> },
      { key: 'number', header: 'Bill #', sort: 'number', fixed: true, cell: (d) => <NumberCell number={d.number} by={d.createdByName} delivery={d.type === 'invoice' || d.type === 'challan' ? deliveryOf(d.delivery) : null} /> },
      { key: 'customer', header: 'Customer', sort: 'customer', fixed: true, cell: (d) => <PartyCell name={d.customerSnapshot?.name} phone={d.customerSnapshot?.phone} /> },
      { key: 'date', header: 'Date', sort: 'date', cell: (d) => <DateCell date={d.date} createdAt={d.createdAt} /> },
      { key: 'gstin', header: 'GSTIN', hidden: true, cell: (d) => <span className="text-dim">{d.customerSnapshot?.gstin || '—'}</span> },
      { key: 'tax', header: 'GST', hidden: true, className: 'text-right', cell: (d) => <span className="tabular-nums text-dim">{inr(d.totals.cgst + d.totals.sgst + d.totals.igst)}</span> },
      { key: 'due', header: type === 'quotation' ? 'Valid till' : 'Due date', hidden: true, cell: (d) => fmtDate(d.dueDate || d.validUntil) },
      { key: 'actions', header: <span className="sr-only">Actions</span>, fixed: true, className: 'text-right', cell: (d) => <DocRowActions d={d} onPay={setPaying} /> },
    ],
    [type, setPaying],
  )

  const meta = docs.data?.meta
  const sums = meta?.sums || {}
  const pills: Pill[] =
    type === 'invoice'
      ? [
          { label: 'Total', value: sums.total || 0 },
          { label: 'Received', value: sums.received || 0, tone: 'ok' },
          { label: 'Due', value: sums.due || 0, tone: sums.due ? 'warn' : undefined },
        ]
      : type === 'credit_note'
        ? [{ label: 'Total', value: sums.total || 0 }]
        : [
            { label: 'Total', value: sums.total || 0 },
            { label: 'Closed', value: sums.closed || 0, tone: 'ok' },
          ]
  const narrowed = !!(s.q || panelCount || show !== 'all')
  const create = can('billing.create') ? (
    <Button onClick={() => navigate(`/billing/new?type=${type}`)}>
      <Plus className="h-4 w-4" /> Create {label}
    </Button>
  ) : undefined

  return (
    <>
      {type === 'invoice' && <ApprovalsBanner open={approvals} onOpenChange={setApprovals} />}
      <Panel>
        <StatusTabs label={`${DOC_LABEL[type]}s by status`} tabs={tabs} value={show} counts={meta?.tabs} onChange={(k) => set({ show: k })} />
        {docs.error ? (
          <ErrorState error={docs.error} onRetry={docs.refetch} />
        ) : (
          <>
            <FilterChips value={s} onChange={set} party="Customer" />
            <DataTable
              id={`billing-list-${type}`}
              rows={docs.data?.data}
              columns={columns}
              loading={docs.isLoading}
              sort={s.sort || '-date'}
              onSort={(v) => set({ sort: v === '-date' ? '' : v })}
              onRowClick={(d) => navigate(`/billing/${d.id}`)}
              toolbar={
                <div className="flex w-full flex-wrap items-center gap-2">
                  <SearchBox value={s.q} onChange={(q) => set({ q })} placeholder="Search number, customer or phone…" />
                  <PeriodSelect value={s.period} custom={custom} onChange={(period) => set({ period, from: '', to: '' })} />
                  <FilterPanel value={s} onApply={(f) => set(f)} statuses={DOC_STATUSES[type]} party="Customer" withDelivery={withDelivery} count={panelCount} />
                  {can('billing.export') && <ExportButton path={`/billing/export${qs(params)}`} filename={`${type}-${ymd()}.csv`} />}
                  {create}
                </div>
              }
              empty={
                <Empty title={`No ${DOC_PLURAL[type]} here.`} action={create}>
                  {narrowed ? 'Nothing matches this tab, search, period and filters.' : `There are no ${DOC_PLURAL[type]} in this period yet.`}
                </Empty>
              }
            />
            <ListFooter pills={pills} meta={meta} onPage={(page) => set({ page })} />
          </>
        )}
      </Panel>
      <PaymentDialog open={!!paying} onOpenChange={(o) => !o && setPaying(null)} docId={paying?.id} max={paying?.balance ?? 0} partyId={typeof paying?.customerId === 'string' ? paying.customerId : undefined} />
    </>
  )
}

/** Credit approvals: approvers decide pending requests; others see the status of their own. */
function ApprovalsBanner({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const approver = can('billing.approve')
  const list = useQuery({ queryKey: ['billing', 'approvals'], queryFn: () => get<CreditApproval[]>('/billing/credit-approvals') })
  const pending = (list.data || []).filter((a) => a.status === 'pending')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const decide = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) => post(`/billing/credit-approvals/${id}/decide`, { approve, note: notes[id] || undefined }),
    onSuccess: (_r, v) => {
      toast.success(v.approve ? 'Approved — the invoice can be created today' : 'Request rejected')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  if (!list.data?.length) return null
  return (
    <>
      {pending.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-2xl border border-warn/30 bg-warn-d px-4 py-3 text-[13.5px]">
          <ShieldAlert className="h-5 w-5 text-warn" />
          <span className="flex-1 font-semibold">
            {pending.length} credit approval request{pending.length === 1 ? '' : 's'} {approver ? 'waiting for your decision' : 'pending'}
          </span>
          <Button size="sm" variant="secondary" onClick={() => onOpenChange(true)}>
            Review
          </Button>
        </div>
      )}
      {!pending.length && (
        <div className="mb-3 flex justify-end">
          <Button size="sm" variant="ghost" onClick={() => onOpenChange(true)}>
            Credit approvals
          </Button>
        </div>
      )}
      <Dialog open={open} onOpenChange={onOpenChange} title="Credit approvals" description="Invoices beyond a customer's credit limit or with overdue bills need approval." className="max-w-2xl">
        <ul className="space-y-3">
          {list.data.map((a) => (
            <li key={a.id} className="rounded-2xl border border-line p-4 text-[13.5px]">
              <div className="flex flex-wrap items-center gap-2">
                <b className="flex-1">{a.customerName}</b>
                <Badge tone={a.status === 'approved' ? 'ok' : a.status === 'rejected' ? 'bad' : a.status === 'pending' ? 'warn' : 'neutral'}>{a.status}</Badge>
              </div>
              <p className="mt-1 text-dim">
                {a.amount ? `Invoice of ${money(a.amount)} · ` : ''}outstanding {money(a.outstanding)}
                {a.creditLimit ? ` · limit ${money(a.creditLimit)}` : ''}
                {a.overdue ? ` · overdue ${money(a.overdue)}` : ''}
              </p>
              <p className="text-xs text-faint">
                Asked by {a.requestedByName || '—'} · {fmtDateTime(a.createdAt)}
                {a.decidedByName ? ` · decided by ${a.decidedByName}` : ''}
                {a.status === 'approved' && a.expiresAt ? ` · valid till ${fmtDateTime(a.expiresAt)}` : ''}
              </p>
              {a.note && <p className="mt-1">“{a.note}”</p>}
              {a.decideNote && <p className="mt-1 text-dim">Reply: {a.decideNote}</p>}
              {approver && a.status === 'pending' && (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <Field label="Note (optional)" className="min-w-48 flex-1">
                    <Textarea className="min-h-10" rows={1} value={notes[a.id] || ''} maxLength={500} onChange={(e) => setNotes({ ...notes, [a.id]: e.target.value })} />
                  </Field>
                  <Button variant="secondary" loading={decide.isPending && decide.variables?.id === a.id && !decide.variables.approve} onClick={() => decide.mutate({ id: a.id, approve: false })}>
                    <X className="h-4 w-4" /> Reject
                  </Button>
                  <Button loading={decide.isPending && decide.variables?.id === a.id && decide.variables.approve} onClick={() => decide.mutate({ id: a.id, approve: true })}>
                    <Check className="h-4 w-4" /> Approve
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  )
}
