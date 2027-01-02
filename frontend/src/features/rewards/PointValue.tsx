import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { put } from '@/lib/api'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useRewardSettings } from './kit'
import type { Settings } from './types'

/**
 * "Value of a point (₹)": what the company says one point is worth. The reports use it to show the points
 * outstanding and the points given as rupees. Until it is set they show points only: no rupee value is guessed.
 * (The API holds it in paise; this field is in rupees.)
 */
export default function PointValue() {
  const s = useRewardSettings()
  if (s.error) return <ErrorState error={s.error} onRetry={() => s.refetch()} />
  if (!s.data) return <SkeletonRows rows={2} />
  return <Form s={s.data} key={String(s.data.pointValue ?? 'none')} />
}

const rupees = (paise: number | null) => (paise === null ? '' : String(paise / 100))

function Form({ s }: { s: Settings }) {
  const can = useCan()
  const qc = useQueryClient()
  const edit = can('rewards.manage')
  const [value, setValue] = useState(rupees(s.pointValue))
  const n = Number(value)
  const bad = value.trim() !== '' && (!Number.isFinite(n) || n < 0.01 || n > 1000)
  const save = useMutation({
    mutationFn: (pointValue: number | null) => put<Settings>('/rewards/settings', { pointValue }),
    onSuccess: (r) => {
      toast.success(r.pointValue === null ? 'The value of a point is cleared' : 'The value of a point is saved')
      qc.setQueryData(['rewards', 'settings'], r)
      qc.invalidateQueries({ queryKey: ['network-reports'] })
    },
    onError: (e) => errMsg(e),
  })
  const changed = value.trim() !== rupees(s.pointValue)
  return (
    <Panel title="Value of a point (₹)">
      <div className="grid gap-3">
        <Field
          label="One point is worth (₹)"
          error={bad ? 'Enter an amount from ₹0.01 to ₹1,000, or leave it empty.' : undefined}
          hint={s.pointValue === null ? 'Not set. The reports show points only. Set it to see the points outstanding and the points given in rupees.' : `The reports count each point as ₹${(s.pointValue / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`}
          className="max-w-xs"
        >
          <Input type="number" inputMode="decimal" min={0.01} max={1000} step={0.01} value={value} disabled={!edit} onChange={(e) => setValue(e.target.value)} placeholder="Not set" />
        </Field>
        {edit && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" loading={save.isPending} disabled={bad || !changed || value.trim() === ''} onClick={() => save.mutate(n)}>Save the value</Button>
            {s.pointValue !== null && <Button size="sm" variant="secondary" loading={save.isPending} onClick={() => save.mutate(null)}>Clear it</Button>}
          </div>
        )}
        <p className="text-xs text-faint">It changes the rupee figures in the reports only. Points, tiers and gifts do not change.</p>
      </div>
    </Panel>
  )
}
