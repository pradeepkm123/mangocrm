import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import { get, put } from '@/lib/api'
import { cn, fmtDateTime, toRupees } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useRewardSettings } from './kit'
import { tierAmount, type Settings, type Stage, type TierBasis, type TiersView } from './types'

const STAGE_LABEL: Record<Stage, string> = { distributor: 'Distributors', dealer: 'Dealers' }
const STAGES: Stage[] = ['distributor', 'dealer']

const BASIS_HINT: Record<TierBasis, string> = {
  lifetime: 'All the points a partner ever earned (less what was taken back). A partner never moves down on its own; only points taken back can lower the tier.',
  '12m': 'Points earned in the last 12 months. A partner moves down when older points drop out of the 12 months.',
  purchases12m: 'What a partner bought in the last 12 months, in ₹ before GST (sales dispatched or received by the partner, less returns and shortages credited). A partner moves down when older purchases drop out of the 12 months. The total is worked out every 15 minutes.',
}

/**
 * Membership tiers (docs/CHANNEL_NETWORK_PLAN.md phase F, decision D4): one list of tiers, each with its own thresholds and
 * points multiplier and, if wanted, its own for distributors and for dealers. Shows each tier with the members in it and who is
 * close to the next one, and edits the tiers (rewards.manage).
 */
export default function TiersTab() {
  const s = useRewardSettings()
  const v = useQuery({ queryKey: ['rewards', 'tiers'], queryFn: () => get<TiersView>('/rewards/tiers') })
  if (s.error || v.error) return <ErrorState error={s.error || v.error} onRetry={() => { s.refetch(); v.refetch() }} />
  if (!s.data || !v.data) return <SkeletonRows />
  return (
    <div className="grid gap-4">
      <Overview v={v.data} />
      <Editor s={s.data} key={s.data.updatedAt || 'new'} />
    </div>
  )
}

// ------------------------------------------------------------------ the tiers as they stand

