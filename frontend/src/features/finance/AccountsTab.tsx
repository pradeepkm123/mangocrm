import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { History, Pencil, Search } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { TermsDialog } from '@/features/billing/tabs/CustomersTab'
import { refreshBilling } from '@/features/billing/kit'
import { AskCreditDialog, type CreditAccount } from '@/features/billing/party/VendorCredit'
import { LinkTermsDialog } from '@/features/partners/LinkTerms'
import { Owed, Table, Tile, money, th } from '@/features/portal/ui'
import { AccountHistory, UseBar } from './kit'
import { daysToPay } from './words'
import { focusBack } from './focus'
import { VendorTermsDialog } from './VendorTerms'
import { KIND_LABEL, type Account, type AccountKind, type AccountList } from './types'

const LIMIT = 25
/** The row's buttons are 32 px high with a mouse and 36 px on a phone; a touch screen of any width gets the 36 px. */
const TOUCH = 'pointer-coarse:h-9'
const LEDGER = 'inline-flex h-9 w-14 shrink-0 items-center justify-center rounded-lg text-xs font-bold sm:h-8'
type KindFilter = 'all' | AccountKind
type StateFilter = '' | 'over' | 'near' | 'overdue' | 'pending' | 'no_limit'
const STATES: { value: StateFilter; label: string }[] = [
  { value: '', label: 'All accounts' },
  { value: 'over', label: 'Over the limit' },
  { value: 'near', label: 'Near the limit (80% or more)' },
  { value: 'overdue', label: 'With overdue bills' },
  { value: 'pending', label: 'A request waiting' },
  { value: 'no_limit', label: 'No limit set (a dealer then pays in full)' },
]

/** A dealer with no credit limit from the company has no credit: it pays in full until a request of its is approved. */
const noCreditOf = (a: Account) => a.kind === 'company' && a.party.kind === 'dealer' && !a.limit

/** Where an account's bills and payments are. */
const ledgerOf = (a: Account) => (a.open === false ? null : a.kind === 'company' && a.customerId ? `/billing/ledger/customer/${a.customerId}` : a.kind === 'vendor' && a.vendorId ? `/billing/ledger/vendor/${a.vendorId}` : null)

/**
 * Every credit account on one page (G1): who gives whom credit, the limit and days, how much is used
 * and available, what is overdue and any request waiting. Worst first. A distributor's credit to its
 * dealers is shown here and set by the distributor in its portal. The pencil on a row changes its terms: the company's
 * credit to a distributor or a dealer (billing terms), a distributor's credit to a dealer (the Super Admin), and a vendor's
 * credit to the company (its days and, with no portal login, its limit; a vendor with a login is asked for more).
 */
