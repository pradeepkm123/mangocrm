import { useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import * as D from '@radix-ui/react-dialog'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Ban, BookOpen, Copy, ExternalLink, FileDown, FileMinus, FileText, IndianRupee, Link2, MoreHorizontal, Package, Pencil, Phone, Printer, SearchX, Truck, X, type LucideIcon } from 'lucide-react'
import { ApiError, get, post } from '@/lib/api'
import { DOC_LABEL, type DocType } from '@/lib/types'
import { cn, fmtDate, fmtDateTime } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button, buttonClass } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { FileList } from '@/components/media'
import { errMsg } from '../shared'
import { EmailedNote, SendDocEmail } from '../mail/Compose'
import { useCustomerSheet } from '../customers/customer-sheet-store'
import { statusTone } from './BillingPage'
import { PaymentDialog } from './PaymentDialog'
import { DeliveryDialog } from './DeliveryDialog'
import { PrintDoc } from './PrintDoc'
import { money, openPdf, refId, refName, refreshBilling } from './kit'
import { useDocSheet } from './doc-sheet-store'
import type { BDoc, PrintData, Template } from './types'

/**
 * Billing document quick view (invoice, quotation, proforma, challan, credit note): a right-hand
 * panel (full screen on phones) with the customer, items, totals, payments and linked documents, or
 * the printable document itself, plus the everyday actions of the document page under the same
 * permissions. Opened with `useDocSheet.getState().open(id)` and rendered by DocSheetHost.
 */
