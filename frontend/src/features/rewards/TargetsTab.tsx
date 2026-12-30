import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus, X } from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import { fmtDate, toRupees } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { rupeeInput } from '@/features/billing/kit'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { PartnerPick, ProductScopeFields, productScopeBody, productScopeReady, todayIst, type ProductScope } from './kit'
import { TargetProgress, targetAmount, targetOn } from './targetView'
import { TARGET_BASIS, TARGET_STATE, pts, type Target, type TargetBasis } from './types'

const LIMIT = 20
type Filter = 'open' | 'reached' | 'missed' | 'cancelled' | 'all'
type Named = { id: string; name: string }
const BASIS_HINT: Record<TargetBasis, string> = {
  purchases: 'What the partner buys in the network: from the company, or a dealer from its distributor.',
  downstream: "A distributor's sales to its dealers.",
  end_customer: "A dealer's own bills to end customers; for a distributor, its dealers' bills while they are its dealers.",
}

/**
 * Sales targets (Partner Rewards F4): for one partner, or the same terms for several at once, over a
 * period; on purchases, sales to dealers or sales to end customers, by value before GST or units.
 * Progress is worked out as sales happen; at the period's end a target reached gives its bonus points.
 */
export default function TargetsTab() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [state, setState] = useState<Filter>('open')
  const [partner, setPartner] = useState<Named[]>([])
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState<Target | 'new' | null>(null)
  const list = useQuery({
    queryKey: ['rewards', 'targets', state, partner[0]?.id || '', page],
    queryFn: () => get<{ items: Target[]; total: number }>(`/rewards/targets${qs({ state, partnerId: partner[0]?.id, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => post<Target>(`/rewards/targets/${id}/cancel`, { reason }),
    onSuccess: (t) => { toast.success(`${t.name} for ${t.partner.name} cancelled`); qc.invalidateQueries({ queryKey: ['rewards', 'targets'] }) },
    onError: (e) => errMsg(e),
  })
  const manage = can('rewards.manage')
  return (
    <Panel title="Sales targets" actions={manage && <Button size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New target</Button>}>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Segmented label="Targets" value={state} onChange={(s) => { setState(s); setPage(1) }} options={[{ value: 'open', label: 'Open' }, { value: 'reached', label: 'Reached' }, { value: 'missed', label: 'Missed' }, { value: 'cancelled', label: 'Cancelled' }, { value: 'all', label: 'All' }]} />
        <div className="min-w-56 flex-1 sm:max-w-72">
          <PartnerPick label="Partner" value={partner} onChange={(v) => { setPartner(v); setPage(1) }} />
        </div>
      </div>
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data ? <SkeletonRows /> : !list.data.items.length ? (
        <Empty title={state === 'open' ? 'No open targets' : 'No targets here'}>Give a distributor or dealer a goal for a period, with bonus points when it is reached.</Empty>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {list.data.items.map((t) => {
              const [label, tone] = TARGET_STATE[t.state]
              const open = t.state === 'upcoming' || t.state === 'active' || t.state === 'closing'
              return (
                <li key={t.id} className="grid gap-3 px-3 py-3 md:grid-cols-[1fr_16rem_auto] md:items-start">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="text-[14px]">{t.name}</b>
                      <Badge tone={tone}>{label}</Badge>
                      <Badge tone="accent">+{pts(t.points)} points</Badge>
                    </div>
                    <p className="mt-0.5 text-[13px]">
                      {t.partner.name} <span className="text-xs capitalize text-faint">{t.partner.kind}</span>
                    </p>
                    <p className="text-xs text-dim">
                      {TARGET_BASIS[t.basis]} by {t.measure === 'value' ? 'value before GST' : 'units'} · {targetOn(t)} · {fmtDate(t.from)} to {fmtDate(t.to)}
                    </p>
                    {t.description && <p className="mt-0.5 text-xs text-dim">{t.description}</p>}
                    {t.state === 'cancelled' && <p className="mt-0.5 text-xs text-faint">Cancelled {t.cancelledAt ? fmtDate(t.cancelledAt) : ''}{t.cancelledByName ? ` by ${t.cancelledByName}` : ''}: {t.cancelReason}</p>}
                  </div>
                  <TargetProgress t={t} />
                  {manage && open && (
                    <div className="flex gap-1 md:justify-end">
                      {t.state !== 'closing' && <Button size="sm" variant="ghost" onClick={() => setEdit(t)}><Pencil className="h-4 w-4" /> Edit</Button>}
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={cancel.isPending && cancel.variables?.id === t.id}
                        onClick={async () => {
                          const c = await confirm({ title: `Cancel ${t.name} for ${t.partner.name}?`, body: 'It closes now without its bonus. The partner is told why.', reason: { label: 'Why (the partner sees it)', required: true }, confirm: 'Cancel target', danger: true })
                          if (c.ok && c.reason) cancel.mutate({ id: t.id, reason: c.reason })
                        }}
                      >
                        <X className="h-4 w-4" /> Cancel
                      </Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          <Pagination page={page} pages={Math.max(1, Math.ceil(list.data.total / LIMIT))} total={list.data.total} onPage={setPage} />
        </>
      )}
      {edit && <TargetForm t={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </Panel>
  )
}

function TargetForm({ t, onClose }: { t: Target | null; onClose: () => void }) {
  const qc = useQueryClient()
  const today = todayIst()
  // A running target changes only its name and description.
  const locked = t?.state === 'active'
  const [f, setF] = useState(() => ({
    partners: t ? [{ id: t.partner.id, name: t.partner.name }] : ([] as Named[]),
    name: t?.name || '',
    description: t?.description || '',
    basis: t?.basis || ('purchases' as TargetBasis),
    measure: t?.measure || ('value' as 'value' | 'qty'),
    goal: t ? (t.measure === 'value' ? toRupees(t.goal) : String(t.goal)) : '',
    points: t ? String(t.points) : '',
    from: t?.from || today,
    to: t?.to || '',
  }))
  const [sc, setSc] = useState<ProductScope>(() => ({ scope: t?.scope || 'all', values: (t?.values || []).join(', '), products: t?.products || [] }))
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const goal = Number(f.goal)
  const goalOk = f.measure === 'value' ? goal > 0 : Number.isInteger(goal) && goal >= 1
  const datesOk = !!f.from && !!f.to && f.from <= f.to && f.to >= today
  const ok = f.name.trim().length >= 2 && (locked || (f.partners.length > 0 && goalOk && Number(f.points) >= 1 && datesOk && productScopeReady(sc)))
  const m = useMutation<{ items: Target[] } | Target>({
    mutationFn: () => {
      const terms = { basis: f.basis, measure: f.measure, goal, points: Math.floor(Number(f.points)), from: f.from, to: f.to, ...productScopeBody(sc) }
      if (!t) return post<{ items: Target[] }>('/rewards/targets', { partnerIds: f.partners.map((p) => p.id), name: f.name.trim(), description: f.description.trim(), ...terms })
      return patch<Target>(`/rewards/targets/${t.id}`, { name: f.name.trim(), description: f.description.trim(), ...(locked ? {} : terms) })
    },
    onSuccess: (r) => {
      const n = 'items' in r ? r.items.length : 1
      toast.success(t ? 'Target saved' : `Target set for ${n} partner${n === 1 ? '' : 's'}; each is told`)
      qc.invalidateQueries({ queryKey: ['rewards', 'targets'] })
      onClose()
    },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t ? `Edit ${t.name}` : 'New sales target'}
      description={locked ? 'It is running: only its name and description can change.' : t ? `For ${t.partner.name}.` : 'Choose several partners to give each the same target. Each sees it in its portal, with its progress.'}
      className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!ok}>{t ? 'Save' : 'Set target'}</Button></>}
    >
      <div className="grid gap-3">
        {!t && <PartnerPick label="Partners" multi kind={f.basis === 'downstream' ? 'distributor' : undefined} value={f.partners} onChange={(partners) => set({ partners })} />}
        <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} placeholder="Diwali quarter" /></Field>
        <Field label="Description (the partner sees it)"><Textarea value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={1000} rows={2} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Counts" hint={BASIS_HINT[f.basis]}>
            <Select value={f.basis} onChange={(e) => set({ basis: e.target.value as TargetBasis })} disabled={locked}>
              {(Object.keys(TARGET_BASIS) as TargetBasis[]).map((b) => <option key={b} value={b}>{TARGET_BASIS[b]}{b === 'downstream' ? ' (distributors)' : ''}</option>)}
            </Select>
          </Field>
          <Field label="By">
            <Segmented label="By" value={f.measure} onChange={(measure) => !locked && set({ measure, goal: '' })} options={[{ value: 'value', label: 'Value before GST', disabled: locked }, { value: 'qty', label: 'Units', disabled: locked }]} />
          </Field>
        </div>
        {f.basis === 'downstream' && !t && f.partners.length > 0 && <p className="-mt-1 text-xs text-dim">Only distributors sell to dealers: a dealer chosen here is refused.</p>}
        <ProductScopeFields f={sc} set={(p) => setSc((x) => ({ ...x, ...p }))} disabled={locked} />
        <div className="flex flex-wrap items-end gap-3">
          <Field label={f.measure === 'value' ? 'Goal (₹)' : 'Goal (units)'} className="w-40">
            <Input inputMode={f.measure === 'value' ? 'decimal' : 'numeric'} value={f.goal} onChange={(e) => set({ goal: f.measure === 'value' ? rupeeInput(e.target.value) : e.target.value.replace(/[^0-9]/g, '') })} disabled={locked} />
          </Field>
          <Field label="Bonus points" className="w-36"><Input type="number" min={1} value={f.points} onChange={(e) => set({ points: e.target.value })} disabled={locked} /></Field>
          <Field label="From" className="w-44"><Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} disabled={locked} /></Field>
          <Field label="To" className="w-44" error={f.from && f.to && f.from > f.to ? 'Before the start' : f.to && f.to < today ? 'In the past' : undefined}>
            <Input type="date" value={f.to} min={f.from > today ? f.from : today} onChange={(e) => set({ to: e.target.value })} disabled={locked} />
          </Field>
        </div>
        {!locked && goalOk && Number(f.points) >= 1 && (
          <p className="text-xs text-dim">
            Reach {targetAmount({ measure: f.measure }, f.measure === 'value' ? Math.round(goal * 100) : goal)} by {f.to ? fmtDate(f.to) : 'the end date'} for {pts(Number(f.points))} bonus points, given once when the period ends. Sales count once dispatched; accepted returns come off.
          </p>
        )}
      </div>
    </Dialog>
  )
}
