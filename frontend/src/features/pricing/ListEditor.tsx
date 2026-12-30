import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Trash2, X } from 'lucide-react'
import { ApiError, api, get, patch, post } from '@/lib/api'
import { fmtYmd, toRupees, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Sheet, useConfirm } from '@/components/ui/dialog'
import { Badge, SkeletonRows } from '@/components/ui/misc'
import type { Tone } from '@/components/ui/misc'
import { errMsg } from '@/features/shared'
import { ProductSearch, type Pick } from '@/features/partners/trade'
import type { Audience, ListKind, ListState, PriceList, PriceLine, Target } from './types'

/** Rupees typed: digits and one dot. */
const rupee = (v: string) => v.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
const pctIn = (v: string) => rupee(v).slice(0, 6)

export const STATE: Record<ListState, [string, Tone]> = { on: ['In use', 'ok'], scheduled: ['Starts later', 'info'], ended: ['Ended', 'neutral'], off: ['Off', 'neutral'] }
export const AUDIENCE_LABEL: Record<Audience, string> = { distributors: 'Distributors', dealers: 'Dealers', partner: 'One partner' }

/** "Distributors", "Dealers buying from us", "Parthi Distributor"…: who a list is for. */
export const forWhom = (l: PriceList, portal = false) => (l.audience === 'partner' ? l.partner?.name || 'One partner' : l.audience === 'distributors' ? 'All distributors' : portal || l.owner ? 'All dealers' : 'Dealers buying from the company')
export const whenText = (l: PriceList) => (l.kind === 'campaign' ? `${fmtYmd(l.from)} to ${fmtYmd(l.to)}` : 'Standard')

/** One line as edited: values as typed (rupees, percent). */
type SlabDraft = { minQty: string; value: string }
type LineDraft = { key: number; target: Target; productId: string; name: string; brand: string; category: string; mode: 'price' | 'discount'; value: string; slabs: SlabDraft[] }
let n = 0
const lineDraft = (l: PriceLine): LineDraft => ({
  key: ++n, target: l.target, productId: l.productId || '', name: l.name || '', brand: l.brand || '', category: l.category || '',
  mode: l.price != null ? 'price' : 'discount', value: l.price != null ? toRupees(l.price) : String(l.discountPct ?? ''),
  slabs: l.slabs.map((s) => ({ minQty: String(s.minQty), value: s.price != null ? toRupees(s.price) : String(s.discountPct ?? '') })),
})
const lineOut = (l: LineDraft) => ({
  target: l.target,
  ...(l.target === 'product' ? { productId: l.productId } : l.target === 'brand' ? { brand: l.brand.trim() } : { category: l.category.trim() }),
  ...(l.mode === 'price' ? { price: Number(l.value) } : { discountPct: Number(l.value) }),
  slabs: l.slabs.filter((s) => s.minQty && s.value !== '').map((s) => ({ minQty: Number(s.minQty), ...(l.mode === 'price' ? { price: Number(s.value) } : { discountPct: Number(s.value) }) })),
})
function lineProblem(l: LineDraft) {
  const what = l.target === 'product' ? l.name || 'A product' : l.target === 'brand' ? `Brand ${l.brand || '?'}` : `Category ${l.category || '?'}`
  if (l.target === 'brand' && !l.brand.trim()) return 'Type the brand'
  if (l.target === 'category' && !l.category.trim()) return 'Type the category'
  if (l.value === '' || Number.isNaN(Number(l.value))) return `${what}: give a ${l.mode === 'price' ? 'price' : 'discount'}`
  if (l.mode === 'discount' && Number(l.value) > 100) return `${what}: a discount is at most 100%`
  for (const s of l.slabs) {
    if (!s.minQty && s.value === '') continue
    if (!(Number(s.minQty) >= 2)) return `${what}: a slab starts at 2 units or more`
    if (s.value === '') return `${what}: give the slab a ${l.mode === 'price' ? 'price' : 'discount'}`
  }
  return ''
}

