import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ListChecks, Pencil, Plus, Search, Square } from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import { fmtDate, fmtDateTime, toRupees } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { rupeeInput } from '@/features/billing/kit'
import { money } from '@/features/portal/ui'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { PartnerPick, ProductsPick, todayIst, useDebounced, useRewardSettings } from './kit'
import { COUPON_STATE, COUPON_WHERE, COUPON_WHO, type Coupon, type CouponKind, type CouponUse, type CouponWhere, type CouponWho, type Scope } from './types'

const LIMIT = 20
type Filter = 'active' | 'upcoming' | 'ended' | 'all'
type Named = { id: string; name: string }

const onWords = (c: Coupon) => (c.scope === 'all' ? 'any product' : c.scope === 'product' ? c.products.map((p) => p.name).join(', ') : `${c.scope === 'brand' ? 'brand' : 'category'} ${c.values.join(', ')}`)
const whoText = (c: Coupon) => (c.who === 'dealers_of' ? `Dealers of ${c.partner?.name || '—'}` : c.who === 'partners' ? c.partners.map((p) => p.name).join(', ') : COUPON_WHO[c.who])

/**
 * Coupons (Partner Rewards F3): a percentage off, an amount off or free units, on a sale inside the
 * network. Conditions (value, units, products, first purchase), who may use one, where (the company's
 * sales, distributors' sales once each agrees, or both) and its limits. The discount comes off the
 * lines' value before GST; a cancelled sale gives its use back.
 */
