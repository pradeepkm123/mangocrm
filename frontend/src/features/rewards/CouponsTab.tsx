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
import { PartnerPick, ProductScopeFields, ProductsPick, productScopeBody, productScopeReady, todayIst, useDebounced, useRewardSettings } from './kit'
import CouponReimbursements from './CouponReimbursements'
import { COUPON_STATE, COUPON_WHERE, COUPON_WHO, PURCHASES_RULE, pts, type Coupon, type CouponFunder, type CouponKind, type CouponPurchases, type CouponUse, type CouponWhere, type CouponWho, type Scope } from './types'

const LIMIT = 20
type Filter = 'active' | 'upcoming' | 'ended' | 'all'
type Named = { id: string; name: string }

const onWords = (c: Coupon) => (c.scope === 'all' ? 'any product' : c.scope === 'product' ? c.products.map((p) => p.name).join(', ') : `${c.scope === 'brand' ? 'brand' : 'category'} ${c.values.join(', ')}`)
const whoText = (c: Coupon) => (c.who === 'dealers_of' ? `Dealers of ${c.partner?.name || '—'}` : c.who === 'partners' ? c.partners.map((p) => p.name).join(', ') : COUPON_WHO[c.who])

/** Who bears the discount when a distributor uses it on a sale to its dealer (nothing to say when it is only for the company's own sales). */
const fundedText = (c: Coupon) =>
  c.where === 'company' ? '' : c.fundedBy === 'company' ? 'The company pays the discount on distributors’ sales'
    : c.fundedBy === 'shared' ? `The company pays ${c.companyShare}% of the discount on distributors’ sales` : 'The distributor bears the discount on its sales'

/** The extra terms of a coupon in one line: bought with points, who bought it, which purchases, who pays. */
const termsText = (c: Coupon) =>
  [
    c.pointsCost ? `Partners buy it with ${pts(c.pointsCost)} points, then use it within ${c.claimDays} days` : '',
    c.bought ? `Bought by ${c.bought.partner.name} for ${pts(c.bought.points)} points` : '',
    PURCHASES_RULE[c.purchases],
    fundedText(c),
  ].filter(Boolean).join(' · ')