type Form = { name: string; audience: Audience; partnerId: string; kind: ListKind; from: string; to: string; active: boolean; note: string }
const emptyForm = (portal: boolean): Form => ({ name: '', audience: portal ? 'dealers' : 'distributors', partnerId: '', kind: 'standard', from: ymd(), to: '', active: true, note: '' })

/**
 * Add, change or delete a price list: the company's (staff, /pricing) or a distributor's own for its
 * dealers (the portal, /portal/pricing). `readOnly`: a distributor's list seen by staff.
 */
export function ListEditor({ base, id, open, onClose, partners, search, portal = false, readOnly = false }: {
  base: '/pricing' | '/portal/pricing'
  id: string | null
  open: boolean
  onClose: () => void
  partners: { id: string; name: string; kind?: string }[]
  search: (q: string) => Promise<Pick[]>
  portal?: boolean
  readOnly?: boolean
}) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const one = useQuery({ queryKey: ['pricing', 'list', base, id], queryFn: () => get<PriceList>(`${base}/lists/${id}`), enabled: open && !!id })
  const [f, setF] = useState<Form>(emptyForm(portal))
  const [lines, setLines] = useState<LineDraft[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!open) return
    setErrors({})
    const l = one.data
    if (id && l) {
      setF({ name: l.name, audience: l.audience, partnerId: l.partner?.id || '', kind: l.kind, from: l.from || ymd(), to: l.to || '', active: l.active, note: l.note })
      setLines((l.lines || []).map(lineDraft))
    } else if (!id) {
      setF(emptyForm(portal))
      setLines([])
    }
  }, [open, id, one.data, portal])

  const set = (key: number, p: Partial<LineDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)))
  const add = (target: Target, p?: Pick) => setLines((ls) => [...ls, { key: ++n, target, productId: p?.id || '', name: p?.name || '', brand: '', category: '', mode: target === 'product' ? 'price' : 'discount', value: '', slabs: [] }])
  const problem = !f.name.trim() ? 'Name the list' : f.audience === 'partner' && !f.partnerId ? 'Pick the partner' : f.kind === 'campaign' && (!f.from || !f.to) ? 'Pick the campaign’s first and last day' : lines.map(lineProblem).find(Boolean) || ''
  const body = () => ({
    name: f.name.trim(), audience: f.audience, partnerId: f.audience === 'partner' ? f.partnerId : null, kind: f.kind,
    from: f.kind === 'campaign' ? f.from : null, to: f.kind === 'campaign' ? f.to : null, active: f.active, note: f.note.trim() || undefined, lines: lines.map(lineOut),
  })
  const done = () => { qc.invalidateQueries({ queryKey: ['pricing'] }); qc.invalidateQueries({ queryKey: ['price-quote'] }); onClose() }
  const save = useMutation({
    mutationFn: () => (id ? patch(`${base}/lists/${id}`, body()) : post(`${base}/lists`, body())),
    onSuccess: () => { toast.success(id ? 'Price list saved' : 'Price list added'); done() },
    onError: (e) => { if (e instanceof ApiError) setErrors(e.fieldErrors()); errMsg(e) },
  })
  const remove = useMutation({
    mutationFn: () => api(`${base}/lists/${id}`, { method: 'DELETE' }),
    onSuccess: () => { toast.success('Price list deleted'); done() },
    onError: (e) => errMsg(e),
  })
  const ro = readOnly
  const audiences: Audience[] = portal ? ['dealers', 'partner'] : ['distributors', 'dealers', 'partner']
  const l = one.data
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      className="max-w-3xl"
      title={id ? (ro ? l?.name || 'Price list' : 'Change price list') : 'New price list'}
      description={ro && l?.owner ? `${l.owner.name}’s own prices for its dealers. The distributor keeps them in its portal.` : portal ? 'Your prices for your dealers. A dealer sees only its own price, never this list.' : 'Sales to partners take the lowest price that applies; a price typed on a sale is kept.'}
      footer={ro ? <Button variant="secondary" onClick={onClose}>Close</Button> : (
        <>
          {id && (
            <Button variant="ghost" className="mr-auto text-bad" loading={remove.isPending} onClick={async () => { if ((await confirm({ title: `Delete ${f.name}?`, body: 'Sales already made keep their prices.', confirm: 'Delete', danger: true })).ok) remove.mutate() }}>
              <Trash2 className="h-4 w-4" />Delete
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!!problem} loading={save.isPending} onClick={() => save.mutate()}>{id ? 'Save' : 'Add list'}</Button>
        </>
      )}
    >
      {id && one.isLoading ? <SkeletonRows rows={5} /> : (
        <fieldset disabled={ro} className="grid gap-4">
          <Field label="Name" error={errors.name}>
            <Input value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={portal ? 'Dealer prices 2027' : 'Distributor prices 2027'} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Segmented<Audience> label="For" value={f.audience} onChange={(v) => setF({ ...f, audience: v })} options={audiences.map((a) => ({ value: a, label: a === 'partner' && portal ? 'One dealer' : a === 'dealers' && !portal ? 'Dealers' : AUDIENCE_LABEL[a], disabled: ro }))} />
            {f.audience === 'partner' && (
              <Field label={portal ? 'Dealer' : 'Partner'} error={errors.partnerId}>
                <Select value={f.partnerId} onChange={(e) => setF({ ...f, partnerId: e.target.value })}>
                  <option value="">Choose…</option>
                  {partners.map((p) => <option key={p.id} value={p.id}>{p.name}{p.kind ? ` · ${p.kind === 'distributor' ? 'Distributor' : 'Dealer'}` : ''}</option>)}
                </Select>
              </Field>
            )}
          </div>
          {f.audience === 'dealers' && !portal && <p className="-mt-2 text-xs text-dim">Dealers buying from the company directly. A distributor’s dealers get its own prices from it.</p>}
          <div className="grid gap-3 sm:grid-cols-3">
            <Segmented<ListKind> label="Kind" value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: 'standard', label: 'Standard', disabled: ro }, { value: 'campaign', label: 'Campaign', disabled: ro }]} />
            {f.kind === 'campaign' && (
              <>
                <Field label="First day" error={errors.from}><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
                <Field label="Last day" error={errors.to}><Input type="date" value={f.to} min={f.from || undefined} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
              </>
            )}
          </div>
          <Checkbox checked={f.active} onChange={(v) => !ro && setF({ ...f, active: v })} label="In use (switch off to keep it without applying it)" />

          <section aria-label="Prices" className="grid gap-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-faint">Prices, before GST</h3>
            {lines.length === 0 && <p className="text-xs text-faint">No line yet. Add a product, or a discount for a brand or a category.</p>}
            {lines.map((x) => (
              <LineRow key={x.key} l={x} ro={ro} onChange={(p) => set(x.key, p)} onRemove={() => setLines((ls) => ls.filter((y) => y.key !== x.key))} />
            ))}
            {!ro && (
              <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
                <ProductSearch search={search} onPick={(p) => (lines.some((x) => x.target === 'product' && x.productId === p.id) ? toast.error(`${p.name} is on the list already`) : add('product', p))} />
                <Button variant="secondary" onClick={() => add('brand')}><Plus className="h-4 w-4" />Brand</Button>
                <Button variant="secondary" onClick={() => add('category')}><Plus className="h-4 w-4" />Category</Button>
              </div>
            )}
          </section>
          <Field label="Note (optional)">
            <Textarea rows={2} value={f.note} maxLength={500} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
          {l && <p className="text-xs text-faint">{[l.createdByName && `Added by ${l.createdByName}`, l.updatedByName && `last changed by ${l.updatedByName}`].filter(Boolean).join(', ')}</p>}
          {problem && !ro && (lines.length > 0 || f.name) && <p className="text-xs font-semibold text-warn">{problem}</p>}
        </fieldset>
      )}
    </Sheet>
  )
}

