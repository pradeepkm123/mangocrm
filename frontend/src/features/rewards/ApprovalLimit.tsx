import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { put } from '@/lib/api'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useRewardSettings } from './kit'
import { pts, type Settings } from './types'

/**
 * "Hand adjustments above N points need a second person": points added or taken by hand (for one partner,
 * a batch or a reversal) above this wait until a different person with the approve right decides. Empty: off.
 */
export default function ApprovalLimit() {
  const s = useRewardSettings()
  if (s.error) return <ErrorState error={s.error} onRetry={() => s.refetch()} />
  if (!s.data) return <SkeletonRows rows={2} />
  return <Form s={s.data} key={String(s.data.approvalLimit ?? 'off')} />
}

function Form({ s }: { s: Settings }) {
  const can = useCan()
  const qc = useQueryClient()
  const edit = can('rewards.manage')
  const superAdmin = useAuth((a) => a.profile?.role.key === 'tenant_admin')
  const limit = s.approvalLimit ?? null
  const [value, setValue] = useState(limit === null ? '' : String(limit))
  const n = Number(value)
  const bad = value.trim() !== '' && (!Number.isInteger(n) || n < 1 || n > 1_000_000)
  // The limit binds whoever adds points by hand: only the Super Admin loosens it (the server refuses others).
  const raising = !superAdmin && limit !== null && !bad && value.trim() !== '' && n > limit
  const save = useMutation({
    mutationFn: (approvalLimit: number | null) => put<Settings>('/rewards/settings', { approvalLimit }),
    onSuccess: (r) => {
      toast.success(r.approvalLimit ? `Saved: above ${pts(r.approvalLimit)} points a second person decides` : 'Saved: no second person is needed')
      qc.setQueryData(['rewards', 'settings'], r)
    },
    onError: (e) => errMsg(e),
  })
  return (
    <Panel title="Approval by a second person">
      <div className="grid gap-3">
        <Field
          label="Hand adjustments above (points) need a second person"
          className="max-w-xs"
          error={bad ? 'Enter a whole number from 1 to 10,00,000, or leave it empty.' : raising ? `Only the Super Admin can raise it above ${pts(limit)}.` : undefined}
          hint={limit === null
            ? 'Off: points added or taken by hand move at once. Before you set a limit, give a second person the approve right for Partner Rewards (Team › Roles & features).'
            : `Above ${pts(limit)} points, a different person with the approve right approves or rejects first. The person who asked can only withdraw the request.${superAdmin ? '' : ' Only the Super Admin can raise the limit or turn it off.'}`}
        >
          <Input type="number" inputMode="numeric" min={1} max={1000000} step={1} value={value} disabled={!edit} onChange={(e) => setValue(e.target.value)} placeholder="Off" />
        </Field>
        {edit && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" loading={save.isPending} disabled={bad || raising || value.trim() === '' || n === limit} onClick={() => save.mutate(n)}>Save the limit</Button>
            {limit !== null && superAdmin && <Button size="sm" variant="secondary" loading={save.isPending} onClick={() => save.mutate(null)}>Turn it off</Button>}
          </div>
        )}
      </div>
    </Panel>
  )
}
