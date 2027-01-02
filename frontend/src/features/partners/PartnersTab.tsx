import { Suspense, lazy, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowRightLeft, FileText, KeyRound, Link2, Mail, Plus, Power, Search, ShieldCheck, Trash2, Truck, UserPlus, X } from 'lucide-react'
import { ApiError, del, get, patch, post, put, qs } from '@/lib/api'
import { cn, fmtDate, fmtDateTime, ymd } from '@/lib/utils'
import { CREDIT_DAYS_HINT, MAX_CREDIT_DAYS, REMINDED_PARTNER, creditDaysText, latestDueDate } from '@/lib/credit'

/** "1 return", "2 returns". */
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, KV, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { isoOf, rupeeInput } from '@/features/billing/kit'
import { TermsDialog } from '@/features/billing/tabs/CustomersTab'
import { VendorWindow } from '@/features/billing/party/PartyWindows'
import type { Vendor } from '@/features/billing/types'
import { WarrantyResult } from '@/features/warehouse/WarrantyResult'
import type { WarrantyCheck } from '@/features/warehouse/types'
import { ClaimBadge, Owed, StateBadge, Table, WarrantyBadge, WarrantyFacts, money, th, type List, type Warranty } from '@/features/portal/ui'
import { DispatchDialog, InvoicePdfButtons, TransferBody } from '@/features/portal/trade/Detail'
import type { InvoiceSheet } from '@/features/billing/supplier/types'
import { OrderRows, ReturnRows, ShortageDecide } from '@/features/portal/trade/Buying'
import { ClaimCard, Timeline } from '@/features/portal/trade/Warranty'
import { ResetTwoFactor } from '@/features/auth/TwoFactor'
import { InviteLine, NoMailNotice, ResendInvite } from '@/components/ui/invite-mail'
import { announceMail, mailFail, type LastMail, type MailReply } from '@/lib/inviteOutcome'
import { useOpenerFocus } from '@/lib/useOpenerFocus'
import { TransferRows } from '@/features/portal/trade/Overview'
import { Worries } from '@/features/portal/stock-bits'
import { PartnerStock } from './PartnerStock'
import { LinkTermsDialog } from './LinkTerms'
import { daysToPay } from '@/features/finance/words'
import { SaleRewards } from './SaleRewards'
import { givenText, useSaleRewards } from './useSaleRewards'
import { CouponBox, KIND_LABEL, LinesEditor, draftOf, draftTotal, linesOut, linesProblem, staffProducts, useCouponCheck, type Balance, type ClaimV, type Credit, type VendorWarranty, type Draft, type OrderV, type ReturnV, type Transfer, type TransferView } from './trade'

/**
 * Billing › Partners (docs/PARTNER_NETWORK_PLAN.md, phases 3 to 8): the company's distributors and
 * dealers, the stock it sends them, their orders and returns, warranty claims, a serial number's
 * history and the warranty rules. Each view shows with its own permission; only the Super Admin
 * changes who is in the network, its logins and the warranty rules (the server enforces all of it).
 */
const fail = (e: unknown) => toast.error((e as Error).message)
const Downstream = lazy(() => import('./Downstream'))
const MonthlyLedger = lazy(() => import('./MonthlyLedger'))
// The paper of the partner's copy is a big file: loaded when the copy is opened.
const SupplierInvoice = lazy(() => import('@/features/billing/supplier/SupplierInvoice').then((m) => ({ default: m.SupplierInvoice })))
type View = 'network' | 'sales' | 'downstream' | 'ledger' | 'orders' | 'returns' | 'claims' | 'serials' | 'warranty'

type Ref = { id: string; name: string }
type Partner = {
  id: string; kind: 'distributor' | 'dealer'; name: string; code: string; status: 'active' | 'disabled'; customerId: string | null; logins: number; activeLogins: number; links: number
  /** Who registered it, when a distributor did (else the company added it). */
  registeredBy: Ref | null
  /** A dealer's one assigned distributor (null: it buys from the company only). */
  distributor?: Ref | null
  purchased: number; owes: number; overdue: number; creditLimit: number; creditDays: number
  /** The days are the company's default (its billing terms have none of their own). */
  creditDaysIsDefault?: boolean
  /** 'monthly': the limit is the most bought on credit in a calendar month, not the most owed at once. */
  creditPeriod?: 'total' | 'monthly'
  /** What it holds (onHand: its balance), what it can sell now (available), and how many of its products are low or out (partners/stock-levels.js). */
  stock: { onHand: number; available: number; incoming: number; low: number; out: number; products: number }; sales: { total: number; n: number }; retail: { total: number; n: number }
  openClaims: number; openOrders: number; openReturns: number; openShortages: number
}
/** A vendor with portal access (GET /partners/vendors). */
type VendorPartner = {
  id: string; vendorId: string; name: string; status: 'active' | 'disabled'; vendorActive: boolean; logins: number; activeLogins: number; lastLoginAt: string | null
  purchased: number; paid: number; outstanding: number; bills: number; overdue: { count: number; amount: number }; openOrders: number
  /** The credit the vendor gives the company: its limit (the company's default when it has none of its own) and days to pay; null once the vendor is archived (the company holds no terms for it). */
  creditLimit?: number | null; creditDays?: number | null; creditIsDefault?: boolean
}
type Login = { id: string; name: string; email: string; phone: string; status: 'invited' | 'active' | 'disabled'; lastLoginAt: string | null; createdAt: string; twoFactor?: boolean; lastInviteMail?: LastMail }
type PartnerView = {
  id: string; kind: 'distributor' | 'dealer'; name: string; code: string; status: 'active' | 'disabled'; customerId: string | null; createdAt: string
  registeredBy: Ref | null
  figures: Omit<Partner, 'id' | 'kind' | 'name' | 'code' | 'status' | 'customerId' | 'logins' | 'activeLogins' | 'links' | 'registeredBy' | 'distributor'>
  logins: Login[]
  links: {
    id: string; active: boolean; creditDays: number; creditLimit: number; blockOverdue: boolean; since: string; endedAt: string | null; endReason: string
    partner: { id: string; name: string; code: string; status: string | null }; credit: Credit | null
  }[]
  balances: Balance[]
  companyCredit: { creditLimit: number; creditPeriod?: 'total' | 'monthly'; creditDays: number; creditDaysIsDefault?: boolean; blockOverdue: boolean | null; boughtThisMonth?: number | null }
  canManage: boolean
  /** The reader may change the company's credit terms with it: the server applies the rules of the save behind the button. */
  canEditTerms: boolean
}
/** How a policy starts the warranty: Option A, at the sale only, or the brief's rule (12.2). */
const START_LABEL: Record<Policy['startRule'], string> = { sale_or_grace: 'Sale or grace end', sale_only: 'At the sale only', dealer_purchase: 'After the dealer’s purchase' }
type Policy = { id: string | null; scope: 'default' | 'brand' | 'category' | 'product'; value: string; label: string; months: number; graceMonths: number; startRule: 'sale_or_grace' | 'sale_only' | 'dealer_purchase'; replacement: 'remaining' | 'fresh'; builtIn?: boolean }
type StaffSerial =
  | { serial: string; found: false; inventory: WarrantyCheck | { error: string } | null }
  | {
      serial: string; found: true; inventory: WarrantyCheck | { error: string } | null
      unit: { id: string; serial: string; name: string; brand: string; category: string; status: string; owner: string | null; to: string | null; customer: { name: string; phone: string } | null; receivedAt: string | null; soldAt: string | null; replacedBy: string | null; replaces: string | null }
      warranty: Warranty
      source: VendorSource | null
      events: { at: string; kind: string; by: string; other: string | null; ref: string; note: string }[]
      transfers: { id: string; number: string; date: string; state: string; seller: string; buyer: string; rate: number; invoiceId: string | null }[]
      sale: { id: string; number: string; date: string; customer: { name: string; phone: string } } | null
      claims: { id: string; number: string; state: string; outcome: string | null; problem: string; createdAt: string; caseId: string | null }[]
    }

/** Where a unit bought on a purchase order came from (procure/lifecycle.js; staff only). */
type VendorSource = {
  vendorId: string; vendor: string
  order: { id: string; number: string; date: string; confirmedAt: string | null } | null
  dispatch: { carrier: string; trackingNo: string; dispatchedOn: string | null; listedAt: string } | null
  receipt: { id: string; number: string; receivedAt: string; receivedByName: string } | null
  batch: string
  inspection: { state: 'pending' | 'passed' | 'damaged'; reason: string; at: string | null; byName: string } | null
  warranty: VendorWarranty
}

const VIEWS: { key: View; label: string; perms: string[] }[] = [
  { key: 'network', label: 'Partners', perms: ['customers.view', 'vendors.view'] },
  { key: 'sales', label: 'Stock sent', perms: ['billing.view'] },
  { key: 'downstream', label: 'Downstream sales', perms: ['billing.view'] },
  { key: 'ledger', label: 'Monthly ledger', perms: ['billing.view'] },
  { key: 'orders', label: 'Orders', perms: ['billing.view'] },
  { key: 'returns', label: 'Returns', perms: ['billing.view'] },
  { key: 'claims', label: 'Claims', perms: ['warranty.view'] },
  { key: 'serials', label: 'Serial search', perms: ['billing.view', 'warranty.view'] },
  { key: 'warranty', label: 'Warranty rules', perms: ['billing.view', 'warranty.view'] },
]

export default function PartnersTab() {
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const views = VIEWS.filter((v) => v.perms.some(can))
  const asked = sp.get('view') as View | null
  const view = views.find((v) => v.key === asked)?.key || views[0]?.key
  const [send, setSend] = useState<{ order?: OrderV } | null>(null)
  if (!view) return <Empty title="Nothing here for your role" />
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Partners" value={view} onChange={(v) => {
            // Keeps the page's own parameters (Billing's ?tab=partners); on /partners there are none.
            const next = new URLSearchParams(sp)
            next.set('view', v)
            setSp(next, { replace: true })
          }} options={views.map((v) => ({ value: v.key, label: v.label }))} />
        <span className="flex-1" />
        {can('billing.create') && (view === 'sales' || view === 'orders' || view === 'network') && (
          <Button onClick={() => setSend({})}>
            <Truck className="h-4 w-4" /> Send stock
          </Button>
        )}
      </div>
      {view === 'network' ? <Network /> : view === 'sales' ? <StockSent /> : view === 'downstream' ? <Suspense fallback={<SkeletonRows rows={8} />}><Downstream /></Suspense> : view === 'ledger' ? <Suspense fallback={<SkeletonRows rows={8} />}><MonthlyLedger /></Suspense> : view === 'orders' ? <Orders onSend={(order) => setSend({ order })} /> : view === 'returns' ? <Returns /> : view === 'claims' ? <Claims /> : view === 'serials' ? <Serials /> : <Policies />}
      <SendStockDialog open={!!send} order={send?.order} onOpenChange={(o) => !o && setSend(null)} />
    </div>
  )
}

