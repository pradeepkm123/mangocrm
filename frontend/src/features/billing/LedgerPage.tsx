import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, FilePlus2, Printer, ShieldCheck } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Badge, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { DateRange, money, openPdf, periodLabel, type Range } from './kit'
import { TermsDialog } from './tabs/CustomersTab'
import { LedgerTable, LedgerViewSwitch, StaffLedger, type LedgerView } from './LedgerView'
import { ledgerPdfPath, type LedgerPeriod } from './ledger/useLedgerSheet'
import type { Ledger } from './types'

/** The days the list is showing, as the PDF route takes them ("All time" has no From). */
const periodOfRange = (r: Range): LedgerPeriod => (r.from ? { mode: 'range', from: r.from, to: r.to } : { mode: 'all' })

/**
 * Customer or vendor ledger. "Ledger" (the first view) is the paper the server makes, in the Account or the Tally layout, for any period,
 * and Print opens its PDF; "List" is the opening balance, each bill, credit note and payment with its running balance, each one opening its document.
 */
export default function LedgerPage() {
  const { kind = 'customer', id = '' } = useParams()
  const vendor = kind === 'vendor'
  const can = useCan()
  const org = useAuth((s) => s.profile?.tenant)
  const [view, setView] = useState<LedgerView>('ledger')
  const [range, setRange] = useState<Range>({ from: '', to: ymd() })
  const [terms, setTerms] = useState(false)
  const qc = useQueryClient()
  // The ledger view has its own period chooser; the list behind this page then shows the balance as it stands now.
  const asked = view === 'ledger' ? { from: '', to: ymd() } : range
  const { data: l, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['billing', 'ledger', kind, id, asked],
    queryFn: () => get<Ledger>(`/billing/ledger/${vendor ? 'vendor' : 'customer'}/${id}${qs(asked)}`),
    placeholderData: keepPreviousData,
  })
  // "Print" in the ledger pop-up's list opens this page with ?print=1: the PDF of the whole account is opened here once the page knows it.
  const [params] = useSearchParams()
  const printed = useRef(false)
  useEffect(() => {
    if (params.get('print') !== '1' || !l || printed.current) return
    printed.current = true
    void openPdf(ledgerPdfPath({ base: `/billing/ledger/${vendor ? 'vendor' : 'customer'}`, id, period: { mode: 'all' } }))
  }, [params, l, vendor, id])
  const shown = periodOfRange(range)
  const pdfReady = !!l && (shown.mode === 'all' || (!!range.to && range.from <= range.to))
  return (
    <div className="page-in">
      <div className="no-print">
        <Link to={`/billing?tab=${vendor ? 'vendors' : 'customers'}`} className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
          <ArrowLeft className="h-4 w-4" /> {vendor ? 'Vendors' : 'Customers'}
        </Link>
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <h1 className="mr-auto text-[26px] font-extrabold tracking-tight">{l?.party.name || 'Ledger'}{l?.party.archived && <Badge tone="neutral" className="ml-2 align-middle">Archived</Badge>}</h1>
          <LedgerViewSwitch value={view} onChange={setView} />
          {view === 'list' && <DateRange value={range} onChange={setRange} allowAll />}
          {/* An archived customer's account is read only: no new terms or bills. */}
          {!vendor && !l?.party.archived && can('customers.edit') && can('billing.approve') && (
            <Button variant="secondary" onClick={() => setTerms(true)}>
              <ShieldCheck className="h-4 w-4" /> Terms
            </Button>
          )}
          {!vendor && !l?.party.archived && can('billing.create') && (
            <Link to={`/billing/new?type=invoice&customer=${id}`} className={buttonClass({ variant: 'secondary' })}>
              <FilePlus2 className="h-4 w-4" /> Invoice
            </Link>
          )}
          {view === 'list' && (
            <Button variant="secondary" onClick={() => void openPdf(ledgerPdfPath({ base: `/billing/ledger/${vendor ? 'vendor' : 'customer'}`, id, period: shown }))} disabled={!pdfReady}>
              <Printer className="h-4 w-4" /> Print
            </Button>
          )}
        </div>
      </div>
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading || !l ? (
        <SkeletonRows rows={8} />
      ) : view === 'ledger' ? (
        <div className="space-y-4">
          <p className="text-[13px] text-dim">
            {[l.party.company, l.party.state, l.party.phone, l.party.gstin && `GSTIN ${l.party.gstin}`].filter(Boolean).map((t) => `${t} · `)}
            <span className="font-bold text-fg">{l.closing < 0 ? 'Paid ahead' : vendor ? 'Payable now' : 'Balance due now'}</span>{' '}
            <span className={`font-extrabold tabular-nums ${l.closing > 0 ? (vendor ? 'text-warn' : 'text-bad') : 'text-fg'}`}>{money(Math.abs(l.closing))}</span>
          </p>
          <StaffLedger key={`${kind}:${id}`} kind={vendor ? 'vendor' : 'customer'} id={id} />
        </div>
      ) : (
        <Panel className={`print:border-0 print:p-0 print:shadow-none ${isFetching ? 'opacity-60' : ''}`}>
          <header className="mb-4 flex flex-wrap justify-between gap-4 border-b border-line pb-4">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{vendor ? 'Vendor ledger' : 'Customer ledger'}</p>
              <h2 className="text-lg font-extrabold">{l.party.name}</h2>
              {l.party.company && <p className="text-[13px]">{l.party.company}</p>}
              {l.party.address && <p className="max-w-xs whitespace-pre-line text-[13px] text-dim">{l.party.address}</p>}
              <p className="text-[13px] text-dim">{[l.party.state, l.party.phone, l.party.gstin && `GSTIN ${l.party.gstin}`].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="text-right text-[13px]">
              <p className="font-bold">{org?.settings?.legalName || org?.name}</p>
              <p className="text-dim">{periodLabel(l)}</p>
              <p className="mt-2 text-[11px] font-bold uppercase tracking-wider text-faint">{vendor ? 'Payable' : 'Balance due'}</p>
              <p className={`text-xl font-extrabold tabular-nums ${l.closing > 0 ? (vendor ? 'text-warn' : 'text-bad') : ''}`}>{money(l.closing)}</p>
            </div>
          </header>
          <LedgerTable plain l={l} vendor={vendor} />
        </Panel>
      )}
      {!vendor && (
        <TermsDialog
          customer={terms && l ? { id, name: l.party.name } : null}
          onOpenChange={(o) => {
            setTerms(o)
            // The terms carry the opening balance: the ledger paper is asked for again when the window closes.
            if (!o) void qc.invalidateQueries({ queryKey: ['ledger'] })
          }}
        />
      )}
    </div>
  )
}
