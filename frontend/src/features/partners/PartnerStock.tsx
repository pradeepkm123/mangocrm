import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { cn } from '@/lib/utils'
import { ErrorState, SkeletonRows } from '@/components/ui/misc'
import { Table, th } from '@/features/portal/ui'
import { LevelBadge, levelText, type Level } from '@/features/portal/stock-bits'

type Item = { productId: string; name: string; onHand: number; reserved: number; available: number; incoming: number; lowAt: number; level: Level }
const ORDER: Record<Level, number> = { out: 0, low: 1, ok: 2 }

/**
 * What a distributor or dealer holds, by product (Partners › a partner): its balance, what it can still sell (available), what is on the
 * way, and where each stands: in stock, running low or out. The staff are told when one runs low or out (their notices).
 */
export function PartnerStock({ id, name }: { id: string; name: string }) {
  const r = useQuery({ queryKey: ['partners', 'downstream', 'stock', id], queryFn: () => get<{ items: Item[] }>(`/partners/downstream/stock/${id}`) })
  const items = [...(r.data?.items || [])].sort((a, b) => ORDER[a.level] - ORDER[b.level] || a.name.localeCompare(b.name))
  return (
    <section>
      <h3 className="mb-1 text-sm font-extrabold">Their stock</h3>
      <p className="mb-2 text-xs text-dim">{name} holds these now. You are told here when a product of theirs runs low or out.</p>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows rows={3} /> : !items.length ? <p className="text-[13px] text-dim">Nothing held yet.</p> : (
        <div className="max-h-72 overflow-y-auto rounded-xl">
          <Table
            min={460}
            head={
              <tr>
                <th className={th}>Product</th>
                <th className={`${th} text-right`}>Balance</th>
                <th className={`${th} text-right`}>Available</th>
                <th className={`${th} text-right`}>Coming</th>
                <th className={th}>Status</th>
              </tr>
            }
          >
            {items.map((s) => (
              <tr key={s.productId} className="border-t border-line">
                <td className={th}>
                  <b>{s.name}</b>
                  {s.lowAt > 0 && <span className="block text-xs text-faint">Low at {s.lowAt}</span>}
                </td>
                <td className={`${th} text-right tabular-nums`}>{s.onHand}</td>
                <td className={cn(th, 'text-right font-bold tabular-nums', levelText(s.level))}>{s.available}</td>
                <td className={`${th} text-right tabular-nums text-dim`}>{s.incoming || '—'}</td>
                <td className={th}><LevelBadge level={s.level} showOk /></td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </section>
  )
}
