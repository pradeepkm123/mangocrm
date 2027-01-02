import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { cn, inr, inrShort } from '@/lib/utils'
import { Segmented } from '@/components/ui/form'
import { Empty, Panel } from '@/components/ui/misc'
import { ProductDetailDialog } from '../product/ProductDetail'
import { Delta, Mini, PanelLink, ShareRow } from './bits'
import { plural, short } from './format'
import type { AgeBucket, Aging, FlowRow, InsightsData } from './types'

// ---------------- Part-to-whole meter ----------------
type Part = { key: string; label: string; value: number; color: string; detail?: string }

/**
 * One stacked bar for a whole split into parts, with 2px gaps between segments. The rows below it
 * repeat every part with its swatch and figures, so colour is never the only key.
 */
function Meter({ parts, format, label }: { parts: Part[]; format: (v: number) => string; label: string }) {
  const total = parts.reduce((a, p) => a + p.value, 0)
  return (
    <div>
      <div className="flex h-3 gap-[2px] overflow-hidden rounded-full bg-s2" role="img" aria-label={`${label}: ${parts.map((p) => `${p.label} ${format(p.value)}`).join(', ')}`}>
        {total > 0 &&
          parts
            .filter((p) => p.value > 0)
            .map((p) => <div key={p.key} title={`${p.label}: ${format(p.value)}`} className="h-full first:rounded-l-full last:rounded-r-full" style={{ width: `${(p.value / total) * 100}%`, background: p.color }} />)}
      </div>
      <ul className="mt-3 divide-y divide-line">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-2.5 py-2 text-[13px]">
            <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: p.color }} aria-hidden />
            <span className="min-w-0 flex-1 truncate font-semibold">{p.label}</span>
            {p.detail && <span className="shrink-0 text-xs text-dim">{p.detail}</span>}
            <b className="w-20 shrink-0 text-right tabular-nums">{format(p.value)}</b>
            <span className="w-11 shrink-0 text-right text-[11px] font-bold tabular-nums text-dim">{total > 0 ? `${Math.round((p.value / total) * 1000) / 10}%` : '—'}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

// ---------------- Receivables and payables ----------------
/** Older money reads darker: the theme's one-hue ordinal ramp, with "not due yet" in the neutral. */
const AGE_COLOUR: Record<AgeBucket['key'], string> = { notDue: 'var(--ramp-wait)', d1_5: 'var(--ramp-4)', d6_10: 'var(--ramp-3)', d11_20: 'var(--ramp-2)', d20: 'var(--ramp-1)' }

export function AgingPanel({ title, a, doc, party, action, children }: { title: string; a: Aging; doc: string; party: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <Panel title={title} actions={action}>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div>
          <div className="text-[11.5px] font-bold uppercase tracking-wider text-faint">Unpaid today</div>
          <div className="text-[26px] font-extrabold tabular-nums tracking-tight">{inrShort(a.total)}</div>
          <div className="text-xs text-dim">
            {plural(a.count, doc)} · {plural(a.parties, party)}
          </div>
        </div>
        <div className="pb-0.5">
          <div className={cn('text-[15px] font-extrabold tabular-nums', a.overdue ? 'text-bad' : 'text-ok')}>{a.overdue ? `${inrShort(a.overdue)} overdue` : 'Nothing overdue'}</div>
          <div className="text-xs text-dim">{a.overdue ? `${plural(a.overdueCount, doc)} · oldest ${plural(a.oldestDays, 'day')} past due` : 'Every due date is still ahead'}</div>
        </div>
      </div>
      {a.count ? (
        <div className="mt-4">
          <Meter
            label={`${title} by age`}
            format={(v) => inrShort(v)}
            parts={a.buckets.map((b) => ({ key: b.key, label: b.key === 'notDue' ? b.label : `${b.label} past due`, value: b.amount, color: AGE_COLOUR[b.key], detail: plural(b.count, doc) }))}
          />
          <p className="mt-2 text-xs text-faint">Age is counted from the due date (or the {doc} date when there is none).</p>
        </div>
      ) : (
        <Empty title={`No unpaid ${doc}s`} />
      )}
      {children}
    </Panel>
  )
}

