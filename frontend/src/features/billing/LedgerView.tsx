import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Printer } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDate, ymd } from '@/lib/utils'
import { buttonClass } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Segmented, Switch } from '@/components/ui/form'
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { useDocSheet } from './doc-sheet-store'
import { Amt, money } from './kit'
import { LedgerSheet } from './ledger/LedgerSheet'
import { LedgerToolbar } from './ledger/LedgerToolbar'
import type { LedgerStyle } from './ledger/types'
import { defaultPeriod, ledgerPdfPath, periodReady, useLedgerSheet, type LedgerPeriod } from './ledger/useLedgerSheet'
import type { Ledger, LedgerRow } from './types'

const KIND: Record<string, string> = { invoice: 'Invoice', credit_note: 'Credit note', payment: 'Payment', purchase: 'Purchase bill' }

/** The two ways to see an account: the list of its bills and payments (each opens its document), or the ledger as paper (the PDF's twin). */
export type LedgerView = 'list' | 'ledger'

export function LedgerViewSwitch({ value, onChange }: { value: LedgerView; onChange: (v: LedgerView) => void }) {
  return (
    <Segmented<LedgerView>
      label="Show the account as"
      value={value}
      onChange={onChange}
      options={[
        { value: 'list', label: 'List' },
        { value: 'ledger', label: 'Ledger' },
      ]}
    />
  )
}

/**
 * Any bill, payment or credit note that is recorded or changed on a screen calls `refreshBilling`, which refreshes everything under
 * ['billing']. The ledger pages are cached under ['ledger', 'sheet', ...] (not under 'billing'), so while one is on screen it is refreshed
 * whenever the billing data is: a payment taken in the quick view never leaves an old closing balance on the paper.
 */
function useLedgerFollowsBilling() {
  const qc = useQueryClient()
  useEffect(
    () =>
      qc.getQueryCache().subscribe((e) => {
        if (e.type === 'updated' && e.action.type === 'invalidate' && e.query.queryKey[0] === 'billing') void qc.invalidateQueries({ queryKey: ['ledger'] })
      }),
    [qc],
  )
}

/** A ledger that is opened shows what the server says now: a sheet kept from a minute ago (another screen took a payment since) is refetched at once. */
function useLedgerOpensFresh() {
  const qc = useQueryClient()
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ['ledger'], refetchType: 'none' })
  }, [qc])
}

/**
 * The account of a customer (a distributor, a dealer or any other) or of a vendor as the server's ledger paper: a switch between the
 * Account and the Tally layout (both show the same closing balance), the period (financial year, a month, From / To, all time), and
 * Print (opens the same PDF) and Download. A vendor's sheet is the company's books; "Vendor's copy" shows the vendor's own books.
 * `period` is where it opens (the monthly list opens a month); otherwise this financial year.
 */
export function StaffLedger({ kind, id, period: first }: { kind: 'customer' | 'vendor'; id: string; period?: LedgerPeriod }) {
  const vendor = kind === 'vendor'
  const [period, setPeriod] = useState<LedgerPeriod>(first ?? defaultPeriod())
  const [style, setStyle] = useState<LedgerStyle>(vendor ? 'account' : 'tally')
  const [vendorCopy, setVendorCopy] = useState(false)
  useLedgerOpensFresh()
  useLedgerFollowsBilling()
  const route = { base: `/billing/ledger/${kind}`, id, style, period, extra: vendor && vendorCopy ? { books: 'vendor' } : undefined }
  const q = useLedgerSheet(route)
  const ready = periodReady(period)
  return (
    <div className="space-y-4">
      <LedgerToolbar
        period={period}
        onPeriod={setPeriod}
        style={style}
        onStyle={setStyle}
        printUrl={ready ? ledgerPdfPath(route) : undefined}
        downloadUrl={ready ? ledgerPdfPath(route, true) : undefined}
        busy={q.isFetching}
      >
        {vendor && (
          <Switch
            className="max-w-xs"
            checked={vendorCopy}
            onChange={setVendorCopy}
            label="Vendor's copy"
            hint="The account the way the vendor sees it: the bills you recorded are debits and your payments are credits."
          />
        )}
      </LedgerToolbar>
      <LedgerSheet sheet={q.data} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} refreshing={q.isFetching && !!q.data} />
    </div>
  )
}

/**
 * The ledger of an account the way a person reads it: a list of each bill and payment with the running balance (opening balance, each
 * document, closing balance; `onOpen` opens a document in place, otherwise rows link to it) and, when the account is known, the ledger
 * as paper one tap away (`plain` keeps only the list, for a page that has its own switch).
 */
export function LedgerTable({ l, vendor, onOpen, plain }: { l: Ledger; vendor?: boolean; onOpen?: (r: LedgerRow) => void; plain?: boolean }) {
  return plain || !l.party?.id ? <DocumentsTable l={l} vendor={vendor} onOpen={onOpen} /> : <ListOrLedger l={l} vendor={vendor} onOpen={onOpen} />
}

