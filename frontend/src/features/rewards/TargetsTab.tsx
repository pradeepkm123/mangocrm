import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, Gift as GiftIcon, Pencil, Plus, X } from 'lucide-react'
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
import { COUPON_WHERE, TARGET_BASIS, TARGET_STATE, pts, type CouponWhere, type Gift, type Target, type TargetBasis, type TargetRewardType } from './types'

const LIMIT = 20
type Filter = 'open' | 'reached' | 'to_settle' | 'missed' | 'cancelled' | 'all'
type Named = { id: string; name: string }
const BASIS_HINT: Record<TargetBasis, string> = {
  purchases: 'What the partner buys in the network: from the company, or a dealer from its distributor.',
  downstream: "A distributor's sales to its dealers.",
  end_customer: "A dealer's own bills to end customers; for a distributor, its dealers' bills while they are its dealers.",
  group: 'What the distributor buys plus what its dealers buy (from it or from the company) while they are its dealers. Goods the distributor buys and sells on to a dealer count both times. The reward goes to the distributor.',
  collection: "Money received from the partner: receipts on the company's books, and a dealer's payments to its distributor. Only verified payments count; money still to be checked is waited for up to 15 days after the period.",
}
const REWARD_LABEL: Record<TargetRewardType, string> = { points: 'Points', coupon: 'Coupon', gift: 'Gift', benefit: 'Benefit' }
const ORDER_WORDS: Record<string, string> = { requested: 'waiting for approval', approved: 'approved', packed: 'packed', dispatched: 'dispatched', delivered: 'delivered', rejected: 'rejected', cancelled: 'cancelled' }
/** A reached gift target whose order is still to be made: it was out of stock, or its order was rejected or cancelled. */
const giftToMake = (t: Target) => t.state === 'reached' && t.rewardType === 'gift' && (t.rewardState === 'owed' || ['rejected', 'cancelled'].includes(t.rewardRef?.orderState || ''))

const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const dayText = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
/** This month, this quarter (calendar) and this financial year (April to March), around today. */
function periodsOf(today: string) {
  const y = Number(today.slice(0, 4))
  const m = Number(today.slice(5, 7))
  const q = Math.floor((m - 1) / 3) * 3 + 1
  const fy = m >= 4 ? y : y - 1
  return [
    { key: 'month', label: 'This month', from: dayText(y, m, 1), to: dayText(y, m, lastDay(y, m)) },
    { key: 'quarter', label: 'This quarter', from: dayText(y, q, 1), to: dayText(y, q + 2, lastDay(y, q + 2)) },
    { key: 'year', label: 'This financial year', from: dayText(fy, 4, 1), to: dayText(fy + 1, 3, 31) },
  ]
}

/** Where the reward of a reached target stands. */
function RewardStatus({ t }: { t: Target }) {
  if (t.state !== 'reached') return null
  const ref = t.rewardRef
  let text = `${pts(t.points)} points were added.`
  if (t.rewardType === 'coupon') text = ref?.code ? `Coupon ${ref.code} made${ref.couponTo ? `, to use until ${fmtDate(ref.couponTo)}` : ''}.` : 'Coupon made.'
  if (t.rewardType === 'gift') text = t.rewardState === 'owed' ? 'Gift not ordered yet: it was out of stock.' : `Gift order ${ref?.orderNumber || ''} ${ORDER_WORDS[ref?.orderState || ''] || 'made'}.`
  if (t.rewardType === 'benefit') {
    text = t.rewardState === 'owed'
      ? 'To be settled by hand: nothing is posted to any account.'
      : `Marked as given${t.fulfilledAt ? ` on ${fmtDate(t.fulfilledAt)}` : ''}${t.fulfilledByName ? ` by ${t.fulfilledByName}` : ''}: ${t.fulfilNote}`
  }
  return <p className="mt-0.5 text-xs font-semibold text-dim">{text}</p>
}