export default function DocSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const content = useRef<HTMLDivElement>(null)
  const q = useQuery({ queryKey: ['doc', id], queryFn: () => get<BDoc>(`/billing/docs/${id}`) })
  const d = q.data
  // 404 for a deleted document or one outside the viewer's scope; that wins over a cached copy.
  const gone = q.error instanceof ApiError && [403, 404].includes(q.error.status)
  return (
    <D.Root open onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="scrim fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[2px]" />
        <D.Content
          ref={content}
          tabIndex={-1}
          onOpenAutoFocus={(e) => {
            // Focus the panel itself (not its first button), so screen readers start at the heading.
            e.preventDefault()
            content.current?.focus()
          }}
          className="sheet app-frame fixed inset-y-0 right-0 z-50 flex w-full max-w-3xl flex-col overflow-hidden shadow-pop outline-none md:inset-y-3 md:right-3 md:rounded-[30px] md:border md:border-edge"
        >
          {d && !gone ? (
            <DocPanel d={d} onClose={onClose} />
          ) : (
            <>
              <div className="flex items-start gap-3 border-b border-line bg-surface px-5 py-4 md:px-6">
                <div className="min-w-0 flex-1">
                  <D.Title className="text-lg font-extrabold tracking-tight">{q.error ? (d ? d.number : 'Document') : 'Loading document…'}</D.Title>
                  {!q.error && <Skeleton className="mt-2 h-5 w-48" />}
                </div>
                <CloseButton />
              </div>
              <D.Description className="sr-only">Billing document details</D.Description>
              <div className="p-5 md:p-6">
                {gone ? (
                  <Empty icon={<SearchX className="h-6 w-6" />} title="This document isn’t available" action={<Button variant="secondary" onClick={onClose}>Close</Button>}>
                    It may have been deleted, or it is not one you can see.
                  </Empty>
                ) : q.error ? (
                  <ErrorState error={q.error} onRetry={q.refetch} />
                ) : (
                  <Loading />
                )}
              </div>
            </>
          )}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

const CloseButton = () => (
  <D.Close className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line text-dim hover:bg-hover hover:text-fg" aria-label="Close">
    <X className="h-5 w-5" />
  </D.Close>
)

/** Placeholder shaped like the panel: actions, customer card, facts, items. */
const Loading = () => (
  <div className="space-y-5" aria-busy="true" aria-label="Loading">
    <div className="flex gap-2">
      <Skeleton className="h-10 w-36" />
      <Skeleton className="h-10 w-20" />
      <Skeleton className="h-10 w-20" />
    </div>
    <Skeleton className="h-20 rounded-2xl" />
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      <Skeleton className="h-11" />
      <Skeleton className="h-11" />
      <Skeleton className="h-11" />
    </div>
    <Skeleton className="h-56 rounded-2xl" />
  </div>
)

const docLabel = (t: string) => DOC_LABEL[t as DocType] || t

function DocPanel({ d, onClose }: { d: BDoc; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const seeCustomer = useAuth((s) => allowed(s.profile, { perm: 'customers.view' }))
  const [view, setView] = useState<'summary' | 'full'>('summary')
  const [pay, setPay] = useState(false)
  const [delivery, setDelivery] = useState(false)
  const print = useQuery({ queryKey: ['billing', 'print-data', d.id, d.balance], queryFn: () => get<PrintData>(`/billing/docs/${d.id}/print-data`) })
  const [template, setTemplate] = useState<Template | null>(null)
  // The company's print format (Billing → Settings), or the one picked here; the tax invoice (GST format) when it is not known.
  const tpl: Template = template || print.data?.template || 'gst'
  // Until the company's format is known (or one is picked) the server's own choice is asked for: the company's format.
  const known = template || print.data?.template
  const customerId = refId(d.customerId)
  const refresh = () => {
    refreshBilling(qc)
    if (customerId) qc.invalidateQueries({ queryKey: ['customer', customerId] })
  }
  // The document page's status endpoint; the quick view only uses it to cancel.
  const status = useMutation({
    mutationFn: (s: 'Cancelled') => post(`/billing/docs/${d.id}/status`, { status: s }),
    onSuccess: (_r, s) => {
      toast.success(`Marked ${s.toLowerCase()}`)
      refresh()
    },
    onError: errMsg,
  })

  // The same rules as the document page (DocView).
  const closed = ['Cancelled', 'Converted'].includes(d.status)
  const credited = d.amountCredited || 0
  const editable = !closed && d.status !== 'Paid' && d.amountPaid === 0 && credited === 0
  const hasDelivery = d.type === 'challan' || d.type === 'invoice'
  const canEdit = can('billing.edit') && editable
  const canPay = can('payments.create') && d.type === 'invoice' && d.balance > 0 && !['Cancelled', 'Draft'].includes(d.status)
  const canCredit = can('billing.create') && d.type === 'invoice' && !['Cancelled', 'Draft'].includes(d.status) && credited < d.totals.grandTotal
  const canDeliver = can('billing.edit') && hasDelivery && d.status !== 'Cancelled'
  const canCopy = can('billing.create') && d.type !== 'credit_note'
  const canCancel = can('billing.edit') && !closed && d.amountPaid === 0

  /** The customer quick view; when it is already open (under this panel), going back to it is closing this one. */
  const openCustomer = () => {
    if (useCustomerSheet.getState().id === customerId) onClose()
    else useCustomerSheet.getState().open(customerId)
  }

  return (
    <>
      <header className="flex items-start gap-2 border-b border-line bg-surface px-5 py-4 md:px-6">
        <div className="min-w-0 flex-1">
          <p className="kick truncate">{DOC_LABEL[d.type]}</p>
          <D.Title className="truncate text-[22px] font-extrabold leading-tight tracking-tight">{d.number}</D.Title>
          <D.Description className="sr-only">{DOC_LABEL[d.type]} quick view: customer, items, totals, payments and linked documents, or the full printable document.</D.Description>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge tone={statusTone(d.status)}>{d.status}</Badge>
            {d.taxMode === 'bos' && <Badge tone="info">Bill of supply</Badge>}
            <span className="ml-1 text-[13px] font-extrabold tabular-nums">{money(d.totals.grandTotal)}</span>
          </div>
        </div>
        <Link to={`/billing/${d.id}`} onClick={onClose} className={buttonClass({ variant: 'ghost', size: 'sm', className: 'h-10' })} aria-label="Open full page">
          <ExternalLink className="h-4 w-4" />
          <span className="hidden sm:inline">Full page</span>
        </Link>
        <CloseButton />
      </header>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
        <div className="space-y-5 px-5 py-5 md:px-6">
          <div className="space-y-2">
            {/* Two even columns on phones, one row on wider screens. */}
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
              {canPay && (
                <Button className="col-span-2" onClick={() => setPay(true)}>
                  <IndianRupee className="h-4 w-4" /> Payment received
                </Button>
              )}
              {canEdit && (
                <Button variant="secondary" onClick={() => navigate(`/billing/${d.id}/edit`)}>
                  <Pencil className="h-4 w-4" /> Edit
                </Button>
              )}
              <Button variant="secondary" onClick={() => openPdf(`/billing/docs/${d.id}/pdf${known ? `?template=${known}` : ''}`)}>
                <FileDown className="h-4 w-4" /> PDF
              </Button>
              <SendDocEmail docId={d.id} />
              {canDeliver && (
                <Button variant="secondary" onClick={() => setDelivery(true)}>
                  <Truck className="h-4 w-4" /> Delivery
                </Button>
              )}
              <Menu>
                <MenuTrigger asChild>
                  <Button variant="ghost" loading={status.isPending}>
                    <MoreHorizontal className="h-4 w-4" /> More
                  </Button>
                </MenuTrigger>
                <MenuContent>
                  <MenuItem onSelect={() => openPdf(`/billing/docs/${d.id}/pdf?template=thermal`)}>
                    <Printer className="h-4 w-4" /> Thermal print
                  </MenuItem>
                  {canCopy && (
                    <MenuItem onSelect={() => navigate(`/billing/new?type=${d.type}&copy=${d.id}`)}>
                      <Copy className="h-4 w-4" /> Duplicate
                    </MenuItem>
                  )}
                  {canCredit && (
                    <MenuItem onSelect={() => navigate(`/billing/new?type=credit_note&against=${d.id}`)}>
                      <FileMinus className="h-4 w-4" /> Credit note
                    </MenuItem>
                  )}
                  {canCancel && (
                    <MenuItem
                      danger
                      onSelect={async () =>
                        (await confirm({ title: `Cancel ${d.number}?`, body: `Cancelled documents stay in the numbering sequence.${d.type === 'invoice' || d.type === 'challan' ? ' Any stock it took out is returned.' : ''}`, confirm: 'Cancel document', danger: true })).ok &&
                        status.mutate('Cancelled')
                      }
                    >
                      <Ban className="h-4 w-4" /> Cancel {DOC_LABEL[d.type].toLowerCase()}
                    </MenuItem>
                  )}
                </MenuContent>
              </Menu>
            </div>
            <EmailedNote kind="billing" id={d.id} className="block" />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              value={view}
              onChange={setView}
              options={[
                { value: 'summary', label: 'Summary' },
                { value: 'full', label: 'Full view' },
              ]}
            />
            {view === 'full' && (
              <Segmented
                value={tpl}
                onChange={setTemplate}
                label="Print layout"
                options={[
                  { value: 'gst', label: d.type === 'invoice' ? 'Tax invoice' : 'GST format' },
                  { value: 'supplier', label: 'Supplier format' },
                  { value: 'classic', label: 'Classic' },
                  { value: 'modern', label: 'Modern' },
                  { value: 'thermal', label: 'Thermal' },
                ]}
              />
            )}
          </div>

          {view === 'full' ? (
            print.data || print.isError ? <PrintDoc d={d} p={print.data} template={tpl} /> : <Skeleton className="h-96 rounded-2xl" />
          ) : (
            <>
              <section aria-label="Customer" className="rounded-2xl bg-s2 p-4">
                <div className="flex items-start gap-3">
                  <Avatar name={d.customerSnapshot.name} />
                  <div className="min-w-0 flex-1">
                    {seeCustomer && customerId && d.customerOpen !== false ? (
                      <button type="button" onClick={openCustomer} className="block max-w-full truncate text-left text-[16px] font-extrabold leading-snug hover:text-accent hover:underline">
                        {d.customerSnapshot.name}
                      </button>
                    ) : (
                      <p className="truncate text-[16px] font-extrabold leading-snug">{d.customerSnapshot.name}</p>
                    )}
                    {d.customerSnapshot.company && <p className="truncate text-[13px] text-dim">{d.customerSnapshot.company}</p>}
                    {d.customerSnapshot.phone && (
                      <a href={`tel:${d.customerSnapshot.phone}`} className="mt-0.5 inline-flex items-center gap-1 text-[13px] tabular-nums text-dim hover:text-accent">
                        <Phone className="h-3.5 w-3.5 text-faint" aria-hidden /> {d.customerSnapshot.phone}
                      </a>
                    )}
                    {d.customerSnapshot.gstin && <p className="text-xs text-dim">GSTIN {d.customerSnapshot.gstin}</p>}
                  </div>
                  {can('billing.view') && customerId && d.customerLedger !== false && (
                    <Link to={`/billing/ledger/customer/${customerId}`} className={buttonClass({ variant: 'secondary', size: 'sm', className: 'shrink-0' })}>
                      <BookOpen className="h-3.5 w-3.5" /> Ledger
                    </Link>
                  )}
                </div>
              </section>

              <DocFacts d={d} />

              <Section icon={Package} label={`Items · ${d.items.length}`}>
                <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                  {d.items.map((i, n) => (
                    <li key={n} className="flex items-start gap-3 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-[13.5px] font-bold">{i.name}</p>
                        <p className="mt-0.5 text-xs tabular-nums text-dim">
                          {[
                            `${i.qty}${i.unit ? ` ${i.unit}` : ''} × ${money(i.unitPrice)}`,
                            i.discountPct ? `Disc ${i.discountPct}%` : '',
                            d.taxMode !== 'bos' ? `GST ${i.gstRate}%` : '',
                            i.hsn ? `HSN ${i.hsn}` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <b className="shrink-0 text-[13.5px] tabular-nums">{money(i.total)}</b>
                    </li>
                  ))}
                </ul>
                <DocTotals d={d} />
              </Section>

              <LinkedDocs d={d} />

              {d.type === 'invoice' && !['Draft', 'Cancelled'].includes(d.status) && (
                <Section icon={IndianRupee} label="Payments received">
                  {d.payments?.length ? (
                    <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
                      {d.payments.map((p) => (
                        <li key={p.id} className="flex items-start gap-3 px-4 py-2.5">
                          <div className="min-w-0 flex-1">
                            <b className="text-[13.5px] tabular-nums">{money(p.amount)}</b>
                            <p className="break-words text-xs text-dim">{[p.mode, p.reference, refName(p.accountId)].filter(Boolean).join(' · ')}</p>
                          </div>
                          <span className="shrink-0 pt-0.5 text-xs text-dim">{fmtDateTime(p.receivedAt)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-[13px] text-faint">No payments received yet.</p>
                  )}
                </Section>
              )}

              {hasDelivery && d.delivery && (
                <Section icon={Truck} label="Delivery">
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
                    <Fact k="Vehicle" v={d.delivery.vehicle} />
                    <Fact k="Driver" v={[d.delivery.driver, d.delivery.driverPhone].filter(Boolean).join(' · ')} />
                    <Fact k="Received by" v={d.delivery.deliveredTo} />
                    <Fact k="Delivered on" v={d.delivery.deliveredAt ? fmtDate(d.delivery.deliveredAt) : ''} />
                    {d.delivery.note && <Fact k="Note" v={d.delivery.note} wide />}
                  </dl>
                  <FileList files={[...(d.delivery.photos || []), ...(d.delivery.signature ? [d.delivery.signature] : [])]} className="mt-3" />
                </Section>
              )}
            </>
          )}
        </div>
      </div>

      <PaymentDialog open={pay} onOpenChange={setPay} docId={d.id} max={d.balance} onDone={refresh} partyId={typeof d.customerId === 'string' ? d.customerId : undefined} />
      {hasDelivery && <DeliveryDialog doc={d} open={delivery} onOpenChange={setDelivery} />}
    </>
  )
}

function Section({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="border-t border-line pt-5">
      <h3 className="mb-2.5 flex items-center gap-2 text-[11.5px] font-extrabold uppercase tracking-wider text-faint">
        <Icon className="h-4 w-4 shrink-0 text-accent" aria-hidden /> {label}
      </h3>
      {children}
    </section>
  )
}

const dt = 'text-[11px] font-bold uppercase tracking-wider text-faint'
const none = <span className="font-semibold text-faint">—</span>

function Fact({ k, v, wide }: { k: string; v?: ReactNode; wide?: boolean }) {
  return (
    <div className={cn('min-w-0', wide && 'col-span-2 sm:col-span-3')}>
      <dt className={dt}>{k}</dt>
      <dd className={cn('mt-0.5 break-words text-[14px] font-bold', wide && 'whitespace-pre-wrap font-semibold')}>{v || none}</dd>
    </div>
  )
}

/** Date, due date (or valid until) and the customer's reference. */
function DocFacts({ d }: { d: BDoc }) {
  const until = d.type === 'quotation' || !!d.validUntil
  const due = d.type === 'invoice' || !!d.dueDate
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
      <Fact k="Date" v={fmtDate(d.date)} />
      {until ? <Fact k="Valid until" v={d.validUntil ? fmtDate(d.validUntil) : ''} /> : due && <Fact k="Due date" v={d.dueDate ? fmtDate(d.dueDate) : ''} />}
      <Fact k="Reference" v={d.reference} />
    </dl>
  )
}

/** The totals block, in the same order as the printed document. */
function DocTotals({ d }: { d: BDoc }) {
  const bos = d.taxMode === 'bos'
  const charges = d.otherCharges?.amount ? d.otherCharges : null
  const linesTaxable = d.totals.taxable - (charges?.amount || 0)
  const showRound = d.roundOff !== false || !!d.totals.roundOff
  const credited = d.amountCredited || 0
  const showBalance = d.type === 'invoice' && d.status !== 'Cancelled'
  return (
    <dl className="mt-3 space-y-1.5 rounded-2xl bg-s2 px-4 py-3 text-[13.5px]">
      <TotalRow k={bos ? 'Sub total' : 'Taxable value'} v={linesTaxable} />
      {charges && <TotalRow k={charges.label || 'Other charges'} v={charges.amount} />}
      {!bos &&
        (d.interState ? (
          <TotalRow k="IGST" v={d.totals.igst} />
        ) : (
          <>
            <TotalRow k="CGST" v={d.totals.cgst} />
            <TotalRow k="SGST" v={d.totals.sgst} />
          </>
        ))}
      {!!d.extraDiscount && <TotalRow k="Discount" v={-d.extraDiscount} />}
      {showRound && <TotalRow k="Round off" v={d.totals.roundOff} />}
      <div className="flex justify-between gap-3 border-t border-line pt-2 text-[16px] font-extrabold">
        <dt>Total</dt>
        <dd className="tabular-nums">{money(d.totals.grandTotal)}</dd>
      </div>
      {showBalance && (
        <>
          <TotalRow k="Received" v={d.amountPaid} className="font-bold text-ok" />
          {credited > 0 && <TotalRow k="Credit notes" v={credited} />}
          <div className={cn('flex justify-between gap-3 font-extrabold', d.balance > 0 && 'text-bad')}>
            <dt>Balance due</dt>
            <dd className="tabular-nums">{money(d.balance)}</dd>
          </div>
        </>
      )}
    </dl>
  )
}

const TotalRow = ({ k, v, className }: { k: string; v: number; className?: string }) => (
  <div className={cn('flex justify-between gap-3', className)}>
    <dt className={className ? undefined : 'text-dim'}>{k}</dt>
    <dd className="tabular-nums">{money(v)}</dd>
  </div>
)

/** The document it was made from or is against, and its credit notes: each opens in this panel. */
function LinkedDocs({ d }: { d: BDoc }) {
  const rows: { id: string; number: string; sub: string; status?: string; total?: number }[] = [
    ...(d.againstDoc ? [{ id: d.againstDoc.id, number: d.againstDoc.number, sub: `Against this ${docLabel(d.againstDoc.type).toLowerCase()}` }] : []),
    ...(d.sourceDoc ? [{ id: d.sourceDoc.id, number: d.sourceDoc.number, sub: `Made from this ${docLabel(d.sourceDoc.type).toLowerCase()}` }] : []),
    ...(d.creditNotes || []).map((n) => ({ id: n.id, number: n.number, sub: `Credit note · ${fmtDate(n.date)}`, status: n.status, total: n.totals.grandTotal })),
  ]
  if (!rows.length) return null
  return (
    <Section icon={Link2} label="Linked documents">
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => useDocSheet.getState().open(r.id)} className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2 text-left hover:border-accent/50">
              <FileText className="h-4 w-4 shrink-0 text-faint" aria-hidden />
              <span className="min-w-0 flex-1">
                <b className="block truncate text-[13.5px]">{r.number}</b>
                <span className="block truncate text-xs text-dim">{r.sub}</span>
              </span>
              {(r.status || r.total != null) && (
                <span className="shrink-0 text-right">
                  {r.total != null && <b className="block text-[13px] tabular-nums">{money(r.total)}</b>}
                  {r.status && <Badge tone={statusTone(r.status)}>{r.status}</Badge>}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </Section>
  )
}
