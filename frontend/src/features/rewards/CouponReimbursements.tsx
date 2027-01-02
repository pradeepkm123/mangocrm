import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Check } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { money } from '@/features/portal/ui'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { REIMBURSEMENT_STATE, SETTLE_METHOD, type Reimbursement, type ReimbursementState, type ReimbursementTotals, type SettleMethod } from './types'

const LIMIT = 20
type Filter = ReimbursementState | 'all'
type Listing = { items: Reimbursement[]; total: number; totals: ReimbursementTotals }

/**
 * Coupon reimbursements (backend rewards/coupon-funding.js): what the company owes distributors for the
 * coupons it funds, used on their sales. Staff with the approve right mark one settled, saying how (a
 * credit note or a payment reference). Nothing is posted to the books or GST.
 */
export default function CouponReimbursements() {
  const can = useCan()
  const approve = can('rewards.approve')
  const [state, setState] = useState<Filter>('due')
  const [page, setPage] = useState(1)
  const [settle, setSettle] = useState<Reimbursement | null>(null)
  const list = useQuery({
    queryKey: ['rewards', 'coupon-reimbursements', state, page],
    queryFn: () => get<Listing>(`/rewards/coupon-reimbursements${qs({ state, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const t = list.data?.totals
  return (
    <Panel title="Coupon reimbursements" actions={can('reports.view') && <Link to="/network-reports?r=coupon_reimb" className="text-xs font-bold text-accent hover:underline">Open as a report</Link>}>
      <p className="mb-3 text-[13px] text-dim">
        What the company owes distributors for the coupons it funds, used on their sales. Mark one settled after you have issued the credit note or made the payment. Goods that come back take their part off, and a cancelled sale is cancelled. Nothing is posted to the books or GST.
      </p>
      {t && (
        <dl className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px]" data-testid="reimbursement-totals">
          <div className="flex gap-1.5"><dt className="text-dim">To reimburse</dt><dd className="font-bold tabular-nums">{money(t.toPay)}</dd></div>
          <div className="flex gap-1.5"><dt className="text-dim">Waiting for dispatch</dt><dd className="font-bold tabular-nums">{money(t.waiting)}</dd></div>
          <div className="flex gap-1.5"><dt className="text-dim">Settled</dt><dd className="font-bold tabular-nums">{money(t.settled)}</dd></div>
          {t.recover > 0 && <div className="flex gap-1.5"><dt className="text-warn">Settled but no longer owed</dt><dd className="font-bold tabular-nums text-warn">{money(t.recover)}</dd></div>}
        </dl>
      )}
      <Segmented
        label="Reimbursements"
        className="mb-3"
        value={state}
        onChange={(s) => { setState(s); setPage(1) }}
        options={[{ value: 'due', label: 'To reimburse' }, { value: 'waiting', label: 'Waiting' }, { value: 'settled', label: 'Settled' }, { value: 'cancelled', label: 'Cancelled' }, { value: 'all', label: 'All' }]}
      />
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data ? <SkeletonRows /> : !list.data.items.length ? (
        <Empty title={state === 'due' ? 'Nothing to reimburse' : 'Nothing here'}>
          A line appears when a distributor uses a coupon the company funds on a sale to its dealer. It can be settled once that sale is dispatched.
        </Empty>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-xl border border-line" data-testid="reimbursements">
            {list.data.items.map((r) => {
              const [label, tone] = REIMBURSEMENT_STATE[r.state]
              return (
                <li key={r.id} className="flex flex-wrap items-start gap-3 px-3 py-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="flex flex-wrap items-center gap-2 text-[13px]">
                      <b>{r.number}</b>
                      <span className="font-mono tracking-wide">{r.code}</span>
                      <Badge tone={tone}>{label}</Badge>
                    </p>
                    <p className="break-words text-[13px]">{r.distributor.name} <span className="text-dim">for its sale to</span> {r.dealer.name}</p>
                    <p className="text-xs text-dim">
                      {fmtDate(r.at)} · discount {money(r.discount)} · company pays {r.share}%
                      {r.returned > 0 ? ` · ${money(r.returned)} taken off for returns` : ''}
                    </p>
                    {r.settled && (
                      <p className="break-words text-xs text-faint">
                        Settled {fmtDate(r.settled.at)} by {SETTLE_METHOD[r.settled.method].toLowerCase()} {r.settled.reference}
                        {r.settled.byName ? `, recorded by ${r.settled.byName}` : ''}{r.settled.note ? `. ${r.settled.note}` : ''}
                      </p>
                    )}
                    {r.over > 0 && <p className="text-xs font-semibold text-warn">{money(r.over)} more was settled than is owed now (goods came back). Take it back from the distributor.</p>}
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <b className={r.state === 'cancelled' ? 'tabular-nums text-faint line-through' : 'tabular-nums'}>{money(r.settled ? r.settled.amount : r.state === 'cancelled' ? r.owed : r.amount)}</b>
                    {approve && r.state === 'due' && (
                      <Button size="sm" onClick={() => setSettle(r)} aria-label={`Mark settled: ${r.number}`}><Check className="h-4 w-4" /> Mark settled</Button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
          <Pagination page={page} pages={Math.max(1, Math.ceil(list.data.total / LIMIT))} total={list.data.total} onPage={setPage} />
        </>
      )}
      {settle && <SettleDialog r={settle} onClose={() => setSettle(null)} />}
    </Panel>
  )
}

function SettleDialog({ r, onClose }: { r: Reimbursement; onClose: () => void }) {
  const qc = useQueryClient()
  const [method, setMethod] = useState<SettleMethod>('credit_note')
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const m = useMutation({
    mutationFn: () => post<Reimbursement>(`/rewards/coupon-reimbursements/${r.id}/settle`, { method, reference: reference.trim(), ...(note.trim() ? { note: note.trim() } : {}) }),
    onSuccess: () => { toast.success(`Marked settled: ${money(r.amount)} for ${r.distributor.name}`); onClose() },
    onError: (e) => errMsg(e),
    onSettled: () => qc.invalidateQueries({ queryKey: ['rewards', 'coupon-reimbursements'] }),
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Settle ${money(r.amount)} for ${r.distributor.name}`}
      description="This records what you did. It does not make the credit note, send money or post anything to the books or GST. The distributor sees the reference."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={reference.trim().length < 2}>Mark settled</Button></>}
    >
      <div className="grid gap-3">
        <Field label="Settled by">
          <Segmented label="Settled by" value={method} onChange={setMethod} options={[{ value: 'credit_note', label: SETTLE_METHOD.credit_note }, { value: 'payment', label: SETTLE_METHOD.payment }]} />
        </Field>
        <Field label={method === 'credit_note' ? 'Credit note number' : 'Payment reference'}>
          <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={60} autoComplete="off" />
        </Field>
        <Field label="Note (optional)" hint="The distributor sees it too">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={2} />
        </Field>
      </div>
    </Dialog>
  )
}
