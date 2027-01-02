import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { get, post } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Badge, ErrorState, Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { signed, type Adjustment } from './types'

const DONE = { approve: 'Approved: the points have moved', reject: 'Rejected: nothing changed', withdraw: 'Withdrawn: nothing changed' } as const

/**
 * Points by hand above the company's limit (Settings): each waits here until a different person with the
 * approve right approves it, or rejects it with a reason. The person who asked can only withdraw it.
 * Nothing is shown while none is waiting.
 */
export default function PointApprovals() {
  const can = useCan()
  const approve = can('rewards.approve')
  const qc = useQueryClient()
  const confirm = useConfirm()
  const list = useQuery({ queryKey: ['rewards', 'adjustments'], queryFn: () => get<{ items: Adjustment[]; total: number }>('/rewards/adjustments?limit=100') })
  const decide = useMutation({
    mutationFn: ({ a, how, reason }: { a: Adjustment; how: keyof typeof DONE; reason?: string }) => post<Adjustment>(`/rewards/adjustments/${a.id}/${how}`, reason ? { reason } : {}),
    onSuccess: (_r, x) => { toast.success(DONE[x.how]) },
    onError: (e) => errMsg(e),
    onSettled: () => qc.invalidateQueries({ queryKey: ['rewards'] }),
  })
  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />
  if (!list.data?.items.length) return null

  const what = (a: Adjustment) => `${signed(a.points)} points for ${a.partner.name}`
  const yes = async (a: Adjustment) => {
    if ((await confirm({ title: `Approve ${what(a)}?`, body: `Asked by ${a.requestedByName}: ${a.reason}`, confirm: 'Approve' })).ok) decide.mutate({ a, how: 'approve' })
  }
  const back = async (a: Adjustment) => {
    if ((await confirm({ title: `Withdraw your request for ${what(a)}?`, body: 'Nothing changes. You can ask again.', confirm: 'Withdraw' })).ok) decide.mutate({ a, how: 'withdraw' })
  }
  const no = async (a: Adjustment) => {
    const r = await confirm({ title: `Reject ${what(a)}?`, body: 'Nothing changes. The person who asked is told your reason.', confirm: 'Reject', danger: true, reason: { label: 'Why (at least 3 letters)', required: true } })
    if (!r.ok) return
    if ((r.reason || '').length < 3) { toast.error('Say why, in at least 3 letters'); return }
    decide.mutate({ a, how: 'reject', reason: r.reason })
  }

  return (
    <Panel title={`Waiting for a second person (${list.data.total})`}>
      <ul className="divide-y divide-line rounded-xl border border-line" data-testid="point-approvals">
        {list.data.items.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
            <div className="min-w-0 flex-1 basis-56">
              <p className="flex flex-wrap items-center gap-x-2 text-[13px]">
                <b>{a.partner.name}</b>
                <b className={a.points > 0 ? 'tabular-nums text-ok' : 'tabular-nums text-bad'}>{signed(a.points)} points</b>
                {a.reversalOf && <Badge>Reversal</Badge>}
                {a.batchId && <Badge>Batch {a.batchId}</Badge>}
              </p>
              <p className="break-words text-xs text-dim">{a.reason}</p>
              <p className="text-xs text-faint">Asked by {a.requestedByName}, {fmtDateTime(a.requestedAt)}{a.mine ? '. You asked for it, so another person decides it.' : ''}</p>
            </div>
            {approve && (a.mine ? (
              <Button size="sm" variant="secondary" disabled={decide.isPending} onClick={() => void back(a)} aria-label={`Withdraw ${what(a)}`}>Withdraw</Button>
            ) : (
              <div className="flex gap-2">
                <Button size="sm" disabled={decide.isPending} onClick={() => void yes(a)} aria-label={`Approve ${what(a)}`}>Approve</Button>
                <Button size="sm" variant="secondary" disabled={decide.isPending} onClick={() => void no(a)} aria-label={`Reject ${what(a)}`}>Reject</Button>
              </div>
            ))}
          </li>
        ))}
      </ul>
      {list.data.total > list.data.items.length && <p className="mt-2 text-xs text-faint">Showing the newest {list.data.items.length}.</p>}
    </Panel>
  )
}
