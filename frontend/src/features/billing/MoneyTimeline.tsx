import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowDownLeft, ArrowRightLeft, ArrowUpRight, FileText, Landmark, ShoppingCart, Tag, Wallet, Wrench, X } from 'lucide-react'
import { api, get, patch, qs } from '@/lib/api'
import { addDays, cn, fmtDateTime, isRealDay, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { useTicketSheet } from '@/features/services/sheet-store'
import { useCustomerSheet } from '@/features/customers/customer-sheet-store'
import { errMsg } from '../shared'
import { useDocSheet } from './doc-sheet-store'
import { EntryDialog } from './AccountsPage'
import { ExportButton, SearchBox, money, periodLabel, refreshBilling, useAccountPick } from './kit'
import type { AccountsList } from './types'

type AccRef = { id: string; name: string; kind: 'cash' | 'bank' | null }
type MoneyLink = { kind: 'ticket' | 'doc' | 'purchase' | 'expense'; id: string; label: string; docType?: string; open?: boolean }
export type MoneyRow = {
  id: string
  source: 'payment' | 'vendor_payment' | 'expense' | 'entry'
  entryKind?: 'receipt' | 'payment' | 'contra'
  date: string
  dir: 'in' | 'out' | 'transfer'
  amount: number
  mode: string | null
  reference: string
  note: string
  account: AccRef | null
  toAccount: AccRef | null
  links: MoneyLink[]
  party: { kind: 'customer' | 'vendor' | 'text'; id: string | null; name: string; phone?: string } | null
  by: { id: string; name: string } | null
}
type Totals = { in: number; out: number; net: number; n: number; transfers: { n: number; amount: number }; customerPayments: { n: number; amount: number } }
type Timeline = { data: MoneyRow[]; meta: { total: number; page: number; limit: number; pages: number; from: string; to: string; totals: Totals; truncated: boolean; kinds: MoneyRow['source'][]; branchOnly?: MoneyRow['source'][] } }

const MD = '(min-width: 768px)'
const onMedia = (cb: () => void) => {
  const m = window.matchMedia(MD)
  m.addEventListener('change', cb)
  return () => m.removeEventListener('change', cb)
}
/** Table from tablet width up, cards on phones. */
const useWide = () => useSyncExternalStore(onMedia, () => window.matchMedia(MD).matches, () => true)

/** Focus a date input and open its calendar where the browser allows it. */
const openPicker = (el: HTMLInputElement | null) => {
  if (!el) return
  el.focus()
  try { el.showPicker?.() } catch { /* not allowed here; focus is enough */ }
}
const isId = (v: string | null): v is string => !!v && (v === 'none' || /^[a-f0-9]{24}$/i.test(v))

/** Period chips. Weeks start on Monday; "This year" is the calendar year. */
const CHIPS: { key: string; label: string; range: () => { from: string; to: string } }[] = [
  { key: 'today', label: 'Today', range: () => ({ from: ymd(), to: ymd() }) },
  { key: 'week', label: 'This week', range: () => { const t = ymd(); return { from: addDays(t, -((new Date(`${t}T12:00:00+05:30`).getUTCDay() + 6) % 7)), to: t } } },
  { key: 'month', label: 'This month', range: () => ({ from: `${ymd().slice(0, 7)}-01`, to: ymd() }) },
  { key: 'last_month', label: 'Last month', range: () => { const end = addDays(`${ymd().slice(0, 7)}-01`, -1); return { from: `${end.slice(0, 7)}-01`, to: end } } },
  { key: 'year', label: 'This year', range: () => ({ from: `${ymd().slice(0, 4)}-01-01`, to: ymd() }) },
]

/** Who may file an item that was saved without an account (mirrors the server rule in billing-plus/money.js). */
const FILE_PERMS: Record<string, string[]> = { payment: ['payments.create', 'accounts.manage'], vendor_payment: ['purchases.edit', 'accounts.manage'], expense: ['expenses.edit', 'accounts.manage'] }
const KIND_NAMES: Record<string, string> = { payment: 'customer payments', vendor_payment: 'payments to vendors', expense: 'expenses', entry: 'money in / out entries and transfers' }

/** Payments → Accounts & timeline: balances per account and every rupee in and out, in one list. */
export function MoneyTimeline({ tabs }: { tabs: ReactNode }) {
  const can = useCan()
  const [sp] = useSearchParams()
  // A link can pick the range and account, e.g. the dashboard's Collections chart: /payments?from=2026-11-01&to=2026-11-30
  const linked = isRealDay(sp.get('from')) && isRealDay(sp.get('to')) && sp.get('from')! <= sp.get('to')!
  // "Choose their account →" on Cash & bank opens ?account=none; those may be older than this month, so it opens on this year.
  const [range, setRange] = useState(() => (linked ? { from: sp.get('from')!, to: sp.get('to')! } : (sp.get('account') === 'none' ? CHIPS[4] : CHIPS[2]).range()))
  const [account, setAccount] = useState(() => (isId(sp.get('account')) ? sp.get('account')! : ''))
  const [picked, setPicked] = useState('')
  const [dir, setDir] = useState<'all' | 'in' | 'out'>('all')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [entry, setEntry] = useState<'receipt' | 'payment' | 'contra' | null>(null)
  const [filing, setFiling] = useState<MoneyRow | null>(null)
  const fromRef = useRef<HTMLInputElement>(null)

  const seeAccounts = can('accounts.view')
  const manage = can('accounts.manage')
  const accounts = useQuery({ queryKey: ['billing', 'accounts', 'list'], queryFn: () => get<AccountsList>('/billing/accounts'), enabled: seeAccounts })
  const filter = { from: range.from, to: range.to, accountId: account || undefined, dir: dir === 'all' ? undefined : dir, q: q || undefined }
  const params = { ...filter, page, limit: 25 }
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['billing', 'timeline', params], queryFn: () => api<Timeline>(`/billing/timeline${qs(params)}`), placeholderData: keepPreviousData })

  const reset = () => setPage(1)
  const pickRange = (r: { from: string; to: string }) => { setRange(r); reset() }
  // In January "This month" and "This year" are the same days: the chip the person pressed stays the lit one while its range still holds.
  const sameAsRange = (c: (typeof CHIPS)[number]) => { const r = c.range(); return r.from === range.from && r.to === range.to }
  const chip = (CHIPS.find((c) => c.key === picked && sameAsRange(c)) || CHIPS.find(sameAsRange))?.key || 'custom'
  const activeAccounts = accounts.data?.accounts.filter((a) => a.active) || []
  const shownAccounts = accounts.data?.accounts.filter((a) => a.active || (a.balance || 0) !== 0) || []
  const chosen = account === 'none' ? 'No account chosen' : accounts.data?.accounts.find((a) => a.id === account)?.name || data?.data.find((r) => r.account?.id === account)?.account?.name || 'the chosen account'
  const unfiled = accounts.data?.unassigned
  const unfiledCount = unfiled ? unfiled.n + (unfiled.nOut || 0) : 0
  const t = data?.meta.totals
  const missing = data ? (['payment', 'vendor_payment', 'expense', 'entry'] as const).filter((k) => !data.meta.kinds.includes(k)) : []
  const companyWide = data?.meta.branchOnly || []

  const columns = useMoneyColumns(setFiling)
  const wide = useWide()
  const nowrap = (icon: ReactNode, text: string) => <span className="inline-flex items-center gap-1 whitespace-nowrap">{icon}{text}</span>
  const toolbar = (
    <>
      <SearchBox value={q} onChange={(v) => { setQ(v); reset() }} placeholder="Search payment, party, amount, ticket…" className={wide ? 'min-w-56' : 'w-full'} />
      <Segmented
        value={dir}
        onChange={(v) => { setDir(v); reset() }}
        className={wide ? undefined : 'self-start'}
        options={[
          { value: 'all', label: 'All' },
          { value: 'in', label: nowrap(<ArrowDownLeft className="h-3.5 w-3.5 text-ok" />, 'Received') },
          { value: 'out', label: nowrap(<ArrowUpRight className="h-3.5 w-3.5 text-bad" />, 'Paid out') },
        ]}
      />
    </>
  )
  const empty = <Empty title={q ? 'Nothing matches your search' : 'No money moved in this period'}>{account ? `Nothing for ${chosen} in ${periodLabel(range)}.` : `Nothing in ${periodLabel(range)}.`}</Empty>

  return (
    <div className="page-in">
      <PageHeader
        kicker="Payments"
        title="Accounts & timeline"
        subtitle="Every rupee that came in or went out, across your cash and bank accounts."
        actions={
          <>
            {tabs}
            {manage && (
              <>
                <Button variant="secondary" onClick={() => setEntry('receipt')} disabled={!activeAccounts.length}>
                  <ArrowDownLeft className="h-4 w-4 text-ok" /> Money in
                </Button>
                <Button variant="secondary" onClick={() => setEntry('payment')} disabled={!activeAccounts.length}>
                  <ArrowUpRight className="h-4 w-4 text-bad" /> Money out
                </Button>
                <Button variant="secondary" onClick={() => setEntry('contra')} disabled={activeAccounts.length < 2}>
                  <ArrowRightLeft className="h-4 w-4" /> Transfer
                </Button>
              </>
            )}
          </>
        }
      />

      {seeAccounts && (accounts.error ? (
        <div className="mb-4"><ErrorState error={accounts.error} onRetry={accounts.refetch} /></div>
      ) : (
        <div className="mb-4 grid auto-cols-[minmax(190px,1fr)] grid-flow-col gap-3 overflow-x-auto pb-1 scrollbar-thin" role="group" aria-label="Accounts">
          <AccountCard
            active={!account}
            onClick={() => { setAccount(''); reset() }}
            icon={<Wallet className="h-4 w-4" />}
            label="Total available funds"
            value={accounts.data ? money(accounts.data.total) : null}
            sub={accounts.data ? <>Cash {money(accounts.data.cash)}<br />Bank {money(accounts.data.bank)}</> : null}
            highlight
          />
          {shownAccounts.map((a) => (
            <AccountCard
              key={a.id}
              active={account === a.id}
              onClick={() => { setAccount(account === a.id ? '' : a.id); reset() }}
              icon={a.kind === 'cash' ? <Wallet className="h-4 w-4" /> : <Landmark className="h-4 w-4" />}
              label={<>{a.name}{!a.active && <span className="font-medium normal-case text-faint"> · inactive</span>}</>}
              value={money(a.balance)}
              tone={(a.balance || 0) < 0 ? 'bad' : undefined}
              sub={<span title="Since the opening balance, including transfers">In {money(a.in)}<br />Out {money(a.out)}</span>}
            />
          ))}
          {(unfiledCount > 0 || account === 'none') && (
            <AccountCard
              active={account === 'none'}
              onClick={() => { setAccount(account === 'none' ? '' : 'none'); reset() }}
              icon={<Tag className="h-4 w-4" />}
              label="No account chosen"
              value={unfiled ? money(unfiled.amount - (unfiled.out || 0)) : null}
              sub={unfiled ? <>{unfiledCount} not in any balance<br />{unfiled.out ? `Out ${money(unfiled.out)}` : 'Choose their account'}</> : null}
              tone="warn"
            />
          )}
        </div>
      ))}

      {account && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-[13px]">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-tint py-1 pl-3 pr-1 font-bold text-accent">
            Showing only {chosen}
            <button type="button" aria-label={`Show all accounts, not only ${chosen}`} className="grid h-6 w-6 place-items-center rounded-full hover:bg-surface" onClick={() => { setAccount(''); reset() }}>
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
          {account !== 'none' && seeAccounts && (
            <Link className="font-bold text-dim hover:text-accent" to={`/billing/accounts/${account}`}>Account statement →</Link>
          )}
        </div>
      )}

      <Panel>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Period">
            {CHIPS.map((c) => (
              <ChipButton key={c.key} on={chip === c.key} onClick={() => { setPicked(c.key); pickRange(c.range()) }}>{c.label}</ChipButton>
            ))}
            <ChipButton on={chip === 'custom'} onClick={() => openPicker(fromRef.current)}>Custom</ChipButton>
          </div>
          <div className="flex items-center gap-1.5">
            <Input ref={fromRef} type="date" className="h-9 w-auto" value={range.from} max={range.to} onChange={(e) => isRealDay(e.target.value) && pickRange({ ...range, from: e.target.value })} aria-label="From" />
            <span className="text-faint">→</span>
            <Input type="date" className="h-9 w-auto" value={range.to} min={range.from} onChange={(e) => isRealDay(e.target.value) && pickRange({ ...range, to: e.target.value })} aria-label="To" />
          </div>
        </div>
        {error ? (
          <ErrorState error={error} onRetry={refetch} />
        ) : (
          <>
            {wide ? (
              <DataTable id="money-timeline" rows={data?.data} columns={columns} loading={isLoading} toolbar={toolbar} empty={empty} />
            ) : (
              // Phones: the same rows as cards, so the amount, party and account fit without sideways scrolling.
              <>
                <div className="mb-3 flex flex-col gap-2">{toolbar}</div>
                {isLoading && !data ? <SkeletonRows rows={5} /> : data?.data.length ? <MoneyCards rows={data.data} columns={columns} /> : empty}
              </>
            )}
            {data && t && (
              <>
                <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[12.5px] text-dim">
                  <b className="text-fg">{periodLabel(data.meta)}</b>
                  <span>· {t.n} payment{t.n === 1 ? '' : 's'}{t.transfers.n ? ` · ${t.transfers.n} transfer${t.transfers.n === 1 ? '' : 's'}` : ''}</span>
                  <span aria-hidden>·</span>
                  <ExportButton size="sm" label="Export CSV" path={`/billing/timeline/export${qs(filter)}`} filename={`money-${range.from}-to-${range.to}.csv`} />
                  <span className="text-faint">· transfers between accounts are not counted as received / paid</span>
                </p>
                {data.meta.truncated && <p className="mt-1 px-1 text-[12.5px] font-bold text-warn">Very busy period: only the latest 5,000 of each kind are listed and totalled. Choose a shorter period.</p>}
                {missing.length > 0 && <p className="mt-1 px-1 text-[12.5px] text-faint">Not shown, as your role does not include them: {missing.map((k) => KIND_NAMES[k]).join(', ')}.</p>}
                {companyWide.length > 0 && <p className="mt-1 px-1 text-[12.5px] text-faint">Not shown for one branch, as they have no branch (pick All branches to see them): {companyWide.map((k) => KIND_NAMES[k]).join(', ')}.</p>}
                <Pagination page={data.meta.page} pages={data.meta.pages} total={data.meta.total} onPage={setPage} />
                <div className="mt-3 grid gap-2 rounded-2xl border border-line bg-s2 p-3 sm:grid-cols-3">
                  <Total label="Net balance" sub="received − paid out" value={money(t.net)} tone={t.net < 0 ? 'bad' : undefined} />
                  <Total label="You received" icon={<ArrowDownLeft className="h-4 w-4" />} value={money(t.in)} tone="ok" />
                  <Total label="You gave" icon={<ArrowUpRight className="h-4 w-4" />} value={money(t.out)} tone="bad" />
                </div>
              </>
            )}
          </>
        )}
      </Panel>

      <EntryDialog kind={entry} accounts={activeAccounts} onOpenChange={(o) => !o && setEntry(null)} />
      <SetAccountDialog row={filing} onOpenChange={(o) => !o && setFiling(null)} />
    </div>
  )
}

