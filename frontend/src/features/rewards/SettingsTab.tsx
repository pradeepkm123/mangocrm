import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import { put } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Switch, Textarea } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useRewardSettings } from './kit'
import type { Settings } from './types'

/** The programme's switch, when points count, how tiers are reached, and the tiers themselves. */
export default function SettingsTab() {
  const s = useRewardSettings()
  if (s.error) return <ErrorState error={s.error} onRetry={() => s.refetch()} />
  if (!s.data) return <SkeletonRows />
  return <Form s={s.data} key={s.data.updatedAt || 'new'} />
}

type TierRow = { key: string; name: string; min: string; multiplier: string; benefits: string }

function Form({ s }: { s: Settings }) {
  const can = useCan()
  const qc = useQueryClient()
  const edit = can('rewards.manage')
  const [enabled, setEnabled] = useState(s.enabled)
  const [earnWhen, setEarnWhen] = useState(s.earnWhen)
  const [tierBasis, setTierBasis] = useState(s.tierBasis)
  const [tiers, setTiers] = useState<TierRow[]>(() => s.tiers.map((t) => ({ key: t.key, name: t.name, min: String(t.min), multiplier: String(t.multiplier), benefits: t.benefits.join('\n') })))
  const setTier = (i: number, p: Partial<TierRow>) => setTiers((list) => list.map((t, j) => (j === i ? { ...t, ...p } : t)))
  const mins = tiers.map((t) => Number(t.min))
  const names = tiers.map((t) => t.name.trim().toLowerCase())
  const problem =
    tiers.some((t) => !t.name.trim()) ? 'Every tier needs a name'
      : tiers.some((t) => !/^\d+$/.test(t.min.trim())) ? 'Every tier needs its starting points, as a whole number'
        : !mins.includes(0) ? 'One tier must start at 0 points'
          : new Set(mins).size !== mins.length ? 'Two tiers start at the same points'
            : new Set(names).size !== names.length ? 'Two tiers have the same name'
              : tiers.some((t) => !(Number(t.multiplier) >= 1 && Number(t.multiplier) <= 10)) ? 'A tier multiplier is from 1 to 10'
                : ''
  const m = useMutation({
    mutationFn: () => put<Settings>('/rewards/settings', {
      enabled, earnWhen, tierBasis,
      tiers: tiers.map((t) => ({ key: t.key || undefined, name: t.name.trim(), min: Number(t.min), multiplier: Number(t.multiplier), benefits: t.benefits.split('\n').map((b) => b.trim()).filter(Boolean) })),
    }),
    onSuccess: (r) => {
      toast.success('Settings saved')
      qc.setQueryData(['rewards', 'settings'], r)
      qc.invalidateQueries({ queryKey: ['rewards'] })
    },
    onError: (e) => errMsg(e),
  })
  return (
    <div className="grid gap-4">
      <Panel title="The programme">
        <div className="grid gap-4">
          <Switch checked={enabled} onChange={setEnabled} disabled={!edit} label="Partner Rewards on" hint="When it is off, sales give no points. Points already given stay, and partners still see them." />
          <Field label="Points count" hint={earnWhen === 'paid' ? 'Points wait until the sale is fully paid; a payment rejected within 180 days holds them again.' : 'Points count as soon as the sale is dispatched.'}>
            <Segmented label="Points count" value={earnWhen} onChange={(v) => edit && setEarnWhen(v)} options={[{ value: 'paid', label: 'When fully paid', disabled: !edit }, { value: 'dispatched', label: 'At dispatch', disabled: !edit }]} />
          </Field>
          <Field label="Tiers are reached on" hint={tierBasis === 'lifetime' ? 'All the points ever earned (less what was taken back).' : 'Points earned in the last 12 months: a partner can move down.'}>
            <Segmented label="Tiers are reached on" value={tierBasis} onChange={(v) => edit && setTierBasis(v)} options={[{ value: 'lifetime', label: 'All time', disabled: !edit }, { value: '12m', label: 'Last 12 months', disabled: !edit }]} />
          </Field>
        </div>
      </Panel>
      <Panel
        title="Tiers"
        actions={edit && tiers.length < 10 && <Button size="sm" variant="secondary" onClick={() => setTiers((l) => [...l, { key: '', name: '', min: '', multiplier: '1', benefits: '' }])}><Plus className="h-4 w-4" /> Add tier</Button>}
      >
        <p className="mb-3 text-xs text-dim">A tier multiplier above 1 multiplies the base points of every sale to members of that tier.</p>
        <ul className="grid gap-3">
          {tiers.map((t, i) => (
            <li key={i} className="grid gap-2 rounded-2xl border border-line p-3 sm:grid-cols-[1fr_8rem_7rem_auto] sm:items-start">
              <Field label="Name"><Input value={t.name} onChange={(e) => setTier(i, { name: e.target.value })} maxLength={40} disabled={!edit} /></Field>
              <Field label="From points"><Input type="number" min={0} value={t.min} onChange={(e) => setTier(i, { min: e.target.value })} disabled={!edit} /></Field>
              <Field label="Multiplier"><Input type="number" step="0.1" min={1} max={10} value={t.multiplier} onChange={(e) => setTier(i, { multiplier: e.target.value })} disabled={!edit} /></Field>
              {edit && tiers.length > 1 ? (
                <Button size="icon" variant="ghost" className="sm:mt-6" aria-label={`Remove ${t.name || 'tier'}`} onClick={() => setTiers((l) => l.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
              ) : <span />}
              <Field label="Benefits (one a line)" className="sm:col-span-4">
                <Textarea value={t.benefits} onChange={(e) => setTier(i, { benefits: e.target.value })} rows={2} disabled={!edit} placeholder="Priority dispatch" />
              </Field>
            </li>
          ))}
        </ul>
      </Panel>
      {edit ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => m.mutate()} loading={m.isPending} disabled={!!problem}>Save settings</Button>
          {problem && <span className="text-xs text-bad">{problem}</span>}
          {s.updatedByName && <span className="text-xs text-faint">Last saved by {s.updatedByName}{s.updatedAt ? `, ${fmtDateTime(s.updatedAt)}` : ''}</span>}
        </div>
      ) : <p className="text-xs text-faint">Only someone who manages Partner Rewards (the Super Admin by default) changes these.</p>}
    </div>
  )
}
