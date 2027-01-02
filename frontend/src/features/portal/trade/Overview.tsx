import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Field, Input } from '@/components/ui/form'
import { Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import type { Balance, Transfer } from '@/features/partners/trade'
import { Owed, StateBadge, Table, Tile, money, th, usePortalCan } from '../ui'

/** Fields the login's role may not see come back null (staff.js trimTradeSummary). */
type Summary = {
  kind: 'distributor' | 'dealer'
  company: { name: string; owed: number; billed: number; paid: number; overdue: { count: number; amount: number }; creditLimit: number; creditDays: number; available: number | null } | null
  suppliers: Balance[]
  receivables: Balance[]
  owe: number | null
  owed: number | null
  overdueOwe: number | null
  overdueOwed: number | null
  stock: { onHand: number; available: number; incoming: number; low: number; units: number } | null
  incoming: number | null
  packed: number | null
  ordersToMe: number | null
  /** A distributor's: its dealers' returns, and the shortages they reported at a receipt, still to decide. */
  returnsToMe: number | null
  shortagesToMe: number | null
  openClaims: number | null
  claimsToMe: number | null
  retail30: { total: number; n: number } | null
  recentBuys: Transfer[]
  recentSales: Transfer[]
}
type Reports = { from: string; to: string; months: { month: string; bought: number; sold: number; sales: number }[]; top: { productId: string; name: string; qty: number; total: number }[]; soldLabel: string }

const monthName = (m: string) => new Date(`${m}-01T12:00:00+05:30`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })

/** `side` names the column: 'buy' lists who it came from, 'sell' who it went to, 'both' (the company's own screen, every sale in the network) the two. */
export function TransferRows({ list, side, base }: { list: Transfer[]; side: 'buy' | 'sell' | 'both'; base: string }) {
  return (
    <Table
      min={540}
      stack
      head={
        <tr>
          <th className={th}>Bill</th>
          <th className={th}>{side === 'buy' ? 'From' : side === 'both' ? 'From → to' : 'To'}</th>
          <th className={th}>Date</th>
          <th className={th}>Status</th>
          <th className={`${th} text-right`}>Total</th>
          <th className={`${th} text-right`}>Balance</th>
        </tr>
      }
    >
      {list.map((t) => (
        <tr key={t.id} className="border-t border-line hover:bg-hover">
          <td className={th}>
            <Link to={`${base}/${t.id}`} className="font-bold hover:text-accent">
              {t.number}
            </Link>
            <span className="block text-xs text-faint">{t.items} item{t.items === 1 ? '' : 's'}</span>
          </td>
          <td className={th} data-label={side === 'buy' ? 'From' : side === 'both' ? 'From → to' : 'To'}>{side === 'buy' ? t.seller.name : side === 'both' ? `${t.seller.name} → ${t.buyer.name}` : t.buyer.name}</td>
          <td className={`${th} text-dim`} data-label="Date">
            {fmtDate(t.date)}
            {t.dueDate && t.state !== 'cancelled' && <span className={`block text-xs ${t.overdue ? 'font-bold text-bad' : 'text-faint'}`}>due {fmtDate(t.dueDate)}</span>}
          </td>
          <td className={th} data-label="Status">
            <StateBadge s={t.state} />
          </td>
          <td className={`${th} text-right tabular-nums`} data-label="Total">{money(t.total)}</td>
          <td className={`${th} text-right tabular-nums ${t.balance > 0 ? 'font-bold text-warn' : ''}`} data-label="Balance">{money(t.balance)}</td>
        </tr>
      ))}
    </Table>
  )
}

