import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, FileText, History, IndianRupee, MessageCircle, Pencil, Receipt, ShieldCheck, ShoppingCart } from 'lucide-react'
import { api, get, qs } from '@/lib/api'
import { DOC_LABEL, type Customer, type DocType, type Page } from '@/lib/types'
import { cn, figureSize, fmtDate } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, SkeletonRows } from '@/components/ui/misc'
import { CustomerForm } from '../../customers/CustomerForm'
import { waLink } from '../../services/ops'
import { statusTone } from '../BillingPage'
import { money, refreshBilling } from '../kit'
import { VendorForm } from '../VendorForm'
import { VendorPayDialog } from '../VendorPayDialog'
import { PortalAccess } from '../../partners/PortalAccess'
import { VendorCredit } from './VendorCredit'
import { VendorStock } from './VendorStock'
import type { BDoc, BillingCustomer, Purchase, Vendor } from '../types'

function Tile({ label, value, tone, sub }: { label: string; value: ReactNode; tone?: 'bad' | 'ok' | 'warn'; sub?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-s2 px-3 py-2.5">
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
      <p className={cn('mt-0.5 break-words text-lg font-extrabold tabular-nums', figureSize(value), tone === 'bad' && 'text-bad', tone === 'ok' && 'text-ok', tone === 'warn' && 'text-warn')}>{value}</p>
      {sub && <p className="break-words text-xs text-dim">{sub}</p>}
    </div>
  )
}

const DOC_FILTERS: { value: string; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'invoice', label: 'Invoices' },
  { value: 'quotation', label: 'Quotations' },
  { value: 'proforma,challan,credit_note', label: 'Others' },
]

/**
 * One customer from the Billing Desk: what they owe, their documents, and quick actions
 * (new invoice or quotation for them, ledger, edit, billing terms, full history).
 */
