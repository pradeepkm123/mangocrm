import { useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { fmtDate, inrShort, ymd } from '@/lib/utils'
import { ColumnChart, SrTable } from '@/components/charts'
import { Field, Input } from '@/components/ui/form'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Tile, money } from '@/features/portal/ui'
import { UseBar } from './kit'
import type { AgeSummary, FinanceDashboard, Use } from './types'

const plural = (n: number, w: string) => `${n.toLocaleString('en-IN')} ${w}${n === 1 ? '' : 's'}`

/**
 * The finance dashboard (G2): what is owed to the company and what it owes, overdue both ways,
 * money in and out in the period, advances held, credit used of the limits given and taken,
 * settlements waiting, the bank statement last matched, and the distributors' own receivables apart.
 * A block the person may not see is not shown.
 */
export default function DashboardTab() {
  const today = ymd()
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  const [to, setTo] = useState(today)
  const valid = !!from && !!to && from <= to
  const q = useQuery({
    queryKey: ['finance', 'dashboard', from, to],
    queryFn: () => get<FinanceDashboard>(`/finance/dashboard${qs({ from, to })}`),
    enabled: valid,
    placeholderData: keepPreviousData,
  })
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  const d = q.data
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="From" className="w-40"><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To" className="w-40"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
        <p className="pb-2 text-xs text-faint">The period is for money collected and paid; the rest is as of today.</p>
      </div>
      {!valid && <p className="text-xs text-bad">Choose a start date on or before the end date.</p>}
      {!d ? <SkeletonRows /> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Tile label="Owed to you" value={money(d.receivable.owed)} sub={d.receivable.aging.overdue ? `${money(d.receivable.aging.overdue)} overdue` : 'Nothing overdue'} to="/finance?tab=aging" />
            {d.payable && <Tile label="You owe" value={money(d.payable.owed)} tone={d.payable.aging.overdue ? 'warn' : undefined} sub={d.payable.aging.overdue ? `${money(d.payable.aging.overdue)} overdue` : 'Nothing overdue'} />}
            <Tile label="Collected" value={money(d.collected.amount)} sub={plural(d.collected.n, 'payment')} />
            {d.paid && <Tile label="Paid to vendors" value={money(d.paid.amount)} sub={plural(d.paid.n, 'payment')} />}
            <Tile label="Advances held" value={money(d.advances.fromCustomers)} sub={d.advances.toVendors != null ? `You paid ${money(d.advances.toVendors)} ahead to vendors` : 'Customers who paid ahead'} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <AgePanel title="Receivables by age" a={d.receivable.aging} to="/finance?tab=aging" />
            {d.payable ? <AgePanel title="Payables by age" a={d.payable.aging} to="/finance?tab=aging&side=payable" /> : <NetworkPanel d={d} />}
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Panel title="Credit used">
              <div className="grid gap-4">
                <UseRow label="Given to distributors and dealers" u={d.credit.given} to="/finance?tab=accounts" />
                {d.credit.taken && <UseRow label="Taken from vendors" u={d.credit.taken} to="/finance?tab=accounts" />}
                <UseRow label="Distributors to their dealers" u={d.credit.network} to="/finance?tab=accounts" />
              </div>
            </Panel>
            <Panel title="Waiting to be settled" actions={<Link to="/actions" className="text-xs font-bold text-accent hover:underline">Action centre</Link>}>
              <ul className="grid gap-1">
                {d.pending.paymentChecks && <Pending label="Payment checks" n={d.pending.paymentChecks.n} amount={d.pending.paymentChecks.amount} to="/billing?tab=checks" />}
                {d.pending.vendorNotes && <Pending label="Vendor notes to approve" n={d.pending.vendorNotes.n} amount={d.pending.vendorNotes.amount} to="/billing?tab=vendors" />}
                <Pending label="Credit approvals on invoices" n={d.pending.creditApprovals} to="/billing?tab=invoice" />
                <Pending label="Requests for more credit" n={d.pending.creditRequests} to="/finance?tab=requests" />
                <Pending label="Dealers’ requests to distributors" n={d.pending.networkRequests} to="/finance?tab=requests" hint="They decide" />
              </ul>
            </Panel>
            {d.bank ? <BankPanel b={d.bank} /> : d.payable ? <NetworkPanel d={d} /> : null}
          </div>
          {d.payable && d.bank && <NetworkPanel d={d} />}
        </>
      )}
    </div>
  )
}