/** A distributor's or dealer's home: what it owes and is owed, its stock, what waits for it, and how it sells. */
export function TradeHome() {
  const name = useAuth((s) => s.profile?.partner?.name)
  const can = usePortalCan()
  const q = useQuery({ queryKey: ['portal', 'trade', 'summary'], queryFn: () => get<Summary>('/portal/trade/summary') })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const s = q.data
  const dist = s.kind === 'distributor'
  const c = s.company
  // What it owes is only what it owes: a supplier it is in credit with (a shortage credited after the bill was paid, an advance)
  // is shown as a credit with that supplier and takes nothing off what it owes the others. The same for its dealers.
  const owing = [...(c ? [{ name: c.name, owed: c.owed }] : []), ...s.suppliers.map((x) => ({ name: x.name, owed: x.balance }))]
  const owe = owing.reduce((a, x) => a + Math.max(0, x.owed), 0)
  const credits = owing.filter((x) => x.owed < 0).map((x) => `Credit with ${x.name} ${money(-x.owed)}`)
  const dealersOwe = s.receivables.reduce((a, x) => a + Math.max(0, x.balance), 0)
  return (
    <div className="page-in">
      <PageHeader kicker={dist ? 'Distributor portal' : 'Dealer portal'} title="Overview" subtitle={`${name || ''}: your buying, stock, selling and money in one place.`} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {s.owe !== null && <Tile label="You owe" value={money(owe)} tone={(s.overdueOwe || 0) > 0 ? 'bad' : owe > 0 ? 'warn' : undefined} sub={[(s.overdueOwe || 0) > 0 ? `${money(s.overdueOwe || 0)} overdue` : 'Nothing overdue', ...credits].join(' · ')} to="/portal/money" />}
        {dist ? (
          s.owed !== null && <Tile label="Dealers owe you" value={money(dealersOwe)} tone={(s.overdueOwed || 0) > 0 ? 'bad' : undefined} sub={(s.overdueOwed || 0) > 0 ? `${money(s.overdueOwed || 0)} overdue` : `${s.receivables.length} dealer${s.receivables.length === 1 ? '' : 's'}`} to="/portal/money" />
        ) : (
          s.retail30 && <Tile label="Retail, last 30 days" value={money(s.retail30.total)} sub={`${s.retail30.n} bill${s.retail30.n === 1 ? '' : 's'}`} to="/portal/selling" />
        )}
        {s.stock && <Tile label="Stock available" value={s.stock.available} tone={s.stock.low ? 'warn' : undefined} sub={[s.stock.low ? `${s.stock.low} running low` : '', s.stock.incoming ? `${s.stock.incoming} on the way` : ''].filter(Boolean).join(' · ') || `${s.stock.units} with serial numbers`} to="/portal/stock" />}
        {s.incoming !== null && <Tile label="Shipments to receive" value={s.incoming} tone={s.incoming ? 'warn' : undefined} sub={s.incoming ? 'Mark them received when they arrive' : 'Nothing on the way'} to="/portal/buying" />}
        {c && (
          <Tile
            label={`Credit from ${c.name}`}
            value={c.creditLimit ? money(c.available ?? 0) : c.creditDays ? `${c.creditDays} days` : 'Not set'}
            tone={c.available !== null && c.available < 0 ? 'bad' : undefined}
            sub={c.creditLimit ? `of ${money(c.creditLimit)} limit${c.creditDays ? ` · ${c.creditDays} days` : ''}` : 'No credit limit set'}
            to="/portal/money"
          />
        )}
        {dist && s.ordersToMe !== null && <Tile label="Orders from dealers" value={s.ordersToMe} tone={s.ordersToMe ? 'warn' : undefined} sub={s.packed ? `${s.packed} sale${s.packed === 1 ? '' : 's'} to dispatch` : 'Nothing to dispatch'} to="/portal/selling?tab=orders" />}
        {dist && s.returnsToMe !== null && <Tile label="Returns to decide" value={s.returnsToMe} tone={s.returnsToMe ? 'warn' : undefined} to="/portal/selling?tab=returns&kind=return" />}
        {dist && s.shortagesToMe != null && <Tile label="Shortages to decide" value={s.shortagesToMe} tone={s.shortagesToMe ? 'warn' : undefined} sub="Reported missing by your dealers when they received" to="/portal/selling?tab=returns&kind=shortage" />}
        {s.openClaims !== null && <Tile label="Warranty claims" value={s.openClaims + (s.claimsToMe || 0)} tone={s.claimsToMe ? 'warn' : undefined} sub={dist && s.claimsToMe ? `${s.claimsToMe} from your dealers to look at` : `${s.openClaims} of yours open`} to="/portal/warranty?tab=claims" />}
      </div>
      <div className="mt-4 grid grid-cols-1 gap-4 2xl:grid-cols-2">
        {can('buying.view') && <Panel title="Latest purchases" actions={<Link to="/portal/buying" className="text-xs font-bold text-accent">All purchases</Link>}>
          {s.recentBuys.length ? <TransferRows list={s.recentBuys} side="buy" base="/portal/buying" /> : <Empty title="No purchases yet">Stock billed to you shows here.</Empty>}
        </Panel>}
        {dist ? (
          can('selling.view') &&
          <Panel title="Latest sales to dealers" actions={<Link to="/portal/selling" className="text-xs font-bold text-accent">All sales</Link>}>
            {s.recentSales.length ? <TransferRows list={s.recentSales} side="sell" base="/portal/selling" /> : <Empty title="No sales yet">Your bills to your dealers show here.</Empty>}
          </Panel>
        ) : (
          can('money.view') && <Panel title="Who you buy from" actions={<Link to="/portal/money" className="text-xs font-bold text-accent">Money</Link>}>
            <ul className="divide-y divide-line">
              {c && (
                <li className="flex items-center justify-between py-2.5 text-[13.5px]">
                  <b>{c.name}</b>
                  <span className={`tabular-nums ${c.overdue.amount ? 'font-bold text-bad' : ''}`}><Owed p={c.owed} /></span>
                </li>
              )}
              {s.suppliers.map((x) => (
                <li key={x.partnerId} className="flex items-center justify-between py-2.5 text-[13.5px]">
                  <b>{x.name}</b>
                  <span className={`tabular-nums ${x.overdue ? 'font-bold text-bad' : ''}`}><Owed p={x.balance} /></span>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
      {can('reports.view') && <ReportsPanel />}
    </div>
  )
}

function ReportsPanel() {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const q = useQuery({ queryKey: ['portal', 'trade', 'reports', from, to], queryFn: () => get<Reports>(`/portal/trade/reports${qs({ from: from || undefined, to: to || undefined })}`) })
  const r = q.data
  const peak = Math.max(1, ...(r?.months || []).flatMap((m) => [m.bought, m.sold]))
  return (
    <Panel
      title="By month"
      className="mt-4"
      actions={
        <div className="flex flex-wrap items-end gap-2">
          <Field label="From">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
      }
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !r ? (
        <SkeletonRows rows={4} />
      ) : !r.months.length ? (
        <Empty title="Nothing in this period">{`From ${fmtDate(r.from)} to ${fmtDate(r.to)}.`}</Empty>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div>
            <p className="mb-2 flex gap-4 text-xs text-dim">
              <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-[#4a6fd1]" aria-hidden /> Bought</span>
              <span className="inline-flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-[#2e9e6a]" aria-hidden /> {r.soldLabel}</span>
            </p>
            <Table
              min={420}
              stack
              head={
                <tr>
                  <th className={th}>Month</th>
                  <th className={th}>Bought / sold</th>
                  <th className={`${th} text-right`}>Bought</th>
                  <th className={`${th} text-right`}>{r.soldLabel}</th>
                </tr>
              }
            >
              {r.months.map((m) => (
                <tr key={m.month} className="border-t border-line">
                  <td className={`${th} font-semibold`}>{monthName(m.month)}</td>
                  <td className={`${th} w-1/3 max-sm:hidden!`}>
                    <span className="block h-1.5 rounded-full bg-[#4a6fd1]" style={{ width: `${(m.bought / peak) * 100}%` }} title={`Bought ${money(m.bought)}`} />
                    <span className="mt-1 block h-1.5 rounded-full bg-[#2e9e6a]" style={{ width: `${(m.sold / peak) * 100}%` }} title={`${r.soldLabel} ${money(m.sold)}`} />
                  </td>
                  <td className={`${th} text-right tabular-nums`} data-label="Bought">{money(m.bought)}</td>
                  <td className={`${th} text-right tabular-nums`} data-label={r.soldLabel}>
                    {money(m.sold)}
                    <span className="block text-xs text-faint">{m.sales} bill{m.sales === 1 ? '' : 's'}</span>
                  </td>
                </tr>
              ))}
            </Table>
          </div>
          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Best sellers</p>
            {r.top.length ? (
              <ol className="divide-y divide-line rounded-xl border border-line">
                {r.top.map((t, i) => (
                  <li key={t.productId} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                    <span className="w-5 text-xs font-bold text-faint">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate font-semibold">{t.name}</span>
                    <span className="text-xs text-dim">{t.qty} sold</span>
                    <b className="tabular-nums">{money(t.total)}</b>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-[13px] text-dim">No sales in this period.</p>
            )}
          </div>
        </div>
      )}
    </Panel>
  )
}
