import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus } from 'lucide-react'
import { get, patch, post } from '@/lib/api'
import { fmtDate, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Switch } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { ScopeFields, scopeBody, scopeForm, scopeLine, scopeReady, type ScopeForm } from './kit'
import { pts, type Rule, type Stage } from './types'

const stagesText = (s: Stage[]) => (s.length === 2 ? 'Distributors and dealers' : s[0] === 'distributor' ? 'Distributors' : 'Dealers')
const earnText = (r: Rule) => (r.kind === 'early' ? `${pts(r.points)} bonus for paying early` : r.basis === 'unit' ? `${pts(r.points)} a unit` : `${pts(r.points)} for every ${inr(r.per || 10000)} before GST`)
const earlyLine = (r: Rule) => `A sale paid in full within ${r.withinDays} day${r.withinDays === 1 ? '' : 's'} of its invoice`

/**
 * The base points a line earns. For each line the most specific rule that fits is used (chosen
 * products, then brand, then category, then all), and of those the one giving most. A rule's change
 * is for later dispatches only: points already given stay as they were worked out.
 */
export default function RulesTab() {
  const can = useCan()
  const [edit, setEdit] = useState<Rule | 'new' | null>(null)
  const rules = useQuery({ queryKey: ['rewards', 'rules'], queryFn: () => get<Rule[]>('/rewards/rules') })
  const manage = can('rewards.manage')
  return (
    <Panel title="Point rules" actions={manage && <Button size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New rule</Button>}>
      <p className="mb-3 text-xs text-dim">
        Each line of a sale earns from the most specific rule that fits it: chosen products first, then brand, then category, then every product. Campaigns and the buyer's tier multiply it. Changing a rule changes later sales only. An early-payment rule adds bonus points to a sale paid in time.
      </p>
      {rules.error ? <ErrorState error={rules.error} onRetry={() => rules.refetch()} /> : !rules.data ? <SkeletonRows /> : !rules.data.length ? (
        <Empty title="No point rules yet" action={manage && <Button size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New rule</Button>}>
          Without a rule, sales give no base points (bonus campaigns still give theirs).
        </Empty>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {rules.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start gap-3 px-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-[14px]">{r.name}</b>
                  {!r.active && <Badge>Off</Badge>}
                  <Badge tone="accent">{earnText(r)}</Badge>
                </div>
                <p className="mt-0.5 text-xs text-dim">{r.kind === 'early' ? earlyLine(r) : scopeLine(r)}</p>
                <p className="text-xs text-faint">{stagesText(r.stages)}{r.from || r.to ? ` · ${r.from ? fmtDate(r.from) : 'any time'} to ${r.to ? fmtDate(r.to) : 'no end'}` : ''}</p>
              </div>
              {manage && <Button size="sm" variant="ghost" onClick={() => setEdit(r)}><Pencil className="h-4 w-4" /> Edit</Button>}
            </li>
          ))}
        </ul>
      )}
      {edit && <RuleForm rule={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </Panel>
  )
}