/** One side's unpaid bills by age: a single-series column chart (one hue), with the figures as a table for screen readers. */
function AgePanel({ title, a, to }: { title: string; a: AgeSummary; to: string }) {
  return (
    <Panel title={title} actions={<Link to={to} className="inline-flex items-center gap-0.5 text-xs font-bold text-accent hover:underline">By party <ChevronRight className="h-3.5 w-3.5" /></Link>}>
      <div className="mb-3 flex flex-wrap items-end gap-x-6 gap-y-1">
        <div>
          <p className="text-[11.5px] font-bold uppercase tracking-wider text-faint">Unpaid</p>
          <p className="text-[24px] font-extrabold tabular-nums tracking-tight">{money(a.total)}</p>
          <p className="text-xs text-dim">{plural(a.bills, 'bill')} · {plural(a.parties, 'party')}</p>
        </div>
        <p className={`pb-1 text-[14px] font-extrabold tabular-nums ${a.overdue ? 'text-bad' : 'text-ok'}`}>
          {a.overdue ? `${money(a.overdue)} overdue · ${plural(a.overdueParties, 'party')}` : 'Nothing overdue'}
        </p>
      </div>
      {a.bills ? (
        <>
          <ColumnChart
            ariaLabel={`${title}: ${a.buckets.map((b) => `${b.label} ${money(b.amount)}`).join(', ')}`}
            data={a.buckets.map((b) => ({ label: b.label, value: b.amount, title: b.key === 'notDue' ? 'Not due yet' : `${b.label} past due`, to }))}
            format={(v) => inrShort(v)}
            tipFormat={(v) => money(v)}
            height={200}
          />
          <SrTable caption={title} columns={['Age', 'Unpaid']} rows={a.buckets.map((b) => [b.label, money(b.amount)])} />
          <p className="mt-1 text-xs text-faint">Days past the due date (a bill with no due date, from its date).</p>
        </>
      ) : (
        <Empty title="Nothing unpaid" />
      )}
    </Panel>
  )
}

function UseRow({ label, u, to }: { label: string; u: Use; to: string }) {
  return (
    <Link to={to} className="block rounded-xl px-1 py-0.5 hover:bg-hover">
      <div className="flex items-baseline justify-between gap-2 text-[13px]">
        <b>{label}</b>
        <span className="tabular-nums text-dim">{u.limit ? `${money(u.used)} of ${money(u.limit)}` : 'No limits set'}</span>
      </div>
      {u.limit > 0 && <UseBar className="mt-1" limit={u.limit} used={u.used} over={u.used > u.limit} near={(u.pct || 0) >= 80} />}
      <p className="text-xs text-faint">
        {plural(u.limited, 'account')} with a limit{u.noLimit ? `, ${u.noLimit} without` : ''}
        {u.over ? <b className="text-bad"> · {u.over} over</b> : null}
        {u.near ? <b className="text-warn"> · {u.near} near</b> : null}
      </p>
    </Link>
  )
}

function Pending({ label, n, amount, to, hint }: { label: string; n: number; amount?: number; to: string; hint?: string }) {
  return (
    <li>
      <Link to={to} className="flex items-center gap-2 rounded-xl px-2 py-1.5 text-[13px] hover:bg-hover">
        <span className="min-w-0 flex-1">{label}{hint && <span className="text-xs text-faint"> · {hint}</span>}</span>
        {amount ? <span className="text-xs tabular-nums text-dim">{money(amount)}</span> : null}
        <b className={`min-w-6 text-right tabular-nums ${n ? 'text-warn' : 'text-faint'}`}>{n}</b>
      </Link>
    </li>
  )
}

function BankPanel({ b }: { b: NonNullable<FinanceDashboard['bank']> }) {
  const s = b.statement
  return (
    <Panel title="Bank reconciliation" actions={<Link to="/billing?tab=checks" className="text-xs font-bold text-accent hover:underline">Statements</Link>}>
      {!s ? (
        <Empty title="No bank statement yet">Upload one in Billing › Payment checks › Bank statements to match payments against it.</Empty>
      ) : (
        <div className="grid gap-2 text-[13px]">
          <p><b>{s.name || 'Statement'}</b> <span className="text-xs text-faint">uploaded {fmtDate(s.uploadedAt)}</span></p>
          {s.from && s.to && <p className="text-xs text-dim">Covers {fmtDate(s.from)} to {fmtDate(s.to)}</p>}
          <p className="text-xs text-dim">{s.linked} of {plural(s.lines, 'line')} matched to payments</p>
          <p className={s.unmatchedCredits.n ? 'text-warn' : 'text-dim'}>
            {s.unmatchedCredits.n ? `${plural(s.unmatchedCredits.n, 'credit')} (${money(s.unmatchedCredits.amount)}) not matched yet` : 'Every credit is matched'}
          </p>
          {b.notInStatement && (
            <p className={b.notInStatement.n ? 'text-warn' : 'text-dim'}>
              {b.notInStatement.n ? `${plural(b.notInStatement.n, 'receipt')} (${money(b.notInStatement.amount)}) in its dates not found in it` : 'Every receipt in its dates is found in it'}
            </p>
          )}
        </div>
      )}
    </Panel>
  )
}

/** The distributors' sales to their dealers: theirs to collect, kept in their own ledgers. */
function NetworkPanel({ d }: { d: FinanceDashboard }) {
  const n = d.network
  return (
    <Panel title="Network receivables" actions={<Link to="/finance?tab=aging&side=network" className="text-xs font-bold text-accent hover:underline">By dealer</Link>}>
      <p className="text-xs text-dim">What dealers owe their distributors. It is the distributors’ to collect, in their own ledgers.</p>
      <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-1">
        <div>
          <p className="text-[24px] font-extrabold tabular-nums tracking-tight">{money(n.owed)}</p>
          <p className="text-xs text-dim">{plural(n.accounts, 'distributor–dealer account')}</p>
        </div>
        <p className={`pb-1 text-[14px] font-extrabold tabular-nums ${n.aging.overdue ? 'text-bad' : 'text-ok'}`}>{n.aging.overdue ? `${money(n.aging.overdue)} overdue` : 'Nothing overdue'}</p>
      </div>
    </Panel>
  )
}
