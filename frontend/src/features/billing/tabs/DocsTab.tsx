import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, ShieldAlert, X } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
import { DOC_LABEL, type DocType, type Page } from '@/lib/types'
import { fmtDate, fmtDateTime, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Select, Textarea } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Pagination, Panel } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../../shared'
import { statusTone } from '../BillingPage'
import { DateRange, ExportButton, SearchBox, money, refreshBilling, type Range } from '../kit'
import type { BDoc, CreditApproval } from '../types'

const STATUSES: Record<DocType, string[]> = {
  quotation: ['Draft', 'Sent', 'Approved', 'Rejected', 'Converted', 'Cancelled'],
  proforma: ['Draft', 'Sent', 'Converted', 'Cancelled'],
  invoice: ['Unpaid', 'Partially Paid', 'Paid', 'Cancelled'],
  challan: ['Draft', 'Issued', 'Sent', 'Converted', 'Cancelled'],
  credit_note: ['Draft', 'Issued', 'Sent', 'Cancelled'],
}

/** List of one document type with search, status, period and overdue filters. */
export default function DocsTab({ type }: { type: DocType }) {
  const [sp, setSp] = useSearchParams()
  const navigate = useNavigate()
  const can = useCan()
  const f = { q: sp.get('q') || '', status: sp.get('status') || '', from: sp.get('from') || '', to: sp.get('to') || '', overdue: sp.get('overdue') || '', page: Number(sp.get('page') || 1) }
  const set = (p: Record<string, string | number>) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(p)) v ? n.set(k, String(v)) : n.delete(k)
    if (!('page' in p)) n.delete('page')
    setSp(n, { replace: true })
  }
  const docs = useQuery({ queryKey: ['billing', 'docs', type, f], queryFn: () => api<Page<BDoc>>(`/billing/docs${qs({ type, ...f, limit: 25 })}`), placeholderData: keepPreviousData })
  const [approvals, setApprovals] = useState(sp.get('approvals') === '1')

  const columns = useMemo<Column<BDoc>[]>(
    () => [
      { key: 'number', header: 'Number', fixed: true, cell: (d) => <b>{d.number}</b> },
      { key: 'date', header: 'Date', cell: (d) => fmtDate(d.date) },
      {
        key: 'customer',
        header: 'Customer',
        fixed: true,
        cell: (d) => (
          <div className="min-w-0">
            <b className="block truncate">{d.customerSnapshot?.name}</b>
            <span className="block truncate text-xs text-dim">{d.customerSnapshot?.gstin || d.customerSnapshot?.phone}</span>
          </div>
        ),
      },
      { key: 'status', header: 'Status', cell: (d) => <Badge tone={statusTone(d.status)}>{d.status}</Badge> },
      { key: 'tax', header: 'GST', className: 'text-right', cell: (d) => <span className="tabular-nums text-dim">{inr(d.totals.cgst + d.totals.sgst + d.totals.igst)}</span>, hidden: true },
      { key: 'total', header: 'Total', className: 'text-right', cell: (d) => <b className="tabular-nums">{inr(d.totals.grandTotal)}</b> },
      ...(type === 'invoice'
        ? [
            {
              key: 'balance',
              header: 'Balance',
              className: 'text-right',
              cell: (d: BDoc) => (d.balance > 0 && d.status !== 'Cancelled' ? <b className="tabular-nums text-bad">{inr(d.balance)}</b> : <span className="text-faint">—</span>),
            },
          ]
        : []),
      { key: 'due', header: type === 'quotation' ? 'Valid till' : 'Due', cell: (d) => fmtDate(d.dueDate || d.validUntil), hidden: type !== 'invoice' },
    ],
    [type],
  )
  const range: Range = { from: f.from, to: f.to }

  return (
    <>
      {type === 'invoice' && <ApprovalsBanner open={approvals} onOpenChange={setApprovals} />}
      <Panel>
        {docs.error ? (
          <ErrorState error={docs.error} onRetry={docs.refetch} />
        ) : (
          <>
            <DataTable
              id={`billing-${type}`}
              rows={docs.data?.data}
              columns={columns}
              loading={docs.isLoading}
              onRowClick={(d) => navigate(`/billing/${d.id}`)}
              toolbar={
                <div className="flex w-full flex-wrap items-end gap-2">
                  <SearchBox value={f.q} onChange={(q) => set({ q })} placeholder="Search number or customer…" />
                  <Field label="Status" className="w-40">
                    <Select value={f.status} onChange={(e) => set({ status: e.target.value })}>
                      <option value="">Any status</option>
                      {STATUSES[type].map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </Select>
                  </Field>
                  <DateRange value={range.from || range.to ? { from: range.from, to: range.to || range.from } : { from: '', to: '' }} allowAll onChange={(r) => set({ from: r.from, to: r.from ? r.to : '' })} />
                  {type === 'invoice' && (
                    <Button variant={f.overdue ? 'soft' : 'secondary'} onClick={() => set({ overdue: f.overdue ? '' : 'true' })} aria-pressed={!!f.overdue}>
                      Overdue only
                    </Button>
                  )}
                  {can('billing.export') && <ExportButton path={`/billing/export${qs({ type, ...f, page: undefined })}`} filename={`${type}-${new Date().toISOString().slice(0, 10)}.csv`} />}
                </div>
              }
              empty={<Empty title={`No ${DOC_LABEL[type].toLowerCase()}s found`} action={can('billing.create') ? <Button onClick={() => navigate(`/billing/new?type=${type}`)}>Create one</Button> : undefined} />}
            />
            {docs.data && <Pagination page={docs.data.meta.page} pages={docs.data.meta.pages} total={docs.data.meta.total} onPage={(p) => set({ page: p })} />}
          </>
        )}
      </Panel>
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