function Overview({ v }: { v: TiersView }) {
  return (
    <>
      <Panel title="Membership tiers">
        <p className="text-[13px] text-dim" data-testid="tiers-basis">
          {BASIS_HINT[v.basis]}
          {v.asOf ? ` Counted ${fmtDateTime(v.asOf)}.` : ''}
        </p>
        <p className="mt-1.5 text-xs text-faint">
          {v.canGoDown
            ? 'Tiers are reached on the last 12 months, so a partner can move down as well as up.'
            : 'To make tiers something a partner has to keep earning, choose one of the last 12 months options under Edit the tiers.'}
        </p>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="tier-cards">
          {v.tiers.map((t) => (
            <li key={t.key} className="rounded-2xl border border-line p-3.5" data-testid={`tier-card-${t.key}`}>
              <b className="text-[15px]">{t.name}</b>
              {t.benefits.length > 0 && <ul className="mt-1 list-inside list-disc text-xs text-dim">{t.benefits.map((b) => <li key={b}>{b}</li>)}</ul>}
              <dl className="mt-3 grid gap-2">
                {STAGES.map((st) => (
                  <div key={st} className="rounded-xl bg-s2/60 px-3 py-2" data-testid={`tier-${t.key}-${st}`}>
                    <dt className="flex items-baseline justify-between gap-2 text-xs font-bold text-dim">
                      <span>{STAGE_LABEL[st]}</span>
                      <span className="tabular-nums">{t[st].members} {t[st].members === 1 ? 'member' : 'members'}</span>
                    </dt>
                    <dd className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3 text-[13px]">
                      <span>From <b className="tabular-nums">{tierAmount(v.unit, t[st].min)}</b></span>
                      <span className="text-dim">{t[st].multiplier > 1 ? `×${t[st].multiplier} points` : 'Base points'}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        {STAGES.map((st) => (
          <div key={st} data-testid={`close-${st}`}>
          <Panel title={`${STAGE_LABEL[st]} close to the next tier`} className="h-full">
            {v.close[st].length ? (
              <ul className="grid gap-2.5">
                {v.close[st].map((c) => (
                  <li key={c.id} className="text-[13px]">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <b>{c.name}</b>
                      <span className="text-xs text-dim">{c.tier} to {c.next}: <span className="tabular-nums">{tierAmount(v.unit, c.needed)}</span> to go</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-s2" role="progressbar" aria-valuenow={c.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`${c.name}: ${c.progress}% of the way to ${c.next}`}>
                      <div className="h-full rounded-full bg-accent" style={{ width: `${c.progress}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[13px] text-dim">Nobody is close yet. A partner shows here once it is three quarters of the way to the next tier.</p>}
          </Panel>
          </div>
        ))}
      </div>
    </>
  )
}

// ------------------------------------------------------------------ editing the tiers

type StageRow = { min: string; minValue: string; multiplier: string }
type Row = { key: string; name: string; min: string; minValue: string; multiplier: string; benefits: string; distributor: StageRow; dealer: StageRow }

const stageRow = (o: { min: number | null; minValue: number | null; multiplier: number | null }): StageRow => ({ min: o.min == null ? '' : String(o.min), minValue: toRupees(o.minValue), multiplier: o.multiplier == null ? '' : String(o.multiplier) })
const blank = (): Row => ({ key: '', name: '', min: '', minValue: '', multiplier: '1', benefits: '', distributor: { min: '', minValue: '', multiplier: '' }, dealer: { min: '', minValue: '', multiplier: '' } })
const num = (x: string) => (x.trim() === '' ? null : Number(x))
const hasStage = (o: StageRow) => !!(o.min.trim() || o.minValue.trim() || o.multiplier.trim())

/** Why the tiers cannot be saved, in plain words, or '': the same checks the server makes. */
function problemOf(rows: Row[], basis: TierBasis) {
  if (rows.some((t) => !t.name.trim())) return 'Every tier needs a name'
  const names = rows.map((t) => t.name.trim().toLowerCase())
  if (new Set(names).size !== names.length) return 'Two tiers have the same name'
  if (rows.some((t) => !/^\d+$/.test(t.min.trim()))) return 'Every tier needs its starting points, as a whole number'
  for (const t of rows) for (const o of [t, ...STAGES.map((st) => t[st])]) {
    const m = 'multiplier' in o ? num(o.multiplier) : null
    if (m != null && !(m >= 1 && m <= 10)) return 'A tier multiplier is from 1 to 10'
    if (o.min.trim() && !/^\d+$/.test(o.min.trim())) return 'Starting points are whole numbers'
    if (o.minValue.trim() && !(Number(o.minValue) >= 0)) return 'Purchases are an amount in ₹'
  }
  const sorted = [...rows].sort((a, b) => Number(a.min) - Number(b.min))
  if (new Set(sorted.map((t) => t.min.trim())).size !== sorted.length) return 'Two tiers start at the same points'
  const up = (l: number[]) => l.every((x, i) => i === 0 || x > l[i - 1])
  for (const [stage, who] of [[null, 'The tiers'], ['distributor', 'For distributors'], ['dealer', 'For dealers']] as const) {
    const pick = (t: Row) => (stage ? t[stage] : null)
    const mins = sorted.map((t) => num(pick(t)?.min ?? '') ?? Number(t.min))
    if (mins[0] !== 0) return `${who}: the lowest tier must start at 0 points`
    if (!up(mins)) return `${who}: each tier must need more points than the one before it`
    if (basis === 'purchases12m') {
      const values = sorted.map((t) => num(pick(t)?.minValue ?? '') ?? num(t.minValue))
      if (values.some((x) => x == null)) return `${who}: every tier needs its purchases in ₹`
      const list = values as number[]
      if (list[0] !== 0) return `${who}: the lowest tier must start at ₹0`
      if (!up(list)) return `${who}: each tier must need more purchases than the one before it`
    }
  }
  return ''
}

function Editor({ s }: { s: Settings }) {
  const can = useCan()
  const qc = useQueryClient()
  const edit = can('rewards.manage')
  const [tierBasis, setTierBasis] = useState<TierBasis>(s.tierBasis)
  const [rows, setRows] = useState<Row[]>(() => s.tiers.map((t) => ({
    key: t.key, name: t.name, min: String(t.min), minValue: toRupees(t.minValue), multiplier: String(t.multiplier), benefits: t.benefits.join('\n'),
    distributor: stageRow(t.distributor), dealer: stageRow(t.dealer),
  })))
  const setRow = (i: number, p: Partial<Row>) => setRows((l) => l.map((t, j) => (j === i ? { ...t, ...p } : t)))
  const setStage = (i: number, st: Stage, p: Partial<StageRow>) => setRows((l) => l.map((t, j) => (j === i ? { ...t, [st]: { ...t[st], ...p } } : t)))
  const rupees = tierBasis === 'purchases12m'
  const problem = problemOf(rows, tierBasis)
  const m = useMutation({
    mutationFn: () => put<Settings>('/rewards/settings', {
      tierBasis,
      tiers: rows.map((t) => ({
        key: t.key || undefined, name: t.name.trim(), min: Number(t.min), minValue: num(t.minValue), multiplier: Number(t.multiplier), benefits: t.benefits.split('\n').map((b) => b.trim()).filter(Boolean),
        ...Object.fromEntries(STAGES.map((st) => [st, hasStage(t[st]) ? { min: num(t[st].min), minValue: num(t[st].minValue), multiplier: num(t[st].multiplier) } : null])),
      })),
    }),
    onSuccess: (r) => {
      toast.success('Membership tiers saved')
      qc.setQueryData(['rewards', 'settings'], r)
      qc.invalidateQueries({ queryKey: ['rewards'] })
    },
    onError: (e) => errMsg(e),
  })
  if (!edit) return <p className="text-xs text-faint">Only someone who manages Partner Rewards (the Super Admin by default) changes the tiers.</p>
  return (
    <Panel
      title="Edit the tiers"
      actions={rows.length < 10 && <Button size="sm" variant="secondary" onClick={() => setRows((l) => [...l, blank()])}><Plus className="h-4 w-4" /> Add tier</Button>}
    >
      <div className="grid gap-4">
        <Field label="Tiers are reached on" hint={BASIS_HINT[tierBasis]}>
          <Segmented
            label="Tiers are reached on" value={tierBasis} onChange={setTierBasis} className="flex-wrap"
            options={[
              { value: 'lifetime', label: 'All points ever earned' },
              { value: '12m', label: 'Points in the last 12 months' },
              { value: 'purchases12m', label: 'Purchases in the last 12 months (₹ before GST)' },
            ]}
          />
        </Field>
        <p className="text-xs text-dim">
          One list of tiers for everybody, lowest first. Each tier has its own starting figure and points multiplier; open “Different for distributors or dealers” to give one stage its own. What is left empty there is the tier&apos;s own figure.
          A multiplier above 1 multiplies the base points of every sale to members of that tier.
          {rupees && ' The order of the tiers follows “From points”, so keep the points and the purchases in the same order.'}
        </p>
        <ul className="grid gap-3">
          {rows.map((t, i) => (
            <li key={i} className="grid gap-3 rounded-2xl border border-line p-3" data-testid={`tier-row-${i}`}>
              <div className="grid grid-cols-[1fr_auto] items-end gap-2">
                <Field label="Name"><Input value={t.name} onChange={(e) => setRow(i, { name: e.target.value })} maxLength={40} aria-label={`Tier ${i + 1} name`} /></Field>
                {rows.length > 1 && <Button size="icon" variant="ghost" aria-label={`Remove ${t.name || 'tier'}`} onClick={() => setRows((l) => l.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>}
              </div>
              <div className={cn('grid gap-2', rupees ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2')}>
                <Field label="From points"><Input type="number" min={0} value={t.min} onChange={(e) => setRow(i, { min: e.target.value })} /></Field>
                {rupees && <Field label="From purchases (₹)"><Input type="number" min={0} step="any" value={t.minValue} onChange={(e) => setRow(i, { minValue: e.target.value })} /></Field>}
                <Field label="Multiplier"><Input type="number" step="0.1" min={1} max={10} value={t.multiplier} onChange={(e) => setRow(i, { multiplier: e.target.value })} /></Field>
              </div>
              <details className="rounded-xl bg-s2/50 px-3 py-2" open={hasStage(t.distributor) || hasStage(t.dealer)}>
                <summary className="cursor-pointer text-[13px] font-bold">Different for distributors or dealers</summary>
                <div className="mt-2 grid gap-3 lg:grid-cols-2">
                  {STAGES.map((st) => (
                    <fieldset key={st} className="grid gap-2">
                      <legend className="mb-1 text-xs font-bold text-dim">{STAGE_LABEL[st]}</legend>
                      <div className={cn('grid gap-2', rupees ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2')}>
                        <Field label="From points"><Input type="number" min={0} value={t[st].min} placeholder={t.min} onChange={(e) => setStage(i, st, { min: e.target.value })} aria-label={`${t.name || 'Tier'} ${STAGE_LABEL[st]} from points`} /></Field>
                        {rupees && <Field label="From purchases (₹)"><Input type="number" min={0} step="any" value={t[st].minValue} placeholder={t.minValue} onChange={(e) => setStage(i, st, { minValue: e.target.value })} aria-label={`${t.name || 'Tier'} ${STAGE_LABEL[st]} from purchases`} /></Field>}
                        <Field label="Multiplier"><Input type="number" step="0.1" min={1} max={10} value={t[st].multiplier} placeholder={t.multiplier} onChange={(e) => setStage(i, st, { multiplier: e.target.value })} aria-label={`${t.name || 'Tier'} ${STAGE_LABEL[st]} multiplier`} /></Field>
                      </div>
                    </fieldset>
                  ))}
                </div>
              </details>
              <Field label="Benefits (one a line)"><Textarea value={t.benefits} onChange={(e) => setRow(i, { benefits: e.target.value })} rows={2} placeholder="Priority dispatch" /></Field>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => m.mutate()} loading={m.isPending} disabled={!!problem}>Save tiers</Button>
          {problem && <span className="text-xs text-bad" role="alert" data-testid="tiers-problem">{problem}</span>}
          {s.updatedByName && <span className="text-xs text-faint">Last saved by {s.updatedByName}{s.updatedAt ? `, ${fmtDateTime(s.updatedAt)}` : ''}</span>}
        </div>
        <p className="text-xs text-faint">
          A partner is told in the app when its tier changes (up or down), once for each change. Tiers are checked every 15 minutes: saving new figures sends no notice at once, a partner is told when the next check finds it in another tier.
        </p>
      </div>
    </Panel>
  )
}