// ---------------- Cash flow ----------------
export function CashFlowPanel({ d }: { d: InsightsData }) {
  const c = d.cash
  const [by, setBy] = useState<'mode' | 'account'>('mode')
  const rows: FlowRow[] = (by === 'account' && c.byAccount) || c.byMode
  const outs = [c.sources.vendorPayments && 'vendor payments', c.sources.expenses && 'expenses', c.sources.entries && 'account payments'].filter(Boolean) as string[]
  return (
    <Panel
      title="Cash flow"
      actions={
        c.byAccount && (
          <Segmented
            label="Group money by"
            value={by}
            onChange={setBy}
            options={[
              { value: 'mode', label: 'By mode' },
              { value: 'account', label: 'By account' },
            ]}
          />
        )
      }
    >
      <div className="grid grid-cols-3 gap-2.5">
        <Mini label="Money in" value={short(c.totals.in)} sub={<Delta cur={c.totals.in} prev={c.totals.prevIn} compact />} />
        <Mini label="Money out" value={short(c.totals.out)} sub={<Delta cur={c.totals.out} prev={c.totals.prevOut} goodUp={false} compact />} />
        <Mini label="Net" value={short(c.totals.net)} tone={c.totals.net < 0 ? 'bad' : undefined} sub={`Before: ${short(c.totals.prevNet)}`} />
      </div>
      {rows.length ? (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[360px] text-[13px]">
            <caption className="sr-only">{`Money in and out ${by === 'account' ? 'by account' : 'by mode'}, with the change against the previous period`}</caption>
            <thead>
              <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <th className="py-2">{by === 'account' ? 'Account' : 'Mode'}</th>
                <th className="py-2 text-right">In</th>
                <th className="py-2 text-right">Out</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-t border-line align-top">
                  <td className="py-2 font-semibold">
                    {by === 'account' && r.key !== 'none' ? (
                      <Link to={`/billing/accounts/${r.key}`} className="hover:text-accent">
                        {r.label}
                      </Link>
                    ) : (
                      r.label
                    )}
                    {by === 'account' && r.kind && <span className="ml-1.5 text-[11px] font-bold text-faint">{r.kind === 'cash' ? 'Cash' : 'Bank'}</span>}
                  </td>
                  <td className="py-2 text-right">
                    <div className="tabular-nums">{r.in || r.prevIn ? inr(r.in) : '—'}</div>
                    {(r.in > 0 || r.prevIn > 0) && <Delta cur={r.in} prev={r.prevIn} compact />}
                  </td>
                  <td className="py-2 text-right">
                    <div className="tabular-nums">{r.out || r.prevOut ? inr(r.out) : '—'}</div>
                    {(r.out > 0 || r.prevOut > 0) && <Delta cur={r.out} prev={r.prevOut} goodUp={false} compact />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="No money moved in either period" />
      )}
      <p className="mt-2 text-xs text-faint">
        In: customer payments{c.sources.entries ? ' and account receipts' : ''}. Out: {outs.length ? outs.join(', ') : 'none you can see'}. Transfers between your own accounts are left out.
      </p>
    </Panel>
  )
}

// ---------------- Expenses ----------------
export function ExpensesPanel({ e }: { e: NonNullable<InsightsData['expenses']> }) {
  return (
    <Panel title="Expenses" actions={<PanelLink to="/billing?tab=expenses">Open expenses</PanelLink>}>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
        <div className="text-[26px] font-extrabold tabular-nums tracking-tight">{inrShort(e.total)}</div>
        <div className="pb-1.5">
          <Delta cur={e.total} prev={e.previous} goodUp={false} />
        </div>
      </div>
      <div className="text-xs text-dim">
        {plural(e.entries, 'entry', 'entries')} under {plural(e.heads, 'head')} · {inrShort(e.previous)} in the previous period
      </div>
      {e.top.length ? (
        <ul className="mt-3 divide-y divide-line">
          {e.top.map((x) => (
            <ShareRow key={x.name} label={x.name} value={inrShort(x.amount)} share={x.share} sub={<Delta cur={x.amount} prev={x.prevAmount} goodUp={false} compact />} />
          ))}
          {e.other.heads > 0 && <ShareRow label={`${plural(e.other.heads, 'other head')}`} value={inrShort(e.other.amount)} share={Math.round((e.other.amount / e.total) * 1000) / 10} />}
        </ul>
      ) : (
        <Empty title="No expenses in this period" />
      )}
    </Panel>
  )
}

// ---------------- Customers and vendors ----------------
export function CustomersPanel({ c, sales }: { c: InsightsData['customers']; sales: number }) {
  return (
    <Panel title="Customers" actions={c.total !== null && <PanelLink to="/billing?tab=customers">All customers</PanelLink>}>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <Mini label="Customers" value={c.total ?? '—'} sub={c.new !== null ? `${c.new} new this period` : undefined} />
        <Mini label="Bought" value={c.active} sub="in this period" />
        <Mini label="Repeat" value={c.repeat} sub="2 or more invoices" />
        <Mini label="With dues" value={c.withDues} tone={c.withDues ? 'warn' : undefined} sub={c.dues ? `${inrShort(c.dues)} to collect` : 'All settled'} />
      </div>
      <h4 className="mt-4 text-xs font-bold uppercase tracking-wider text-faint">Top customers by sales</h4>
      {c.top.length ? (
        <ul className="mt-1 divide-y divide-line">
          {c.top.map((x, i) => (
            <ShareRow key={x.id} rank={i + 1} label={x.name} to={x.open === false ? undefined : `/billing/ledger/customer/${x.id}`} value={inrShort(x.amount)} share={x.share} sub={plural(x.invoices, 'invoice')} />
          ))}
        </ul>
      ) : (
        <Empty title="No sales in this period" />
      )}
      {sales > 0 && <p className="mt-1 text-xs text-faint">Share of {inr(sales)} sales, less credit notes.</p>}
    </Panel>
  )
}

export function VendorsPanel({ v }: { v: NonNullable<InsightsData['vendors']> }) {
  const ledger = v.total !== null
  return (
    <Panel title="Vendors" actions={ledger && <PanelLink to="/billing?tab=vendors">All vendors</PanelLink>}>
      <div className="grid grid-cols-3 gap-2.5">
        <Mini label="Vendors" value={v.total ?? '—'} sub={v.total !== null ? 'active' : undefined} />
        <Mini label="Bought from" value={v.active} sub="in this period" />
        <Mini label="With dues" value={v.withDues} tone={v.withDues ? 'warn' : undefined} sub={v.dues ? `${inrShort(v.dues)} to pay` : 'All paid'} />
      </div>
      <h4 className="mt-4 text-xs font-bold uppercase tracking-wider text-faint">Top vendors by spend</h4>
      {v.top.length ? (
        <ul className="mt-1 divide-y divide-line">
          {v.top.map((x, i) => (
            <ShareRow key={x.id} rank={i + 1} label={x.name} to={ledger ? `/billing/ledger/vendor/${x.id}` : undefined} value={inrShort(x.amount)} share={x.share} sub={plural(x.bills, 'bill')} />
          ))}
        </ul>
      ) : (
        <Empty title="No purchases in this period" />
      )}
    </Panel>
  )
}

// ---------------- Products and categories ----------------
export function ProductsPanel({ p }: { p: InsightsData['products'] }) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <Panel title="Products" actions={p.active !== null && <PanelLink to="/billing?tab=products">All products</PanelLink>}>
      <div className="grid grid-cols-3 gap-2.5">
        <Mini label="Active" value={p.active ?? '—'} sub={p.active !== null ? 'products & services' : undefined} />
        <Mini label="Sold" value={p.sold} sub="different items" />
        <Mini label="Units sold" value={p.units.toLocaleString('en-IN')} sub="after returns" />
      </div>
      <h4 className="mt-4 text-xs font-bold uppercase tracking-wider text-faint">Top selling</h4>
      {p.top.length ? (
        <ul className="mt-1 divide-y divide-line">
          {p.top.map((x, i) => (
            <ShareRow key={x.id || x.name} rank={i + 1} label={x.name} onOpen={x.id ? () => setOpen(x.id!) : undefined} value={inrShort(x.amount)} share={x.share} sub={`${x.units.toLocaleString('en-IN')} sold · ${plural(x.orders, 'invoice')}`} />
          ))}
        </ul>
      ) : (
        <Empty title="No sales in this period" />
      )}
      <p className="mt-1 text-xs text-faint">Taxable value (before GST) after credit notes.</p>
      <ProductDetailDialog productId={open} onClose={() => setOpen(null)} />
    </Panel>
  )
}

