import { useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import * as D from '@radix-ui/react-dialog'
import { useQuery } from '@tanstack/react-query'
import { BookOpen, ExternalLink, FilePlus2, FileText, IndianRupee, Mail, MapPin, MessageCircle, Pencil, Phone, SearchX, Wrench, X, type LucideIcon } from 'lucide-react'
import { ApiError, get } from '@/lib/api'
import { DOC_LABEL, SERVICE_COLOR, type BillingDoc, type Customer, type Payment, type Service } from '@/lib/types'
import { cn, fmtDate, fmtDateTime, inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button, buttonClass } from '@/components/ui/button'
import { Avatar, Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { BranchChip } from '../settings/Branches'
import { ServiceForm } from '../services/ServiceForm'
import { useTicketSheet } from '../services/sheet-store'
import { statusTone } from '../billing/BillingPage'
import { useDocSheet } from '../billing/doc-sheet-store'
import { LedgerDialog } from '../billing/LedgerView'
import { CustomerForm } from './CustomerForm'

/** The parts of GET /customers/:id/full (the customer page's data) this panel shows; lists come permission-filtered. */
type Full = {
  customer: Customer
  services: (Service & { open?: boolean })[] // `open: false`: listed, but not this login's to open
  docs: (BillingDoc & { open?: boolean })[]
  payments: Payment[]
  summary: { billed: number; paid: number; outstanding: number; tickets: number; openTickets: number }
}

/** Paise with decimals, like the billing pages. */
const rs = (p?: number | null) => inr(p, { decimals: true })
/** Lists start short; "Show all" opens the rest. */
const FIRST = 6

/**
 * Customer quick view: a right-hand panel (full screen on phones) with the customer's contact
 * details, money and ticket totals, bills and quotations, payments received and service tickets,
 * plus the everyday actions of the customer page. Bills open in the document quick view and tickets
 * in the ticket quick view, on top of this one. Opened with `useCustomerSheet.getState().open(id)`
 * and rendered by CustomerSheetHost.
 */
export default function CustomerSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const content = useRef<HTMLDivElement>(null)
  const q = useQuery({ queryKey: ['customer', id], queryFn: () => get<Full>(`/customers/${id}/full`) })
  const data = q.data
  // 404 for an archived customer or one outside the viewer's scope; that wins over a cached copy.
  const gone = q.error instanceof ApiError && [403, 404].includes(q.error.status)
  return (
    <D.Root open onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="scrim fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[2px]" />
        <D.Content
          ref={content}
          tabIndex={-1}
          onOpenAutoFocus={(e) => {
            // Focus the panel itself (not its first link), so screen readers start at the heading.
            e.preventDefault()
            content.current?.focus()
          }}
          className="sheet app-frame fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col overflow-hidden shadow-pop outline-none md:inset-y-3 md:right-3 md:rounded-[30px] md:border md:border-edge"
        >
          {data && !gone ? (
            <CustomerPanel data={data} onClose={onClose} />
          ) : (
            <>
              <div className="flex items-start gap-3 border-b border-line bg-surface px-5 py-4 md:px-6">
                <div className="min-w-0 flex-1">
                  <D.Title className="text-lg font-extrabold tracking-tight">{q.error ? (data ? data.customer.name : 'Customer') : 'Loading customer…'}</D.Title>
                  {!q.error && <Skeleton className="mt-2 h-5 w-48" />}
                </div>
                <CloseButton />
              </div>
              <D.Description className="sr-only">Customer details</D.Description>
              <div className="p-5 md:p-6">
                {gone ? (
                  <Empty icon={<SearchX className="h-6 w-6" />} title="This customer isn’t available" action={<Button variant="secondary" onClick={onClose}>Close</Button>}>
                    They may have been archived, or they are not a customer you can see.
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

/** Placeholder shaped like the panel: contact card, actions, facts, then lists. */
const Loading = () => (
  <div className="space-y-5" aria-busy="true" aria-label="Loading">
    <Skeleton className="h-24 rounded-2xl" />
    <div className="flex gap-2">
      <Skeleton className="h-8 w-20" />
      <Skeleton className="h-8 w-24" />
      <Skeleton className="h-8 w-28" />
    </div>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Skeleton className="h-11" />
      <Skeleton className="h-11" />
      <Skeleton className="h-11" />
      <Skeleton className="h-11" />
    </div>
    <Skeleton className="h-48 rounded-2xl" />
  </div>
)

function CustomerPanel({ data, onClose }: { data: Full; onClose: () => void }) {
  const c = data.customer
  const can = useCan()
  const navigate = useNavigate()
  const profile = useAuth((s) => s.profile)
  const seeServices = allowed(profile, { perm: 'services.view', feature: 'service' })
  const newTicket = allowed(profile, { perm: 'services.create', feature: 'service' })
  const seeBilling = allowed(profile, { perm: 'billing.view', feature: 'billing' })
  const newBill = allowed(profile, { perm: 'billing.create', feature: 'billing' })
  const seePaid = can('payments.view') || can('billing.view')
  const [edit, setEdit] = useState(false)
  const [svc, setSvc] = useState(false)
  const [ledger, setLedger] = useState(false)

  const wa = (c.whatsapp || c.phone || '').replace(/\D/g, '')
  const place = [c.address, c.city, [c.state, c.pincode].filter(Boolean).join(' ')].filter(Boolean).join(', ')
  const chip = buttonClass({ variant: 'secondary', size: 'sm' })
  const { outstanding } = data.summary

  /** A quick view already open (under this panel) comes back by closing this one; otherwise it opens on top. */
  const openDoc = (docId: string) => {
    if (useDocSheet.getState().id === docId) onClose()
    else useDocSheet.getState().open(docId)
  }
  const openTicket = (sid: string) => {
    if (useTicketSheet.getState().id === sid) onClose()
    else useTicketSheet.getState().open(sid)
  }

  // Payments carry bare ids: name the invoice and ticket from this customer's own lists.
  const docNo = new Map(data.docs.map((d) => [d.id, d.number]))
  const ticketNo = new Map(data.services.map((s) => [s.id, s.ticketNo]))
  const paidFor = (p: Payment) => {
    const doc = p.docId && typeof p.docId === 'object' ? p.docId.number : p.docId ? docNo.get(p.docId) : undefined
    const svcNo = p.serviceId && typeof p.serviceId === 'object' ? p.serviceId.ticketNo : p.serviceId ? ticketNo.get(p.serviceId) : undefined
    return [doc, svcNo != null ? `Ticket #${svcNo}` : ''].filter(Boolean).join(' · ')
  }

  return (
    <>
      <header className="flex items-start gap-3 border-b border-line bg-surface px-5 py-4 md:px-6">
        <Avatar name={c.name} className="mt-1" />
        <div className="min-w-0 flex-1">
          <p className="kick truncate">Customer</p>
          <D.Title className="truncate text-[22px] font-extrabold leading-tight tracking-tight">{c.name}</D.Title>
          <D.Description className="sr-only">Customer quick view: contact details, totals, bills and quotations, payments received and service tickets.</D.Description>
          {c.company && <p className="truncate text-[13px] text-dim">{c.company}</p>}
          <BranchChip id={c.branchId} className="mt-1" />
        </div>
        <Link to={`/customers/${c.id}`} onClick={onClose} className={buttonClass({ variant: 'ghost', size: 'sm', className: 'h-10' })} aria-label="Open full page">
          <ExternalLink className="h-4 w-4" />
          <span className="hidden sm:inline">Full page</span>
        </Link>
        <CloseButton />
      </header>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
        <div className="space-y-5 px-5 py-5 md:px-6">
          <section aria-label="Contact" className="rounded-2xl bg-s2 p-4">
            {c.phone || c.email || place || c.gstin ? (
              <div className="space-y-1 text-[13px]">
                {c.phone && <p className="text-[15px] font-extrabold tabular-nums tracking-wide">{c.phone}</p>}
                {c.whatsapp && c.whatsapp !== c.phone && <p className="tabular-nums text-dim">WhatsApp {c.whatsapp}</p>}
                {c.email && (
                  <a href={`mailto:${c.email}`} className="flex min-w-0 items-center gap-1.5 text-dim hover:text-accent">
                    <Mail className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
                    <span className="truncate">{c.email}</span>
                  </a>
                )}
                {place && (
                  <p className="flex items-start gap-1.5 text-dim">
                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
                    <span className="min-w-0 break-words">{place}</span>
                  </p>
                )}
                {c.gstin && <p className="text-xs text-dim">GSTIN {c.gstin}</p>}
                <p className="text-xs text-faint">Customer since {fmtDate(c.createdAt)}</p>
              </div>
            ) : (
              <>
                <p className="text-[13px] text-dim">No phone number or address on this customer yet.</p>
                <p className="mt-1 text-xs text-faint">Customer since {fmtDate(c.createdAt)}</p>
              </>
            )}
            {(c.phone || wa || c.address || c.city) && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {c.phone && (
                  <a href={`tel:${c.phone}`} className={chip}>
                    <Phone className="h-3.5 w-3.5" /> Call
                  </a>
                )}
                {wa && (
                  <a href={`https://wa.me/${wa.length === 10 ? '91' + wa : wa}`} target="_blank" rel="noreferrer" className={chip}>
                    <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
                  </a>
                )}
                {(c.address || c.city) && (
                  <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`} target="_blank" rel="noreferrer" className={chip}>
                    <MapPin className="h-3.5 w-3.5" /> Map
                  </a>
                )}
              </div>
            )}
          </section>

          {(can('customers.edit') || newTicket || newBill || seeBilling) && (
            <div className="flex flex-wrap gap-1.5">
              {can('customers.edit') && (
                <Button variant="secondary" size="sm" onClick={() => setEdit(true)}>
                  <Pencil className="h-3.5 w-3.5" /> Edit
                </Button>
              )}
              {newTicket && (
                <Button variant="secondary" size="sm" onClick={() => setSvc(true)}>
                  <Wrench className="h-3.5 w-3.5" /> New ticket
                </Button>
              )}
              {newBill && (
                <>
                  <Button variant="secondary" size="sm" onClick={() => navigate(`/billing/new?type=invoice&customer=${c.id}`)}>
                    <FilePlus2 className="h-3.5 w-3.5" /> New invoice
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => navigate(`/billing/new?type=quotation&customer=${c.id}`)}>
                    <FilePlus2 className="h-3.5 w-3.5" /> New quotation
                  </Button>
                </>
              )}
              {seeBilling && (
                <Button variant="secondary" size="sm" onClick={() => setLedger(true)}>
                  <BookOpen className="h-3.5 w-3.5" /> Ledger
                </Button>
              )}
            </div>
          )}

          {(seeServices || seePaid || can('billing.view')) && (
            <dl className="grid grid-cols-3 gap-2" data-testid="customer-tiles">
              {seeServices && <Tile k="Tickets" v={data.summary.tickets ? `${data.summary.tickets} · ${data.summary.openTickets} open` : 'None yet'} />}
              {seePaid && <Tile k="Paid" v={rs(data.summary.paid)} className="text-ok" />}
              {can('billing.view') && <Tile k="Outstanding" v={rs(outstanding)} className={outstanding > 0 ? 'text-bad' : undefined} />}
            </dl>
          )}

          {can('billing.view') && (
            <Section icon={FileText} label="Bills & quotations" count={data.docs.length} extra={outstanding > 0 && <span className="normal-case tracking-normal text-bad">· {rs(outstanding)} due</span>}>
              <ShowMore items={data.docs} empty="No bills or quotations yet.">
                {(d) => {
                  const inner = (
                    <>
                      <FileText className="h-4 w-4 shrink-0 text-faint" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <b className="block truncate text-[13.5px]">{d.number}</b>
                        <span className="block truncate text-xs text-dim">
                          {DOC_LABEL[d.type]} · {fmtDate(d.date)}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <b className="block text-[13px] tabular-nums">{rs(d.totals.grandTotal)}</b>
                        <Badge tone={statusTone(d.status)}>{d.status}</Badge>
                      </span>
                    </>
                  )
                  return seeBilling && d.open !== false ? (
                    <button type="button" onClick={() => openDoc(d.id)} className={cn(row, 'hover:border-accent/50')}>
                      {inner}
                    </button>
                  ) : (
                    <div className={row}>{inner}</div>
                  )
                }}
              </ShowMore>
            </Section>
          )}

          {seePaid && (
            <Section icon={IndianRupee} label="Payments received" count={data.payments.length}>
              <ShowMore items={data.payments} empty="No payments received yet.">
                {(p) => {
                  const forWhat = paidFor(p)
                  return (
                    <div className={row}>
                      <IndianRupee className="h-4 w-4 shrink-0 text-faint" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <b className="block text-[13.5px] tabular-nums">{rs(p.amount)}</b>
                        <span className="block break-words text-xs text-dim">{[p.mode, p.reference, forWhat].filter(Boolean).join(' · ')}</span>
                      </span>
                      <span className="shrink-0 text-right text-xs text-dim">{fmtDateTime(p.receivedAt)}</span>
                    </div>
                  )
                }}
              </ShowMore>
            </Section>
          )}

          {seeServices && (
            <Section icon={Wrench} label="Services & jobs" count={data.services.length}>
              <ShowMore items={data.services} empty="No service tickets yet.">
                {(s) => {
                  const inner = (
                    <>
                      <Wrench className="h-4 w-4 shrink-0 text-faint" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <b className="block truncate text-[13.5px]">
                          #{s.ticketNo} · {s.issueType || s.kind}
                        </b>
                        <span className="block truncate text-xs text-dim">{[fmtDate(s.createdAt), s.technicianId?.name].filter(Boolean).join(' · ')}</span>
                      </span>
                      <Badge color={SERVICE_COLOR[s.status]} className="shrink-0">
                        {s.status}
                      </Badge>
                    </>
                  )
                  // Another crew's ticket is still part of the customer's history, but there is nothing to open.
                  return s.open === false ? (
                    <div className={row} title="Your login cannot open this ticket">{inner}</div>
                  ) : (
                    <button type="button" onClick={() => openTicket(s.id)} className={cn(row, 'hover:border-accent/50')}>
                      {inner}
                    </button>
                  )
                }}
              </ShowMore>
            </Section>
          )}
        </div>
      </div>

      <CustomerForm open={edit} onOpenChange={setEdit} customer={c} />
      {seeBilling && <LedgerDialog customer={ledger ? { id: c.id, name: c.name } : null} onClose={() => setLedger(false)} />}
      {newTicket && <ServiceForm open={svc} onOpenChange={setSvc} customer={c} />}
    </>
  )
}

const row = 'flex w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2 text-left'

function Section({ icon: Icon, label, count, extra, children }: { icon: LucideIcon; label: string; count?: number; extra?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={label} className="border-t border-line pt-5">
      <h3 className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] font-extrabold uppercase tracking-wider text-faint">
        <Icon className="h-4 w-4 shrink-0 text-accent" aria-hidden /> {label}
        {count != null && <span className="tabular-nums">· {count}</span>}
        {extra}
      </h3>
      {children}
    </section>
  )
}

/** A total in a tinted tile: tickets, paid, outstanding. */
function Tile({ k, v, className }: { k: string; v: ReactNode; className?: string }) {
  return (
    <div className="min-w-0 rounded-2xl bg-s2 px-3 py-2.5 sm:px-4 sm:py-3">
      <dt className="truncate text-[10.5px] font-bold uppercase tracking-wider text-faint sm:text-[11px]">{k}</dt>
      <dd className={cn('mt-0.5 break-words text-[14px] font-extrabold tabular-nums sm:text-[16px]', className)}>{v}</dd>
    </div>
  )
}

/** The first few rows, then "Show all n" for the rest; a short line when there are none. */
function ShowMore<T extends { id: string }>({ items, empty, children }: { items: T[]; empty: string; children: (item: T) => ReactNode }) {
  const [all, setAll] = useState(false)
  if (!items.length) return <p className="text-[13px] text-faint">{empty}</p>
  const shown = all ? items : items.slice(0, FIRST)
  return (
    <>
      <ul className="space-y-1.5">
        {shown.map((x) => (
          <li key={x.id}>{children(x)}</li>
        ))}
      </ul>
      {items.length > FIRST && (
        <button type="button" onClick={() => setAll((a) => !a)} aria-expanded={all} className="mt-2 inline-flex min-h-9 items-center text-[13px] font-bold text-accent hover:underline">
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </>
  )
}