const refresh = (qc: ReturnType<typeof useQueryClient>) => {
  qc.invalidateQueries({ queryKey: ['partners'] })
  qc.invalidateQueries({ queryKey: ['billing'] })
}

// ------------------------------------------------------------------ the network

function Network() {
  const can = useCan()
  const qc = useQueryClient()
  // Distributors and dealers show with customers.view, vendors with vendors.view.
  const trade = can('customers.view')
  const vend = can('vendors.view')
  const [kind, setKind] = useState<'all' | 'distributor' | 'dealer' | 'vendor'>(trade ? 'all' : 'vendor')
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [sp, setSp] = useSearchParams()
  // A notice links to one partner (?partner=<id>): it opens, and the link is dropped once closed.
  const [open, setOpenState] = useState<string | null>(() => (/^[a-f0-9]{24}$/i.test(sp.get('partner') || '') ? sp.get('partner') : null))
  const setOpen = (id: string | null) => {
    setOpenState(id)
    if (!id && sp.has('partner')) {
      const next = new URLSearchParams(sp)
      next.delete('partner')
      setSp(next, { replace: true })
    }
  }
  const [vendor, setVendor] = useState<Vendor | null>(null)
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 300)
    return () => clearTimeout(t)
  }, [q])
  const showTrade = trade && kind !== 'vendor'
  const showVendors = vend && (kind === 'all' || kind === 'vendor')
  const r = useQuery({ queryKey: ['partners', 'network', kind, dq], queryFn: () => get<{ items: Partner[]; canManage: boolean }>(`/partners/network${qs({ kind: kind === 'all' ? undefined : kind, q: dq || undefined })}`), placeholderData: keepPreviousData, enabled: showTrade })
  const vr = useQuery({ queryKey: ['partners', 'vendors', dq], queryFn: () => get<{ items: VendorPartner[]; canManage: boolean }>(`/partners/vendors${qs({ q: dq || undefined })}`), placeholderData: keepPreviousData, enabled: showVendors })
  const items = r.data?.items || []
  const vendors = vr.data?.items || []
  const dist = items.filter((x) => x.kind === 'distributor')
  const tot = items.reduce((a, x) => ({ owes: a.owes + Math.max(0, x.owes), overdue: a.overdue + x.overdue, stock: a.stock + x.stock.onHand, claims: a.claims + x.openClaims }), { owes: 0, overdue: 0, stock: 0, claims: 0 })
  const vt = vendors.reduce((a, x) => ({ owe: a.owe + Math.max(0, x.outstanding), overdue: a.overdue + x.overdue.amount, bought: a.bought + x.purchased, bills: a.bills + x.bills, orders: a.orders + x.openOrders, on: a.on + (x.status === 'active' && x.activeLogins > 0 ? 1 : 0) }), { owe: 0, overdue: 0, bought: 0, bills: 0, orders: 0, on: 0 })
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  const openVendor = (x: VendorPartner) => get<Vendor>(`/billing/vendors/${x.vendorId}`).then(setVendor, fail)
  const vendorRows = <VendorPartners r={vr} items={vendors} onOpen={openVendor} />
  return (
    <>
      {kind === 'vendor'
        ? vr.data && (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <MiniStat label="Vendors" value={vendors.length} sub={`${vt.on} with a login switched on`} />
              <MiniStat label="We owe them" value={money(vt.owe)} tone={vt.overdue ? 'bad' : undefined} sub={vt.overdue ? `${money(vt.overdue)} overdue` : 'Nothing overdue'} />
              <MiniStat label="Bought from them" value={money(vt.bought)} sub={plural(vt.bills, 'bill')} />
              <MiniStat label="Open purchase orders" value={vt.orders} />
            </div>
          )
        : r.data && (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <MiniStat label="Partners" value={items.length + (showVendors ? vendors.length : 0)} sub={[plural(dist.length, 'distributor'), plural(items.length - dist.length, 'dealer'), showVendors ? plural(vendors.length, 'vendor') : ''].filter(Boolean).join(' · ')} />
              <MiniStat label="They owe us" value={money(tot.owes)} tone={tot.overdue ? 'bad' : undefined} sub={tot.overdue ? `${money(tot.overdue)} overdue` : 'Nothing overdue'} />
              <MiniStat label="Stock with them" value={tot.stock} sub="Units across the network" />
              <MiniStat label="Open claims" value={tot.claims} tone={tot.claims ? 'warn' : undefined} />
            </div>
          )}
      <Panel>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Segmented
            label="Kind"
            value={kind}
            onChange={setKind}
            options={[
              ...(trade ? [{ value: 'all' as const, label: 'All' }, { value: 'distributor' as const, label: 'Distributors' }, { value: 'dealer' as const, label: 'Dealers' }] : []),
              ...(vend ? [{ value: 'vendor' as const, label: 'Vendors' }] : []),
            ]}
          />
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
            <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a partner by name or code" aria-label="Search a partner by name or code" />
          </div>
          {showTrade && r.data?.canManage && (
            <Button variant="secondary" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" /> Add a partner
            </Button>
          )}
        </div>
        {!showTrade ? vendorRows : r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !items.length ? <Empty title="No partners yet">{r.data.canManage ? 'Make one of your customers a distributor or a dealer.' : 'The Super Admin adds distributors and dealers.'}</Empty> : (
          <Table
            min={1000}
            head={
              <tr>
                <th className={th}>Partner</th>
                <th className={`${th} text-right`} title="Invoices to them, before returns and credited shortages">Billed to them</th>
                <th className={`${th} text-right`}>Owes us</th>
                <th className={`${th} text-right`} title="The credit we give them: the limit, the days to pay, and how much of it is used">Our credit</th>
                <th className={`${th} text-right`} title="What they hold, and what of it they can sell now">Stock</th>
                <th className={`${th} text-right`}>Their sales</th>
                <th className={`${th} text-right`}>Waiting</th>
              </tr>
            }
          >
            {items.map((x) => (
              <tr key={x.id} className="cursor-pointer border-t border-line hover:bg-hover" onClick={() => setOpen(x.id)}>
                <td className={th}>
                  <b>{x.name}</b> {x.code && <span className="text-xs font-semibold text-faint">{x.code}</span>} {x.status === 'disabled' && <Badge>Switched off</Badge>}
                  <span className="block text-xs text-dim">
                    {KIND_LABEL[x.kind]} · {x.activeLogins}/{x.logins} login{x.logins === 1 ? '' : 's'} active ·{' '}
                    {x.kind === 'dealer' ? (x.distributor ? `via ${x.distributor.name}` : 'buys from us only') : `${x.links} dealer${x.links === 1 ? '' : 's'}`}
                  </span>
                  {x.registeredBy && <span className="block text-xs text-faint">Registered by {x.registeredBy.name}</span>}
                </td>
                <td className={`${th} text-right tabular-nums`}>{money(x.purchased)}</td>
                <td className={`${th} text-right tabular-nums`}>
                  <b className={x.overdue ? 'text-bad' : ''}><Owed p={x.owes} /></b>
                  {x.overdue > 0 && <span className="block text-xs text-bad">{money(x.overdue)} overdue</span>}
                </td>
                <td className={`${th} text-right tabular-nums`}><CreditCell x={x} /></td>
                <td className={`${th} text-right tabular-nums`}>
                  {x.stock.onHand}
                  {(x.stock.onHand > 0 || x.stock.incoming > 0) && <span className="block text-xs text-dim">{[x.stock.onHand > 0 ? `${x.stock.available} available` : '', x.stock.incoming ? `${x.stock.incoming} coming` : ''].filter(Boolean).join(' · ')}</span>}
                  {(x.stock.low > 0 || x.stock.out > 0) && <span className="mt-0.5 flex justify-end"><Worries low={x.stock.low} out={x.stock.out} /></span>}
                </td>
                <td className={`${th} text-right tabular-nums`}>
                  {money(x.kind === 'dealer' ? x.retail.total : x.sales.total)}
                  <span className="block text-xs text-faint">{x.kind === 'dealer' ? count(x.retail.n, 'retail bill') : `${x.sales.n} to dealers`}</span>
                </td>
                <td className={`${th} text-right text-[12.5px]`}>{[x.openOrders && `${x.openOrders} order${x.openOrders === 1 ? '' : 's'}`, x.openReturns && `${x.openReturns} return${x.openReturns === 1 ? '' : 's'}`, x.openShortages && `${x.openShortages} shortage${x.openShortages === 1 ? '' : 's'}`, x.openClaims && `${x.openClaims} claim${x.openClaims === 1 ? '' : 's'}`].filter(Boolean).join(' · ') || <span className="text-faint">—</span>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
      {showTrade && showVendors && <Panel title="Vendors">{vendorRows}</Panel>}
      <PartnerSheet id={open} onClose={() => setOpen(null)} />
      <AddPartnerDialog open={adding} onOpenChange={setAdding} onAdded={setOpen} />
      <VendorWindow
        vendor={vendor}
        onClose={() => {
          setVendor(null)
          // Its logins may have changed in the window (Partner portal card).
          qc.invalidateQueries({ queryKey: ['partners', 'vendors'] })
        }}
      />
    </>
  )
}

/**
 * The credit the company gives a distributor or a dealer, at a glance: the limit, the days to pay and how much of it is
 * used (the same figures as Finance › Credit accounts). A dealer with no limit has no credit and pays in full.
 */
function CreditCell({ x }: { x: Partner }) {
  const days = daysToPay(x.creditDays, x.creditDaysIsDefault)
  if (!x.creditLimit) {
    return x.kind === 'dealer' ? (
      <>
        <b className="text-warn">No credit</b>
        <span className="block text-xs text-faint">Pays in full</span>
      </>
    ) : (
      <>
        <span className="text-faint">No limit</span>
        <span className="block text-xs text-faint">{days}</span>
      </>
    )
  }
  const monthly = x.creditPeriod === 'monthly'
  const used = Math.max(0, x.owes)
  const over = !monthly && used > x.creditLimit
  const near = !monthly && !over && used >= x.creditLimit * 0.8
  return (
    <>
      {money(x.creditLimit)}
      {monthly && <span className="block text-xs text-faint">a month, bought on credit</span>}
      <span className="block text-xs text-faint">{days}</span>
      {over ? (
        <span className="block text-xs font-bold text-bad">Over by {money(used - x.creditLimit)}</span>
      ) : near ? (
        <span className="block text-xs font-bold text-warn">{Math.round((used / x.creditLimit) * 100)}% used</span>
      ) : (
        !monthly && <span className="block text-xs text-dim">{money(x.creditLimit - used)} left</span>
      )}
    </>
  )
}

/** The credit the company gives this partner, in the words of the Credit column: a dealer with no limit has no credit and pays in full. */
function ourCredit(p: PartnerView) {
  const c = p.companyCredit
  const days = daysToPay(c.creditDays, c.creditDaysIsDefault)
  if (!c.creditLimit) return p.kind === 'dealer' ? 'No credit · Pays in full' : `No limit · ${days}`
  return `${money(c.creditLimit)}${c.creditPeriod === 'monthly' ? ` a month, bought on credit (${money(c.boughtThisMonth || 0)} this month)` : ''} · ${days}`
}

/** The vendors with portal access: their logins, what we bought from them and still owe, open orders. */
function VendorPartners({ r, items, onOpen }: { r: { error: unknown; data?: { canManage: boolean }; refetch: () => unknown }; items: VendorPartner[]; onOpen: (x: VendorPartner) => void }) {
  if (r.error) return <ErrorState error={r.error} onRetry={r.refetch} />
  if (!r.data) return <SkeletonRows />
  if (!items.length)
    return (
      <Empty title="No vendor has a portal login yet">
        {r.data.canManage ? 'Open a vendor in Billing › Vendors and use Give a login in its Partner portal section.' : 'The Super Admin gives vendors a login.'}
      </Empty>
    )
  return (
    <Table
      min={900}
      head={
        <tr>
          <th className={th}>Vendor</th>
          <th className={`${th} text-right`}>Bought from them</th>
          <th className={`${th} text-right`}>We owe them</th>
          <th className={`${th} text-right`} title="The credit they give us: the limit and the days to pay">Their credit</th>
          <th className={`${th} text-right`}>Paid</th>
          <th className={`${th} text-right`}>Open orders</th>
        </tr>
      }
    >
      {items.map((x) => (
        <tr key={x.id} className="cursor-pointer border-t border-line hover:bg-hover" onClick={() => onOpen(x)}>
          <td className={th}>
            <b>{x.name}</b> {x.status === 'disabled' && <Badge>Switched off</Badge>} {!x.vendorActive && <Badge>Archived</Badge>}
            <span className="block text-xs text-dim">
              {KIND_LABEL.vendor} · {x.activeLogins}/{x.logins} login{x.logins === 1 ? '' : 's'} active · {x.lastLoginAt ? `last signed in ${fmtDateTime(x.lastLoginAt)}` : 'not signed in yet'}
            </span>
          </td>
          <td className={`${th} text-right tabular-nums`}>
            {money(x.purchased)}
            <span className="block text-xs text-faint">
              {x.bills} bill{x.bills === 1 ? '' : 's'}
            </span>
          </td>
          <td className={`${th} text-right tabular-nums`}>
            <b className={x.overdue.amount ? 'text-bad' : ''}>{money(Math.max(0, x.outstanding))}</b>
            {x.overdue.amount > 0 && <span className="block text-xs text-bad">{money(x.overdue.amount)} overdue</span>}
            {x.outstanding < 0 && <span className="block text-xs text-dim">{money(-x.outstanding)} paid ahead</span>}
          </td>
          <td className={`${th} text-right tabular-nums`}>
            {x.creditLimit == null ? (
              <span className="text-faint" title="This vendor was archived: the company holds no credit terms for it">—</span>
            ) : (
              <>
                {x.creditLimit ? money(x.creditLimit) : <span className="text-faint">No limit</span>}
                {x.creditLimit > 0 && x.creditIsDefault && <span className="block text-xs text-faint">The company default</span>}
                <span className="block text-xs text-faint">{daysToPay(x.creditDays || 0)}</span>
              </>
            )}
          </td>
          <td className={`${th} text-right tabular-nums`}>{money(x.paid)}</td>
          <td className={`${th} text-right tabular-nums`}>{x.openOrders || <span className="text-faint">—</span>}</td>
        </tr>
      ))}
    </Table>
  )
}

function MiniStat({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: string; tone?: 'bad' | 'warn' }) {
  return (
    <div className="rounded-panel border border-card-line bg-surface px-4 py-3.5 shadow-panel">
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
      <p className={cn('mt-1 text-[22px] font-extrabold tabular-nums', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn')}>{value}</p>
      {sub && <p className="mt-0.5 truncate text-xs text-dim">{sub}</p>}
    </div>
  )
}

function AddPartnerDialog({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; onAdded: (id: string) => void }) {
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [pick, setPick] = useState<{ id: string; name: string } | null>(null)
  const [kind, setKind] = useState<'distributor' | 'dealer'>('dealer')
  useEffect(() => {
    if (open) {
      setQ('')
      setPick(null)
      setKind('dealer')
    }
  }, [open])
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  const c = useQuery({ queryKey: ['partners', 'candidates', dq], queryFn: () => get<{ id: string; name: string; company: string; phone: string; city: string }[]>(`/partners/candidates${qs({ q: dq || undefined })}`), enabled: open })
  const m = useMutation({
    mutationFn: () => post<PartnerView>('/partners/network', { customerId: pick!.id, kind }),
    onSuccess: (p) => {
      toast.success(`${p.name} is now a ${kind}. Give them a portal login next.`)
      refresh(qc)
      onOpenChange(false)
      onAdded(p.id)
    },
    onError: fail,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add a partner"
      description="One of your customers becomes a distributor or a dealer. Their invoices, payments and statement stay on that customer."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!pick} loading={m.isPending} onClick={() => m.mutate()}>
            Add
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="As a">
          <Segmented label="Kind" value={kind} onChange={setKind} options={[{ value: 'distributor', label: 'Distributor' }, { value: 'dealer', label: 'Dealer' }]} />
        </Field>
        <Field label="Customer">
          <Input value={pick ? pick.name : q} onChange={(e) => { setPick(null); setQ(e.target.value) }} placeholder="Search a customer by name, company or phone" autoFocus />
        </Field>
        {!pick && (
          <ul className="max-h-60 divide-y divide-line overflow-y-auto rounded-xl border border-line">
            {!c.data ? (
              <li className="px-3 py-2 text-[13px] text-dim">Searching…</li>
            ) : !c.data.length ? (
              <li className="px-3 py-2 text-[13px] text-dim">No customer found (customers already in the network are not shown)</li>
            ) : (
              c.data.map((x) => (
                <li key={x.id}>
                  <button type="button" className="w-full px-3 py-2 text-left text-[13px] hover:bg-hover" onClick={() => setPick({ id: x.id, name: x.name })}>
                    <b>{x.name}</b>
                    <span className="block text-xs text-dim">{[x.company, x.phone, x.city].filter(Boolean).join(' · ')}</span>
                  </button>
                </li>
              ))
            )}
          </ul>
        )}
      </div>
    </Dialog>
  )
}

const LOGIN: Record<Login['status'], [string, 'ok' | 'warn' | 'neutral']> = { active: ['Active', 'ok'], invited: ['Invited', 'warn'], disabled: ['Off', 'neutral'] }

function PartnerSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const q = useQuery({ queryKey: ['partners', 'one', id], queryFn: () => get<PartnerView>(`/partners/network/${id}`), enabled: !!id })
  const [login, setLogin] = useState(false)
  const [linking, setLinking] = useState(false)
  const [terms, setTerms] = useState<PartnerView['links'][number] | null>(null)
  const [company, setCompany] = useState(false)
  const [moving, setMoving] = useState(false)
  const done = () => refresh(qc)
  const setAll = useMutation({ mutationFn: (status: 'active' | 'disabled') => patch(`/partners/network/${id}`, { status }), onSuccess: done, onError: fail })
  const setOne = useMutation({ mutationFn: ({ l, status }: { l: Login; status: 'active' | 'disabled' }) => patch(`/partners/network/${id}/logins/${l.id}`, { status }), onSuccess: done, onError: fail })
  // Send again: the list is read again before the press is over, so the button already waits (lastInviteMail) when it is free again.
  const resend = useMutation({
    mutationFn: (l: Login) => post<MailReply>(`/partners/network/${id}/logins/${l.id}/invite`),
    onSuccess: async (r, l) => {
      announceMail(r, { to: l.email })
      await qc.invalidateQueries({ queryKey: ['partners', 'one', id] })
    },
    onError: (e) => {
      mailFail(e)
      qc.invalidateQueries({ queryKey: ['partners', 'one', id] })
    },
  })
  const p = q.data
  const f = p?.figures
  return (
    <Sheet
      open={!!id}
      onOpenChange={(o) => !o && onClose()}
      title={p ? p.name : 'Partner'}
      description={p ? [p.code, `${KIND_LABEL[p.kind]} since ${fmtDate(p.createdAt)}`, p.registeredBy ? `registered by ${p.registeredBy.name}` : ''].filter(Boolean).join(' · ') : undefined}
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !p || !f ? (
        <SkeletonRows rows={8} />
      ) : (
        <div className="space-y-5">
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <KV k="Billed to them (before credits)" v={money(f.purchased)} />
            <KV k="Owes us" v={<span className={f.overdue ? 'text-bad' : ''}><Owed p={f.owes} />{f.overdue ? ` (${money(f.overdue)} overdue)` : ''}</span>} />
            <KV k="Our credit" v={ourCredit(p)} />
            <KV k="Stock with them" v={<>{f.stock.onHand} in hand · {f.stock.available} available{f.stock.incoming ? ` (+${f.stock.incoming} coming)` : ''} <Worries low={f.stock.low} out={f.stock.out} /></>} />
            <KV k={p.kind === 'dealer' ? 'Retail sales' : 'Sales to dealers'} v={p.kind === 'dealer' ? `${money(f.retail.total)} · ${count(f.retail.n, 'bill')}` : `${money(f.sales.total)} · ${f.sales.n}`} />
            <KV k="Open" v={`${count(f.openOrders, 'order')} · ${count(f.openReturns, 'return')} · ${count(f.openShortages, 'shortage')} · ${count(f.openClaims, 'claim')}`} />
          </dl>
          <div className="flex flex-wrap gap-2">
            {p.canEditTerms && (
              <Button size="sm" variant="secondary" onClick={() => setCompany(true)}>
                <ShieldCheck className="h-4 w-4" /> Our credit terms
              </Button>
            )}
            {p.canManage && (
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  if (p.status === 'active' && !(await confirm({ title: `Switch off ${p.name}?`, body: 'Every login is signed out, and no new stock can be sent or sold to them until it is switched back on.', confirm: 'Switch off', danger: true })).ok) return
                  setAll.mutate(p.status === 'active' ? 'disabled' : 'active')
                }}
              >
                <Power className="h-4 w-4" /> {p.status === 'active' ? 'Switch off' : 'Switch on'}
              </Button>
            )}
          </div>

          {can('billing.view') && (f.stock.onHand > 0 || f.stock.incoming > 0 || f.stock.low > 0 || f.stock.out > 0) && <PartnerStock id={p.id} name={p.name} />}

          <section>
            <div className="mb-2 flex items-center gap-2">
              <h3 className="flex-1 text-sm font-extrabold">Portal logins</h3>
              {p.canManage && p.status === 'active' && (
                <Button size="sm" variant="secondary" onClick={() => setLogin(true)}>
                  <UserPlus className="h-4 w-4" /> Give a login
                </Button>
              )}
            </div>
            {p.logins.length ? (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {p.logins.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[13px]">
                    <KeyRound className="h-4 w-4 shrink-0 text-faint" aria-hidden />
                    <span className="min-w-[10rem] flex-1">
                      <b>{l.name}</b> <span className="block break-all text-dim sm:inline">{l.email}</span>
                      <span className="block text-xs text-faint">{l.lastLoginAt ? `Last signed in ${fmtDateTime(l.lastLoginAt)}` : `Added ${fmtDate(l.createdAt)}, not signed in yet`}</span>
                      {l.status === 'invited' && <InviteLine last={l.lastInviteMail} />}
                    </span>
                    <Badge tone={LOGIN[l.status][1]}>{LOGIN[l.status][0]}</Badge>
                    <ResetTwoFactor login={l} onDone={() => qc.invalidateQueries({ queryKey: ['partners'] })} />
                    {p.canManage && p.status === 'active' && l.status === 'invited' && <ResendInvite last={l.lastInviteMail} name={l.name} send={() => resend.mutateAsync(l)} />}
                    {p.canManage && (
                      <Button size="sm" variant="ghost" onClick={() => setOne.mutate({ l, status: l.status === 'disabled' ? 'active' : 'disabled' })}>
                        {l.status === 'disabled' ? 'Switch on' : 'Switch off'}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-dim">{p.canManage ? 'No logins yet. Give one so they can see their purchases, stock and money.' : 'No logins yet. The Super Admin can give one.'}</p>
            )}
          </section>

          <section>
            <div className="mb-2 flex items-center gap-2">
              <h3 className="flex-1 text-sm font-extrabold">{p.kind === 'distributor' ? 'Dealers it supplies' : 'Its distributor'}</h3>
              {p.canManage && p.kind === 'distributor' && (
                <Button size="sm" variant="secondary" onClick={() => setLinking(true)}>
                  <Link2 className="h-4 w-4" /> Link a dealer
                </Button>
              )}
              {p.canManage && p.kind === 'dealer' && (
                <Button size="sm" variant="secondary" onClick={() => setMoving(true)}>
                  <ArrowRightLeft className="h-4 w-4" /> {p.links.some((l) => l.active) ? 'Move dealer' : 'Assign a distributor'}
                </Button>
              )}
            </div>
            {p.kind === 'dealer' && <p className="mb-2 text-xs text-dim">A dealer has one distributor at a time and can always buy from you directly.</p>}
            {p.links.length ? (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {[...p.links].sort((a, b) => Number(b.active) - Number(a.active)).map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[13px]">
                    <span className="min-w-0 flex-1">
                      <b>{l.partner.name}</b> {l.partner.code && <span className="text-xs text-faint">{l.partner.code}</span>} {!l.active && <Badge>Ended</Badge>}
                      <span className="block text-xs text-dim">
                        {daysToPay(l.creditDays)} · {l.creditLimit ? `limit ${money(l.creditLimit)}` : 'no limit'}
                        {l.blockOverdue ? ' · overdue stops credit' : ''}
                        {l.credit ? ` · ${l.credit.outstanding < 0 ? `credit ${money(-l.credit.outstanding)}` : `owes ${money(l.credit.outstanding)}`}${l.credit.overdue.n ? `, ${money(l.credit.overdue.amount)} overdue` : ''}` : ''}
                      </span>
                      <span className="block text-xs text-faint">
                        Since {fmtDate(l.since)}
                        {l.endedAt ? ` · ended ${fmtDate(l.endedAt)}${l.endReason ? `: ${l.endReason}` : ''}` : ''}
                      </span>
                    </span>
                    {p.canManage && l.active && (
                      <Button size="sm" variant="ghost" onClick={() => setTerms(l)}>
                        Terms
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-dim">{p.kind === 'distributor' ? 'No dealers linked yet.' : 'Buys from the company only.'}</p>
            )}
          </section>

          {p.balances.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-extrabold">{p.kind === 'distributor' ? 'What its dealers owe it' : 'What it owes its distributors'}</h3>
              <ul className="divide-y divide-line rounded-xl border border-line">
                {p.balances.map((b) => (
                  <li key={b.partnerId} className="flex items-center justify-between px-3 py-2 text-[13px]">
                    <span>{b.name}</span>
                    <span className="tabular-nums">
                      <b><Owed p={b.balance} /></b>
                      {b.overdue > 0 && <span className="ml-2 text-xs text-bad">{money(b.overdue)} overdue</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <PartnerSales id={p.id} />
        </div>
      )}
      {p && <GiveLoginDialog id={p.id} name={p.name} open={login} onOpenChange={setLogin} onDone={done} />}
      {p && <LinkDialog p={p} open={linking} onOpenChange={setLinking} onDone={done} />}
      {p && p.kind === 'dealer' && <MoveDealerDialog id={p.id} open={moving} onOpenChange={setMoving} onDone={done} />}
      <LinkTermsDialog link={terms} title={`Terms with ${terms?.partner.name || ''}`} onOpenChange={(o) => !o && setTerms(null)} onDone={done} />
      {p?.customerId && <TermsDialog partner customer={company ? { id: p.customerId, name: p.name } : null} onOpenChange={(o) => { if (!o) { setCompany(false); done() } }} />}
    </Sheet>
  )
}

function PartnerSales({ id }: { id: string }) {
  const can = useCan()
  const q = useQuery({ queryKey: ['partners', 'transfers', 'buyer', id], queryFn: () => get<List<Transfer>>(`/partners/transfers${qs({ buyer: id, limit: 10 })}`), enabled: can('billing.view') })
  if (!can('billing.view') || !q.data?.items.length) return null
  return (
    <section>
      <h3 className="mb-2 text-sm font-extrabold">Latest stock to them</h3>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {q.data.items.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
            <b>{t.number}</b>
            <span className="text-xs text-dim">from {t.seller.name} · {fmtDate(t.date)}</span>
            <StateBadge s={t.state} />
            <span className="ml-auto tabular-nums">{money(t.total)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function GiveLoginDialog({ id, name, open, onOpenChange, onDone }: { id: string; name: string; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [v, setV] = useState({ name: '', email: '', phone: '' })
  const back = useOpenerFocus(open)
  useEffect(() => {
    if (open) setV({ name: '', email: '', phone: '' })
  }, [open])
  const m = useMutation({
    mutationFn: () => post<{ login: Login } & MailReply>(`/partners/network/${id}/logins`, { name: v.name.trim(), email: v.email.trim(), phone: v.phone.trim() || undefined }),
    onSuccess: (r) => {
      announceMail(r, { lead: 'The login was made', to: r.login.email, devLink: 'toast' })
      onOpenChange(false)
      onDone()
    },
    onError: fail,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={back}
      title={`Give ${name} a portal login`}
      description="They get an email to set their password, then see only their own purchases, stock, sales, money and claims."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={v.name.trim().length < 2 || !v.email.includes('@')} loading={m.isPending} onClick={() => m.mutate()}>
            <Mail className="h-4 w-4" /> Send invitation
          </Button>
        </>
      }
    >
      <NoMailNotice open={open} className="mb-4" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={100} autoFocus />
        </Field>
        <Field label="Email">
          <Input type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} maxLength={160} />
        </Field>
        <Field label="Phone (optional)">
          <Input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} inputMode="tel" maxLength={20} />
        </Field>
      </div>
    </Dialog>
  )
}

type ReassignReview = {
  dealer: { id: string; name: string; code: string }
  choices: { id: string; name: string; code: string }[]
  canManage: boolean
  current: { linkId: string; distributor: { id: string; name: string; code: string }; creditDays: number; creditLimit: number; since: string; credit: Credit } | null
  open: { unpaid: { count: number; amount: number }; packed: string[]; inTransit: number; orders: number; returns: number; claims: number } | null
}

/**
 * The Super Admin moves a dealer to another distributor, or to none (it then buys from the company
 * only). What is still open with the current distributor shows first: packed sales must be
 * dispatched or cancelled before the move; bills, payments, returns and claims stay with it.
 */
function MoveDealerDialog({ id, open, onOpenChange, onDone }: { id: string; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const r = useQuery({ queryKey: ['partners', 'reassign', id], queryFn: () => get<ReassignReview>(`/partners/network/${id}/reassign`), enabled: open })
  const [to, setTo] = useState('')
  const [reason, setReason] = useState('')
  const [v, setV] = useState({ creditDays: '30', creditLimit: '', blockOverdue: true })
  useEffect(() => {
    if (open) {
      setTo('')
      setReason('')
      setV({ creditDays: '30', creditLimit: '', blockOverdue: true })
    }
  }, [open])
  const m = useMutation({
    mutationFn: () => post<ReassignReview>(`/partners/network/${id}/reassign`, { distributorId: to === 'none' ? null : to, reason: reason.trim(), creditDays: Number(v.creditDays || 0), creditLimit: Number(v.creditLimit || 0), blockOverdue: v.blockOverdue }),
    onSuccess: (x) => {
      toast.success(x.current ? `${x.dealer.name} now buys from ${x.current.distributor.name}` : `${x.dealer.name} now buys from you only`)
      onOpenChange(false)
      onDone()
    },
    onError: fail,
  })
  const d = r.data
  const o = d?.open
  const blocked = !!o?.packed.length
  const toNone = to === 'none'
  const wording = d?.current ? 'Move dealer' : 'Assign a distributor'
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={d ? `${wording}: ${d.dealer.name}` : wording}
      description="A dealer has one distributor at a time. The distributor, the dealer and you are told."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!d?.canManage || !to || reason.trim().length < 3 || blocked} loading={m.isPending} onClick={() => m.mutate()}>
            <ArrowRightLeft className="h-4 w-4" /> {wording}
          </Button>
        </>
      }
    >
      {r.error ? (
        <ErrorState error={r.error} onRetry={r.refetch} />
      ) : !d ? (
        <SkeletonRows rows={4} />
      ) : (
        <div className="space-y-4">
          {d.current && o ? (
            <div className="rounded-xl border border-line px-3 py-2.5 text-[13px]">
              <p>
                Now with <b>{d.current.distributor.name}</b> since {fmtDate(d.current.since)}
              </p>
              <ul className="mt-1 space-y-0.5 text-xs text-dim">
                <li>{o.unpaid.count ? `${o.unpaid.count} unpaid bill${o.unpaid.count === 1 ? '' : 's'}, ${money(o.unpaid.amount)}: stays owed to ${d.current.distributor.name}` : 'Nothing unpaid'}</li>
                {o.inTransit > 0 && <li>{o.inTransit} shipment{o.inTransit === 1 ? '' : 's'} on the way: the dealer still receives them</li>}
                {o.orders > 0 && <li>{o.orders} waiting order{o.orders === 1 ? '' : 's'} to it: cancelled by the move</li>}
                {(o.returns > 0 || o.claims > 0) && <li>{[o.returns && `${o.returns} return${o.returns === 1 ? '' : 's'}`, o.claims && `${o.claims} claim${o.claims === 1 ? '' : 's'}`].filter(Boolean).join(' and ')} still open: {d.current.distributor.name} decides them</li>}
              </ul>
              {blocked && (
                <p className="mt-2 text-xs font-semibold text-bad" role="alert">
                  Packed and not dispatched: {o.packed.join(', ')}. Ask {d.current.distributor.name} to dispatch or cancel them before the move.
                </p>
              )}
            </div>
          ) : (
            <p className="text-[13px] text-dim">This dealer has no distributor: it buys from you only.</p>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="New distributor" className="sm:col-span-2">
              <Select value={to} onChange={(e) => setTo(e.target.value)} autoFocus>
                <option value="">Choose…</option>
                {d.current && <option value="none">None: buys from the company only</option>}
                {d.choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.code ? ` (${c.code})` : ''}
                  </option>
                ))}
              </Select>
            </Field>
            {!toNone && (
              <>
                <Field label="Days to pay" hint={CREDIT_DAYS_HINT}>
                  <Input inputMode="numeric" value={v.creditDays} onChange={(e) => setV({ ...v, creditDays: creditDaysText(e.target.value) })} />
                </Field>
                <Field label="Credit limit (₹)" hint="0 = no limit">
                  <Input inputMode="decimal" value={v.creditLimit} onChange={(e) => setV({ ...v, creditLimit: rupeeInput(e.target.value) })} />
                </Field>
                <p className="text-xs text-dim sm:col-span-2">{REMINDED_PARTNER}</p>
                <Field className="sm:col-span-2">
                  <Checkbox checked={v.blockOverdue} onChange={(blockOverdue) => setV({ ...v, blockOverdue })} label="An overdue sale stops new credit until it is paid" />
                </Field>
              </>
            )}
            <Field label="Reason" hint="Kept in the dealer's history and the audit log" className="sm:col-span-2">
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} />
            </Field>
          </div>
        </div>
      )}
    </Dialog>
  )
}

function LinkDialog({ p, open, onOpenChange, onDone }: { p: PartnerView; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const other = p.kind === 'distributor' ? 'dealer' : 'distributor'
  const list = useQuery({ queryKey: ['partners', 'network', other, ''], queryFn: () => get<{ items: Partner[] }>(`/partners/network${qs({ kind: other })}`), enabled: open })
  const [pick, setPick] = useState('')
  const [v, setV] = useState({ creditDays: '30', creditLimit: '', blockOverdue: true })
  useEffect(() => {
    if (open) {
      setPick('')
      setV({ creditDays: '30', creditLimit: '', blockOverdue: true })
    }
  }, [open])
  const linked = new Set(p.links.filter((l) => l.active).map((l) => l.partner.id))
  const m = useMutation({
    mutationFn: () =>
      post('/partners/links', {
        distributorId: p.kind === 'distributor' ? p.id : pick, dealerId: p.kind === 'dealer' ? p.id : pick,
        creditDays: Number(v.creditDays || 0), creditLimit: Number(v.creditLimit || 0), blockOverdue: v.blockOverdue,
      }),
    onSuccess: () => {
      toast.success('Linked. The distributor can change the credit terms later.')
      onOpenChange(false)
      onDone()
    },
    onError: fail,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={p.kind === 'distributor' ? `A dealer ${p.name} supplies` : `A distributor that supplies ${p.name}`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!pick} loading={m.isPending} onClick={() => m.mutate()}>
            Link
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={other === 'dealer' ? 'Dealer' : 'Distributor'} className="sm:col-span-2">
          <Select value={pick} onChange={(e) => setPick(e.target.value)} autoFocus>
            <option value="">Choose…</option>
            {(list.data?.items || []).filter((x) => !linked.has(x.id) && x.status === 'active').map((x) => (
              // A dealer with a distributor already is moved from its own page (Move dealer), not linked twice.
              <option key={x.id} value={x.id} disabled={!!x.distributor}>
                {x.name}
                {x.code ? ` (${x.code})` : ''}
                {x.distributor ? ` · with ${x.distributor.name}` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Days to pay" hint={CREDIT_DAYS_HINT}>
          <Input inputMode="numeric" value={v.creditDays} onChange={(e) => setV({ ...v, creditDays: creditDaysText(e.target.value) })} />
        </Field>
        <Field label="Credit limit (₹)" hint="0 = no limit">
          <Input inputMode="decimal" value={v.creditLimit} onChange={(e) => setV({ ...v, creditLimit: rupeeInput(e.target.value) })} />
        </Field>
        <p className="text-xs text-dim sm:col-span-2">{REMINDED_PARTNER}</p>
        <Field className="sm:col-span-2">
          <Checkbox checked={v.blockOverdue} onChange={(blockOverdue) => setV({ ...v, blockOverdue })} label="An overdue sale stops new credit until it is paid" />
        </Field>
      </div>
    </Dialog>
  )
}

// ------------------------------------------------------------------ the company sends stock

/** Order lines as drafts, priced at the company's list price (changeable). */
async function draftsOfOrder(o: OrderV): Promise<Draft[]> {
  return Promise.all(
    o.lines.map(async (l) => {
      const hit = (await staffProducts(l.name).catch(() => [])).find((p) => p.id === l.productId)
      return draftOf(hit || { id: l.productId, name: l.name, price: 0, gstRate: 18 }, l.qty)
    }),
  )
}

function SendStockDialog({ open, order, onOpenChange }: { open: boolean; order?: OrderV; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const choices = useQuery({ queryKey: ['partners', 'choices'], queryFn: () => get<{ id: string; name: string; kind: string; payInFull?: boolean }[]>('/partners/choices'), enabled: open })
  const [buyer, setBuyer] = useState('')
  const [rows, setRows] = useState<Draft[]>([])
  const [due, setDue] = useState('')
  // What the server said about a date typed beyond 30 days from today (an invoice made now is dated today).
  const [dueError, setDueError] = useState('')
  // On credit (paid by the credit days or the date, and counted against their credit limit) or paid in full at once.
  const [payment, setPayment] = useState<'credit' | 'full'>('credit')
  const [note, setNote] = useState('')
  // A dealer the company has approved no credit for pays in full; it can ask for credit in its portal (Finance › Requests).
  const fullOnly = !!(choices.data || []).find((c) => c.id === buyer)?.payInFull
  const pay = fullOnly ? 'full' : payment
  // A coupon (Partner Rewards): the one the buyer picked on its order comes filled in. It is checked with how the sale is paid.
  const coupon = useCouponCheck('/rewards/coupons/check', buyer, linesOut(rows), rows.length > 0 && !linesProblem(rows), pay === 'full' ? { payment: 'full' } : /^\d{4}-/.test(due) ? { dueDate: isoOf(due) } : undefined)
  const { reset: resetCoupon } = coupon
  // Rewards with the sale (Partner Rewards): the points it earns, bonus points, a gift, and the coupons the buyer may use.
  const rewards = useSaleRewards(open, buyer, rows, coupon.code)
  const { reset: resetRewards } = rewards
  useEffect(() => {
    if (!open) return
    setBuyer(order?.buyer.id || '')
    setRows([])
    setDue('')
    setDueError('')
    setPayment('credit')
    setNote('')
    resetCoupon(order?.couponCode || '')
    resetRewards()
    if (order) void draftsOfOrder(order).then(setRows)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order])
  const problem = !buyer ? 'Choose who it goes to' : linesProblem(rows) || coupon.problem || rewards.problem
  const m = useMutation({
    mutationFn: () => post<Transfer>('/partners/transfers', { buyerId: buyer, lines: linesOut(rows), ...(order ? { orderId: order.id } : {}), ...(pay === 'full' ? { payment: 'full' } : due ? { dueDate: isoOf(due) } : {}), note: note || undefined, couponCode: coupon.code, ...(rewards.given ? { rewards: rewards.given } : {}) }),
    onSuccess: (t) => {
      const gave = givenText(rewards.given, rewards.gift)
      toast.success(`Invoice ${t.number} made for ${t.buyer.name}${gave ? `, with ${gave}` : ''}. Dispatch it from Stock sent when it is packed.${rewards.given?.bonusPoints ? ' The bonus points are added then.' : ''}`)
      refresh(qc)
      if (rewards.given) qc.invalidateQueries({ queryKey: ['rewards'] }) // the gift stock and the gift orders changed
      onOpenChange(false)
    },
    onError: (e) => {
      setDueError(e instanceof ApiError ? e.fieldErrors().dueDate || '' : '')
      fail(e)
    },
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-3xl"
      title={order ? `Send order ${order.number}` : 'Send stock to a partner'}
      description="Makes your invoice (books, GST and your stock as any invoice) and the partner's purchase in one step. Credit limits apply as for any invoice."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!!problem} loading={m.isPending} onClick={() => m.mutate()}>
            Make invoice {rows.length ? money(coupon.total ?? draftTotal(rows)) : ''}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="To">
            <Select value={buyer} onChange={(e) => setBuyer(e.target.value)} disabled={!!order}>
              <option value="">Choose a distributor or dealer…</option>
              {(choices.data || []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {KIND_LABEL[c.kind]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Payment" hint={fullOnly ? 'No credit approved for this dealer yet: it pays the full amount. It can ask for credit in its portal, and you approve it under Finance › Requests.' : pay === 'full' ? 'Paid at once: it does not use their credit limit' : 'Counts against their credit limit'}>
            <Segmented label="Payment" value={pay} onChange={setPayment} options={fullOnly ? [{ value: 'full', label: 'Full payment' }] : [{ value: 'credit', label: 'On credit' }, { value: 'full', label: 'Full payment' }]} />
          </Field>
          {pay === 'credit' && (
            <Field label="Pay by" error={dueError || undefined} hint={`Empty = from their credit days. At most ${MAX_CREDIT_DAYS} days from today`}>
              <Input type="date" value={due} min={ymd()} max={latestDueDate(ymd())} onChange={(e) => { setDue(e.target.value); setDueError('') }} />
            </Field>
          )}
        </div>
        <LinesEditor rows={rows} onChange={setRows} search={staffProducts} quote={buyer ? { path: '/pricing/quote', buyerId: buyer } : null} />
        <SaleRewards r={rewards} coupon={coupon} hasLines={rows.length > 0 && !linesProblem(rows)} />
        {rows.length > 0 && <CouponBox c={coupon} hint="A Partner Rewards coupon: its discount comes off the invoice lines before GST." />}
        <Field label="Note (on the invoice)">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
        {problem && rows.length > 0 && <p className="text-xs font-semibold text-warn">{problem}</p>}
      </div>
    </Dialog>
  )
}

function StockSent() {
  const can = useCan()
  const [scope, setScope] = useState<'company' | 'all'>('company')
  const [state, setState] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(null)
  const r = useQuery({ queryKey: ['partners', 'transfers', scope, state, page], queryFn: () => get<List<Transfer>>(`/partners/transfers${qs({ seller: scope === 'company' ? 'company' : undefined, state: state || undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented label="Whose" value={scope} onChange={(v) => { setScope(v); setPage(1) }} options={[{ value: 'company', label: 'From us' }, { value: 'all', label: 'All in the network' }]} />
        <Segmented label="Shipment" value={state || 'all'} onChange={(v) => { setState(v === 'all' ? '' : v); setPage(1) }} options={[{ value: 'all', label: 'All' }, { value: 'packed', label: 'To dispatch' }, { value: 'dispatched', label: 'On the way' }, { value: 'received', label: 'Received' }]} />
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? <Empty title="Nothing here">{can('billing.create') ? 'Send stock to a distributor or dealer.' : ''}</Empty> : (
        <>
          <div onClickCapture={(e) => {
            const a = (e.target as HTMLElement).closest('a')
            if (!a) return
            e.preventDefault()
            setOpen(a.getAttribute('href')!.split('/').pop()!)
          }}>
            <TransferRows list={r.data.items} side={scope === 'all' ? 'both' : 'sell'} base="#" />
          </div>
          <Pagination page={page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
        </>
      )}
      <TransferSheet id={open} onClose={() => setOpen(null)} />
    </Panel>
  )
}

/**
 * What a distributor or dealer sees of the company's invoice for a sale: the same paper and the same PDF that its portal gets (backend modules/partner-invoices),
 * so staff can read to the partner exactly what it is looking at. Print and Download PDF are that PDF.
 */
function PartnerCopy({ t, open, onOpenChange }: { t: TransferView; open: boolean; onOpenChange: (o: boolean) => void }) {
  const q = useQuery({ queryKey: ['partners', 'transfer-invoice', t.id], queryFn: () => get<{ sheet: InvoiceSheet; pdf: string }>(`/partners/transfers/${t.id}/invoice`), enabled: open })
  const label = `invoice ${t.invoice?.number ?? t.number}`
  // The keyboard carries on from the "Partner's copy" button when the copy is closed.
  const back = useOpenerFocus(open)
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={back}
      className="max-w-5xl"
      title={`Partner's copy of ${t.invoice?.number ?? t.number}`}
      description={`The invoice exactly as ${t.buyer.name} sees it in its portal: the same paper, the same numbers, the same PDF.`}
      footer={
        <>
          {q.data && <InvoicePdfButtons pdf={q.data.pdf} label={label} />}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </>
      }
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <SkeletonRows rows={6} />
      ) : (
        <Suspense fallback={<SkeletonRows rows={6} />}>
          <SupplierInvoice sheet={q.data.sheet} />
        </Suspense>
      )}
    </Dialog>
  )
}

function TransferSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const q = useQuery({ queryKey: ['partners', 'transfer', id], queryFn: () => get<TransferView>(`/partners/transfers/${id}`), enabled: !!id })
  const [dispatching, setDispatching] = useState(false)
  // The sale whose partner's copy is open (a copy is shown only for the sale that is open: another sale starts closed).
  const [copyOf, setCopyOf] = useState<string | null>(null)
  const cancel = useMutation({ mutationFn: () => post(`/partners/transfers/${id}/cancel`), onSuccess: () => { toast.success('Cancelled; the invoice is cancelled too'); refresh(qc) }, onError: fail })
  const t = q.data
  const ours = t && !t.seller.id
  return (
    <Sheet
      open={!!id}
      onOpenChange={(o) => !o && onClose()}
      className="max-w-3xl"
      title={t ? t.number : 'Sale'}
      description={t ? `${t.seller.name} → ${t.buyer.name}` : undefined}
      footer={
        t && ours && t.state === 'packed' && can('billing.edit') ? (
          <>
            <Button variant="ghost" loading={cancel.isPending} onClick={async () => { if ((await confirm({ title: `Cancel ${t.number}?`, body: 'Its invoice is cancelled too (refused if the invoice has payments) and the stock comes back.', confirm: 'Cancel it', danger: true })).ok) cancel.mutate() }}>
              <X className="h-4 w-4" /> Cancel
            </Button>
            <Button onClick={() => setDispatching(true)}>
              <Truck className="h-4 w-4" /> Dispatch
            </Button>
          </>
        ) : undefined
      }
    >
      {t && ours && t.invoice && t.invoice.status !== 'Cancelled' && t.state !== 'cancelled' && can('billing.view') && (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="secondary" onClick={() => setCopyOf(t.id)} aria-haspopup="dialog">
            <FileText className="h-4 w-4" aria-hidden /> Partner's copy
          </Button>
          <span className="min-w-0 flex-1 text-xs text-dim">The invoice exactly as {t.buyer.name} sees it.</span>
        </div>
      )}
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !t ? <SkeletonRows rows={8} /> : <TransferBody t={t} trackUrl={ours ? `/partners/transfers/${t.id}/track` : undefined} onTracked={() => refresh(qc)} />}
      {t && <DispatchDialog path={`/partners/transfers/${t.id}/dispatch`} number={t.number} open={dispatching} onOpenChange={setDispatching} onDone={() => refresh(qc)} />}
      {t && ours && t.invoice && <PartnerCopy t={t} open={copyOf === t.id} onOpenChange={(o) => !o && setCopyOf(null)} />}
    </Sheet>
  )
}

function Orders({ onSend }: { onSend: (o: OrderV) => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const [state, setState] = useState('sent')
  const [page, setPage] = useState(1)
  const r = useQuery({ queryKey: ['partners', 'orders', state, page], queryFn: () => get<List<OrderV>>(`/partners/orders${qs({ state: state || undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  const decline = useMutation({ mutationFn: ({ o, note }: { o: OrderV; note: string }) => post(`/partners/orders/${o.id}/decline`, { note }), onSuccess: () => { toast.success('Declined; they are told'); refresh(qc) }, onError: fail })
  return (
    <Panel>
      <Segmented className="mb-3" label="Orders" value={state || 'all'} onChange={(v) => { setState(v === 'all' ? '' : v); setPage(1) }} options={[{ value: 'sent', label: 'Waiting' }, { value: 'fulfilled', label: 'Sent' }, { value: 'all', label: 'All' }]} />
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? <Empty title="No orders here">Orders distributors and dealers send the company show here.</Empty> : (
        <>
          <OrderRows
            list={r.data.items}
            who="buyer"
            actions={(o) =>
              o.state === 'sent' && can('billing.create') ? (
                <div className="flex justify-end gap-1">
                  <Button size="sm" variant="ghost" onClick={async () => { const c = await confirm({ title: `Decline order ${o.number}?`, reason: { label: 'Reason (they see it)', required: true }, confirm: 'Decline', danger: true }); if (c.ok && c.reason) decline.mutate({ o, note: c.reason }) }}>
                    Decline
                  </Button>
                  <Button size="sm" onClick={() => onSend(o)}>
                    <Truck className="h-4 w-4" /> Send it
                  </Button>
                </div>
              ) : null
            }
          />
          <Pagination page={page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
        </>
      )}
    </Panel>
  )
}

/**
 * What crediting a shortage does, for the confirm. Units a stock audit found in the company's stock
 * since it was reported never left: they are credited and stay in that stock, not written off.
 */
function creditWords(x: ReturnV) {
  const found = x.found || []
  const items = x.lines.reduce((a, l) => a + l.qty, 0)
  const head = `A credit note of ${money(x.amount)} is issued against ${x.transfer.number}'s invoice, so ${x.buyer.name} owes that much less.`
  const tail = 'No stock moves (it left at dispatch), and reward points earned on them are taken back.'
  if (!found.length) return `${head} The goods are written off as not delivered. ${tail}`
  const which = `${found.join(', ')} ${found.length === 1 ? 'was' : 'were'} found in the company's stock since it was reported and stay${found.length === 1 ? 's' : ''} there`
  return `${head} ${which}${found.length < items ? '; the rest is written off as not delivered' : ', so nothing is written off'}. ${tail}`
}

/** The returns list's ?kind= (returns only or shortages only; else both), as the dashboard opens it. */
type NoteKind = 'all' | 'return' | 'shortage'
const EMPTY_NOTES: Record<NoteKind, [string, string]> = {
  all: ['No returns here', "Returns partners ask for, and what they report missing when they receive the company's stock, show here."],
  return: ['No returns here', 'Returns partners ask for against what the company sold them show here.'],
  shortage: ['No shortages here', "What partners report missing when they receive the company's stock shows here."],
}

function Returns() {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const [sp, setSp] = useSearchParams()
  const asked = sp.get('kind')
  const kind: NoteKind = asked === 'return' || asked === 'shortage' ? asked : 'all'
  const [state, setState] = useState('requested')
  const [page, setPage] = useState(1)
  const setKind = (k: NoteKind) => {
    const next = new URLSearchParams(sp)
    if (k === 'all') next.delete('kind')
    else next.set('kind', k)
    setSp(next, { replace: true })
    setPage(1)
  }
  const r = useQuery({ queryKey: ['partners', 'returns', kind, state, page], queryFn: () => get<List<ReturnV>>(`/partners/returns${qs({ kind: kind === 'all' ? undefined : kind, state: state || undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  const decide = useMutation({
    mutationFn: ({ x, accept, note }: { x: ReturnV; accept: boolean; note?: string }) => post(`/partners/returns/${x.id}/decide`, { accept, note }),
    onSuccess: (_d, v) => {
      toast.success(
        v.x.kind === 'shortage'
          ? v.accept
            ? `Shortage ${v.x.number} credited: a credit note is issued against the invoice`
            : v.x.found?.length
              ? `${v.x.number}: marked delivered, so the rest is in ${v.x.buyer.name}'s stock; ${v.x.found.join(', ')} found in our stock ${v.x.found.length === 1 ? 'is' : 'are'} credited. They are told`
              : `${v.x.number}: marked delivered, so the goods are in ${v.x.buyer.name}'s stock; they are told`
          : v.accept ? 'Accepted: a credit note is issued against the invoice' : 'Declined; they are told',
      )
      refresh(qc)
    },
    onError: fail,
  })
  return (
    <Panel>
      <div className="mb-3 flex flex-wrap gap-2">
        <Segmented label="State" value={state || 'all'} onChange={(v) => { setState(v === 'all' ? '' : v); setPage(1) }} options={[{ value: 'requested', label: 'To decide' }, { value: 'accepted', label: kind === 'shortage' ? 'Credited' : 'Accepted' }, { value: 'all', label: 'All' }]} />
        <Segmented label="Kind" value={kind} onChange={setKind} options={[{ value: 'all', label: 'Returns and shortages' }, { value: 'return', label: 'Returns' }, { value: 'shortage', label: 'Shortages' }]} />
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? <Empty title={EMPTY_NOTES[kind][0]}>{EMPTY_NOTES[kind][1]}</Empty> : (
        <>
          <ReturnRows
            list={r.data.items}
            who="buyer"
            actions={(x) =>
              x.state === 'requested' && !x.seller.id && can('billing.edit') && can('billing.create') ? (
                x.kind === 'shortage' ? (
                  <ShortageDecide
                    r={x}
                    busy={decide.isPending && decide.variables?.x.id === x.id}
                    credit={creditWords(x)}
                    onDecide={(accept, note) => decide.mutate({ x, accept, note })}
                  />
                ) : (
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" onClick={async () => { const c = await confirm({ title: `Decline return ${x.number}?`, reason: { label: 'Reason (they see it)', required: true }, confirm: 'Decline', danger: true }); if (c.ok) decide.mutate({ x, accept: false, note: c.reason }) }}>
                      Decline
                    </Button>
                    <Button size="sm" onClick={async () => { if ((await confirm({ title: `Accept return ${x.number}?`, body: `A credit note of ${money(x.amount)} is issued against ${x.transfer.number} and the goods leave ${x.buyer.name}'s stock.`, confirm: 'Accept' })).ok) decide.mutate({ x, accept: true }) }}>
                      Accept
                    </Button>
                  </div>
                )
              ) : null
            }
          />
          <Pagination page={page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
        </>
      )}
    </Panel>
  )
}

// ------------------------------------------------------------------ claims

function Claims() {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const [side, setSide] = useState<'to_me' | 'all'>('to_me')
  const [state, setState] = useState<'open' | 'all'>('open')
  const [page, setPage] = useState(1)
  const [resolving, setResolving] = useState<ClaimV | null>(null)
  const r = useQuery({ queryKey: ['partners', 'claims', side, state, page], queryFn: () => get<List<ClaimV>>(`/partners/claims${qs({ side: side === 'to_me' ? 'to_me' : undefined, state: state === 'open' ? 'open' : undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  const act = useMutation({
    mutationFn: ({ c, how, note }: { c: ClaimV; how: 'accept' | 'reject'; note?: string }) => post(`/partners/claims/${c.id}/${how}`, how === 'reject' ? { note } : {}),
    onSuccess: (_d, v) => { toast.success(v.how === 'accept' ? 'Taken into the warranty desk as a case' : 'Rejected; the partner is told'); refresh(qc) },
    onError: fail,
  })
  const edit = can('warranty.edit')
  const open = edit && can('warranty.create') // accepting opens a warranty case
  return (
    <Panel>
      <div className="mb-3 flex flex-wrap gap-2">
        <Segmented label="Whose" value={side} onChange={(v) => { setSide(v); setPage(1) }} options={[{ value: 'to_me', label: 'With us' }, { value: 'all', label: 'All in the network' }]} />
        <Segmented label="State" value={state} onChange={(v) => { setState(v); setPage(1) }} options={[{ value: 'open', label: 'Open' }, { value: 'all', label: 'All' }]} />
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? <Empty title="No claims here">Claims come here when a partner without a distributor raises one, or a distributor passes one on.</Empty> : (
        <>
          <ul className="divide-y divide-line">
            {r.data.items.map((c) => (
              <ClaimCard
                key={c.id}
                c={c}
                actions={
                  edit && !c.with.id && ['raised', 'forwarded'].includes(c.state) ? (
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" onClick={async () => { const x = await confirm({ title: `Reject claim ${c.number}?`, reason: { label: 'Reason (the partner sees it)', required: true }, confirm: 'Reject', danger: true }); if (x.ok && x.reason) act.mutate({ c, how: 'reject', note: x.reason }) }}>
                        Reject
                      </Button>
                      {open && (
                        <Button size="sm" onClick={async () => { if ((await confirm({ title: `Accept claim ${c.number}?`, body: 'It opens a warranty case on the warranty desk for the partner that raised it.', confirm: 'Accept' })).ok) act.mutate({ c, how: 'accept' }) }}>
                          Accept
                        </Button>
                      )}
                    </div>
                  ) : edit && !c.with.id && c.state === 'accepted' ? (
                    <Button size="sm" onClick={() => setResolving(c)}>
                      Close
                    </Button>
                  ) : null
                }
              />
            ))}
          </ul>
          <Pagination page={page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
        </>
      )}
      <ResolveDialog c={resolving} onOpenChange={(o) => !o && setResolving(null)} onDone={() => refresh(qc)} />
    </Panel>
  )
}

function ResolveDialog({ c, onOpenChange, onDone }: { c: ClaimV | null; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [outcome, setOutcome] = useState<'repaired' | 'replaced'>('repaired')
  const [serial, setSerial] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => {
    if (c) {
      setOutcome('repaired')
      setSerial('')
      setNote('')
    }
  }, [c])
  const m = useMutation({
    mutationFn: () => post(`/partners/claims/${c!.id}/resolve`, { outcome, ...(outcome === 'replaced' ? { replacementSerial: serial.trim() } : {}), note: note || undefined }),
    onSuccess: () => {
      toast.success('Claim closed; the partner is told')
      onOpenChange(false)
      onDone()
    },
    onError: fail,
  })
  return (
    <Dialog
      open={!!c}
      onOpenChange={onOpenChange}
      title={`Close claim ${c?.number || ''}`}
      description={c ? `${c.name} · ${c.serial}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={outcome === 'replaced' && serial.trim().length < 3} loading={m.isPending} onClick={() => m.mutate()}>
            Close claim
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Segmented label="Outcome" value={outcome} onChange={setOutcome} options={[{ value: 'repaired', label: 'Repaired' }, { value: 'replaced', label: 'Replaced' }]} />
        {outcome === 'replaced' && (
          <Field label="Serial number of the replacement" hint="It takes the old unit's place with the same holder and customer; its warranty follows the warranty rule">
            <Input className="font-mono" value={serial} onChange={(e) => setSerial(e.target.value.toUpperCase())} maxLength={80} autoFocus />
          </Field>
        )}
        <Field label="Note (the partner sees it)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
        </Field>
      </div>
    </Dialog>
  )
}

// ------------------------------------------------------------------ serial search

const UNIT_LABEL: Record<string, string> = { in_stock: 'In stock', in_transit: 'On the way', sold: 'Sold', with_service: 'With service', replaced: 'Replaced', returned: 'Back with us', inspection: 'Waiting for inspection', quarantined: 'In quarantine', vendor_returned: 'Sent back to the vendor', missing: 'Missing from a warehouse' }

/**
 * A unit's status for staff. Missing is either lost from a warehouse, or reported short by a partner
 * when it received a sale (J3): its last such step says which (a stock audit's 'found' or 'lost' after
 * an old shortage means the warehouse's), and whether the shortage was credited.
 */
function unitLabel(s: Extract<StaffSerial, { found: true }>) {
  const u = s.unit
  if (u.status !== 'missing') return UNIT_LABEL[u.status] || u.status
  const last = [...s.events].reverse().find((e) => ['missing', 'written_off', 'found', 'lost'].includes(e.kind))
  if (last?.kind === 'missing' && u.to) return `Did not arrive at ${u.to}: shortage waiting for the seller`
  if (last?.kind === 'written_off') return `Did not arrive${last.other ? ` at ${last.other}` : ''}: shortage credited, written off`
  return UNIT_LABEL.missing
}

const INSPECTION: Record<string, string> = { pending: 'Waiting for inspection', passed: 'Passed', damaged: 'Damaged' }

/** Staff: the vendor, order, dispatch and receipt a unit came on, and the vendor's warranty on it. */
function VendorSourceBox({ x }: { x: VendorSource }) {
  const can = useCan()
  const link = can('purchases.view')
  const w = x.warranty
  return (
    <section aria-label="Bought from the vendor" className="mt-3 border-t border-line pt-3">
      <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Bought from the vendor</p>
      <dl className="grid grid-cols-2 gap-3">
        <KV k="Vendor" v={x.vendor || '—'} />
        {x.order && <KV k="Order" v={<>{link ? <Link className="font-bold text-accent" to={`/billing?tab=buying&po=${x.order.id}`}>{x.order.number}</Link> : x.order.number} <span className="text-dim">{fmtDate(x.order.date)}</span></>} />}
        {x.order?.confirmedAt && <KV k="Vendor confirmed" v={fmtDate(x.order.confirmedAt)} />}
        {x.dispatch && <KV k="Dispatched" v={[x.dispatch.carrier, x.dispatch.trackingNo, x.dispatch.dispatchedOn && fmtDate(x.dispatch.dispatchedOn)].filter(Boolean).join(' · ')} />}
        {x.receipt && <KV k="Received" v={<>{link ? <Link className="font-bold text-accent" to={`/billing?tab=buying&grn=${x.receipt.id}`}>{x.receipt.number}</Link> : x.receipt.number} <span className="text-dim">{fmtDate(x.receipt.receivedAt)}</span></>} />}
        {x.batch && <KV k="Batch" v={x.batch} />}
        {x.inspection && <KV k="Inspection" v={[INSPECTION[x.inspection.state] || x.inspection.state, x.inspection.reason, x.inspection.byName].filter(Boolean).join(' · ')} />}
      </dl>
      <p className="mt-3 flex items-center justify-between text-[13px]">
        <span className="text-dim">Vendor's warranty</span>
        {w.state === 'none' ? <Badge>None set</Badge> : <Badge tone={w.state === 'covered' ? 'ok' : 'neutral'}>{w.state === 'covered' ? `Until ${fmtDate(w.endsAt!)}` : `Ended ${fmtDate(w.endsAt!)}`}</Badge>}
      </p>
    </section>
  )
}

function Serials() {
  const [text, setText] = useState(() => new URLSearchParams(window.location.search).get('serial') || '')
  const [code, setCode] = useState(text.trim().toUpperCase())
  const q = useQuery({ queryKey: ['partners', 'serial', code], queryFn: () => get<StaffSerial>(`/partners/serials/${encodeURIComponent(code)}`), enabled: code.length >= 3, retry: false })
  const s = q.data
  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          setCode(text.trim().toUpperCase())
        }}
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input className="pl-9 font-mono" value={text} onChange={(e) => setText(e.target.value)} placeholder="Scan or type a serial number" aria-label="Serial number" autoFocus />
        </div>
        <Button type="submit" disabled={text.trim().length < 3}>
          Search
        </Button>
      </form>
      {!code ? (
        <Empty title="Search a serial number">Its journey through the network, its warranty and claims, and what the inventory software has of it.</Empty>
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : !s ? (
        <SkeletonRows rows={6} />
      ) : (
        <>
          {s.found ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <Panel title={<span className="font-mono">{s.unit.serial}</span>}>
                <p className="font-bold">{s.unit.name}</p>
                <p className="text-xs text-dim">{[s.unit.brand, s.unit.category].filter(Boolean).join(' · ')}</p>
                <dl className="mt-3 grid grid-cols-2 gap-3">
                  <KV k="Status" v={unitLabel(s)} />
                  <KV k="With" v={s.unit.owner || 'Us'} />
                  {s.unit.to && <KV k="Going to" v={s.unit.to} />}
                  {s.unit.customer && <KV k="Customer" v={[s.unit.customer.name, s.unit.customer.phone].filter(Boolean).join(' · ')} />}
                  {s.unit.soldAt && <KV k="Sold" v={fmtDate(s.unit.soldAt)} />}
                  {s.unit.replacedBy && <KV k="Replaced by" v={s.unit.replacedBy} />}
                  {s.unit.replaces && <KV k="Replaces" v={s.unit.replaces} />}
                </dl>
                <div className="mt-3 space-y-1.5 text-[13px]">
                  <p className="flex items-center justify-between">
                    <span className="text-dim">Warranty</span> <WarrantyBadge w={s.warranty} />
                  </p>
                  <WarrantyFacts w={s.warranty} />
                </div>
                {s.source && <VendorSourceBox x={s.source} />}
                {s.claims.length > 0 && (
                  <ul className="mt-3 divide-y divide-line border-t border-line">
                    {s.claims.map((c) => (
                      <li key={c.id} className="flex items-center justify-between py-2 text-[13px]">
                        <span>
                          <b>{c.number}</b> <span className="text-xs text-dim">{fmtDate(c.createdAt)}</span>
                        </span>
                        <ClaimBadge s={c.state} />
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
              <Panel title="In the network" className="lg:col-span-2">
                <Timeline events={s.events} />
                {s.transfers.length > 0 && (
                  <div className="mt-4">
                    <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Sales it was on</p>
                    <Table
                      min={520}
                      head={
                        <tr>
                          <th className={th}>Bill</th>
                          <th className={th}>From → to</th>
                          <th className={th}>Date</th>
                          <th className={`${th} text-right`}>Price</th>
                        </tr>
                      }
                    >
                      {s.transfers.map((t) => (
                        <tr key={t.id} className="border-t border-line">
                          <td className={th}>
                            <b>{t.number}</b> <StateBadge s={t.state} />
                          </td>
                          <td className={th}>
                            {t.seller} → {t.buyer}
                          </td>
                          <td className={`${th} text-dim`}>{fmtDate(t.date)}</td>
                          <td className={`${th} text-right tabular-nums`}>{money(t.rate)}</td>
                        </tr>
                      ))}
                    </Table>
                  </div>
                )}
                {s.sale && (
                  <p className="mt-3 text-[13px]">
                    Sold to <b>{s.sale.customer.name}</b> on {fmtDate(s.sale.date)} ({s.sale.number})
                  </p>
                )}
              </Panel>
            </div>
          ) : (
            <Panel>
              <p className="text-[13.5px] text-dim">
                <b className="font-mono text-fg">{s.serial}</b> has not been through the partner network in MangoFlo.
              </p>
            </Panel>
          )}
          <div>
            <p className="mb-2 mt-2 text-xs font-bold uppercase tracking-wider text-faint">In the inventory software (read only)</p>
            {!s.inventory ? null : 'error' in s.inventory ? (
              <Panel>
                <p className="text-[13px] text-dim">The inventory software could not be read: {s.inventory.error}</p>
              </Panel>
            ) : (
              <WarrantyResult r={s.inventory} />
            )}
          </div>
        </>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ warranty rules

const SCOPE: Record<Policy['scope'], string> = { default: 'Company default', brand: 'Brand', category: 'Category', product: 'Product' }

function Policies() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const q = useQuery({ queryKey: ['partners', 'policies'], queryFn: () => get<{ default: Policy; items: Policy[]; canManage: boolean }>('/partners/policies') })
  const [edit, setEdit] = useState<Policy | 'new' | null>(null)
  const remove = useMutation({ mutationFn: (p: Policy) => del(`/partners/policies/${p.id}`), onSuccess: () => { toast.success('Removed'); qc.invalidateQueries({ queryKey: ['partners', 'policies'] }) }, onError: fail })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows />
  const all = [q.data.default, ...q.data.items]
  return (
    <Panel
      title="Warranty rules"
      actions={
        q.data.canManage && (
          <Button size="sm" variant="secondary" onClick={() => setEdit('new')}>
            <Plus className="h-4 w-4" /> A rule for a brand, category or product
          </Button>
        )
      }
    >
      <p className="mb-3 text-[13px] text-dim">
        A unit's warranty starts when the dealer sells it, or when the grace period after the dealer receives it ends, whichever is first (unless a rule says from the sale only). The most specific rule applies: product, then category, then brand, then the company default. Units already received keep the rule they were received under.
      </p>
      <Table
        min={680}
        head={
          <tr>
            <th className={th}>For</th>
            <th className={`${th} text-right`}>Warranty</th>
            <th className={`${th} text-right`}>Grace</th>
            <th className={th}>Starts</th>
            <th className={th}>Replacement gets</th>
            <th className={th} />
          </tr>
        }
      >
        {all.map((p) => (
          <tr key={p.id || 'default'} className="border-t border-line">
            <td className={th}>
              <b>{p.scope === 'default' ? 'Every product' : p.label}</b>
              <span className="block text-xs text-faint">{SCOPE[p.scope]}{p.builtIn ? ' · built in' : ''}</span>
            </td>
            <td className={`${th} text-right tabular-nums`}>{p.months} months</td>
            <td className={`${th} text-right tabular-nums`}>{p.startRule === 'sale_only' ? '—' : `${p.graceMonths} months`}</td>
            <td className={th}>{START_LABEL[p.startRule]}</td>
            <td className={th}>{p.replacement === 'remaining' ? 'The rest of the old warranty' : 'A fresh warranty'}</td>
            <td className={`${th} text-right`}>
              {q.data!.canManage && (
                <div className="flex justify-end gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setEdit(p)}>
                    Edit
                  </Button>
                  {p.scope !== 'default' && p.id && (
                    <Button size="icon" variant="ghost" aria-label={`Remove the rule for ${p.label}`} onClick={async () => { if ((await confirm({ title: `Remove the rule for ${p.label}?`, body: 'New units of it follow the next rule up. Units already received keep theirs.', confirm: 'Remove', danger: true })).ok) remove.mutate(p) }}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              )}
            </td>
          </tr>
        ))}
      </Table>
      <PolicyDialog p={edit} onOpenChange={(o) => !o && setEdit(null)} />
    </Panel>
  )
}

function PolicyDialog({ p, onOpenChange }: { p: Policy | 'new' | null; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const isNew = p === 'new'
  const [v, setV] = useState({ scope: 'brand' as Policy['scope'], value: '', label: '', months: '24', graceMonths: '4', startRule: 'sale_or_grace' as Policy['startRule'], replacement: 'remaining' as Policy['replacement'] })
  const [prod, setProd] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    if (!p) return
    if (p === 'new') setV({ scope: 'brand', value: '', label: '', months: '24', graceMonths: '4', startRule: 'sale_or_grace', replacement: 'remaining' })
    else setV({ scope: p.scope, value: p.scope === 'product' ? p.value : p.label, label: p.label, months: String(p.months), graceMonths: String(p.graceMonths), startRule: p.startRule, replacement: p.replacement })
  }, [p])
  useEffect(() => {
    if (!isNew || v.scope !== 'product' || v.label.trim().length < 2) return setProd([])
    const t = setTimeout(() => void staffProducts(v.label.trim()).then((r) => setProd(r.map((x) => ({ id: x.id, name: x.name })))).catch(() => setProd([])), 250)
    return () => clearTimeout(t)
  }, [isNew, v.scope, v.label])
  const m = useMutation({
    mutationFn: () => put('/partners/policies', { scope: v.scope, ...(v.scope !== 'default' ? { value: v.value } : {}), months: Number(v.months), graceMonths: Number(v.graceMonths || 0), startRule: v.startRule, replacement: v.replacement }),
    onSuccess: () => {
      toast.success('Warranty rule saved. It applies to units received from now on.')
      qc.invalidateQueries({ queryKey: ['partners', 'policies'] })
      onOpenChange(false)
    },
    onError: fail,
  })
  const ok = Number(v.months) >= 1 && (v.scope === 'default' || v.value.trim())
  return (
    <Dialog
      open={!!p}
      onOpenChange={onOpenChange}
      title={isNew ? 'New warranty rule' : `Warranty for ${p ? (p.scope === 'default' ? 'every product' : p.label) : ''}`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!ok} loading={m.isPending} onClick={() => m.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {isNew && (
          <Field label="For" className="sm:col-span-2">
            <Segmented label="Scope" value={v.scope} onChange={(scope) => setV({ ...v, scope, value: '', label: '' })} options={[{ value: 'brand', label: 'A brand' }, { value: 'category', label: 'A category' }, { value: 'product', label: 'A product' }]} />
          </Field>
        )}
        {isNew && v.scope !== 'product' && (
          <Field label={v.scope === 'brand' ? 'Brand' : 'Category'} hint="As written on the products" className="sm:col-span-2">
            <Input value={v.value} onChange={(e) => setV({ ...v, value: e.target.value })} maxLength={80} autoFocus />
          </Field>
        )}
        {isNew && v.scope === 'product' && (
          <Field label="Product" className="sm:col-span-2">
            <Input value={v.label} onChange={(e) => setV({ ...v, label: e.target.value, value: '' })} placeholder="Search a product" autoFocus />
            {!v.value && prod.length > 0 && (
              <ul className="mt-1 max-h-48 divide-y divide-line overflow-y-auto rounded-xl border border-line">
                {prod.map((x) => (
                  <li key={x.id}>
                    <button type="button" className="w-full px-3 py-2 text-left text-[13px] hover:bg-hover" onClick={() => setV({ ...v, value: x.id, label: x.name })}>
                      {x.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Field>
        )}
        <Field label="Warranty (months)">
          <Input inputMode="numeric" value={v.months} onChange={(e) => setV({ ...v, months: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) })} />
        </Field>
        <Field label={v.startRule === 'dealer_purchase' ? 'Months after the dealer’s purchase' : 'Grace period (months)'} hint={v.startRule === 'dealer_purchase' ? 'Counted from the date of the sale to the dealer' : 'After the dealer receives a unit'}>
          <Input inputMode="numeric" value={v.graceMonths} disabled={v.startRule === 'sale_only'} onChange={(e) => setV({ ...v, graceMonths: e.target.value.replace(/[^0-9]/g, '').slice(0, 2) })} />
        </Field>
        <Field label="Starts">
          <Select value={v.startRule} onChange={(e) => setV({ ...v, startRule: e.target.value as Policy['startRule'] })}>
            <option value="sale_or_grace">At the sale, or when the grace period ends</option>
            <option value="sale_only">At the sale only</option>
            <option value="dealer_purchase">A fixed time after the dealer’s purchase (a sale to a customer does not move it)</option>
          </Select>
        </Field>
        <Field label="A replacement unit gets">
          <Select value={v.replacement} onChange={(e) => setV({ ...v, replacement: e.target.value as Policy['replacement'] })}>
            <option value="remaining">The rest of the old warranty</option>
            <option value="fresh">A fresh warranty</option>
          </Select>
        </Field>
      </div>
    </Dialog>
  )
}