type CatMetric = 'revenue' | 'units' | 'orders'
export function CategoriesPanel({ c, invoices }: { c: NonNullable<InsightsData['categories']>; invoices: number }) {
  const [m, setM] = useState<CatMetric>('revenue')
  const sumUnits = c.rows.reduce((a, r) => a + Math.max(0, r.units), 0)
  const shareFor = (r: (typeof c.rows)[number]) => {
    if (m === 'revenue') return r.share
    const whole = m === 'units' ? sumUnits : invoices
    return whole > 0 ? Math.round((Math.max(0, r[m]) / whole) * 1000) / 10 : 0
  }
  const rows = [...c.rows].sort((a, b) => b[m] - a[m])
  return (
    <Panel
      title="Top categories"
      actions={
        <Segmented
          label="Rank categories by"
          value={m}
          onChange={setM}
          options={[
            { value: 'revenue', label: 'Revenue' },
            { value: 'units', label: 'Units' },
            { value: 'orders', label: 'Orders' },
          ]}
        />
      }
    >
      <div className="grid grid-cols-3 gap-2.5">
        <Mini label="Categories" value={c.active} sub={`${c.sold} sold in this period`} />
        <Mini label="Top share" value={`${c.topShare}%`} sub={c.rows[0] ? c.rows[0].name : 'No sales'} />
        <Mini label="Average" value={inrShort(c.average)} sub="sales per category" />
      </div>
      {rows.length ? (
        <ul className="mt-3 divide-y divide-line">
          {rows.map((r, i) => (
            <ShareRow
              key={r.name}
              rank={i + 1}
              label={r.name}
              value={m === 'revenue' ? inrShort(r.revenue) : m === 'units' ? `${r.units.toLocaleString('en-IN')} units` : plural(r.orders, 'invoice')}
              share={shareFor(r)}
            />
          ))}
        </ul>
      ) : (
        <Empty title="No sales in this period" />
      )}
      <p className="mt-1 text-xs text-faint">
        {m === 'revenue' ? 'Share of taxable sales.' : m === 'units' ? 'Share of units sold.' : `Share of the period's ${plural(invoices, 'invoice')} that had the category; one invoice can count in several.`} Items with no category, or typed in by hand, are under Uncategorised.
      </p>
    </Panel>
  )
}

