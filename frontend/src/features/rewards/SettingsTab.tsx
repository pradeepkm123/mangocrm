import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { put } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Switch } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useRewardSettings } from './kit'
import PointValue from './PointValue'
import ApprovalLimit from './ApprovalLimit'
import type { Settings } from './types'

/** The programme's switch and when points count. (The tiers are on the Membership tiers tab.) */
export default function SettingsTab() {
  const s = useRewardSettings()
  if (s.error) return <ErrorState error={s.error} onRetry={() => s.refetch()} />
  if (!s.data) return <SkeletonRows />
  const d = s.data
  // Each form is keyed on the values it edits only, so saving one keeps what is typed in the others.
  return (
    <div className="grid gap-4">
      <Form s={d} key={`${d.enabled}-${d.earnWhen}-${d.expiryMonths ?? 'never'}`} />
      <PointValue />
      <ApprovalLimit />
    </div>
  )
}

function Form({ s }: { s: Settings }) {
  const can = useCan()
  const qc = useQueryClient()
  const edit = can('rewards.manage')
  const [enabled, setEnabled] = useState(s.enabled)
  const [earnWhen, setEarnWhen] = useState(s.earnWhen)
  // Empty: points never expire.
  const [months, setMonths] = useState(s.expiryMonths ? String(s.expiryMonths) : '')
  const n = Number(months)
  const badMonths = months.trim() !== '' && (!Number.isInteger(n) || n < 6 || n > 120)
  const m = useMutation({
    mutationFn: () => put<Settings>('/rewards/settings', { enabled, earnWhen, expiryMonths: months.trim() === '' ? null : n }),
    onSuccess: (r) => {
      toast.success('Settings saved')
      qc.setQueryData(['rewards', 'settings'], r)
      qc.invalidateQueries({ queryKey: ['rewards'] })
    },
    onError: (e) => errMsg(e),
  })
  return (
    <Panel title="The programme">
      <div className="grid gap-4">
        <Switch checked={enabled} onChange={setEnabled} disabled={!edit} label="Partner Rewards on" hint="When it is off, sales give no points. Points already given stay, and partners still see them." />
        <Field label="Points count" hint={earnWhen === 'paid' ? 'Points wait until the sale is fully paid; a payment rejected within 180 days holds them again.' : 'Points count as soon as the sale is dispatched.'}>
          <Segmented label="Points count" value={earnWhen} onChange={(v) => edit && setEarnWhen(v)} options={[{ value: 'paid', label: 'When fully paid', disabled: !edit }, { value: 'dispatched', label: 'At dispatch', disabled: !edit }]} />
        </Field>
        <Field
          label="Points expire after (months)"
          className="max-w-xs"
          error={badMonths ? 'Enter a whole number from 6 to 120, or leave it empty.' : undefined}
          hint={`Empty: points never expire. Otherwise the oldest points lapse first, that many months after they are counted; points partners hold already start their months on the day this is switched on${s.expirySince ? ` (${fmtDate(s.expirySince)})` : ''}. Partners are reminded 60, 30 and 7 days before. Nothing expires while the programme is off.`}
        >
          <Input type="number" inputMode="numeric" min={6} max={120} step={1} value={months} disabled={!edit} onChange={(e) => setMonths(e.target.value)} placeholder="Never" />
        </Field>
        <p className="text-xs text-dim">How tiers are reached and the tiers themselves are on the <Link to="/rewards?tab=tiers" className="font-bold text-accent hover:underline">Membership tiers</Link> tab.</p>
        {edit ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => m.mutate()} loading={m.isPending} disabled={badMonths}>Save programme settings</Button>
            {s.updatedByName && <span className="text-xs text-faint">Last saved by {s.updatedByName}{s.updatedAt ? `, ${fmtDateTime(s.updatedAt)}` : ''}</span>}
          </div>
        ) : <p className="text-xs text-faint">Only someone who manages Partner Rewards (the Super Admin by default) changes these.</p>}
      </div>
    </Panel>
  )
}