function RuleForm({ rule, onClose }: { rule: Rule | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState(() => ({
    // 'early': bonus points for paying in time; chosen when the rule is made.
    kind: rule?.kind || ('purchase' as 'purchase' | 'early'),
    within: String(rule?.withinDays || ''),
    name: rule?.name || '',
    active: rule?.active ?? true,
    stages: rule?.stages || (['distributor', 'dealer'] as Stage[]),
    basis: rule?.basis || ('unit' as 'unit' | 'value'),
    points: String(rule?.points || ''),
    per: String((rule?.per || 10000) / 100),
    from: rule?.from || '',
    to: rule?.to || '',
  }))
  const [sc, setSc] = useState<ScopeForm>(() => scopeForm(rule || undefined))
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const toggle = (s: Stage, on: boolean) => set({ stages: on ? [...new Set([...f.stages, s])] : f.stages.filter((x) => x !== s) })
  const early = f.kind === 'early'
  const days = Number(f.within)
  const badDays = f.within !== '' && (!Number.isInteger(days) || days < 1 || days > 365)
  const ok = f.name.trim().length >= 2 && f.stages.length > 0 && Number(f.points) >= 1 && (!f.from || !f.to || f.from <= f.to)
    && (early ? f.within !== '' && !badDays : (f.basis === 'unit' || Number(f.per) >= 1) && scopeReady(sc))
  const m = useMutation({
    mutationFn: () => {
      const shared = { name: f.name.trim(), active: f.active, stages: f.stages, points: Math.floor(Number(f.points)), from: f.from || null, to: f.to || null }
      // An early-payment rule is about paying, not about products.
      const body = early ? { ...shared, withinDays: days } : { ...shared, basis: f.basis, ...(f.basis === 'value' ? { per: Number(f.per) } : {}), ...scopeBody(sc) }
      return rule ? patch<Rule>(`/rewards/rules/${rule.id}`, body) : post<Rule>('/rewards/rules', { ...body, kind: f.kind })
    },
    onSuccess: () => {
      toast.success(rule ? 'Rule saved' : 'Rule added')
      qc.invalidateQueries({ queryKey: ['rewards', 'rules'] })
      onClose()
    },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={rule ? `Edit ${rule.name}` : 'New point rule'}
      description="Sales already dispatched keep the points they were given."
      className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!ok}>{rule ? 'Save' : 'Add rule'}</Button></>}
    >
      <div className="grid gap-3">
        {!rule && (
          <Field label="Rule for">
            <Segmented label="Rule for" value={f.kind} onChange={(kind) => set({ kind })} options={[{ value: 'purchase', label: 'Purchases' }, { value: 'early', label: 'Early payment' }]} />
          </Field>
        )}
        <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} placeholder={early ? 'Paid within 7 days' : 'Cameras: 20 points a unit'} /></Field>
        <Field label="Earned by">
          <div className="flex flex-wrap gap-4 pt-1">
            <Checkbox checked={f.stages.includes('distributor')} onChange={(v) => toggle('distributor', v)} label="Distributors (buying from you)" />
            <Checkbox checked={f.stages.includes('dealer')} onChange={(v) => toggle('dealer', v)} label="Dealers (buying from you or a distributor)" />
          </div>
        </Field>
        {early ? (
          <div className="grid gap-1">
            <div className="flex flex-wrap items-start gap-3">
              <Field label="Bonus points" className="w-32"><Input type="number" min={1} value={f.points} onChange={(e) => set({ points: e.target.value })} /></Field>
              <Field label="Paid within (days of the invoice)" className="w-56" error={badDays ? 'From 1 to 365 days' : undefined}><Input type="number" min={1} max={365} value={f.within} onChange={(e) => set({ within: e.target.value })} /></Field>
            </div>
            <p className="text-xs text-faint">Given once the sale is paid in full, if the last payment came within these days. Of the rules a sale meets, the one giving most counts. A payment that bounces, a cancelled sale or a full return takes the bonus back.</p>
          </div>
        ) : (
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Points by">
            <Segmented label="Points by" value={f.basis} onChange={(basis) => set({ basis })} options={[{ value: 'unit', label: 'Unit' }, { value: 'value', label: 'Value' }]} />
          </Field>
          <Field label={f.basis === 'unit' ? 'Points a unit' : 'Points'} className="w-32"><Input type="number" min={1} value={f.points} onChange={(e) => set({ points: e.target.value })} /></Field>
          {f.basis === 'value' && <Field label="For every ₹ (before GST)" className="w-44"><Input type="number" min={1} value={f.per} onChange={(e) => set({ per: e.target.value })} /></Field>}
        </div>
        )}
        {!early && <ScopeFields f={sc} set={(p) => setSc((x) => ({ ...x, ...p }))} />}
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From (optional)" className="w-44"><Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} /></Field>
          <Field label="To (optional)" className="w-44" error={f.from && f.to && f.from > f.to ? 'Before the start' : undefined}><Input type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} /></Field>
        </div>
        <Switch checked={f.active} onChange={(active) => set({ active })} label="On" hint="A rule that is off gives no points." />
      </div>
    </Dialog>
  )
}
