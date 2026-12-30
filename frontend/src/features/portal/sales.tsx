import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Field, Input } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { Table, th, usePage, type List } from './ui'

/**
 * Sales-through (docs/VENDOR_SCM_PLAN.md phase 6, decision 6): this vendor's goods that we sent into
 * our network, by serial number and batch, and where each unit is now. Who bought them and at what
 * price are not in the server's reply. "You" is the vendor, "we" the company.
 */
type Where = 'market' | 'sold' | 'back'
type Row = {
  id: string; sentAt: string; productId: string | null; name: string; batch: string; qty: number; orders: string[]
  serials: { serial: string; where: Where; soldAt: string | null }[]; market: number; sold: number; back: number
}
type Totals = { sent: number; market: number; sold: number; back: number }

const WHERE: Record<Where, [string, Tone]> = { market: ['In the market', 'info'], sold: ['Sold to a customer', 'ok'], back: ['Back with us', 'neutral'] }

export function PortalSalesThrough() {
  const { page, setPage } = usePage()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const q = useQuery({
    queryKey: ['portal', 'sales-through', page, from, to],
    queryFn: () => get<List<Row> & { totals: Totals }>(`/portal/vendor/sales-through${qs({ page, limit: 25, from: from || undefined, to: to || undefined })}`),
  })
  const t = q.data?.totals
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Sales-through" subtitle="Your goods we sent on to our distributors and dealers, by serial number, and where each unit is now." />
      {t && (
        <Panel className="mb-4">
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {([['Sent on by us', t.sent], ['In the market', t.market], ['Sold to customers', t.sold], ['Back with us', t.back]] as const).map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs font-bold uppercase tracking-wider text-faint">{k}</dt>
                <dd className="text-[22px] font-extrabold tabular-nums">{v.toLocaleString('en-IN')}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-dim">All your units we have sent on, by where they are today.</p>
        </Panel>
      )}
      <div className="mb-3 flex flex-wrap gap-3">
        <Field label="Sent from"><Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1) }} /></Field>
        <Field label="Sent to"><Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1) }} /></Field>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="Nothing sent on yet">When we send your goods on to our distributors and dealers, they show here.</Empty> : (
        <>
          <Table
            min={720}
            head={
              <tr>
                <th className={th}>Sent</th>
                <th className={th}>Product</th>
                <th className={th}>Batch</th>
                <th className={`${th} text-right`}>Units</th>
                <th className={th}>Your order</th>
                <th className={th}>Where they are now</th>
              </tr>
            }
          >
            {q.data.items.map((r) => (
              <tr key={r.id} className="border-t border-line align-top">
                <td className={`${th} text-dim`}>{fmtDate(r.sentAt)}</td>
                <td className={`${th} font-semibold`}>{r.name}</td>
                <td className={`${th} text-dim`}>{r.batch || '—'}</td>
                <td className={`${th} text-right tabular-nums`}>{r.qty}</td>
                <td className={`${th} text-dim`}>{r.orders.join(', ') || '—'}</td>
                <td className={th}>
                  <span className="flex flex-wrap gap-1.5">
                    {r.market > 0 && <Badge tone="info">{r.market} in the market</Badge>}
                    {r.sold > 0 && <Badge tone="ok">{r.sold} sold</Badge>}
                    {r.back > 0 && <Badge tone="neutral">{r.back} back with us</Badge>}
                  </span>
                  <details className="mt-1">
                    <summary className="cursor-pointer text-xs font-semibold text-accent">Serial numbers</summary>
                    <ul className="mt-1 grid gap-0.5 text-xs">
                      {r.serials.map((s) => (
                        <li key={s.serial}>
                          <span className="font-mono">{s.serial}</span> <span className="text-dim">· {WHERE[s.where][0]}{s.soldAt ? ` ${fmtDate(s.soldAt)}` : ''}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                </td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </div>
  )
}