function useMoneyColumns(onFile: (r: MoneyRow) => void) {
  const profile = useAuth((s) => s.profile)
  return useMemo<Column<MoneyRow>[]>(() => {
    const can = (perm: string) => !!profile?.permissions.includes(perm)
    const seeTickets = allowed(profile, { perm: 'services.view', feature: 'service' })
    const seeDocs = allowed(profile, { perm: 'billing.view', feature: 'billing' })
    const seeCustomers = can('customers.view')
    const linkCell = (l: MoneyLink) => {
      const btn = 'inline-flex items-center gap-1 font-bold text-accent hover:underline'
      if (l.kind === 'ticket') return seeTickets && l.open !== false ? <button type="button" className={btn} onClick={() => useTicketSheet.getState().open(l.id)}><Wrench className="h-3.5 w-3.5" />{l.label}</button> : <span>{l.label}</span>
      if (l.kind === 'doc') return seeDocs ? <button type="button" className={btn} onClick={() => useDocSheet.getState().open(l.id)}><FileText className="h-3.5 w-3.5" />{l.label}</button> : <span>{l.label}</span>
      if (l.kind === 'purchase') return can('purchases.view') ? <Link className={btn} to={`/billing/purchases/${l.id}`}><ShoppingCart className="h-3.5 w-3.5" />{l.label}</Link> : <span>{l.label}</span>
      return can('expenses.view') ? <Link className="inline-flex items-center gap-1 font-bold text-dim hover:text-accent" to="/billing?tab=expenses"><Tag className="h-3.5 w-3.5" />Expense · {l.label}</Link> : <span>Expense · {l.label}</span>
    }
    return [
      {
        key: 'amount', header: 'Amount', fixed: true,
        cell: (r) => (
          <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap font-extrabold tabular-nums', r.dir === 'in' ? 'text-ok' : r.dir === 'out' ? 'text-bad' : 'text-dim')}>
            {r.dir === 'in' ? <ArrowDownLeft className="h-4 w-4" aria-label="Received" /> : r.dir === 'out' ? <ArrowUpRight className="h-4 w-4" aria-label="Paid out" /> : <ArrowRightLeft className="h-4 w-4" aria-label="Transfer" />}
            {money(r.amount)}
          </span>
        ),
      },
      {
        key: 'mode', header: 'Mode',
        cell: (r) => r.source === 'entry' ? <Badge tone={r.entryKind === 'contra' ? 'info' : 'neutral'}>{r.entryKind === 'contra' ? 'Transfer' : r.entryKind === 'receipt' ? 'Money in' : 'Money out'}</Badge> : r.mode ? <Badge>{r.mode}</Badge> : '—',
      },
      {
        key: 'linked', header: 'Linked',
        cell: (r) => r.links.length ? <div className="flex flex-col items-start gap-0.5">{r.links.map((l) => <span key={l.kind + l.id}>{linkCell(l)}</span>)}</div> : <span className="text-faint">{r.source === 'payment' ? 'On account' : '—'}</span>,
      },
      {
        key: 'party', header: 'Party', fixed: true,
        cell: (r) => {
          const p = r.party
          const name = !p ? <span className="text-faint">{r.source === 'entry' && r.entryKind === 'contra' ? 'Between your accounts' : '—'}</span>
            : p.kind === 'customer' && p.id && seeCustomers ? <button type="button" className="text-left font-bold hover:text-accent" onClick={() => useCustomerSheet.getState().open(p.id!)}>{p.name}</button>
            : p.kind === 'vendor' && p.id && can('vendors.view') && seeDocs ? <Link className="font-bold hover:text-accent" to={`/billing/ledger/vendor/${p.id}`}>{p.name}</Link>
            : <b>{p.name}</b>
          const note = [r.reference, r.note].filter(Boolean).join(' · ')
          return <div className="min-w-40 max-w-72">{name}{note && <p className="truncate text-xs text-faint" title={note}>{note}</p>}</div>
        },
      },
      { key: 'when', header: 'Date / time', cell: (r) => <span className="whitespace-nowrap">{fmtDateTime(r.date)}</span> },
      {
        key: 'account', header: 'Account',
        cell: (r) => {
          if (r.toAccount) return <span className="whitespace-nowrap">{r.account?.name || '—'} <span className="text-faint">→</span> {r.toAccount.name}</span>
          if (r.account) return <span className="inline-flex items-center gap-1.5 whitespace-nowrap">{r.account.kind === 'cash' ? <Wallet className="h-3.5 w-3.5 text-faint" /> : <Landmark className="h-3.5 w-3.5 text-faint" />}{r.account.name}</span>
          return FILE_PERMS[r.source]?.some(can)
            ? <Button size="sm" variant="secondary" onClick={() => onFile(r)}>Set account</Button>
            : <Badge tone="warn">No account</Badge>
        },
      },
      { key: 'by', header: 'By', cell: (r) => <span className="whitespace-nowrap text-dim">{r.by?.name || '—'}</span> },
    ]
  }, [profile, onFile])
}

