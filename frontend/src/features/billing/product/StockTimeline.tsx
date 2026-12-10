import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, SkeletonRows } from '@/components/ui/misc'
import { SearchBox } from '../kit'
import { useOpenSource } from './links'
import { MOVE_LABEL, MOVE_TONE, qtyText, signedQty, type MoveKind, type MoveRow } from './lib'

type Timeline = { data: MoveRow[]; meta: { total: number; page: number; limit: number; pages: number }; kinds: Partial<Record<MoveKind, number>> }

const KINDS: MoveKind[] = ['job_issue', 'job_return', 'sale', 'sale_return', 'purchase', 'purchase_return', 'opening', 'adjustment']

/** Every stock movement across products, newest first: search, type filter, paging. */
export function StockTimeline({ onProduct }: { onProduct: (id: string) => void }) {
  const { canOpen, open } = useOpenSource()
  const [f, setF] = useState<{ q: string; kind: '' | MoveKind; page: number }>({ q: '', kind: '', page: 1 })
  const t = useQuery({ queryKey: ['billing', 'stock-timeline', f], queryFn: () => get<Timeline>(`/billing/inventory/timeline${qs({ ...f, limit: 50 })}`), placeholderData: keepPreviousData })
  const all = t.data ? Object.values(t.data.kinds).reduce((a, b) => a + (b || 0), 0) : 0
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <SearchBox value={f.q} onChange={(q) => setF({ ...f, q, page: 1 })} placeholder="Search product, bill, ticket or note…" />
        <Field label="Type" className="w-52">
          <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as '' | MoveKind, page: 1 })} aria-label="Movement type">
            <option value="">All types{t.data ? ` · ${all}` : ''}</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {MOVE_LABEL[k]}
                {t.data ? ` · ${t.data.kinds[k] || 0}` : ''}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {t.error ? (
        <ErrorState error={t.error} onRetry={t.refetch} />
      ) : t.isLoading ? (
        <SkeletonRows rows={8} />
      ) : !t.data?.data.length ? (
        <Empty title="No stock movements">{f.q || f.kind ? 'Nothing matches these filters.' : 'Purchases, sales, adjustments and materials given to engineers show here.'}</Empty>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-2xl border border-line" aria-label="Stock timeline">
            {t.data.data.map((m) => {
              const link = canOpen(m.link) ? m.link : null
              const unit = m.product?.unit || ''
              return (
                <li key={m.id} className="flex items-center gap-3 px-3.5 py-2.5">
                  <div className="w-24 shrink-0 text-xs tabular-nums text-dim">{fmtDateTime(m.at)}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      {m.product?.archived ? (
                        <b className="truncate text-[13px] text-dim">{m.product.name}</b>
                      ) : m.product ? (
                        <button type="button" className="truncate text-left text-[13px] font-bold hover:text-accent hover:underline" onClick={() => onProduct(m.product!.id)}>
                          {m.product.name}
                        </button>
                      ) : (
                        <b className="text-[13px] text-faint">Removed product</b>
                      )}
                      <Badge tone={MOVE_TONE[m.kind]}>{MOVE_LABEL[m.kind] || m.kind}</Badge>
                      {m.product?.archived && <Badge>Archived</Badge>}
                    </div>
                    <div className="truncate text-xs text-dim">
                      {[m.ref?.label && m.ref.label !== 'Manual adjustment' && m.ref.label !== 'Opening stock' ? m.ref.label : null, m.note && m.note !== 'Opening stock' ? m.note : null, m.by ? `by ${m.by.name}` : null].filter(Boolean).join(' · ') || '—'}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <b className={m.qty > 0 ? 'text-ok' : 'text-bad'}>
                      {signedQty(m.qty)} <span className="text-xs font-semibold">{unit}</span>
                    </b>
                    <div className="text-[11px] tabular-nums text-faint">Balance {qtyText(m.balance)}</div>
                  </div>
                  {link ? (
                    <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => open(link)} aria-label={`Open ${m.ref?.label || 'source'}`}>
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  ) : (
                    <span className="w-8 shrink-0" />
                  )}
                </li>
              )
            })}
          </ul>
          <Pagination page={t.data.meta.page} pages={t.data.meta.pages} total={t.data.meta.total} onPage={(page) => setF({ ...f, page })} />
        </>
      )}
    </div>
  )
}
