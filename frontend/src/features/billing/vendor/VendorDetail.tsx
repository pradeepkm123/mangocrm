import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { BookOpen, ClipboardList, Eye, EyeOff, IndianRupee, Pencil, ShieldAlert, ShoppingCart } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { cn, figureSize, fmtDate, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Segmented, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, KV, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { money, refreshBilling } from '../kit'
import { LedgerTable } from '../LedgerView'
import { VendorForm } from '../VendorForm'
import { VendorPayDialog } from '../VendorPayDialog'
import { VendorCredit } from '../party/VendorCredit'
import { VendorStock } from '../party/VendorStock'
import { PortalAccess } from '../../partners/PortalAccess'
import type { Ledger, Purchase, VendorPayment } from '../types'
import type { Quote } from '../tabs/QuotesView'
import { VendorDocs } from './VendorDocs'
import { STATUS_LABEL, STATUS_TONE, statusOf, type VendorProfile, type VendorStatus } from './types'

/**
 * One vendor's page (brief §3): its profile, standing and bank account (masked), then a tab each for
 * its purchase orders, bills, payments, claims, quotes, documents and statement, each read from the
 * server by this vendor. A tab shows only to someone who may read what it lists.
 */
export type VendorTab = 'overview' | 'orders' | 'bills' | 'payments' | 'claims' | 'quotes' | 'documents' | 'statement'

type OrderRow = { id: string; number: string; date: string; status: 'open' | 'partly_received' | 'received' | 'billed' | 'cancelled'; vendorState?: 'sent' | 'accepted' | 'declined' | 'dispatched'; totals: { grandTotal: number }; items: unknown[]; money?: { balance: number; state: string } }
type ClaimRow = { id: string; number: string; kind: 'shortage' | 'damage'; state: string; amount: number; createdAt: string; orderNumber: string; receiptNumber: string; units: number }
const PO_LABEL: Record<OrderRow['status'], [string, Tone]> = { open: ['Ordered', 'info'], partly_received: ['Part received', 'warn'], received: ['Received', 'accent'], billed: ['Billed', 'ok'], cancelled: ['Cancelled', 'neutral'] }
const BILL_TONE: Record<Purchase['status'], Tone> = { Unpaid: 'warn', 'Partially Paid': 'info', Paid: 'ok', Cancelled: 'neutral' }
const CLAIM_LABEL: Record<string, [string, Tone]> = { open: ['Waiting for the vendor', 'warn'], acknowledged: ['Vendor agrees', 'info'], disputed: ['Vendor disputes', 'bad'], settled: ['Settled', 'ok'], cancelled: ['Withdrawn', 'neutral'] }
const QUOTE_LABEL: Record<Quote['status'], [string, Tone]> = { sent: ['Waiting for the vendor', 'warn'], quoted: ['Quoted', 'info'], accepted: ['Accepted', 'ok'], not_chosen: ['Not chosen', 'neutral'], rejected: ['Not accepted', 'neutral'], declined: ['Vendor declined', 'bad'], cancelled: ['Withdrawn', 'neutral'] }

function Tile({ label, value, tone, sub }: { label: string; value: ReactNode; tone?: 'bad' | 'ok' | 'warn'; sub?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-s2 px-3 py-2.5">
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
      <p className={cn('mt-0.5 break-words text-lg font-extrabold tabular-nums', figureSize(value), tone === 'bad' && 'text-bad', tone === 'ok' && 'text-ok', tone === 'warn' && 'text-warn')}>{value}</p>
      {/* A sub line can carry money (Includes opening ₹…): it wraps, it is never cut. */}
      {sub && <p className="break-words text-xs text-dim">{sub}</p>}
    </div>
  )
}

/** A small table of rows, each opening where it was recorded. */
function Rows<T>({ rows, empty, head, row }: { rows: T[] | undefined; empty: string; head: ReactNode; row: (r: T) => ReactNode }) {
  if (!rows) return <SkeletonRows rows={4} />
  if (!rows.length) return <Empty title={empty} />
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full min-w-[560px] text-[13px]">
        <thead className="bg-s2 text-left text-xs font-bold text-dim">{head}</thead>
        <tbody>{rows.map(row)}</tbody>
      </table>
    </div>
  )
}
const th = 'px-3 py-2'
const td = 'px-3 py-2'

