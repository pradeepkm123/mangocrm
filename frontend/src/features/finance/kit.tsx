import { useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { cn, fmtDate, fmtDateTime } from '@/lib/utils'
import { Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { money } from '@/features/portal/ui'
import type { Change } from './types'

/**
 * How much of a credit limit is used: a thin bar with the figure beside it, and the state in words
 * (never colour alone). No limit: no bar.
 */
export function UseBar({ limit, used, over, near, className, noCredit }: { limit: number; used: number; over: boolean; near: boolean; className?: string; noCredit?: boolean }) {
  if (!limit) return <span className={cn('text-xs text-faint', className)}>{noCredit ? 'No credit' : 'No limit'}</span>
  const pct = Math.round((used / limit) * 100)
  return (
    <div className={cn('min-w-28', className)}>
      <div className="h-1.5 overflow-hidden rounded-full bg-s2" role="img" aria-label={`${pct}% of the limit used`}>
        <div className={cn('h-full rounded-full', over ? 'bg-bad' : near ? 'bg-warn' : 'bg-accent')} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <p className="mt-1 text-xs tabular-nums text-dim">
        {pct}% used{over ? <b className="text-bad"> · over</b> : near ? <b className="text-warn"> · near</b> : null}
      </p>
    </div>
  )
}

export const terms = (t: { limit: number; days: number }) => `${t.limit ? money(t.limit) : 'No limit'} · ${t.days} day${t.days === 1 ? '' : 's'}`

/** One change of an account's terms: before → after, why, who and when. */
export function ChangeRow({ c, account }: { c: Change; account?: string }) {
  const limitMoved = c.from.limit !== c.to.limit
  const daysMoved = c.from.days !== c.to.days
  return (
    <li className="px-3 py-2.5 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        {account && <b>{account}</b>}
        <Badge tone={c.why === 'request' ? 'info' : 'neutral'}>{c.why === 'request' ? `Request ${c.requestNumber}` : c.auto ? 'Changed automatically' : 'Changed by hand'}</Badge>
        <span className="text-xs text-faint">{fmtDateTime(c.at)}{c.byName ? ` · ${c.byName}` : ''}</span>
      </div>
      <p className="mt-0.5 tabular-nums">
        {limitMoved && <>Limit {c.from.limit ? money(c.from.limit) : 'none'} → <b>{c.to.limit ? money(c.to.limit) : 'none'}</b></>}
        {limitMoved && daysMoved && ' · '}
        {daysMoved && <>Days {c.from.days || 'none'} → <b>{c.to.days || 'none'}</b></>}
      </p>
      {c.note && <p className="text-xs text-dim">“{c.note}”</p>}
    </li>
  )
}

/** The history of one account (staff), newest first. */
export function AccountHistory({ query }: { query: { customerId?: string | null; linkId?: string | null; vendorId?: string | null } }) {
  const q = useQuery({
    queryKey: ['finance', 'history', query],
    queryFn: () => get<{ items: Change[]; total: number }>(`/finance/credit-history${qs({ customerId: query.customerId || undefined, linkId: query.linkId || undefined, vendorId: query.vendorId || undefined, limit: 50 })}`),
  })
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <SkeletonRows rows={3} />
  if (!q.data.items.length) return <Empty title="No changes yet">Changes of the limit or the days, by hand or by an approved request, show here.</Empty>
  return (
    <ul className="divide-y divide-line rounded-xl border border-line">
      {q.data.items.map((c) => <ChangeRow key={c.id} c={c} />)}
    </ul>
  )
}

/** What a request asks: a higher limit, or (limitBefore 0) the first credit of a dealer that has been paying in full. */
export const asked = (r: { limitBefore: number; requestedLimit: number; additional: number }) => (r.limitBefore ? `${money(r.limitBefore)} → ${money(r.requestedLimit)} (+${money(r.additional)})` : `No credit → ${money(r.requestedLimit)}`)
export const dateOf = (d: string | null | undefined) => (d ? fmtDate(d) : '—')
