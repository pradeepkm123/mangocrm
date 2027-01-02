import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { BookOpen, IndianRupee, Plus, ShieldCheck } from 'lucide-react'
import { api, get, put, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { toRupees } from '@/lib/utils'
import { CREDIT_DAYS_HINT, REMINDED_PARTNER, creditDaysText } from '@/lib/credit'
import { useCan } from '@/store/auth'
import { useOpenerFocus } from '@/lib/useOpenerFocus'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../../shared'
import { ExportButton, ImportButton, SearchBox, Stat, money, refreshBilling, rupeeInput, signedInput } from '../kit'
import { CustomerForm } from '../../customers/CustomerForm'
import { CustomerWindow } from '../party/PartyWindows'
import { SpreadPayDialog } from '../SpreadPayDialog'
import type { BillingCustomer, CreditProfile } from '../types'

type Meta = Page<BillingCustomer>['meta'] & { receivable?: number }

/** Customers with what they were billed, paid and still owe, plus credit terms and ledgers. */
export default function CustomersTab() {
  const can = useCan()
  const qc = useQueryClient()
  const [sp, setSp] = useSearchParams()
  const [f, setF] = useState({ q: '', status: '', page: 1 })
  const [terms, setTerms] = useState<BillingCustomer | null>(null)
  const [open, setOpen] = useState<BillingCustomer | null>(null)
  const [adding, setAdding] = useState(false)
  const [receive, setReceive] = useState<BillingCustomer | null>(null)
  // ?add=1 (Create new › Customer) opens the new-customer form once
  useEffect(() => {
    if (sp.get('add') !== '1') return
    if (can('customers.create')) setAdding(true)
    setSp(new URLSearchParams({ tab: 'customers' }), { replace: true })
  }, [sp, setSp, can])
  const list = useQuery({ queryKey: ['billing', 'customers', f], queryFn: () => api<{ data: BillingCustomer[]; meta: Meta }>(`/billing/customers${qs({ ...f, limit: 50 })}`), placeholderData: keepPreviousData })
  const canTerms = can('customers.edit') && can('billing.approve')
  const columns: Column<BillingCustomer>[] = [
    { key: 'name', header: 'Customer', fixed: true, cell: (c) => <div className="min-w-0"><b className="block truncate">{c.name}</b><span className="block truncate text-xs text-dim">{[c.company, c.phone, c.gstin].filter(Boolean).join(' · ')}</span></div> },
    { key: 'billed', header: 'Billed', className: 'text-right', cell: (c) => <span className="tabular-nums">{money(c.billed)}</span> },
    { key: 'received', header: 'Received', className: 'text-right', cell: (c) => <span className="tabular-nums text-dim">{money(c.received)}</span> },
    { key: 'credited', header: 'Credit notes', className: 'text-right', cell: (c) => <span className="tabular-nums text-dim">{money(c.credited)}</span>, hidden: true },
    { key: 'balance', header: 'Balance', className: 'text-right', cell: (c) => <b className={`tabular-nums ${c.balance > 0 ? 'text-bad' : c.balance < 0 ? 'text-ok' : ''}`}>{money(c.balance)}</b> },
    { key: 'limit', header: 'Credit limit', className: 'text-right', cell: (c) => (c.creditLimit ? <span className={`tabular-nums ${c.balance > c.creditLimit ? 'font-bold text-bad' : 'text-dim'}`}>{money(c.creditLimit)}</span> : <span className="text-faint">—</span>) },
    { key: 'days', header: 'Credit days', className: 'text-right', cell: (c) => (c.creditDays ? `${c.creditDays} days` : <span className="text-faint">—</span>), hidden: true },
    {
      key: 'x',
      header: '',
      fixed: true,
      cell: (c) => (
        <div className="flex justify-end gap-1">
          <Link to={`/billing/ledger/customer/${c.id}`} onClick={(e) => e.stopPropagation()} className={buttonClass({ variant: 'ghost', size: 'sm' })}>
            <BookOpen className="h-4 w-4" /> Ledger
          </Link>
          {can('payments.create') && c.balance > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={(e) => {
                e.stopPropagation()
                setReceive(c)
              }}
            >
              <IndianRupee className="h-4 w-4" /> Receive
            </Button>
          )}
          {canTerms && (
            <Button
              size="sm"
              variant="ghost"
              onClick={(e) => {
                e.stopPropagation()
                setTerms(c)
              }}
            >
              <ShieldCheck className="h-4 w-4" /> Terms
            </Button>
          )}
        </div>
      ),
    },
  ]
  const m = list.data?.meta
  return (
    <div className="space-y-3">
      {m?.receivable !== undefined && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Stat label="Total receivable" value={money(m.receivable)} tone={m.receivable ? 'bad' : undefined} sub="Across all customers" />
        </div>
      )}
      <Panel>
        {list.error ? (
          <ErrorState error={list.error} onRetry={list.refetch} />
        ) : (
          <>
            <DataTable
              id="billing-customers"
              rows={list.data?.data}
              columns={columns}
              loading={list.isLoading}
              onRowClick={setOpen}
              toolbar={
                <div className="flex w-full flex-wrap items-center gap-2">
                  <Segmented
                    value={f.status || 'all'}
                    onChange={(v) => setF({ ...f, status: v === 'all' ? '' : v, page: 1 })}
                    options={[
                      { value: 'all', label: 'All' },
                      { value: 'due', label: 'Owing money' },
                    ]}
                  />
                  <SearchBox value={f.q} onChange={(q) => setF({ ...f, q, page: 1 })} placeholder="Search name, phone, GSTIN…" />
                  {can('customers.create') && <ImportButton kind="customers" />}
                  {can('customers.export') && <ExportButton path="/billing/customers/export" filename="customers.csv" />}
                  {can('customers.create') && (
                    <Button onClick={() => setAdding(true)}>
                      <Plus className="h-4 w-4" /> Customer
                    </Button>
                  )}
                </div>
              }
              empty={<Empty title={f.status ? 'Nobody owes you money' : 'No customers found'} />}
            />
            {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(page) => setF({ ...f, page })} />}
          </>
        )}
      </Panel>
      <TermsDialog customer={terms} onOpenChange={(o) => !o && setTerms(null)} />
      <SpreadPayDialog party={receive ? { kind: 'customer', id: receive.id, name: receive.name } : null} onOpenChange={(o) => !o && setReceive(null)} />
      {!terms && <CustomerWindow customer={open} onClose={() => setOpen(null)} onTerms={setTerms} />}
      <CustomerForm withTerms open={adding} onOpenChange={setAdding} onSaved={() => refreshBilling(qc)} />
    </div>
  )
}