function LineRow({ l, ro, onChange, onRemove }: { l: LineDraft; ro: boolean; onChange: (p: Partial<LineDraft>) => void; onRemove: () => void }) {
  const unit = l.mode === 'price' ? '₹' : '% off'
  return (
    <div className="rounded-xl border border-line bg-s2/50 p-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-40 flex-1">
          {l.target === 'product' ? (
            <p className="truncate text-[13.5px] font-bold">{l.name}</p>
          ) : (
            <label className="text-xs font-bold text-dim">
              {l.target === 'brand' ? 'Brand' : 'Category'}
              <Input value={l.target === 'brand' ? l.brand : l.category} maxLength={80} onChange={(e) => onChange(l.target === 'brand' ? { brand: e.target.value } : { category: e.target.value })} placeholder={l.target === 'brand' ? 'Leo' : 'Cameras'} />
            </label>
          )}
          <p className="text-[11px] text-faint">{l.target === 'product' ? 'This product' : `Every product of this ${l.target}, unless the list prices it itself`}</p>
        </div>
        {l.target === 'product' && (
          <Segmented<'price' | 'discount'> label="Price or discount" value={l.mode} onChange={(v) => onChange({ mode: v, value: '', slabs: l.slabs.map((s) => ({ ...s, value: '' })) })} options={[{ value: 'price', label: 'Price', disabled: ro }, { value: 'discount', label: 'Discount', disabled: ro }]} />
        )}
        <label className="w-28 text-xs font-bold text-dim">
          {l.mode === 'price' ? 'Price (₹)' : 'Discount (%)'}
          <Input inputMode="decimal" value={l.value} onChange={(e) => onChange({ value: l.mode === 'price' ? rupee(e.target.value) : pctIn(e.target.value) })} />
        </label>
        {!ro && <Button size="icon" variant="ghost" aria-label="Remove this line" onClick={onRemove}><Trash2 className="h-4 w-4" /></Button>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-faint">Slabs</span>
        {l.slabs.map((s, i) => (
          <span key={i} className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-1.5 py-1 text-xs">
            from
            <Input className="h-7 w-16 px-2 text-xs" inputMode="numeric" value={s.minQty} aria-label="From this many units" onChange={(e) => onChange({ slabs: l.slabs.map((x, j) => (j === i ? { ...x, minQty: e.target.value.replace(/[^0-9]/g, '').slice(0, 7) } : x)) })} />
            units
            <Input className="h-7 w-20 px-2 text-xs" inputMode="decimal" value={s.value} aria-label={l.mode === 'price' ? 'Price from that quantity' : 'Discount from that quantity'} onChange={(e) => onChange({ slabs: l.slabs.map((x, j) => (j === i ? { ...x, value: l.mode === 'price' ? rupee(e.target.value) : pctIn(e.target.value) } : x)) })} />
            {unit}
            {!ro && <button type="button" aria-label="Remove this slab" className="text-faint hover:text-bad" onClick={() => onChange({ slabs: l.slabs.filter((_, j) => j !== i) })}><X className="h-3.5 w-3.5" /></button>}
          </span>
        ))}
        {!ro && l.slabs.length < 10 && <Button size="sm" variant="ghost" onClick={() => onChange({ slabs: [...l.slabs, { minQty: '', value: '' }] })}><Plus className="h-3.5 w-3.5" />Slab</Button>}
        {l.slabs.length === 0 && ro && <span className="text-xs text-faint">None</span>}
      </div>
    </div>
  )
}

/** One list in a table row's words: what it prices, for whom, when. */
export function ListSummary({ l, portal = false }: { l: PriceList; portal?: boolean }) {
  return (
    <span className="block">
      <b>{l.name}</b> <Badge tone={STATE[l.state][1]}>{STATE[l.state][0]}</Badge>
      <span className="block text-xs text-dim">{[forWhom(l, portal), whenText(l), `${l.lineCount} line${l.lineCount === 1 ? '' : 's'}`].join(' · ')}</span>
    </span>
  )
}