export function CustomerWindow({ customer, onClose, onTerms }: { customer: BillingCustomer | null; onClose: () => void; onTerms?: (c: BillingCustomer) => void }) {
  const can = useCan()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const org = useAuth((s) => s.profile?.tenant.name) || ''
  const [type, setType] = useState('all')
  const [editing, setEditing] = useState(false)
  const id = customer?.id
  const docs = useQuery({
    queryKey: ['billing', 'docs', 'customer', id, type],
    queryFn: () => api<Page<BDoc>>(`/billing/docs${qs({ customerId: id, type: type === 'all' ? undefined : type, limit: 50 })}`),
    enabled: !!id,
  })
  const full = useQuery({ queryKey: ['customer', id], queryFn: () => get<Customer>(`/customers/${id}`), enabled: !!id && editing })
  const showEdit = editing && !!full.data
  if (!customer) return null
  const c = customer
  const owes = c.balance > 0
  const remind = owes && c.phone ? waLink(c.phone, `Hello ${c.name}, a friendly reminder from ${org}: ${money(c.balance)} is due on your account. Please let us know when you can pay. Thank you.`) : ''
  const go = (to: string) => {
    onClose()
    navigate(to)
  }
  const canTerms = can('customers.edit') && can('billing.approve')

  return (
    <>
      <Dialog
        open={!showEdit}
        onOpenChange={(o) => !o && onClose()}
        title={c.name}
        description={[c.company, c.phone, c.gstin ? `GSTIN ${c.gstin}` : '', [c.city, c.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || 'Customer'}
        className="max-w-3xl"
      >
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Tile label={c.balance < 0 ? 'Advance' : 'To collect'} value={money(Math.abs(c.balance))} tone={owes ? 'bad' : c.balance < 0 ? 'ok' : undefined} sub={c.opening ? `Includes opening ${money(c.opening)}` : undefined} />
          <Tile label="Billed" value={money(c.billed)} sub={`${c.invoices} invoice${c.invoices === 1 ? '' : 's'}`} />
          <Tile label="Received" value={money(c.received)} sub={c.credited ? `Credit notes ${money(c.credited)}` : undefined} />
          <Tile label="Documents" value={docs.data ? (type === 'all' ? docs.data.meta.total : '…') : '–'} sub={c.creditLimit ? `Limit ${money(c.creditLimit)}${c.creditDays ? ` · ${c.creditDays} days` : ''}` : c.creditDays ? `${c.creditDays} days credit` : 'No credit terms'} />
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {can('billing.create') && (
            <>
              <Button size="sm" onClick={() => go(`/billing/new?type=invoice&customer=${c.id}`)}>
                <Receipt className="h-4 w-4" /> Invoice
              </Button>
              <Button size="sm" variant="secondary" onClick={() => go(`/billing/new?type=quotation&customer=${c.id}`)}>
                <FileText className="h-4 w-4" /> Quotation
              </Button>
            </>
          )}
          <Link to={`/billing/ledger/customer/${c.id}`} onClick={onClose} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
            <BookOpen className="h-4 w-4" /> Ledger
          </Link>
          {can('customers.edit') && (
            <Button size="sm" variant="secondary" loading={editing && full.isLoading} onClick={() => setEditing(true)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>
          )}
          {canTerms && onTerms && (
            <Button size="sm" variant="secondary" onClick={() => onTerms(c)}>
              <ShieldCheck className="h-4 w-4" /> Terms
            </Button>
          )}
          {remind && (
            <a href={remind} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })} title="Opens WhatsApp with the message ready; you press send">
              <MessageCircle className="h-4 w-4" /> Remind on WhatsApp
            </a>
          )}
          <Link to={`/customers/${c.id}`} onClick={onClose} className={buttonClass({ variant: 'ghost', size: 'sm' })}>
            <History className="h-4 w-4" /> All history
          </Link>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold">Documents</h3>
          <Segmented label="Document type" value={type} onChange={setType} options={DOC_FILTERS} />
        </div>
        <div className="mt-2 overflow-x-auto rounded-xl border border-line">
          {docs.isLoading ? (
            <div className="p-3">
              <SkeletonRows rows={4} />
            </div>
          ) : !docs.data?.data.length ? (
            <Empty title="No documents yet">{can('billing.create') ? 'Create an invoice or quotation for this customer with the buttons above.' : undefined}</Empty>
          ) : (
            <table className="w-full min-w-[560px] text-[13px]">
              <thead className="bg-s2 text-left text-xs font-bold text-dim">
                <tr>
                  <th className="px-3 py-2">Number</th>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2 text-right">Total</th>
                  <th className="px-3 py-2 text-right">Balance</th>
                </tr>
              </thead>
              <tbody>
                {docs.data.data.map((d) => (
                  <tr key={d.id} onClick={() => go(`/billing/${d.id}`)} className="cursor-pointer border-t border-line hover:bg-hover">
                    <td className="px-3 py-2">
                      <b>{d.number}</b>
                      <span className="block text-xs text-faint">{DOC_LABEL[d.type as DocType]}</span>
                    </td>
                    <td className="px-3 py-2 text-dim">{fmtDate(d.date)}</td>
                    <td className="px-3 py-2">
                      <Badge tone={statusTone(d.status)}>{d.status}</Badge>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(d.totals.grandTotal)}</td>
                    <td className={cn('px-3 py-2 text-right tabular-nums', d.type === 'invoice' && d.balance > 0 && 'font-bold text-bad')}>{d.type === 'invoice' ? money(d.balance) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {docs.data && docs.data.meta.total > docs.data.data.length && (
          <p className="mt-1 text-xs text-faint">
            Showing the latest {docs.data.data.length} of {docs.data.meta.total}. <Link to={`/billing/ledger/customer/${c.id}`} onClick={onClose} className="font-semibold text-accent">Open the ledger</Link> for everything.
          </p>
        )}
      </Dialog>
      {showEdit && (
        <CustomerForm
          open
          customer={full.data!}
          onOpenChange={(o) => !o && setEditing(false)}
          onSaved={() => {
            refreshBilling(qc)
            setEditing(false)
          }}
        />
      )}
    </>
  )
}

/** One vendor: what is still payable, their purchase bills, and quick actions. */
export function VendorWindow({ vendor, onClose }: { vendor: Vendor | null; onClose: () => void }) {
  const can = useCan()
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const [paying, setPaying] = useState(false)
  const id = vendor?.id
  const bills = useQuery({
    queryKey: ['billing', 'purchases', 'vendor', id],
    queryFn: () => api<Page<Purchase>>(`/billing/purchases${qs({ vendorId: id, limit: 50 })}`),
    enabled: !!id && can('purchases.view'),
  })
  if (!vendor) return null
  const v = vendor
  const go = (to: string) => {
    onClose()
    navigate(to)
  }
  const due = v.balance || 0
  return (
    <>
      <Dialog
        open={!editing && !paying}
        onOpenChange={(o) => !o && onClose()}
        title={v.name}
        description={[v.company, v.contactPerson, v.phone, v.gstin ? `GSTIN ${v.gstin}` : '', [v.city, v.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || 'Vendor'}
        className="max-w-3xl"
      >
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Tile label={due < 0 ? 'Advance paid' : 'To pay'} value={money(Math.abs(due))} tone={due > 0 ? 'warn' : due < 0 ? 'ok' : undefined} sub={v.openingBalance ? `Includes opening ${money(v.openingBalance)}` : undefined} />
          <Tile label="Purchased" value={money(v.purchased)} />
          <Tile label="Paid" value={money(v.paid)} />
          <Tile label="Bills" value={v.bills ?? bills.data?.meta.total ?? '–'} />
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {can('purchases.create') && (
            <Button size="sm" onClick={() => go(`/billing/purchases/new?vendor=${v.id}`)}>
              <ShoppingCart className="h-4 w-4" /> Purchase
            </Button>
          )}
          {can('purchases.edit') && due > 0 && (
            <Button size="sm" variant="secondary" onClick={() => setPaying(true)}>
              <IndianRupee className="h-4 w-4" /> Pay
            </Button>
          )}
          {can('billing.view') && can('vendors.view') && (
            <Link to={`/billing/ledger/vendor/${v.id}`} onClick={onClose} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              <BookOpen className="h-4 w-4" /> Ledger
            </Link>
          )}
          {can('vendors.edit') && (
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>
          )}
        </div>
        {can('purchases.view') && (
          <>
            <h3 className="mt-5 text-sm font-extrabold">Purchases</h3>
            <div className="mt-2 overflow-x-auto rounded-xl border border-line">
              {bills.isLoading ? (
                <div className="p-3">
                  <SkeletonRows rows={4} />
                </div>
              ) : !bills.data?.data.length ? (
                <Empty title="No purchases yet">{can('purchases.create') ? 'Record a bill from this vendor with Purchase.' : undefined}</Empty>
              ) : (
                <table className="w-full min-w-[560px] text-[13px]">
                  <thead className="bg-s2 text-left text-xs font-bold text-dim">
                    <tr>
                      <th className="px-3 py-2">Number</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2 text-right">Total</th>
                      <th className="px-3 py-2 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bills.data.data.map((p) => (
                      <tr key={p.id} onClick={() => go(`/billing/purchases/${p.id}`)} className="cursor-pointer border-t border-line hover:bg-hover">
                        <td className="px-3 py-2">
                          <b>{p.number}</b>
                          {p.billNo && <span className="block text-xs text-faint">Bill {p.billNo}</span>}
                        </td>
                        <td className="px-3 py-2 text-dim">{fmtDate(p.date)}</td>
                        <td className="px-3 py-2">
                          <Badge tone={statusTone(p.status)}>{p.status}</Badge>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{money(p.totals.grandTotal)}</td>
                        <td className={cn('px-3 py-2 text-right tabular-nums', p.balance > 0 && 'font-bold text-warn')}>{money(p.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
        {can('vendors.view') && <VendorCredit vendorId={v.id} />}
        {(can('purchases.view') || can('inventory.view')) && <VendorStock vendorId={v.id} />}
        {can('vendors.view') && <PortalAccess vendorId={v.id} />}
      </Dialog>
      <VendorForm vendor={v} open={editing} onOpenChange={(o) => !o && setEditing(false)} />
      <VendorPayDialog open={paying} onOpenChange={(o) => !o && setPaying(false)} vendorId={v.id} vendorName={v.name} />
    </>
  )
}