/** Opening balance, credit limit and credit days of one customer. `partner`: the customer is a distributor or a dealer, who is reminded before each bill falls due (a plain customer is not). */
export function TermsDialog({ customer, onOpenChange, partner = false }: { customer: { id: string; name: string } | null; onOpenChange: (o: boolean) => void; partner?: boolean }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['billing', 'profile', customer?.id], queryFn: () => get<CreditProfile>(`/billing/customers/${customer!.id}/profile`), enabled: !!customer })
  // A dialog with no trigger of its own gives the keyboard back to the button that opened it (the pencil on a row).
  const back = useOpenerFocus(!!customer)
  const [v, setV] = useState({ openingBalance: '', creditLimit: '', creditDays: '', blockOverdue: 'default', creditPeriod: 'total', reason: '' })
  useEffect(() => {
    if (q.data) setV({ openingBalance: q.data.openingBalance ? toRupees(q.data.openingBalance) : '', creditLimit: q.data.creditLimit ? toRupees(q.data.creditLimit) : '', creditDays: q.data.creditDays ? creditDaysText(q.data.creditDays) : '', blockOverdue: q.data.blockOverdue == null ? 'default' : q.data.blockOverdue ? 'yes' : 'no', creditPeriod: q.data.creditPeriod || 'total', reason: '' })
  }, [q.data])
  // Save waits until something has changed (the amounts are compared in paise, the way the server holds them).
  const was = q.data
  const same =
    !!was &&
    Math.round(Number(v.openingBalance || 0) * 100) === (was.openingBalance || 0) &&
    Math.round(Number(v.creditLimit || 0) * 100) === (was.creditLimit || 0) &&
    Number(v.creditDays || 0) === (was.creditDays || 0) &&
    v.blockOverdue === (was.blockOverdue == null ? 'default' : was.blockOverdue ? 'yes' : 'no') &&
    v.creditPeriod === (was.creditPeriod || 'total')
  const m = useMutation({
    mutationFn: () =>
      put(`/billing/customers/${customer!.id}/profile`, {
        openingBalance: Number(v.openingBalance || 0), creditLimit: Number(v.creditLimit || 0), creditDays: Number(v.creditDays || 0),
        blockOverdue: v.blockOverdue === 'default' ? null : v.blockOverdue === 'yes', creditPeriod: v.creditPeriod, reason: v.reason.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success('Billing terms saved')
      refreshBilling(qc)
      onOpenChange(false)
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open={!!customer}
      onOpenChange={onOpenChange}
      title={`Billing terms · ${customer?.name || ''}`}
      description="Invoices that take the customer over the limit need approval."
      className="wrap-anywhere"
      onCloseAutoFocus={back}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {/* Not while the terms are unread or failed to load (a blank form saved would wipe them), and not while nothing has changed. Enter in a box saves too. */}
          <Button type="submit" form="billing-terms-form" loading={m.isPending} disabled={!q.data || same}>
            Save
          </Button>
        </>
      }
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading ? (
        <SkeletonRows rows={3} />
      ) : (
        <form id="billing-terms-form" noValidate onSubmit={(e) => { e.preventDefault(); if (q.data && !same && !m.isPending) m.mutate() }} className="grid gap-4 sm:grid-cols-2">
          <Field label={v.creditPeriod === 'monthly' ? 'Credit limit a month (₹)' : 'Credit limit (₹)'} hint="0 = no limit">
            <Input inputMode="decimal" value={v.creditLimit} onChange={(e) => setV({ ...v, creditLimit: rupeeInput(e.target.value) })} />
          </Field>
          <Field label="Credit days" hint={`${CREDIT_DAYS_HINT}. Sets the invoice due date; 0 = the company default`}>
            <Input inputMode="numeric" value={v.creditDays} onChange={(e) => setV({ ...v, creditDays: creditDaysText(e.target.value) })} />
          </Field>
          {partner && <p className="text-xs text-dim sm:col-span-2">{REMINDED_PARTNER}</p>}
          <Field
            label="The limit is"
            hint={v.creditPeriod === 'monthly' ? 'Bought on credit from the 1st to the end of each month; it starts again on the 1st. A sale paid in full does not count.' : 'Everything they owe you at one time, whenever it was bought'}
            className="sm:col-span-2"
          >
            <Select value={v.creditPeriod} onChange={(e) => setV({ ...v, creditPeriod: e.target.value })}>
              <option value="total">The most they can owe at once</option>
              <option value="monthly">The most they can buy on credit each month</option>
            </Select>
          </Field>
          <Field label="Opening balance (₹)" hint="Owed before you started billing here (negative = advance)" className="sm:col-span-2">
            <Input inputMode="decimal" value={v.openingBalance} onChange={(e) => setV({ ...v, openingBalance: signedInput(e.target.value) })} />
          </Field>
          <Field label="Overdue invoices" hint="Whether an overdue invoice stops new credit for this customer until it is paid or approved" className="sm:col-span-2">
            <Select value={v.blockOverdue} onChange={(e) => setV({ ...v, blockOverdue: e.target.value })}>
              <option value="default">As in billing settings</option>
              <option value="yes">Stop new credit while an invoice is overdue</option>
              <option value="no">Do not stop new credit</option>
            </Select>
          </Field>
          <Field label="Why the limit or days change (optional)" hint="Kept with the change in Finance › credit history" className="sm:col-span-2">
            <Input value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} maxLength={300} />
          </Field>
        </form>
      )}
    </Dialog>
  )
}