/**
 * Coupons (Partner Rewards F3): a percentage off, an amount off or free units, on a sale inside the
 * network. Conditions (value, units, products, first purchase, credit or full payment), who may use one,
 * where (the company's sales, distributors' sales once each agrees, or both), who pays it on a
 * distributor's sale, and its limits. A coupon may instead be bought by partners with their points. The
 * discount comes off the lines' value before GST; a cancelled sale gives its use back.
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
    // A coupon bought with points gives them back when stopped unused: other rewards figures change too.
    onSuccess: (c) => { toast.success(`${c.code} stopped`); qc.invalidateQueries({ queryKey: ['rewards'] }) },
    onError: (e) => errMsg(e),
  })
  const manage = can('rewards.manage')
  const askStop = async (c: Coupon) => {
    const body = c.bought && c.used === 0
      ? `${c.bought.partner.name} has not used it: its ${pts(c.bought.points)} points go back to it, and it cannot use this coupon.`
      : c.pointsCost ? 'Nobody can buy it from now on. Coupons already bought keep working.'
        : 'No sale takes it from now on. Sales that already have it keep their discount.'
    if ((await confirm({ title: `Stop ${c.code}?`, body, confirm: 'Stop coupon', danger: true })).ok) stop.mutate(c.id)
  }
  return (
    // One column that may be narrower than its widest line: the reimbursements' filter scrolls on its own instead of widening the page.
    <div className="grid grid-cols-1 gap-4">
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
                  {/* A basis, so the buttons drop under the words on a phone instead of squeezing them to a word a line. */}
                  <div className="min-w-0 flex-1 basis-56">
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
                      {c.where !== 'company' && !c.bought ? ` · ${c.agreed.length ? `agreed by ${c.agreed.map((a) => a.name).join(', ')}` : 'no distributor has agreed yet'}` : ''}
                    </p>
                    {termsText(c) && <p className="text-xs text-dim">{termsText(c)}</p>}
                    <p className="text-xs text-faint">
                      {fmtDate(c.from)} to {fmtDate(c.to)}
                      {c.stoppedAt ? ` · stopped ${fmtDate(c.stoppedAt)}${c.stoppedByName ? ` by ${c.stoppedByName}` : ''}` : ''}
                      {` · ${c.pointsCost ? 'bought' : 'used'} ${c.used.toLocaleString('en-IN')}${c.limitTotal ? ` of ${c.limitTotal.toLocaleString('en-IN')}` : ''} time${c.used === 1 && !c.limitTotal ? '' : 's'}`}
                      {c.limitPerPartner ? ` · at most ${c.limitPerPartner} a partner` : ''}
                      {c.given.discount ? ` · ${money(c.given.discount)} off for ${c.given.partners} partner${c.given.partners === 1 ? '' : 's'}` : ''}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    {c.used > 0 && !c.pointsCost && <Button size="sm" variant="ghost" onClick={() => setUses(c)}><ListChecks className="h-4 w-4" /> Uses</Button>}
                    {manage && (c.state === 'active' || c.state === 'upcoming' || c.state === 'used_up') && (
                      <>
                        {/* A coupon bought with points cannot be changed; stopping an unused one gives the points back (needs the approve right). */}
                        {!c.bought && <Button size="sm" variant="ghost" onClick={() => setEdit(c)}><Pencil className="h-4 w-4" /> Edit</Button>}
                        {(!c.bought || (c.used === 0 && can('rewards.approve'))) && (
                          <Button size="sm" variant="ghost" loading={stop.isPending && stop.variables === c.id} onClick={() => void askStop(c)}>
                            <Square className="h-4 w-4" /> Stop
                          </Button>
                        )}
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
    <CouponReimbursements />
    </div>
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
    how: c?.pointsCost ? 'points' : ('code' as 'code' | 'points'),
    pointsCost: c?.pointsCost ? String(c.pointsCost) : '',
    claimDays: String(c?.claimDays || 30),
    purchases: c?.purchases || ('both' as CouponPurchases),
    fundedBy: c?.fundedBy || ('seller' as CouponFunder),
    companyShare: c?.companyShare ? String(c.companyShare) : '',
  }))
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const valueOk = f.kind === 'percent' ? Number(f.percent) >= 0.5 && Number(f.percent) <= 100 : f.kind === 'amount' ? Number(f.amount) > 0 : f.freeProduct.length === 1 && Number(f.freeQty) >= 1
  const scopeOk = productScopeReady(f)
  const whoOk = (f.who !== 'dealers_of' || f.partner.length === 1) && (f.who !== 'partners' || f.partners.length > 0) && !(f.who === 'distributors' && f.where === 'distributors')
  const datesOk = !!f.from && !!f.to && f.from <= f.to && (!locked || f.to >= today)
  const codeOk = !!c || !f.code.trim() || /^[A-Za-z0-9-]{3,30}$/.test(f.code)
  const wholeUpTo = (s: string, max: number) => /^\d+$/.test(s.trim()) && Number(s) >= 1 && Number(s) <= max
  const costOk = f.how === 'code' || (wholeUpTo(f.pointsCost, 1e7) && wholeUpTo(f.claimDays, 365))
  const shareOk = f.where === 'company' || f.fundedBy !== 'shared' || wholeUpTo(f.companyShare, 99)
  const ok = f.name.trim().length >= 2 && datesOk && codeOk && (locked || (valueOk && scopeOk && whoOk && costOk && shareOk))
  const whole = (s: string) => (s.trim() ? Math.max(1, Math.floor(Number(s))) : null)
  const m = useMutation({
    mutationFn: () => {
      const limits = { limitTotal: whole(f.limitTotal), limitPerPartner: whole(f.limitPerPartner) }
      const body = locked
        ? { name: f.name.trim(), description: f.description.trim(), to: f.to, ...limits }
        : {
            // Left empty, the server makes a code.
            ...(c || !f.code.trim() ? {} : { code: f.code.trim() }),
            name: f.name.trim(), description: f.description.trim(), kind: f.kind,
            ...(f.kind === 'percent' ? { percent: Number(f.percent) } : f.kind === 'amount' ? { amount: Number(f.amount) } : { freeProductId: f.freeProduct[0]?.id, freeQty: Math.floor(Number(f.freeQty)) }),
            maxDiscount: f.kind !== 'amount' && Number(f.maxDiscount) > 0 ? Number(f.maxDiscount) : null,
            minValue: Number(f.minValue) || 0, minQty: Math.max(1, Math.floor(Number(f.minQty) || 1)), firstOnly: f.firstOnly,
            ...productScopeBody(f),
            who: f.who, partnerId: f.who === 'dealers_of' ? f.partner[0]?.id : null, partnerIds: f.who === 'partners' ? f.partners.map((p) => p.id) : [],
            minTier: f.minTier || null, where: f.where, from: f.from, to: f.to, ...limits,
            purchases: f.purchases,
            fundedBy: f.where === 'company' ? 'seller' : f.fundedBy,
            companyShare: f.where !== 'company' && f.fundedBy === 'shared' ? Number(f.companyShare) : null,
            pointsCost: f.how === 'points' ? Number(f.pointsCost) : null,
            claimDays: f.how === 'points' ? Number(f.claimDays) : null,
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
          <Field label="Code" hint={c ? 'A code does not change' : 'Leave empty to have one made, or type 3 to 30 letters, digits or dashes'} error={f.code && !codeOk ? 'At least 3 letters, digits or dashes' : undefined}>
            <Input className="font-mono uppercase" value={f.code} onChange={(e) => set({ code: e.target.value.replace(/[^A-Za-z0-9-]/g, '').toUpperCase() })} maxLength={30} disabled={!!c} placeholder="DIWALI10" />
          </Field>
          <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} placeholder="Diwali 10% off cameras" /></Field>
        </div>
        <Field label="Description (partners see it)"><Textarea value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={1000} rows={2} /></Field>
        <Field label="Partners get it" hint={f.how === 'points' ? 'A partner exchanges points for its own coupon from this one. If it ends unused, the points are not given back. Frozen accounts cannot buy it.' : 'Everyone it is for can use its code.'}>
          <Segmented label="Partners get it" value={f.how} onChange={(how) => !locked && set({ how })} options={[{ value: 'code', label: 'Free, by its code', disabled: locked }, { value: 'points', label: 'Bought with points', disabled: locked }]} />
        </Field>
        {f.how === 'points' && (
          <div className="flex flex-wrap items-start gap-3">
            <Field label="Points it costs" className="w-40" error={f.pointsCost && !wholeUpTo(f.pointsCost, 1e7) ? 'A whole number' : undefined}>
              <Input inputMode="numeric" value={f.pointsCost} onChange={(e) => set({ pointsCost: e.target.value.replace(/\D/g, '').slice(0, 8) })} disabled={locked} />
            </Field>
            <Field label="Days to use it once bought" className="w-52" error={!wholeUpTo(f.claimDays, 365) ? '1 to 365 days' : undefined}>
              <Input inputMode="numeric" value={f.claimDays} onChange={(e) => set({ claimDays: e.target.value.replace(/\D/g, '').slice(0, 3) })} disabled={locked} />
            </Field>
          </div>
        )}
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
        <ProductScopeFields f={f} set={set} disabled={locked} />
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
        {f.where !== 'company' && (
          <div className="flex flex-wrap items-start gap-3">
            <Field label="Funded by" className="min-w-64 flex-1" hint="Who pays the discount on a distributor’s sale to its dealer. The company’s part is listed under Coupon reimbursements, to settle by hand. Nothing is posted to the books or GST.">
              <Select value={f.fundedBy} onChange={(e) => set({ fundedBy: e.target.value as CouponFunder })} disabled={locked}>
                <option value="seller">Seller (the distributor bears it)</option>
                <option value="company">Company (owed back to the distributor)</option>
                <option value="shared">Shared: the company pays a part</option>
              </Select>
            </Field>
            {f.fundedBy === 'shared' && (
              <Field label="Company pays (%)" className="w-40" hint="1 to 99" error={f.companyShare && !shareOk ? 'From 1 to 99' : undefined}>
                <Input inputMode="numeric" value={f.companyShare} onChange={(e) => set({ companyShare: e.target.value.replace(/\D/g, '').slice(0, 2) })} disabled={locked} />
              </Field>
            )}
          </div>
        )}
        <Field label="Usable on" hint="On credit: the sale is due after the day it is made. Paid in full: it is due that day or has no due date. A distributor’s sale uses its dealer’s credit days.">
          <Segmented label="Usable on" value={f.purchases} onChange={(purchases) => !locked && set({ purchases })} options={[{ value: 'both', label: 'Any purchase', disabled: locked }, { value: 'credit', label: 'On credit only', disabled: locked }, { value: 'full', label: 'Paid in full only', disabled: locked }]} />
        </Field>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From" className="w-44"><Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} disabled={locked} /></Field>
          <Field label="To" className="w-44" error={f.from && f.to && f.from > f.to ? 'Before the start' : locked && f.to && f.to < today ? 'In the past: stop it instead' : undefined}>
            <Input type="date" value={f.to} min={locked ? today : f.from} onChange={(e) => set({ to: e.target.value })} />
          </Field>
          <Field label={f.how === 'points' ? 'Can be bought' : 'Uses in all'} className="w-32" hint="Empty: no limit"><Input type="number" min={1} value={f.limitTotal} onChange={(e) => set({ limitTotal: e.target.value })} /></Field>
          <Field label={f.how === 'points' ? 'Each partner may buy' : 'Uses a partner'} className="w-40" hint="Empty: no limit"><Input type="number" min={1} value={f.limitPerPartner} onChange={(e) => set({ limitPerPartner: e.target.value })} /></Field>
        </div>
      </div>
    </Dialog>
  )
}