// ---------------- Inventory ----------------
export function InventoryPanel({ s }: { s: NonNullable<InsightsData['inventory']> }) {
  return (
    <Panel title="Inventory health" actions={<PanelLink to="/billing?tab=inventory&stock=low">See low stock</PanelLink>}>
      {s.tracked ? (
        <>
          <div className="mb-3 grid grid-cols-2 gap-2.5">
            <Mini label="Tracked" value={s.tracked} sub="products with stock" />
            <Mini label="Stock value" value={inrShort(s.value)} sub="at purchase price" />
          </div>
          <Meter
            label="Stock levels"
            format={(v) => String(v)}
            parts={[
              { key: 'healthy', label: 'Well stocked', value: s.healthy, color: 'var(--ok)', detail: 'above the alert level' },
              { key: 'low', label: 'Low stock', value: s.low, color: 'var(--warn)', detail: 'at or below the alert level' },
              { key: 'out', label: 'Out of stock', value: s.out, color: 'var(--bad)', detail: 'none left' },
            ]}
          />
          <p className="mt-2 text-xs text-faint">Stock as of now, not for the period.</p>
        </>
      ) : (
        <Empty title="No stock-tracked products">Turn on “Track stock” for a product to see it here.</Empty>
      )}
    </Panel>
  )
}
