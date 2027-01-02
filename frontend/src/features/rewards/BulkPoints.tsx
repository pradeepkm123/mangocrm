import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useRewardSettings } from './kit'
import { pts, type BulkResult } from './types'

/** As the server (rewards/accounts.js). */
const MAX = 500
type Audience = 'chosen' | 'distributors' | 'dealers'
const RESULT = { done: ['Done', 'ok'], waiting: ['Waiting', 'warn'], failed: ['Not done', 'bad'] } as const

/**
 * Points added or taken for many partners at once (rewards.approve), with one reason: those ticked in the
 * list, or every active distributor or dealer. Each partner is done on its own, and the result says for
 * each one whether it was done, waits for a second person, or why not.
 */
export default function BulkPoints({ chosen, onClose, onDone }: { chosen: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const limit = useRewardSettings().data?.approvalLimit || 0
  const [audience, setAudience] = useState<Audience>(chosen.length ? 'chosen' : 'distributors')
  const [way, setWay] = useState<'add' | 'take'>('add')
  const [points, setPoints] = useState('')
  const [reason, setReason] = useState('')
  const [qualifying, setQualifying] = useState(false)
  const n = Math.floor(Number(points) || 0)
  const who = audience === 'chosen' ? `${chosen.length} chosen partner${chosen.length === 1 ? '' : 's'}` : `every active ${audience === 'distributors' ? 'distributor' : 'dealer'}`
  const tooMany = audience === 'chosen' && chosen.length > MAX
  const m = useMutation({
    mutationFn: () => post<BulkResult>('/rewards/points/bulk', { audience, partnerIds: audience === 'chosen' ? chosen.map((c) => c.id) : [], points: way === 'add' ? n : -n, reason: reason.trim(), qualifying }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['rewards'] }); onDone() },
    onError: (e) => errMsg(e),
  })
  const verb = way === 'add' ? 'Add points' : 'Take points'
  const go = async () => {
    const a = await confirm({
      title: `${way === 'add' ? 'Add' : 'Take'} ${pts(n)} points ${way === 'add' ? 'to' : 'from'} ${who}?`,
      body: limit && n > limit ? `More than ${pts(limit)} points: each one waits for a second person to approve it.` : 'Each partner is told, with your reason. A line added by hand can be reversed from its points history.',
      confirm: verb,
    })
    if (a.ok) m.mutate()
  }

  if (m.data) {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()} title={`Batch ${m.data.batchId}`} description={`${m.data.done} done · ${m.data.waiting} waiting for a second person · ${m.data.failed} not done`} className="max-w-xl"
        footer={<Button onClick={onClose}>Close</Button>}>
        <ul className="divide-y divide-line rounded-xl border border-line text-[13px]" data-testid="bulk-results">
          {m.data.results.map((r) => (
            <li key={r.partnerId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2">
              <b>{r.name}</b>
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-dim">{r.message}</span>
                <Badge tone={RESULT[r.status][1]}>{RESULT[r.status][0]}</Badge>
              </span>
            </li>
          ))}
        </ul>
      </Dialog>
    )
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Bulk points" description="One reason for all. Each partner is done on its own." className="max-w-xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={m.isPending} disabled={n < 1 || reason.trim().length < 3 || tooMany} onClick={() => void go()}>{verb}</Button></>}>
      <div className="grid gap-3">
        <Segmented label="For whom" value={audience} onChange={setAudience} options={[{ value: 'chosen', label: `Chosen (${chosen.length})`, disabled: !chosen.length }, { value: 'distributors', label: 'All distributors' }, { value: 'dealers', label: 'All dealers' }]} />
        {audience === 'chosen' && <p className="text-xs text-dim">{chosen.slice(0, 6).map((c) => c.name).join(', ')}{chosen.length > 6 ? ` and ${chosen.length - 6} more` : ''}</p>}
        {!chosen.length && <p className="text-xs text-faint">To choose partners yourself, tick them in the list first.</p>}
        {tooMany && <p className="text-xs text-bad">At most {MAX} partners at a time.</p>}
        <div className="flex flex-wrap items-end gap-2">
          <Segmented label="Add or take" value={way} onChange={setWay} options={[{ value: 'add', label: 'Add' }, { value: 'take', label: 'Take' }]} />
          <Field label="Points each" className="w-32"><Input type="number" min={1} value={points} onChange={(e) => setPoints(e.target.value)} /></Field>
        </div>
        {limit > 0 && n > limit && <p className="text-xs text-warn">More than {pts(limit)} points: each one waits for a second person to approve it.</p>}
        <Field label="Reason" hint="Each partner sees this in its points history.">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} />
        </Field>
        <Checkbox checked={qualifying} onChange={setQualifying} label="Counts towards the tier as well" />
      </div>
    </Dialog>
  )
}
