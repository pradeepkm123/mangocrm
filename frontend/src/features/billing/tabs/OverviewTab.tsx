import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ShieldAlert } from 'lucide-react'
import { get } from '@/lib/api'
import { inr, inrShort } from '@/lib/utils'
import { HBarChart } from '@/components/charts'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { MoneySeries, type SeriesKey } from '../charts'
import { Stat } from '../kit'
import type { Overview } from '../types'

/** This month at a glance; every figure is computed by the API from the books. */
export default function OverviewTab() {
  const { data: o, isLoading, error, refetch } = useQuery({ queryKey: ['billing', 'overview'], queryFn: () => get<Overview>('/billing/overview') })
  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !o) return <SkeletonRows rows={6} />
  const keys: SeriesKey[] = ['sales', 'received', ...(o.trend?.[0] && 'purchases' in o.trend[0] ? (['purchases'] as const) : []), ...(o.trend?.[0] && 'expenses' in o.trend[0] ? (['expenses'] as const) : [])]
  return (
    <div className="space-y-4">
      {!!o.pendingApprovals && (
        <Link to="/billing?tab=invoice&approvals=1" className="flex items-center gap-3 rounded-2xl border border-warn/30 bg-warn-d px-4 py-3 text-[13.5px] font-semibold hover:brightness-95">
          <ShieldAlert className="h-5 w-5 text-warn" /> {o.pendingApprovals} credit approval request{o.pendingApprovals === 1 ? '' : 's'} waiting for a decision
        </Link>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        {o.sales && <Stat label="Sales this month" value={inrShort(o.sales.month)} sub={`${o.sales.invoices} invoice${o.sales.invoices === 1 ? '' : 's'}`} />}
        {o.sales && <Stat label="Collected this month" value={inrShort(o.sales.received)} sub={o.sales.modes.slice(0, 2).map((m) => `${m.mode} ${inrShort(m.amount)}`).join(' · ') || 'No payments yet'} tone="ok" />}
        {o.sales && <Stat label="Receivable" value={inrShort(o.sales.receivable)} sub={o.sales.overdue ? `${inrShort(o.sales.overdue)} overdue` : 'Nothing overdue'} tone={o.sales.overdue ? 'bad' : undefined} />}
        {o.payables && <Stat label="Payable to vendors" value={inrShort(o.payables.total)} sub={o.payables.overdue ? `${inrShort(o.payables.overdue)} overdue (${o.payables.overdueBills})` : `${inrShort(o.payables.purchasedThisMonth)} bought this month`} tone={o.payables.overdue ? 'warn' : undefined} />}
        {o.expenses && <Stat label="Expenses this month" value={inrShort(o.expenses.month)} sub={`${o.expenses.n} entr${o.expenses.n === 1 ? 'y' : 'ies'}`} />}
        {o.accounts && <Stat label="Cash & bank" value={inrShort(o.accounts.total)} sub={`Cash ${inrShort(o.accounts.cash)} · Bank ${inrShort(o.accounts.bank)}`} />}
      </div>

      {o.trend && (
        <Panel title="Last 6 months">
          <MoneySeries rows={o.trend} keys={keys} title="Last 6 months" height={240} />
        </Panel>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {o.sales && (
          <Panel title="Receivables by age" actions={<Link to="/billing?tab=invoice&overdue=true" className="text-xs font-bold text-accent hover:underline">Overdue invoices</Link>}>
            <HBarChart ariaLabel="Unpaid invoice amounts by days past due" data={o.sales.aging.map((a) => ({ label: a.bucket, value: a.amount }))} format={(v) => inrShort(v)} />
            <p className="mt-2 text-xs text-faint">Age is counted from the due date (or the invoice date when there is none).</p>
          </Panel>
        )}
        {o.sales && (
          <Panel title="Who owes the most">
            {o.sales.topDues.length ? (
              <ul className="divide-y divide-line">
                {o.sales.topDues.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 py-2.5 text-[13.5px]">
                    <Link to={`/billing/ledger/customer/${c.id}`} className="min-w-0 flex-1 truncate font-semibold hover:text-accent">
                      {c.name}
                    </Link>
                    {c.phone && <span className="hidden text-xs text-dim sm:inline">{c.phone}</span>}
                    <b className="tabular-nums text-bad">{inr(c.balance)}</b>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No dues">Every customer is settled.</Empty>
            )}
          </Panel>
        )}
        {o.accounts && (
          <Panel title="Cash & bank balances" actions={<Link to="/billing/accounts" className="text-xs font-bold text-accent hover:underline">Open accounts</Link>}>
            {o.accounts.list.length ? (
              <ul className="divide-y divide-line">
                {o.accounts.list.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-2.5 text-[13.5px]">
                    <Link to={`/billing/accounts/${a.id}`} className="min-w-0 flex-1 truncate font-semibold hover:text-accent">
                      {a.name}
                    </Link>
                    <Badge>{a.kind === 'cash' ? 'Cash' : 'Bank'}</Badge>
                    <b className={`tabular-nums ${a.balance < 0 ? 'text-bad' : ''}`}>{inr(a.balance)}</b>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No accounts yet">Add your cash box and bank accounts under Cash & bank.</Empty>
            )}
          </Panel>
        )}
        {o.stock && (
          <Panel title="Stock alerts" actions={<Link to="/billing?tab=inventory" className="text-xs font-bold text-accent hover:underline">Inventory</Link>}>
            <p className="mb-2 text-[13px] text-dim">
              {o.stock.out} out of stock · {o.stock.low} running low
            </p>
            {o.stock.items.length ? (
              <ul className="divide-y divide-line">
                {o.stock.items.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 py-2 text-[13.5px]">
                    <AlertTriangle className={`h-4 w-4 ${p.stock <= 0 ? 'text-bad' : 'text-warn'}`} aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-semibold">{p.name}</span>
                    <Badge tone={p.stock <= 0 ? 'bad' : 'warn'}>
                      {p.stock} {p.unit} {p.stock <= 0 ? '· out' : `· alert at ${p.lowStockAt}`}
                    </Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="Stock is healthy">No tracked product is at or below its alert level.</Empty>
            )}
          </Panel>
        )}
        {o.sales && !!o.sales.modes.length && (
          <Panel title="Collections this month by mode">
            <HBarChart ariaLabel="Payments received this month by payment mode" data={o.sales.modes.map((m) => ({ label: m.mode, value: m.amount }))} format={(v) => inrShort(v)} />
          </Panel>
        )}
      </div>
    </div>
  )
}