/**
 * Sales targets (Partner Rewards F4): for one partner, or the same terms for several at once, over a
 * period; on purchases, sales to dealers, sales to end customers, a distributor with its dealers, or
 * money received, by value before GST or units. Progress is worked out as sales happen; at the
 * period's end a target reached gives its reward once: points, a coupon, a gift or a benefit.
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
  const refresh = () => qc.invalidateQueries({ queryKey: ['rewards'] })
  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => post<Target>(`/rewards/targets/${id}/cancel`, { reason }),
    onSuccess: (t) => { toast.success(`${t.name} for ${t.partner.name} cancelled`); refresh() },
    onError: (e) => errMsg(e),
  })
  const order = useMutation({
    mutationFn: (id: string) => post<Target>(`/rewards/targets/${id}/gift`),
    onSuccess: (t) => { toast.success(`Gift order ${t.rewardRef?.orderNumber} made for ${t.partner.name}: it waits for approval`); refresh() },
    onError: (e) => errMsg(e),
  })
  const fulfil = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) => post<Target>(`/rewards/targets/${id}/fulfil`, { note }),
    onSuccess: (t) => { toast.success(`Marked as given to ${t.partner.name}`); refresh() },
    onError: (e) => errMsg(e),
  })
  const manage = can('rewards.manage')
  const approve = can('rewards.approve')
  return (
    <Panel title="Sales targets" actions={manage && <Button size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New target</Button>}>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Segmented label="Targets" value={state} onChange={(s) => { setState(s); setPage(1) }} options={[{ value: 'open', label: 'Open' }, { value: 'reached', label: 'Reached' }, { value: 'to_settle', label: 'To settle' }, { value: 'missed', label: 'Missed' }, { value: 'cancelled', label: 'Cancelled' }, { value: 'all', label: 'All' }]} />
        <div className="min-w-56 flex-1 sm:max-w-72">
          <PartnerPick label="Partner" value={partner} onChange={(v) => { setPartner(v); setPage(1) }} />
        </div>
      </div>
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data ? <SkeletonRows /> : !list.data.items.length ? (
        <Empty title={state === 'open' ? 'No open targets' : state === 'to_settle' ? 'Nothing waiting to be settled' : 'No targets here'}>
          {state === 'to_settle' ? 'A benefit of a reached target, or a gift that was out of stock, waits here until it is given.' : 'Give a distributor or dealer a goal for a period, with a reward when it is reached.'}
        </Empty>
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
                      <Badge tone="accent">{t.rewardType === 'points' ? `+${pts(t.points)} points` : REWARD_LABEL[t.rewardType]}</Badge>
                      {t.rewardState === 'owed' && <Badge tone="warn">To settle</Badge>}
                    </div>
                    <p className="mt-0.5 text-[13px]">
                      {t.partner.name} <span className="text-xs capitalize text-faint">{t.partner.kind}</span>
                    </p>
                    <p className="text-xs text-dim">
                      {TARGET_BASIS[t.basis]} by {t.basis === 'collection' ? 'amount received' : t.measure === 'value' ? 'value before GST' : 'units'} · {targetOn(t)} · {fmtDate(t.from)} to {fmtDate(t.to)}
                    </p>
                    {t.rewardType !== 'points' && <p className="mt-0.5 break-words text-xs">{t.rewardText}</p>}
                    <RewardStatus t={t} />
                    {t.description && <p className="mt-0.5 text-xs text-dim">{t.description}</p>}
                    {t.state === 'cancelled' && <p className="mt-0.5 text-xs text-faint">Cancelled {t.cancelledAt ? fmtDate(t.cancelledAt) : ''}{t.cancelledByName ? ` by ${t.cancelledByName}` : ''}: {t.cancelReason}</p>}
                  </div>
                  <TargetProgress t={t} />
                  <div className="flex flex-wrap gap-1 md:justify-end">
                    {manage && open && t.state !== 'closing' && <Button size="sm" variant="ghost" onClick={() => setEdit(t)}><Pencil className="h-4 w-4" /> Edit</Button>}
                    {manage && open && (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={cancel.isPending && cancel.variables?.id === t.id}
                        onClick={async () => {
                          const c = await confirm({ title: `Cancel ${t.name} for ${t.partner.name}?`, body: 'It closes now without its reward. The partner is told why.', reason: { label: 'Why (the partner sees it)', required: true }, confirm: 'Cancel target', danger: true })
                          if (!c.ok) return
                          if ((c.reason || '').length >= 3) cancel.mutate({ id: t.id, reason: c.reason! })
                          else toast.error('Say why, in at least 3 letters')
                        }}
                      >
                        <X className="h-4 w-4" /> Cancel
                      </Button>
                    )}
                    {manage && giftToMake(t) && (
                      <Button size="sm" variant="secondary" loading={order.isPending && order.variables === t.id} onClick={() => order.mutate(t.id)}>
                        <GiftIcon className="h-4 w-4" /> Create the gift order
                      </Button>
                    )}
                    {approve && t.rewardType === 'benefit' && t.rewardState === 'owed' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={fulfil.isPending && fulfil.variables?.id === t.id}
                        onClick={async () => {
                          const c = await confirm({ title: `Mark the benefit as given to ${t.partner.name}?`, body: `${t.reward?.benefit}. Nothing is posted to any account: give it first, then mark it.`, reason: { label: 'How it was given (kept by the company)', required: true }, confirm: 'Mark as given' })
                          if (!c.ok) return
                          if ((c.reason || '').length >= 3) fulfil.mutate({ id: t.id, note: c.reason! })
                          else toast.error('Say how it was given, in at least 3 letters')
                        }}
                      >
                        <Check className="h-4 w-4" /> Mark as given
                      </Button>
                    )}
                  </div>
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
  const periods = periodsOf(today)
  // A running target changes only its name and description.
  const locked = t?.state === 'active'
  const was = t?.reward
  const [f, setF] = useState(() => ({
    partners: t ? [{ id: t.partner.id, name: t.partner.name }] : ([] as Named[]),
    name: t?.name || '',
    description: t?.description || '',
    basis: t?.basis || ('purchases' as TargetBasis),
    measure: t?.measure || ('value' as 'value' | 'qty'),
    goal: t ? (t.measure === 'value' ? toRupees(t.goal) : String(t.goal)) : '',
    from: t?.from || today,
    to: t?.to || '',
    rewardType: t?.rewardType || ('points' as TargetRewardType),
    points: t?.points ? String(t.points) : '',
    couponKind: was?.couponKind || ('percent' as 'percent' | 'amount'),
    off: was?.couponKind === 'amount' ? toRupees(was.amount || 0) : was?.percent ? String(was.percent) : '',
    maxDiscount: was?.maxDiscount ? toRupees(was.maxDiscount) : '',
    minValue: was?.minValue ? toRupees(was.minValue) : '',
    days: String(was?.days || 30),
    where: was?.where || ('company' as CouponWhere),
    giftId: was?.giftId || '',
    qty: String(was?.qty || 1),
    benefit: was?.benefit || '',
  }))
  const [sc, setSc] = useState<ProductScope>(() => ({ scope: t?.scope || 'all', values: (t?.values || []).join(', '), products: t?.products || [] }))
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const gifts = useQuery({ queryKey: ['rewards', 'gifts', 'all'], queryFn: () => get<{ items: Gift[] }>('/rewards/gifts?limit=100'), enabled: f.rewardType === 'gift' && !locked, staleTime: 30_000 })
  const offered = (gifts.data?.items || []).filter((g) => g.active)
  const collection = f.basis === 'collection'
  const distributorsOnly = f.basis === 'downstream' || f.basis === 'group'
  const goal = Number(f.goal)
  const goalOk = f.measure === 'value' ? goal > 0 : Number.isInteger(goal) && goal >= 1
  const datesOk = !!f.from && !!f.to && f.from <= f.to && f.to >= today
  const off = Number(f.off)
  const rewardOk = {
    points: Number(f.points) >= 1,
    coupon: off > 0 && (f.couponKind === 'amount' ? off >= 1 : off >= 0.5 && off <= 100) && Number(f.days) >= 1 && Number(f.days) <= 365,
    gift: !!f.giftId && Number(f.qty) >= 1,
    benefit: f.benefit.trim().length >= 3,
  }[f.rewardType]
  const ok = f.name.trim().length >= 2 && (locked || (f.partners.length > 0 && goalOk && rewardOk && datesOk && productScopeReady(sc)))
  const rewardBody = () => {
    if (f.rewardType === 'points') return { rewardType: f.rewardType, points: Math.floor(Number(f.points)) }
    if (f.rewardType === 'gift') return { rewardType: f.rewardType, gift: { giftId: f.giftId, qty: Math.floor(Number(f.qty)) } }
    if (f.rewardType === 'benefit') return { rewardType: f.rewardType, benefit: f.benefit.trim() }
    return {
      rewardType: f.rewardType,
      coupon: {
        kind: f.couponKind, ...(f.couponKind === 'percent' ? { percent: off, maxDiscount: f.maxDiscount ? Number(f.maxDiscount) : null } : { amount: off }),
        minValue: Number(f.minValue) || 0, days: Math.floor(Number(f.days)), where: f.where,
      },
    }
  }
  const m = useMutation<{ items: Target[] } | Target>({
    mutationFn: () => {
      const terms = { basis: f.basis, measure: f.measure, goal, from: f.from, to: f.to, ...productScopeBody(sc), ...rewardBody() }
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
  const period = periods.find((p) => p.from === f.from && p.to === f.to)?.key || 'custom'
  const giftName = offered.find((g) => g.id === f.giftId)?.name || was?.giftName || 'the gift'
  const prize = {
    points: `${pts(Number(f.points))} bonus points`,
    coupon: `a coupon for ${f.couponKind === 'percent' ? `${off}% off` : targetAmount({ measure: 'value' }, Math.round(off * 100)) + ' off'}, to use once within ${f.days} days`,
    gift: `${giftName}${Number(f.qty) > 1 ? ` ×${f.qty}` : ''} as a gift (the gift order waits for approval)`,
    benefit: `this benefit, settled by hand: ${f.benefit.trim()}`,
  }[f.rewardType]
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
        {!t && <PartnerPick label="Partners" multi kind={distributorsOnly ? 'distributor' : undefined} value={f.partners} onChange={(partners) => set({ partners })} />}
        <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} placeholder="Diwali quarter" /></Field>
        <Field label="Description (the partner sees it)"><Textarea value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={1000} rows={2} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Counts" hint={BASIS_HINT[f.basis]}>
            <Select
              value={f.basis}
              onChange={(e) => {
                const basis = e.target.value as TargetBasis
                set({ basis, ...(basis === 'collection' && f.measure !== 'value' ? { measure: 'value', goal: '' } : {}) })
                if (basis === 'collection') setSc({ scope: 'all', values: '', products: [] })
              }}
              disabled={locked}
            >
              {(Object.keys(TARGET_BASIS) as TargetBasis[]).map((b) => <option key={b} value={b}>{TARGET_BASIS[b]}{b === 'downstream' || b === 'group' ? ' (distributors)' : ''}</option>)}
            </Select>
          </Field>
          {!collection && (
            <Field label="By">
              <Segmented label="By" value={f.measure} onChange={(measure) => !locked && set({ measure, goal: '' })} options={[{ value: 'value', label: 'Value before GST', disabled: locked }, { value: 'qty', label: 'Units', disabled: locked }]} />
            </Field>
          )}
        </div>
        {distributorsOnly && !t && f.partners.length > 0 && <p className="-mt-1 text-xs text-dim">Only distributors have dealers: a dealer chosen here is refused.</p>}
        {!collection && <ProductScopeFields f={sc} set={(p) => setSc((x) => ({ ...x, ...p }))} disabled={locked} />}
        <div className="flex flex-wrap items-end gap-3">
          <Field label={f.measure === 'value' ? 'Goal (₹)' : 'Goal (units)'} className="w-40">
            <Input inputMode={f.measure === 'value' ? 'decimal' : 'numeric'} value={f.goal} onChange={(e) => set({ goal: f.measure === 'value' ? rupeeInput(e.target.value) : e.target.value.replace(/[^0-9]/g, '') })} disabled={locked} />
          </Field>
          <Field label="Period" className="w-48">
            <Select value={period} onChange={(e) => { const p = periods.find((x) => x.key === e.target.value); if (p) set({ from: p.from, to: p.to }) }} disabled={locked}>
              {periods.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              <option value="custom">Other dates</option>
            </Select>
          </Field>
          <Field label="From" className="w-44"><Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} disabled={locked} /></Field>
          <Field label="To" className="w-44" error={f.from && f.to && f.from > f.to ? 'Before the start' : f.to && f.to < today ? 'In the past' : undefined}>
            <Input type="date" value={f.to} min={f.from > today ? f.from : today} onChange={(e) => set({ to: e.target.value })} disabled={locked} />
          </Field>
        </div>
        <Field label="Reward when reached">
          <Segmented label="Reward when reached" value={f.rewardType} onChange={(rewardType) => !locked && set({ rewardType })} options={(Object.keys(REWARD_LABEL) as TargetRewardType[]).map((v) => ({ value: v, label: REWARD_LABEL[v], disabled: locked }))} />
        </Field>
        {f.rewardType === 'points' && <Field label="Bonus points" className="w-40"><Input type="number" min={1} value={f.points} onChange={(e) => set({ points: e.target.value })} disabled={locked} /></Field>}
        {f.rewardType === 'coupon' && (
          <>
            <p className="text-xs text-dim">A coupon only this partner can use, once. It is made when the target is reached.</p>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Takes off" className="w-36">
                <Select value={f.couponKind} onChange={(e) => set({ couponKind: e.target.value as 'percent' | 'amount', off: '' })} disabled={locked}>
                  <option value="percent">A percentage</option>
                  <option value="amount">An amount</option>
                </Select>
              </Field>
              <Field label={f.couponKind === 'percent' ? 'Percent off' : 'Amount off (₹)'} className="w-36"><Input inputMode="decimal" value={f.off} onChange={(e) => set({ off: rupeeInput(e.target.value) })} disabled={locked} /></Field>
              {f.couponKind === 'percent' && <Field label="At most (₹, optional)" className="w-40"><Input inputMode="decimal" value={f.maxDiscount} onChange={(e) => set({ maxDiscount: rupeeInput(e.target.value) })} disabled={locked} /></Field>}
              <Field label="Smallest purchase (₹)" className="w-40"><Input inputMode="decimal" value={f.minValue} onChange={(e) => set({ minValue: rupeeInput(e.target.value) })} disabled={locked} /></Field>
              <Field label="Valid for (days)" className="w-32"><Input type="number" min={1} max={365} value={f.days} onChange={(e) => set({ days: e.target.value })} disabled={locked} /></Field>
            </div>
            <Field label="Works" hint="A distributor buys from the company only. A distributor's sales take it once that distributor agrees to it.">
              <Select value={f.where} onChange={(e) => set({ where: e.target.value as CouponWhere })} disabled={locked}>
                {(Object.keys(COUPON_WHERE) as CouponWhere[]).map((w) => <option key={w} value={w}>{COUPON_WHERE[w]}</option>)}
              </Select>
            </Field>
          </>
        )}
        {f.rewardType === 'gift' && (
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Gift" className="min-w-56 flex-1" hint={gifts.data && !offered.length ? 'No gift is switched on: add one under Gifts first.' : 'When reached, a direct gift order is made and waits for approval. Out of stock: it waits under To settle.'}>
              <Select value={f.giftId} onChange={(e) => set({ giftId: e.target.value })} disabled={locked}>
                <option value="">Choose a gift</option>
                {locked && was?.giftId && <option value={was.giftId}>{was.giftName}</option>}
                {offered.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.stock} in stock)</option>)}
              </Select>
            </Field>
            <Field label="How many" className="w-28"><Input type="number" min={1} max={100} value={f.qty} onChange={(e) => set({ qty: e.target.value })} disabled={locked} /></Field>
          </div>
        )}
        {f.rewardType === 'benefit' && (
          <Field label="Benefit (the partner sees it)" hint="A travel package, a commercial benefit, cashback and the like. It is settled by hand: nothing is posted to any account, and it is marked as given once done.">
            <Textarea value={f.benefit} onChange={(e) => set({ benefit: e.target.value })} maxLength={300} rows={2} disabled={locked} />
          </Field>
        )}
        {!locked && goalOk && rewardOk && (
          <p className="break-words text-xs text-dim">
            Reach {targetAmount({ measure: f.measure }, f.measure === 'value' ? Math.round(goal * 100) : goal)} by {f.to ? fmtDate(f.to) : 'the end date'} for {prize}, given once when the period ends. {collection ? 'Payments count once verified.' : 'Sales count once dispatched; accepted returns come off.'}
          </p>
        )}
      </div>
    </Dialog>
  )
}