function ListOrLedger({ l, vendor, onOpen }: { l: Ledger; vendor?: boolean; onOpen?: (r: LedgerRow) => void }) {
  const [view, setView] = useState<LedgerView>('list')
  useLedgerFollowsBilling()
  return (
    <div className="space-y-3">
      <div>
        <LedgerViewSwitch value={view} onChange={setView} />
      </div>
      {view === 'ledger' ? <StaffLedger kind={vendor ? 'vendor' : 'customer'} id={l.party.id} /> : <DocumentsTable l={l} vendor={vendor} onOpen={onOpen} />}
    </div>
  )
}

/** The table: opening balance, each document and payment with the running balance, and the closing balance. */
function DocumentsTable({ l, vendor, onOpen }: { l: Ledger; vendor?: boolean; onOpen?: (r: LedgerRow) => void }) {
  if (!l.rows.length && !l.opening) return <Empty title="No transactions in this period" />
  const ref = (r: LedgerRow): ReactNode => {
    if (!r.refId) return <span>{r.ref}</span>
    if (onOpen && !vendor) return <button type="button" className="font-semibold text-accent hover:underline" onClick={() => onOpen(r)}>{r.ref}</button>
    return <Link className="text-accent hover:underline print:text-inherit" to={vendor ? `/billing/purchases/${r.refId}` : `/billing/${r.refId}`}>{r.ref}</Link>
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-[13px]">
        <thead>
          <tr className="border-b border-line text-left text-[11px] font-bold uppercase tracking-wider text-faint">
            <th className="px-2 py-2">Date</th>
            <th className="px-2 py-2">Particulars</th>
            <th className="px-2 py-2 text-right">{vendor ? 'Bills' : 'Debit'}</th>
            <th className="px-2 py-2 text-right">{vendor ? 'Paid' : 'Credit'}</th>
            <th className="px-2 py-2 text-right">Balance</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-b border-line/60 text-dim">
            <td className="px-2 py-1.5">{l.from ? fmtDate(`${l.from}T12:00:00+05:30`) : ''}</td>
            <td className="px-2 py-1.5 font-semibold">Opening balance</td>
            <td />
            <td />
            <td className="px-2 py-1.5 text-right tabular-nums">{money(l.opening)}</td>
          </tr>
          {l.rows.map((r, i) => (
            <tr key={i} className="border-b border-line/60 align-top">
              <td className="whitespace-nowrap px-2 py-1.5">{fmtDate(r.date)}</td>
              <td className="px-2 py-1.5">
                <b>{KIND[r.kind] || r.kind}</b> {ref(r)}
                {r.note && <span className="block text-xs text-dim">{r.note}</span>}
              </td>
              <td className="px-2 py-1.5 text-right"><Amt v={r.debit} blankZero /></td>
              <td className="px-2 py-1.5 text-right"><Amt v={r.credit} blankZero /></td>
              <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{money(r.balance)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-line font-extrabold">
            <td className="px-2 py-2" colSpan={2}>Closing balance</td>
            <td className="px-2 py-2 text-right tabular-nums">{money(l.totals.debit)}</td>
            <td className="px-2 py-2 text-right tabular-nums">{money(l.totals.credit)}</td>
            <td className="px-2 py-2 text-right tabular-nums">{money(l.closing)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/**
 * A customer's ledger in a pop-up: the list of bills and payments (all time) with a quick view of each document, or the ledger as paper
 * (Account or Tally layout, any period, Print and Download as the PDF). The full page is one tap away.
 */
export function LedgerDialog({ customer, onClose }: { customer: { id: string; name: string } | null; onClose: () => void }) {
  const id = customer?.id || ''
  const [view, setView] = useState<LedgerView>('list')
  useLedgerFollowsBilling()
  // A pop-up that was closed opens on the list again.
  const close = () => {
    setView('list')
    onClose()
  }
  const range = { from: '', to: ymd() }
  const q = useQuery({
    queryKey: ['billing', 'ledger', 'customer', id, range],
    queryFn: () => get<Ledger>(`/billing/ledger/customer/${id}?to=${range.to}`),
    enabled: !!customer,
  })
  const page = `/billing/ledger/customer/${id}`
  const l = q.data
  return (
    <Dialog
      open={!!customer}
      onOpenChange={(o) => !o && close()}
      className={view === 'ledger' ? 'max-w-4xl' : 'max-w-3xl'}
      title={`Ledger · ${customer?.name || ''}`}
      description={l ? (l.closing > 0 ? `Balance due ${money(l.closing)}` : l.closing < 0 ? `In advance ${money(-l.closing)}` : 'Nothing due') : 'Bills, credit notes and payments with the running balance.'}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <LedgerViewSwitch value={view} onChange={setView} />
        <div className="flex flex-wrap justify-end gap-2">
          {view === 'list' && (
            <a href={`${page}?print=1`} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })} aria-label="Print the ledger">
              <Printer className="h-4 w-4" /> Print
            </a>
          )}
          <Link to={page} onClick={close} className={buttonClass({ variant: 'ghost', size: 'sm' })}>
            <ExternalLink className="h-4 w-4" /> Full page
          </Link>
        </div>
      </div>
      {view === 'ledger' ? (
        customer && <StaffLedger key={id} kind="customer" id={id} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !l ? (
        <SkeletonRows rows={4} />
      ) : (
        <LedgerTable plain l={l} onOpen={(r) => r.refId && useDocSheet.getState().open(r.refId)} />
      )}
    </Dialog>
  )
}