/** Phone layout of the timeline: one card per movement, built from the same cells as the table. */
function MoneyCards({ rows, columns }: { rows: MoneyRow[]; columns: Column<MoneyRow>[] }) {
  const cell = (key: string, r: MoneyRow) => columns.find((c) => c.key === key)?.cell(r)
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
      {rows.map((r) => (
        <li key={r.id} className="space-y-1.5 px-3.5 py-3 text-[13px]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">{cell('party', r)}</div>
            <div className="shrink-0">{cell('amount', r)}</div>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-dim">
            {cell('mode', r)}
            {r.links.length > 0 && cell('linked', r)}
            <span>{cell('when', r)}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-dim">
            {cell('account', r)}
            {r.by && <span>by {r.by.name}</span>}
          </div>
        </li>
      ))}
    </ul>
  )
}

function ChipButton({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn('h-9 rounded-full border px-3.5 text-[12.5px] font-bold transition', on ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-dim hover:border-accent/50 hover:text-fg')}>
      {children}
    </button>
  )
}

function AccountCard({ active, onClick, icon, label, value, sub, tone, highlight }: { active: boolean; onClick: () => void; icon: ReactNode; label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: 'bad' | 'warn'; highlight?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'min-w-0 rounded-2xl border bg-surface p-4 text-left shadow-panel transition hover:border-accent/60',
        active ? 'border-accent ring-2 ring-accent/25' : 'border-line',
        highlight && 'bg-[linear-gradient(135deg,var(--color-tint),var(--color-surface))]',
      )}
    >
      <span className="flex items-center gap-2 text-[13px] font-bold text-dim">
        <span className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-lg', tone === 'warn' ? 'bg-warn-d text-warn' : 'bg-tint text-accent')}>{icon}</span>
        <span className="line-clamp-2 leading-tight">{label}</span>
      </span>
      <span className={cn('mt-2 block truncate text-[21px] font-extrabold tabular-nums tracking-tight', tone === 'bad' && 'text-bad')}>{value ?? <span className="inline-block h-6 w-28 animate-pulse rounded-lg bg-s2" />}</span>
      {sub !== undefined && <span className="mt-0.5 block text-xs leading-snug text-dim">{sub}</span>}
    </button>
  )
}