export function VendorDetail({ vendorId, initialTab = 'overview', onClose }: { vendorId: string | null; initialTab?: VendorTab; onClose: () => void }) {
  const can = useCan()
  const navigate = useNavigate()
  const [tab, setTab] = useState<VendorTab>(initialTab)
  const [editing, setEditing] = useState(false)
  const [paying, setPaying] = useState(false)
  const [standing, setStanding] = useState(false)
  useEffect(() => { setTab(initialTab) }, [vendorId, initialTab])
  const id = vendorId || ''
  const q = useQuery({ queryKey: ['billing', 'vendors', 'one', id], queryFn: () => get<VendorProfile>(`/billing/vendors/${id}`), enabled: Boolean(vendorId) })
  const buys = can('purchases.view')
  const tabs: { value: VendorTab; label: string }[] = [
    { value: 'overview', label: 'Overview' },
    ...(buys ? [{ value: 'orders' as const, label: 'Orders' }, { value: 'bills' as const, label: 'Bills' }, { value: 'payments' as const, label: 'Payments' }, { value: 'claims' as const, label: 'Claims' }, { value: 'quotes' as const, label: 'Quotes' }] : []),
    { value: 'documents', label: 'Documents' },
    { value: 'statement', label: 'Statement' },
  ]
  if (!vendorId) return null
  const v = q.data
  const go = (to: string) => { onClose(); navigate(to) }
  // A tab this person may not see (a link asked for it): the overview instead.
  const shown: VendorTab = tabs.some((t) => t.value === tab) ? tab : 'overview'
  return (
    <>
      <Dialog
        open={!editing && !paying && !standing}
        onOpenChange={(o) => !o && onClose()}
        title={v ? v.name : 'Vendor'}
        description={v ? [v.company, v.contactPerson, v.phone, v.gstin ? `GSTIN ${v.gstin}` : '', [v.city, v.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || 'Vendor' : undefined}
        className="max-w-4xl"
      >
        {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !v ? <SkeletonRows rows={5} /> : (
          <div className="grid gap-4">
            <div className="overflow-x-auto">
              <Segmented tabs label="Vendor page" value={shown} onChange={setTab} options={tabs} />
            </div>
            {shown === 'overview' && <Overview v={v} onEdit={() => setEditing(true)} onPay={() => setPaying(true)} onStanding={() => setStanding(true)} go={go} />}
            {shown === 'orders' && <OrdersTab vendorId={id} go={go} />}
            {shown === 'bills' && <BillsTab vendorId={id} go={go} />}
            {shown === 'payments' && <PaymentsTab vendorId={id} />}
            {shown === 'claims' && <ClaimsTab vendorId={id} go={go} />}
            {shown === 'quotes' && <QuotesTab vendorId={id} go={go} />}
            {shown === 'documents' && <VendorDocs vendorId={id} name={v.name} />}
            {shown === 'statement' && <StatementTab vendorId={id} onClose={onClose} />}
          </div>
        )}
      </Dialog>
      {v && <VendorForm vendor={v} open={editing} onOpenChange={(o) => !o && setEditing(false)} />}
      {v && <VendorPayDialog open={paying} onOpenChange={(o) => !o && setPaying(false)} vendorId={v.id} vendorName={v.name} />}
      {v && <StandingDialog v={v} open={standing} onClose={() => setStanding(false)} />}
    </>
  )
}

function Overview({ v, onEdit, onPay, onStanding, go }: { v: VendorProfile; onEdit: () => void; onPay: () => void; onStanding: () => void; go: (to: string) => void }) {
  const can = useCan()
  const st = statusOf(v)
  const due = v.balance || 0
  return (
    // grid-cols-1: one column that may be narrower than the widest table (each table scrolls in its own box), so nothing is cut off on a phone.
    <div className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={STATUS_TONE[st]}>{STATUS_LABEL[st]}</Badge>
        {st !== 'active' && (
          <span className="text-[13px]">
            {v.statusReason}
            <span className="text-dim">{v.statusByName ? ` · by ${v.statusByName}` : ''}{v.statusAt ? ` on ${fmtDate(v.statusAt)}` : ''}</span>
          </span>
        )}
        {st !== 'active' && <span className="basis-full text-xs text-dim">{st === 'blocked' ? 'No new requests for quotation or purchase orders, and left out of the vendor pickers.' : 'No new requests for quotation or purchase orders.'} Open orders finish, and its bills can always be paid.</span>}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label={due < 0 ? 'Advance paid' : 'To pay'} value={money(Math.abs(due))} tone={due > 0 ? 'warn' : due < 0 ? 'ok' : undefined} sub={v.openingBalance ? `Includes opening ${money(v.openingBalance)}` : undefined} />
        <Tile label="Purchased" value={money(v.purchased)} sub={`${v.bills ?? 0} bill${v.bills === 1 ? '' : 's'}`} />
        <Tile label="Paid" value={money(v.paid)} />
        <Tile label="Credit" value={(v.creditLimitEffective ?? v.creditLimit) ? money(v.creditLimitEffective ?? v.creditLimit) : 'No limit'} sub={[v.creditLimitIsDefault && 'The company default', v.creditDays ? `${v.creditDays} days to pay` : 'No credit days set'].filter(Boolean).join(' · ')} />
      </div>
      <div className="flex flex-wrap gap-2">
        {/* An order to this vendor (it sees it in its portal and approves it): the Super Admin's, as on Buying › Purchase orders. */}
        {st === 'active' && can('purchases.create') && can('settings.manage') && <Button size="sm" onClick={() => go(`/billing?tab=buying&view=orders&new=${v.id}`)}><ClipboardList className="h-4 w-4" /> Purchase order</Button>}
        {can('purchases.create') && <Button size="sm" variant={st === 'active' && can('settings.manage') ? 'secondary' : undefined} onClick={() => go(`/billing/purchases/new?vendor=${v.id}`)}><ShoppingCart className="h-4 w-4" /> Purchase</Button>}
        {can('purchases.edit') && due > 0 && <Button size="sm" variant="secondary" onClick={onPay}><IndianRupee className="h-4 w-4" /> Pay</Button>}
        <Button size="sm" variant="secondary" onClick={() => go(`/billing/ledger/vendor/${v.id}`)}><BookOpen className="h-4 w-4" /> Ledger</Button>
        {can('vendors.edit') && <Button size="sm" variant="secondary" onClick={onEdit}><Pencil className="h-4 w-4" /> Edit</Button>}
        {can('vendors.edit') && <Button size="sm" variant="secondary" onClick={onStanding}><ShieldAlert className="h-4 w-4" /> {st === 'active' ? 'Put on hold or block' : 'Change standing'}</Button>}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <section aria-label="Profile" className="grid gap-1.5 rounded-xl border border-line p-3">
          <b className="text-[13.5px]">Profile</b>
          <dl className="grid gap-2 sm:grid-cols-2">
          <KV k="Contact person" v={v.contactPerson || '—'} />
          <KV k="Phone" v={v.phone || '—'} />
          <KV k="Email" v={v.email || '—'} />
          <KV k="GSTIN" v={v.gstin || '—'} />
          <KV k="PAN" v={v.pan || '—'} />
          <KV k="Address" v={[v.address, v.city, v.state].filter(Boolean).join(', ') || '—'} />
          <KV k="Warranty to you" v={v.warrantyMonths != null ? `${v.warrantyMonths} months` : '—'} />
          </dl>
          <div className="grid gap-1">
            <span className="text-xs font-bold text-dim">Brands</span>
            {v.brands?.length ? <span className="flex flex-wrap gap-1">{v.brands.map((b) => <Badge key={b} tone="accent">{b}</Badge>)}</span> : <span className="text-[13px] text-dim">None set</span>}
          </div>
          {v.notes && <p className="text-[12.5px] text-dim">{v.notes}</p>}
        </section>
        <BankBox v={v} />
      </div>
      {can('vendors.view') && <VendorCredit vendorId={v.id} />}
      {(can('purchases.view') || can('inventory.view')) && <VendorStock vendorId={v.id} />}
      {can('vendors.view') && <PortalAccess vendorId={v.id} />}
    </div>
  )
}

/** The bank account, its number masked; staff who edit vendors can see it whole (each look is recorded). */
function BankBox({ v }: { v: VendorProfile }) {
  const can = useCan()
  const [whole, setWhole] = useState<string | null>(null)
  useEffect(() => { setWhole(null) }, [v.id, v.bank?.last4])
  // Shown whole for a minute, then masked again.
  useEffect(() => {
    if (!whole) return
    const t = setTimeout(() => setWhole(null), 60_000)
    return () => clearTimeout(t)
  }, [whole])
  const reveal = useMutation({
    mutationFn: () => get<{ accountNo: string }>(`/billing/vendors/${v.id}/bank-account`),
    onSuccess: (r) => setWhole(r.accountNo),
    onError: errMsg,
  })
  const b = v.bank
  return (
    <section aria-label="Bank account" className="grid content-start gap-1.5 rounded-xl border border-line p-3">
      <b className="text-[13.5px]">Bank account</b>
      {!b ? (
        <p className="text-[13px] text-dim">No bank details saved.{can('vendors.edit') ? ' Add them with Edit.' : ''}</p>
      ) : (
        <dl className="grid gap-2 sm:grid-cols-2">
          <KV k="Account holder" v={b.holder || '—'} />
          <KV
            k="Account number"
            v={
              <span className="inline-flex items-center gap-1.5">
                <span className="font-mono tabular-nums">{whole || b.accountMasked}</span>
                {can('vendors.edit') && (
                  whole
                    ? <Button size="icon" variant="ghost" aria-label="Hide the account number" onClick={() => setWhole(null)}><EyeOff className="h-4 w-4" /></Button>
                    : <Button size="icon" variant="ghost" aria-label="Show the whole account number" loading={reveal.isPending} onClick={() => reveal.mutate()}><Eye className="h-4 w-4" /></Button>
                )}
              </span>
            }
          />
          <KV k="IFSC" v={b.ifsc || '—'} />
          <KV k="Bank" v={[b.bankName, b.branch].filter(Boolean).join(', ') || '—'} />
          <KV k="UPI ID" v={b.upiId || '—'} />
          {b.changedAt && <p className="text-xs text-dim sm:col-span-2">Last changed {fmtDate(b.changedAt)}{b.changedByName ? ` by ${b.changedByName}` : ''}. A change is told to the Super Admins and the staff who pay vendors.</p>}
        </dl>
      )}
    </section>
  )
}

/** Active, on hold or blocked, with the reason. */
function StandingDialog({ v, open, onClose }: { v: VendorProfile; open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const [status, setStatus] = useState<VendorStatus>(statusOf(v))
  const [reason, setReason] = useState('')
  useEffect(() => { if (open) { setStatus(statusOf(v)); setReason(v.statusReason || '') } }, [open, v])
  const m = useMutation({
    mutationFn: () => post<VendorProfile>(`/billing/vendors/${v.id}/status`, { status, reason: status === 'active' ? undefined : reason.trim() }),
    onSuccess: (r) => {
      toast.success(`${r.name}: ${STATUS_LABEL[statusOf(r)]}`)
      qc.setQueryData(['billing', 'vendors', 'one', v.id], r)
      refreshBilling(qc)
      onClose()
    },
    onError: errMsg,
  })
  const needsReason = status !== 'active'
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Standing of ${v.name}`}
      description="On hold and blocked refuse new requests for quotation and purchase orders; what is open still finishes, and its bills can always be paid. Blocked vendors are also left out of the vendor pickers."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={needsReason && reason.trim().length < 3} loading={m.isPending} onClick={() => m.mutate()}>Save</Button></>}
    >
      <div className="grid gap-3">
        <Segmented label="Standing" value={status} onChange={setStatus} options={[{ value: 'active', label: 'Active' }, { value: 'on_hold', label: 'On hold' }, { value: 'blocked', label: 'Blocked' }]} />
        {needsReason && (
          <Field label="Why" hint="Required, at least 3 characters. Only your staff see this.">
            <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus aria-required />
          </Field>
        )}
      </div>
    </Dialog>
  )
}

function OrdersTab({ vendorId, go }: { vendorId: string; go: (to: string) => void }) {
  const q = useQuery({ queryKey: ['procure', 'orders', 'vendor', vendorId], queryFn: () => get<OrderRow[]>(`/procure/orders${qs({ vendorId })}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  return (
    <Rows
      rows={q.data}
      empty="No purchase orders to this vendor yet"
      head={<tr><th className={th}>Order</th><th className={th}>Date</th><th className={th}>Status</th><th className={`${th} text-right`}>Total</th><th className={`${th} text-right`}>To pay</th></tr>}
      row={(o) => (
        <tr key={o.id} onClick={() => go(`/billing?tab=buying&po=${o.id}`)} className="cursor-pointer border-t border-line hover:bg-hover">
          <td className={td}><b>{o.number}</b><span className="block text-xs text-faint">{o.items.length} line{o.items.length === 1 ? '' : 's'}</span></td>
          <td className={`${td} text-dim`}>{fmtDate(o.date)}</td>
          <td className={td}>
            <span className="flex flex-wrap gap-1">
              <Badge tone={PO_LABEL[o.status][1]}>{PO_LABEL[o.status][0]}</Badge>
              {(o.status === 'open' || o.status === 'partly_received') && o.vendorState && <Badge tone={o.vendorState === 'sent' ? 'warn' : o.vendorState === 'declined' ? 'bad' : 'ok'}>{o.vendorState === 'sent' ? 'Waiting for vendor' : o.vendorState === 'declined' ? 'Vendor declined' : 'Approved by vendor'}</Badge>}
            </span>
          </td>
          <td className={`${td} text-right tabular-nums`}>{money(o.totals.grandTotal)}</td>
          <td className={`${td} text-right tabular-nums`}>{o.money ? money(Math.max(0, o.money.balance)) : '—'}</td>
        </tr>
      )}
    />
  )
}

function BillsTab({ vendorId, go }: { vendorId: string; go: (to: string) => void }) {
  const q = useQuery({ queryKey: ['billing', 'purchases', 'vendor', vendorId], queryFn: () => api<Page<Purchase>>(`/billing/purchases${qs({ vendorId, limit: 100 })}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  return (
    <>
      <Rows
        rows={q.data?.data}
        empty="No bills from this vendor yet"
        head={<tr><th className={th}>Bill</th><th className={th}>Date</th><th className={th}>Status</th><th className={`${th} text-right`}>Total</th><th className={`${th} text-right`}>Balance</th></tr>}
        row={(p) => (
          <tr key={p.id} onClick={() => go(`/billing/purchases/${p.id}`)} className="cursor-pointer border-t border-line hover:bg-hover">
            <td className={td}><b>{p.number}</b>{p.billNo && <span className="block text-xs text-faint">Bill {p.billNo}</span>}</td>
            <td className={`${td} text-dim`}>{fmtDate(p.date)}{p.dueDate ? <span className="block text-xs">due {fmtDate(p.dueDate)}</span> : null}</td>
            <td className={td}><Badge tone={BILL_TONE[p.status]}>{p.status}</Badge></td>
            <td className={`${td} text-right tabular-nums`}>{money(p.totals.grandTotal)}</td>
            <td className={cn(td, 'text-right tabular-nums', p.balance > 0 && 'font-bold text-warn')}>{money(p.balance)}</td>
          </tr>
        )}
      />
      {q.data && q.data.meta.total > q.data.data.length && <p className="text-xs text-faint">The latest {q.data.data.length} of {q.data.meta.total}. The statement has them all.</p>}
    </>
  )
}

function PaymentsTab({ vendorId }: { vendorId: string }) {
  const q = useQuery({ queryKey: ['billing', 'vendor-payments', 'vendor', vendorId], queryFn: () => api<Page<VendorPayment>>(`/billing/vendor-payments${qs({ vendorId, limit: 100 })}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  const billOf = (p: VendorPayment) => (p.purchaseId && typeof p.purchaseId === 'object' ? p.purchaseId : null)
  return (
    <Rows
      rows={q.data?.data}
      empty="No payments to this vendor yet"
      head={<tr><th className={th}>Paid on</th><th className={th}>How</th><th className={th}>Against</th><th className={`${th} text-right`}>Amount</th></tr>}
      row={(p) => (
        <tr key={p.id} className="border-t border-line">
          <td className={`${td} text-dim`}>{fmtDate(p.paidAt)}</td>
          <td className={td}>{p.mode}{p.reference ? <span className="block text-xs text-faint">{p.reference}</span> : null}</td>
          <td className={td}>{billOf(p) ? <Link className="font-bold text-accent hover:underline" to={`/billing/purchases/${billOf(p)!.id}`}>{billOf(p)!.number}</Link> : <span className="text-dim">On account</span>}</td>
          <td className={`${td} text-right font-bold tabular-nums`}>{money(p.amount)}</td>
        </tr>
      )}
    />
  )
}

function ClaimsTab({ vendorId, go }: { vendorId: string; go: (to: string) => void }) {
  const q = useQuery({ queryKey: ['procure', 'claims', 'vendor', vendorId], queryFn: () => get<{ items: ClaimRow[]; total: number }>(`/procure/claims${qs({ vendorId, limit: 100 })}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  return (
    <Rows
      rows={q.data?.items}
      empty="No shortage or damage claims with this vendor"
      head={<tr><th className={th}>Claim</th><th className={th}>Raised</th><th className={th}>State</th><th className={`${th} text-right`}>Amount</th></tr>}
      row={(c) => (
        <tr key={c.id} onClick={() => go(`/billing?tab=buying&claim=${c.id}`)} className="cursor-pointer border-t border-line hover:bg-hover">
          <td className={td}><b>{c.number}</b><span className="block text-xs text-faint">{c.kind === 'damage' ? 'Damaged' : 'Did not come'} · {c.units} unit{c.units === 1 ? '' : 's'} · {c.orderNumber} / {c.receiptNumber}</span></td>
          <td className={`${td} text-dim`}>{fmtDate(c.createdAt)}</td>
          <td className={td}><Badge tone={(CLAIM_LABEL[c.state] || ['', 'neutral'])[1]}>{(CLAIM_LABEL[c.state] || [c.state])[0]}</Badge></td>
          <td className={`${td} text-right tabular-nums`}>{money(c.amount)}</td>
        </tr>
      )}
    />
  )
}

function QuotesTab({ vendorId, go }: { vendorId: string; go: (to: string) => void }) {
  const q = useQuery({ queryKey: ['procure', 'quotes', 'vendor', vendorId], queryFn: () => get<Quote[]>(`/procure/quotes${qs({ vendorId })}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  return (
    <Rows
      rows={q.data}
      empty="No requests for quotation to this vendor yet"
      head={<tr><th className={th}>Request</th><th className={th}>Asked</th><th className={th}>State</th><th className={`${th} text-right`}>Quoted with GST</th></tr>}
      row={(x) => (
        <tr key={x.id} onClick={() => go(`/billing?tab=buying&rfq=${x.id}`)} className="cursor-pointer border-t border-line hover:bg-hover">
          <td className={td}><b>{x.number}</b><span className="block text-xs text-faint">{x.requestNumber ? `For ${x.requestNumber} · ` : ''}{x.items.length} item{x.items.length === 1 ? '' : 's'}</span></td>
          <td className={`${td} text-dim`}>{fmtDate(x.createdAt)}</td>
          <td className={td}><Badge tone={QUOTE_LABEL[x.status][1]}>{QUOTE_LABEL[x.status][0]}</Badge>{x.expired && <Badge tone="bad" className="ml-1">Expired</Badge>}</td>
          <td className={`${td} text-right tabular-nums`}>{x.totals ? money(x.totals.grandTotal) : '—'}</td>
        </tr>
      )}
    />
  )
}

function StatementTab({ vendorId, onClose }: { vendorId: string; onClose: () => void }) {
  const to = ymd()
  const q = useQuery({ queryKey: ['billing', 'ledger', 'vendor', vendorId, to], queryFn: () => get<Ledger>(`/billing/ledger/vendor/${vendorId}${qs({ to })}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={4} />
  return (
    <div className="grid gap-2">
      <p className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="flex-1 text-dim">Every bill and payment, with what is owed after each.</span>
        <Link to={`/billing/ledger/vendor/${vendorId}`} onClick={onClose} className="font-bold text-accent hover:underline">Full page, by period</Link>
      </p>
      <LedgerTable l={q.data} vendor />
    </div>
  )
}