export default function CouponsTab() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [state, setState] = useState<Filter>('active')
  const [q, setQ] = useState('')
  const dq = useDebounced(q)
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState<Coupon | 'new' | null>(null)
  const [uses, setUses] = useState<Coupon | null>(null)
  const list = useQuery({
    queryKey: ['rewards', 'coupons', state, dq, page],
    queryFn: () => get<{ items: Coupon[]; total: number }>(`/rewards/coupons${qs({ state, q: dq || undefined, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const stop = useMutation({
    mutationFn: (id: string) => post<Coupon>(`/rewards/coupons/${id}/stop`),
    onSuccess: (c) => { toast.success(`${c.code} stopped`); qc.invalidateQueries({ queryKey: ['rewards', 'coupons'] }) },
    onError: (e) => errMsg(e),
  })
  const manage = can('rewards.manage')
  return (
    <Panel title="Coupons" actions={manage && <Button size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New coupon</Button>}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented label="Coupons" value={state} onChange={(s) => { setState(s); setPage(1) }} options={[{ value: 'active', label: 'Running' }, { value: 'upcoming', label: 'Upcoming' }, { value: 'ended', label: 'Ended' }, { value: 'all', label: 'All' }]} />
        <div className="relative min-w-48 flex-1 sm:max-w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input className="pl-9" value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} placeholder="Code or name" aria-label="Search coupons" />
        </div>
      </div>
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data ? <SkeletonRows /> : !list.data.items.length ? (
        <Empty title={dq ? 'No coupon matches' : state === 'all' ? 'No coupons yet' : 'No coupons here'}>Festival discounts, a new product's launch offer, free units with a purchase.</Empty>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {list.data.items.map((c) => {
              const [label, tone] = COUPON_STATE[c.state]
              return (
                <li key={c.id} className="flex flex-wrap items-start gap-3 px-3 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="font-mono text-[14px] tracking-wide">{c.code}</b>
                      <span className="text-[13.5px] font-semibold">{c.name}</span>
                      <Badge tone={tone}>{label}</Badge>
                      <Badge tone="accent">{c.offer}</Badge>
                    </div>
                    {c.description && <p className="mt-0.5 text-[13px] text-dim">{c.description}</p>}
                    <p className="mt-0.5 text-xs text-dim">
                      On {onWords(c)}
                      {c.minValue ? ` · purchases of ${money(c.minValue)}+ before GST` : ''}
                      {c.minQty > 1 ? ` · ${c.minQty}+ units` : ''}
                      {c.firstOnly ? ' · first purchase only' : ''}
                    </p>
                    <p className="text-xs text-dim">
                      {whoText(c)}{c.minTier ? ` (${c.minTier} tier and above)` : ''} · {COUPON_WHERE[c.where]}
                      {c.where !== 'company' ? ` · ${c.agreed.length ? `agreed by ${c.agreed.map((a) => a.name).join(', ')}` : 'no distributor has agreed yet'}` : ''}
                    </p>
                    <p className="text-xs text-faint">
                      {fmtDate(c.from)} to {fmtDate(c.to)}
                      {c.stoppedAt ? ` · stopped ${fmtDate(c.stoppedAt)}${c.stoppedByName ? ` by ${c.stoppedByName}` : ''}` : ''}
                      {` · used ${c.used.toLocaleString('en-IN')}${c.limitTotal ? ` of ${c.limitTotal.toLocaleString('en-IN')}` : ''} time${c.used === 1 && !c.limitTotal ? '' : 's'}`}
                      {c.limitPerPartner ? ` · at most ${c.limitPerPartner} a partner` : ''}
                      {c.given.discount ? ` · ${money(c.given.discount)} off for ${c.given.partners} partner${c.given.partners === 1 ? '' : 's'}` : ''}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    {c.used > 0 && <Button size="sm" variant="ghost" onClick={() => setUses(c)}><ListChecks className="h-4 w-4" /> Uses</Button>}
                    {manage && (c.state === 'active' || c.state === 'upcoming' || c.state === 'used_up') && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setEdit(c)}><Pencil className="h-4 w-4" /> Edit</Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={stop.isPending && stop.variables === c.id}
                          onClick={async () => { if ((await confirm({ title: `Stop ${c.code}?`, body: 'No sale takes it from now on. Sales that already have it keep their discount.', confirm: 'Stop coupon', danger: true })).ok) stop.mutate(c.id) }}
                        >
                          <Square className="h-4 w-4" /> Stop
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
          <Pagination page={page} pages={Math.max(1, Math.ceil(list.data.total / LIMIT))} total={list.data.total} onPage={setPage} />
        </>
      )}
      {edit && <CouponForm c={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {uses && <UsesDialog c={uses} onClose={() => setUses(null)} />}
    </Panel>
  )
}

function UsesDialog({ c, onClose }: { c: Coupon; onClose: () => void }) {
  const [page, setPage] = useState(1)
  const r = useQuery({ queryKey: ['rewards', 'coupons', c.id, 'uses', page], queryFn: () => get<{ items: CouponUse[]; total: number }>(`/rewards/coupons/${c.id}/uses${qs({ page, limit: LIMIT })}`), placeholderData: keepPreviousData })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`${c.code}: its sales`} description="Each sale it is on, with the discount it gave before GST. A sale cancelled before dispatch gives its use back." className="max-w-2xl">
      {r.error ? <ErrorState error={r.error} onRetry={() => r.refetch()} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? <Empty title="Not used yet" /> : (
        <>
          <ul className="divide-y divide-line rounded-xl border border-line text-[13px]">
            {r.data.items.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <span className="min-w-0">
                  <b>{u.number}</b> · {u.seller.name} → {u.buyer.name}
                  <span className="block text-xs text-faint">{fmtDateTime(u.at)}{u.givenBackAt ? ` · given back ${fmtDate(u.givenBackAt)}` : ''}</span>
                </span>
                <span className="flex items-center gap-2">
                  {u.state === 'given_back' && <Badge>Given back</Badge>}
                  <b className={u.state === 'given_back' ? 'tabular-nums text-faint line-through' : 'tabular-nums'}>{money(u.discount)}</b>
                </span>
              </li>
            ))}
          </ul>
          <Pagination page={page} pages={Math.max(1, Math.ceil(r.data.total / LIMIT))} total={r.data.total} onPage={setPage} />
        </>
      )}
    </Dialog>
  )
}

const rupees = (p: number | null | undefined) => (p ? toRupees(p) : '')

function CouponForm({ c, onClose }: { c: Coupon | null; onClose: () => void }) {
  const qc = useQueryClient()
  const today = todayIst()
  const settings = useRewardSettings()
  // Once running, only its name, description, end date and limits change.
  const locked = !!c && c.state !== 'upcoming'
  const [f, setF] = useState(() => ({
    code: c?.code || '',
    name: c?.name || '',
    description: c?.description || '',
    kind: c?.kind || ('percent' as CouponKind),
    percent: c?.percent ? String(c.percent) : '',
    amount: rupees(c?.amount),
    freeProduct: c?.freeProduct ? [c.freeProduct] : ([] as Named[]),
    freeQty: String(c?.freeQty || 1),
    maxDiscount: rupees(c?.maxDiscount),
    minValue: rupees(c?.minValue),
    minQty: String(c?.minQty || 1),
    firstOnly: c?.firstOnly || false,
    scope: c?.scope || ('all' as Scope),
    values: (c?.values || []).join(', '),
    products: c?.products || ([] as Named[]),
    who: c?.who || ('all' as CouponWho),
    partner: c?.partner ? [c.partner] : ([] as Named[]),
    partners: c?.partners || ([] as Named[]),
    minTier: c?.minTier || '',
    where: c?.where || ('company' as CouponWhere),
    from: c?.from || today,
    to: c?.to || '',
    limitTotal: c?.limitTotal ? String(c.limitTotal) : '',
    limitPerPartner: c?.limitPerPartner ? String(c.limitPerPartner) : '',
  }))
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const valueOk = f.kind === 'percent' ? Number(f.percent) >= 0.5 && Number(f.percent) <= 100 : f.kind === 'amount' ? Number(f.amount) > 0 : f.freeProduct.length === 1 && Number(f.freeQty) >= 1
  const scopeOk = (f.scope !== 'product' || f.products.length > 0) && (!['brand', 'category'].includes(f.scope) || f.values.trim().length > 0)
  const whoOk = (f.who !== 'dealers_of' || f.partner.length === 1) && (f.who !== 'partners' || f.partners.length > 0) && !(f.who === 'distributors' && f.where === 'distributors')
  const datesOk = !!f.from && !!f.to && f.from <= f.to && (!locked || f.to >= today)
  const codeOk = !!c || /^[A-Za-z0-9-]{3,30}$/.test(f.code)
  const ok = f.name.trim().length >= 2 && datesOk && codeOk && (locked || (valueOk && scopeOk && whoOk))
  const whole = (s: string) => (s.trim() ? Math.max(1, Math.floor(Number(s))) : null)
  const m = useMutation({
    mutationFn: () => {
      const limits = { limitTotal: whole(f.limitTotal), limitPerPartner: whole(f.limitPerPartner) }
      const body = locked
        ? { name: f.name.trim(), description: f.description.trim(), to: f.to, ...limits }
        : {
            ...(c ? {} : { code: f.code.trim() }),
            name: f.name.trim(), description: f.description.trim(), kind: f.kind,
            ...(f.kind === 'percent' ? { percent: Number(f.percent) } : f.kind === 'amount' ? { amount: Number(f.amount) } : { freeProductId: f.freeProduct[0]?.id, freeQty: Math.floor(Number(f.freeQty)) }),
            maxDiscount: f.kind !== 'amount' && Number(f.maxDiscount) > 0 ? Number(f.maxDiscount) : null,
            minValue: Number(f.minValue) || 0, minQty: Math.max(1, Math.floor(Number(f.minQty) || 1)), firstOnly: f.firstOnly,
            scope: f.scope,
            values: ['brand', 'category'].includes(f.scope) ? f.values.split(',').map((v) => v.trim()).filter(Boolean) : [],
            productIds: f.scope === 'product' ? f.products.map((p) => p.id) : [],
            who: f.who, partnerId: f.who === 'dealers_of' ? f.partner[0]?.id : null, partnerIds: f.who === 'partners' ? f.partners.map((p) => p.id) : [],
            minTier: f.minTier || null, where: f.where, from: f.from, to: f.to, ...limits,
          }
      return c ? patch<Coupon>(`/rewards/coupons/${c.id}`, body) : post<Coupon>('/rewards/coupons', body)
    },
    onSuccess: (x) => {
      toast.success(c ? `${x.code} saved` : `${x.code} added`)
      qc.invalidateQueries({ queryKey: ['rewards', 'coupons'] })
      onClose()
    },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={c ? `Edit ${c.code}` : 'New coupon'}
      description={locked ? 'It has started: only its name, description, end date and limits can change.' : 'The buyer gives the code on its order, or the seller enters it on the bill. Its discount comes off the lines before GST.'}
      className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!ok}>{c ? 'Save' : 'Add coupon'}</Button></>}
    >
      <div className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
          <Field label="Code" hint={c ? 'A code does not change' : '3 to 30 letters, digits or dashes'} error={f.code && !codeOk ? 'Letters, digits and dashes only' : undefined}>
            <Input className="font-mono uppercase" value={f.code} onChange={(e) => set({ code: e.target.value.replace(/[^A-Za-z0-9-]/g, '').toUpperCase() })} maxLength={30} disabled={!!c} placeholder="DIWALI10" />
          </Field>
          <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} placeholder="Diwali 10% off cameras" /></Field>
        </div>
        <Field label="Description (partners see it)"><Textarea value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={1000} rows={2} /></Field>
        <Field label="Gives">
          <Segmented label="Gives" value={f.kind} onChange={(kind) => !locked && set({ kind })} options={[{ value: 'percent', label: 'Percentage off', disabled: locked }, { value: 'amount', label: 'Amount off', disabled: locked }, { value: 'free', label: 'Free units', disabled: locked }]} />
        </Field>
        <div className="flex flex-wrap items-end gap-3">
          {f.kind === 'percent' && <Field label="Percentage" className="w-32" hint="0.5 to 100"><Input type="number" step="0.5" min={0.5} max={100} value={f.percent} onChange={(e) => set({ percent: e.target.value })} disabled={locked} /></Field>}
          {f.kind === 'amount' && <Field label="Amount off (₹)" className="w-40" hint="Spread over the lines it is for"><Input inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: rupeeInput(e.target.value) })} disabled={locked} /></Field>}
          {f.kind === 'free' && <Field label="Free units" className="w-28"><Input type="number" min={1} value={f.freeQty} onChange={(e) => set({ freeQty: e.target.value })} disabled={locked} /></Field>}
          {f.kind !== 'amount' && <Field label="Discount at most (₹)" className="w-44" hint="Empty: no cap"><Input inputMode="decimal" value={f.maxDiscount} onChange={(e) => set({ maxDiscount: rupeeInput(e.target.value) })} disabled={locked} /></Field>}
        </div>
        {f.kind === 'free' && (
          <>
            <ProductsPick label="Free product" single value={f.freeProduct} onChange={(freeProduct) => set({ freeProduct })} disabled={locked} />
            {!locked && <p className="-mt-1 text-xs text-dim">The seller adds this product to the bill; that many of its units come off at the bill's price.</p>}
          </>
        )}
        <Field label="On">
          <Segmented label="On" value={f.scope} onChange={(scope) => !locked && set({ scope })} options={[{ value: 'all', label: 'All products' }, { value: 'category', label: 'Category' }, { value: 'brand', label: 'Brand' }, { value: 'product', label: 'Chosen products' }].map((o) => ({ ...o, value: o.value as Scope, disabled: locked }))} />
        </Field>
        {(f.scope === 'category' || f.scope === 'brand') && (
          <Field label={f.scope === 'brand' ? 'Brands' : 'Categories'} hint="Separate several with commas.">
            <Input value={f.values} onChange={(e) => set({ values: e.target.value })} disabled={locked} placeholder={f.scope === 'brand' ? 'Lumen, Wirex' : 'Camera 4MP'} />
          </Field>
        )}
        {f.scope === 'product' && <ProductsPick value={f.products} onChange={(products) => set({ products })} disabled={locked} />}
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Least purchase (₹, before GST)" className="w-52" hint="Empty: any value"><Input inputMode="decimal" value={f.minValue} onChange={(e) => set({ minValue: rupeeInput(e.target.value) })} disabled={locked} /></Field>
          <Field label="Least units of these products" className="w-52"><Input type="number" min={1} value={f.minQty} onChange={(e) => set({ minQty: e.target.value })} disabled={locked} /></Field>
          <Checkbox className="pb-2.5" checked={f.firstOnly} onChange={(firstOnly) => !locked && set({ firstOnly })} label="First purchase from that seller only" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="For">
            <Select value={f.who} onChange={(e) => set({ who: e.target.value as CouponWho })} disabled={locked}>
              {(Object.keys(COUPON_WHO) as CouponWho[]).map((w) => <option key={w} value={w}>{COUPON_WHO[w]}</option>)}
            </Select>
          </Field>
          <Field label="Lowest tier">
            <Select value={f.minTier} onChange={(e) => set({ minTier: e.target.value })} disabled={locked}>
              <option value="">Any tier</option>
              {(settings.data?.tiers || []).slice().sort((a, b) => a.min - b.min).map((t) => <option key={t.key} value={t.key}>{t.name} and above</option>)}
            </Select>
          </Field>
        </div>
        {f.who === 'dealers_of' && !locked && <PartnerPick label="Distributor" kind="distributor" value={f.partner} onChange={(partner) => set({ partner })} />}
        {f.who === 'partners' && !locked && <PartnerPick label="Partners" multi value={f.partners} onChange={(partners) => set({ partners })} />}
        <Field label="Where" hint={f.where !== 'company' ? "A distributor's bills take it once that distributor agrees to it in its portal." : undefined} error={f.who === 'distributors' && f.where === 'distributors' ? 'Distributors buy from the company only' : undefined}>
          <Segmented label="Where" value={f.where} onChange={(where) => !locked && set({ where })} options={(['company', 'distributors', 'both'] as CouponWhere[]).map((w) => ({ value: w, label: w === 'company' ? 'The company' : w === 'distributors' ? 'Distributors' : 'Both', disabled: locked }))} />
        </Field>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From" className="w-44"><Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} disabled={locked} /></Field>
          <Field label="To" className="w-44" error={f.from && f.to && f.from > f.to ? 'Before the start' : locked && f.to && f.to < today ? 'In the past: stop it instead' : undefined}>
            <Input type="date" value={f.to} min={locked ? today : f.from} onChange={(e) => set({ to: e.target.value })} />
          </Field>
          <Field label="Uses in all" className="w-32" hint="Empty: no limit"><Input type="number" min={1} value={f.limitTotal} onChange={(e) => set({ limitTotal: e.target.value })} /></Field>
          <Field label="Uses a partner" className="w-32" hint="Empty: no limit"><Input type="number" min={1} value={f.limitPerPartner} onChange={(e) => set({ limitPerPartner: e.target.value })} /></Field>
        </div>
      </div>
    </Dialog>
  )
}