export default function AccountsTab() {
  const can = useCan()
  const qc = useQueryClient()
  const [kind, setKind] = useState<KindFilter>('all')
  const [state, setState] = useState<StateFilter>('')
  const [text, setText] = useState('')
  const [page, setPage] = useState(1)
  const [history, setHistory] = useState<Account | null>(null)
  const [terms, setTerms] = useState<{ id: string; name: string } | null>(null)
  const [linkTerms, setLinkTerms] = useState<Account | null>(null)
  const [vendorTerms, setVendorTerms] = useState<{ id: string; name: string } | null>(null)
  const [ask, setAsk] = useState<CreditAccount | null>(null)
  // The buttons that opened the history sheet and the vendor's terms: each gives the keyboard back to its button when it closes (the sheet and
  // the request open from another dialog that closes first, so they cannot note the opener themselves).
  const historyFrom = useRef<HTMLElement | null>(null)
  const vendorFrom = useRef<HTMLElement | null>(null)
  const q = useQuery({
    queryKey: ['finance', 'accounts', kind, state, text.trim(), page],
    queryFn: () => get<AccountList>(`/finance/credit-accounts${qs({ kind: kind === 'all' ? undefined : kind, state: state || undefined, q: text.trim() || undefined, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const vendors = can('vendors.view')
  // Each row says whether its pencil shows (`canEdit`): the server applies the rules of the save behind it (the Super Admin's link, a customer this
  // reader can open, vendors.edit), so a pencil is never there for a save that would be refused.
  const editLink = (a: Account) => a.kind === 'network' && !!a.linkId && a.canEdit
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['finance'] })
    qc.invalidateQueries({ queryKey: ['partners'] })
  }
  const s = q.data?.summary[kind]
  const kinds: { value: KindFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'company', label: 'Company → partners' },
    { value: 'network', label: 'Distributors → dealers' },
    ...(vendors ? [{ value: 'vendor' as const, label: 'Vendors → company' }] : []),
  ]
  return (
    <div className="grid grid-cols-1 gap-4">
      {s && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Tile label="Accounts" value={s.n.toLocaleString('en-IN')} sub={s.noLimit ? `${s.noLimit} with no limit or no credit` : 'All with a limit'} />
          <Tile label="Credit used" value={money(s.used)} sub={s.limit ? `of ${money(s.limit)} in limits` : undefined} />
          <Tile label="Over the limit" value={s.over} tone={s.over ? 'bad' : undefined} sub={s.near ? `${s.near} near it` : 'None near it'} />
          <Tile label="Overdue" value={money(s.overdueAmount)} tone={s.overdueAmount ? 'bad' : undefined} sub={`${s.overdue} account${s.overdue === 1 ? '' : 's'}`} />
          <Tile label="Requests waiting" value={s.pending} tone={s.pending ? 'warn' : undefined} sub={s.pending ? 'See Credit requests' : 'None'} to={s.pending ? '/finance?tab=requests' : undefined} />
        </div>
      )}
      <Panel title="Credit accounts">
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <Segmented label="Kind of account" value={kind} onChange={(k) => { setKind(k); setPage(1) }} options={kinds} />
          <Field label="Show" className="w-60">
            <Select value={state} onChange={(e) => { setState(e.target.value as StateFilter); setPage(1) }}>
              {STATES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          </Field>
          <Field label="Search" className="min-w-48 flex-1 sm:max-w-64">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input className="pl-8" value={text} onChange={(e) => { setText(e.target.value); setPage(1) }} placeholder="Partner or vendor" maxLength={80} />
            </div>
          </Field>
        </div>
        {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? (
          <Empty title="No accounts here">{state || text ? 'Nothing matches these filters.' : 'Set a credit limit on a distributor’s or dealer’s billing terms, or on a vendor, and it shows here.'}</Empty>
        ) : (
          <>
            <Table
              min={880}
              head={
                <tr>
                  <th className={th}>Account</th>
                  <th className={th}>Terms</th>
                  <th className={`${th} text-right`}>Owed</th>
                  <th className={th}>Used</th>
                  <th className={`${th} text-right`}>Available</th>
                  <th className={`${th} text-right`}>Overdue</th>
                  <th className={th}><span className="sr-only">Actions</span></th>
                </tr>
              }
            >
              {q.data.items.map((a) => {
                const ledger = ledgerOf(a)
                return (
                  <tr key={a.key} className="border-t border-line align-top">
                    <td className={`${th} wrap-anywhere`}>
                      <b className="text-[13px]">{a.provider.name}</b> <span className="text-faint">→</span> <b className="text-[13px]">{a.party.name}</b>
                      <span className="block text-xs text-faint">
                        {KIND_LABEL[a.kind]}
                        {a.kind === 'company' && (a.party.kind === 'distributor' || a.party.kind === 'dealer') ? ` · ${a.party.kind === 'distributor' ? 'Distributor' : 'Dealer'}` : ''}
                        {a.party.code ? ` · ${a.party.code}` : ''}
                      </span>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {!a.active && <Badge tone="neutral">{a.kind === 'network' ? 'Link ended, still owed' : 'Switched off'}</Badge>}
                        {a.kind === 'network' && <Badge tone="neutral">{editLink(a) ? 'Set by the distributor · you can change it' : 'Set by the distributor'}</Badge>}
                        {a.kind === 'vendor' && a.portal && <Badge tone="neutral">The vendor decides its limit</Badge>}
                        {a.pendingRequest && <Badge tone="warn">Asks +{money(a.pendingRequest.additional)}</Badge>}
                      </div>
                    </td>
                    <td className={`${th} tabular-nums`}>
                      {a.limit ? money(a.limit) : noCreditOf(a) ? <span className="font-semibold text-warn">No credit</span> : <span className="text-faint">No limit</span>}
                      {a.limit > 0 && a.isDefault && <span className="block text-xs text-faint">The company default</span>}
                      {a.limit > 0 && a.period === 'monthly' && <span className="block text-xs text-faint">a month, bought on credit</span>}
                      {noCreditOf(a) ? <span className="block text-xs text-faint">Pays in full</span> : <span className="block text-xs text-faint">{daysToPay(a.days, a.daysIsDefault)}</span>}
                    </td>
                    <td className={`${th} text-right tabular-nums`}>
                      <Owed p={a.outstanding} word={a.kind === 'vendor' ? 'paid ahead' : 'credit'} />
                      {a.committed > 0 && <span className="block text-xs text-faint">+ {money(a.committed)} on order</span>}
                    </td>
                    <td className={th}><UseBar limit={a.limit} used={a.used} over={a.over} near={a.near} noCredit={noCreditOf(a)} /></td>
                    <td className={`${th} text-right tabular-nums ${a.available != null && a.available < 0 ? 'font-bold text-bad' : ''}`}>{a.available == null ? '—' : money(a.available)}</td>
                    <td className={`${th} text-right tabular-nums`}>
                      {a.overdue.n ? <><b className="text-bad">{money(a.overdue.amount)}</b><span className="block text-xs text-faint">{a.overdue.n} bill{a.overdue.n === 1 ? '' : 's'}</span></> : <span className="text-faint">None</span>}
                    </td>
                    <td className={`${th} text-right`}>
                      <div className="flex justify-end gap-1">
                        {a.kind === 'company' && a.customerId && a.canEdit && (
                          <Button size="sm" variant="ghost" className={TOUCH} onClick={() => setTerms({ id: a.customerId!, name: a.party.name })} aria-label={`Change the terms of ${a.party.name}`}><Pencil className="h-4 w-4" /></Button>
                        )}
                        {editLink(a) && (
                          <Button size="sm" variant="ghost" className={TOUCH} onClick={() => setLinkTerms(a)} aria-label={`Change the terms of ${a.provider.name} with ${a.party.name}`}><Pencil className="h-4 w-4" /></Button>
                        )}
                        {a.kind === 'vendor' && a.vendorId && a.canEdit && (
                          <Button size="sm" variant="ghost" className={TOUCH} onClick={(e) => { vendorFrom.current = e.currentTarget; setVendorTerms({ id: a.vendorId!, name: a.provider.name }) }} aria-label={`Change the terms of ${a.provider.name}`}><Pencil className="h-4 w-4" /></Button>
                        )}
                        <Button size="sm" variant="ghost" className={TOUCH} onClick={(e) => { historyFrom.current = e.currentTarget; setHistory(a) }} aria-label={`History of ${a.provider.name} to ${a.party.name}`}><History className="h-4 w-4" /></Button>
                        {/* Every row keeps the width of the Ledger link, so the buttons line up whether a row has a ledger or not (a link between a distributor and a dealer has none). */}
                        {ledger ? <Link to={ledger} className={`${LEDGER} ${TOUCH} text-accent hover:bg-hover`}>Ledger</Link> : <span className={LEDGER} aria-hidden />}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </Table>
            <Pagination page={page} pages={Math.max(1, Math.ceil(q.data.total / LIMIT))} total={q.data.total} onPage={setPage} />
          </>
        )}
      </Panel>
      <Sheet
        open={!!history}
        onOpenChange={(o) => {
          if (o) return
          setHistory(null)
          focusBack(historyFrom.current)
        }}
        title={history ? <span className="block whitespace-normal wrap-anywhere">{`${history.provider.name} → ${history.party.name}`}</span> : 'History'}
        description="Every change of the limit and the days: who, when, before and after, and why."
      >
        {history && <div className="p-6"><AccountHistory query={{ customerId: history.kind === 'company' ? history.customerId : null, linkId: history.linkId, vendorId: history.vendorId }} /></div>}
      </Sheet>
      <TermsDialog partner customer={terms} onOpenChange={(o) => { if (!o) { setTerms(null); refresh() } }} />
      <LinkTermsDialog
        link={linkTerms && linkTerms.linkId ? { id: linkTerms.linkId, creditDays: linkTerms.days, creditLimit: linkTerms.limit, blockOverdue: !!linkTerms.blockOverdue, active: linkTerms.active } : null}
        title={linkTerms ? `Credit terms · ${linkTerms.provider.name} → ${linkTerms.party.name}` : 'Credit terms'}
        withEnd={false}
        onOpenChange={(o) => !o && setLinkTerms(null)}
        onDone={refresh}
      />
      <VendorTermsDialog key={vendorTerms?.id ?? 'none'} vendor={vendorTerms} onOpenChange={(o) => !o && setVendorTerms(null)} onAsk={(c) => { setVendorTerms(null); setAsk(c) }} />
      {ask && (
        <AskCreditDialog
          open
          c={ask}
          onClose={() => setAsk(null)}
          onDone={() => { refreshBilling(qc); refresh() }}
          onCloseAutoFocus={(e) => {
            const el = vendorFrom.current
            if (!el?.isConnected) return
            e.preventDefault()
            el.focus()
          }}
        />
      )}
    </div>
  )
}