function Total({ label, sub, value, icon, tone }: { label: string; sub?: string; value: string; icon?: ReactNode; tone?: 'ok' | 'bad' }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-surface px-4 py-3">
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-wider text-faint">{icon && <span className={tone === 'ok' ? 'text-ok' : 'text-bad'}>{icon}</span>}{label}</span>
        {sub && <span className="block text-[11px] text-faint">{sub}</span>}
      </span>
      <b className={cn('text-lg tabular-nums', tone === 'ok' && 'text-ok', tone === 'bad' && 'text-bad')}>{value}</b>
    </div>
  )
}

const SOURCE_NAME: Record<string, string> = { payment: 'payment received', vendor_payment: 'payment to a vendor', expense: 'expense' }

/** File a payment / vendor payment / expense that was saved without an account. */
function SetAccountDialog({ row, onOpenChange }: { row: MoneyRow | null; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const { data: list } = useAccountPick()
  const [pick, setPick] = useState('')
  const [shown, setShown] = useState<MoneyRow | null>(null)
  if (row !== shown) {
    // Suggest the default account for the payment mode: cash for Cash, the bank for everything else.
    const kind = row?.mode === 'Cash' ? 'cash' : 'bank'
    setShown(row)
    setPick(list?.find((a) => a.kind === kind && a.isDefault)?.id || list?.find((a) => a.kind === kind)?.id || list?.[0]?.id || '')
  }
  const m = useMutation({
    mutationFn: () => patch<{ account: { name: string } }>(`/billing/timeline/${row!.source}/${row!.id}/account`, { accountId: pick }),
    onSuccess: (r) => {
      toast.success(`Filed under ${r.account.name}`)
      refreshBilling(qc)
      qc.invalidateQueries({ queryKey: ['payments'] })
      onOpenChange(false)
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open={!!row}
      onOpenChange={onOpenChange}
      title="Set account"
      description={row ? `Which cash or bank account did this ${money(row.amount)} ${SOURCE_NAME[row.source] || 'item'}${row.party ? ` (${row.party.name})` : ''} go ${row.dir === 'in' ? 'into' : 'out of'}? It then counts in that account's balance. This can't be changed later.` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!pick} loading={m.isPending} onClick={() => m.mutate()}>Save</Button>
        </>
      }
    >
      {list?.length ? (
        <Field label="Account">
          <Select value={pick} onChange={(e) => setPick(e.target.value)}>
            {list.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.kind === 'cash' ? 'Cash' : 'Bank'})</option>)}
          </Select>
        </Field>
      ) : (
        <p className="text-sm text-dim">There is no active cash or bank account yet. Add one under Billing → Cash & bank first.</p>
      )}
    </Dialog>
  )
}
