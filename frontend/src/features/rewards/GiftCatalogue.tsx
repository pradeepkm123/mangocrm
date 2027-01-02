import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { History, PackagePlus, Pencil, Plus } from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { fmtDate, fmtDateTime, inr, toRupees } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Switch, Textarea } from '@/components/ui/form'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, SkeletonRows } from '@/components/ui/misc'
import { PhotoPicker } from '@/components/media'
import { errMsg } from '../shared'
import { PartnerPick, useRewardSettings } from './kit'
import { Thumb } from './GiftOrders'
import { pts, type Gift, type GiftMove, type Stage } from './types'

const LIMIT = 24
const MOVE_LABEL: Record<GiftMove['kind'], string> = { added: 'Added', removed: 'Taken out', reserved: 'Promised to an order', released: 'Back from an order', dispatched: 'Dispatched' }

/** The gift catalogue: what partners can ask for with their points, its stock and the stock log. */
export default function GiftCatalogue() {
  const can = useCan()
  const s = useRewardSettings()
  const [active, setActive] = useState<'true' | 'false' | ''>('true')
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState<Gift | 'new' | null>(null)
  const [stock, setStock] = useState<Gift | null>(null)
  const [log, setLog] = useState<Gift | null>(null)
  const list = useQuery({
    queryKey: ['rewards', 'gifts', active, page],
    queryFn: () => get<{ items: Gift[]; total: number; stock: { value: number; withoutCost: number } }>(`/rewards/gifts${qs({ active: active || undefined, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const tierName = (key: string | null) => s.data?.tiers.find((t) => t.key === key)?.name || key
  const manage = can('rewards.manage')
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented label="Gifts" value={active} onChange={(a) => { setActive(a); setPage(1) }} options={[{ value: 'true', label: 'On' }, { value: 'false', label: 'Off' }, { value: '', label: 'All' }]} />
        <span className="flex-1" />
        {manage && <Button size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New gift</Button>}
      </div>
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data ? <SkeletonRows /> : !list.data.items.length ? (
        <Empty title="No gifts yet" action={manage && <Button size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New gift</Button>}>Add the gifts partners can ask for with their points, with a picture and the stock you hold.</Empty>
      ) : (
        <>
          {list.data.stock.value > 0 && (
            <p className="mb-3 text-[13px] text-dim" data-testid="gift-stock-value">
              Stock value <b className="tabular-nums text-ink">{inr(list.data.stock.value, { decimals: true })}</b> (units on hand at what they cost you)
              {list.data.stock.withoutCost > 0 ? ` · ${list.data.stock.withoutCost} gift${list.data.stock.withoutCost === 1 ? '' : 's'} with no cost entered` : ''}
            </p>
          )}
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {list.data.items.map((g) => (
              <li key={g.id} className="flex flex-col rounded-2xl border border-line bg-surface p-3">
                <div className="flex items-start gap-3">
                  {g.photo ? <img src={g.photo.url} alt="" className="h-16 w-16 shrink-0 rounded-xl border border-line object-cover" loading="lazy" /> : <Thumb o={g} />}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <b className="text-[14px]">{g.name}</b>
                      {!g.active && <Badge>Off</Badge>}
                    </div>
                    <p className="text-[13px] font-bold text-accent">{pts(g.points)} points</p>
                    <p className="text-xs text-dim">{g.stock} free · {g.reserved} promised · {g.given} given</p>
                    {g.purchaseCost != null && g.stockValue != null && <p className="text-xs text-dim">Cost {inr(g.purchaseCost, { decimals: true })} each · stock value {inr(g.stockValue, { decimals: true })}</p>}
                    {g.lowStockAt != null && g.stock <= g.lowStockAt && g.active && <p className="text-xs font-bold text-warn">Stock is low (told at {g.lowStockAt} or fewer)</p>}
                  </div>
                </div>
                <p className="mt-2 text-xs text-faint">
                  {[
                    g.stages.length === 2 ? 'Distributors and dealers' : g.stages[0] === 'distributor' ? 'Distributors' : 'Dealers',
                    g.minTier && `${tierName(g.minTier)} and above`,
                    g.partners.length > 0 && `only ${g.partners.map((p) => p.name).join(', ')}`,
                    (g.from || g.to) && `${g.from ? fmtDate(g.from) : 'now'} to ${g.to ? fmtDate(g.to) : 'no end'}`,
                  ].filter(Boolean).join(' · ')}
                </p>
                <div className="mt-auto flex flex-wrap gap-1 pt-2">
                  {manage && <Button size="sm" variant="ghost" onClick={() => setEdit(g)}><Pencil className="h-4 w-4" /> Edit</Button>}
                  {manage && <Button size="sm" variant="ghost" onClick={() => setStock(g)}><PackagePlus className="h-4 w-4" /> Stock</Button>}
                  <Button size="sm" variant="ghost" onClick={() => setLog(g)}><History className="h-4 w-4" /> Stock log</Button>
                </div>
              </li>
            ))}
          </ul>
          <Pagination page={page} pages={Math.max(1, Math.ceil(list.data.total / LIMIT))} total={list.data.total} onPage={setPage} />
        </>
      )}
      {edit && <GiftForm gift={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {stock && <StockDialog gift={stock} onClose={() => setStock(null)} />}
      <StockLog gift={log} onClose={() => setLog(null)} />
    </div>
  )
}

function GiftForm({ gift, onClose }: { gift: Gift | null; onClose: () => void }) {
  const qc = useQueryClient()
  const s = useRewardSettings()
  const [f, setF] = useState(() => ({
    name: gift?.name || '', description: gift?.description || '', points: String(gift?.points || ''), stock: '0',
    stages: gift?.stages || (['distributor', 'dealer'] as Stage[]), minTier: gift?.minTier || '', partners: gift?.partners || [],
    from: gift?.from || '', to: gift?.to || '', active: gift?.active ?? true,
    cost: toRupees(gift?.purchaseCost), lowAt: gift?.lowStockAt != null ? String(gift.lowStockAt) : '',
  }))
  const [photo, setPhoto] = useState<FileRef[]>(() => (gift?.photo ? [{ id: gift.photo.id, url: gift.photo.url, name: gift.photo.name, mime: 'image/*', size: 0 }] : []))
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const toggle = (st: Stage, on: boolean) => set({ stages: on ? [...new Set([...f.stages, st])] : f.stages.filter((x) => x !== st) })
  const costOk = f.cost.trim() === '' || Number(f.cost) >= 0.01
  const lowOk = f.lowAt.trim() === '' || (Number.isInteger(Number(f.lowAt)) && Number(f.lowAt) >= 0)
  const ok = f.name.trim().length >= 2 && Number(f.points) >= 1 && f.stages.length > 0 && (!f.from || !f.to || f.from <= f.to) && (gift || Number(f.stock) >= 0) && costOk && lowOk
  const m = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim(), description: f.description.trim(), points: Math.floor(Number(f.points)), stages: f.stages,
        minTier: f.minTier || null, partnerIds: f.partners.map((p) => p.id), from: f.from || null, to: f.to || null, active: f.active,
        photoId: photo[0]?.id || null,
        // Rupees in, empty is "not recorded" (never 0); the level the company is told at, empty is "do not tell".
        purchaseCost: f.cost.trim() === '' ? null : Number(f.cost), lowStockAt: f.lowAt.trim() === '' ? null : Math.floor(Number(f.lowAt)),
      }
      return gift ? patch<Gift>(`/rewards/gifts/${gift.id}`, body) : post<Gift>('/rewards/gifts', { ...body, stock: Math.floor(Number(f.stock) || 0) })
    },
    onSuccess: () => { toast.success(gift ? 'Gift saved' : 'Gift added'); qc.invalidateQueries({ queryKey: ['rewards', 'gifts'] }); onClose() },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()} title={gift ? `Edit ${gift.name}` : 'New gift'} description="Requests already made keep the points they were asked at." className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!ok}>{gift ? 'Save' : 'Add gift'}</Button></>}>
      <div className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
          <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} placeholder="Smart watch" /></Field>
          <Field label="Points"><Input type="number" min={1} value={f.points} onChange={(e) => set({ points: e.target.value })} /></Field>
        </div>
        <Field label="Description (partners see it)"><Textarea value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={1000} rows={2} /></Field>
        <Field label="Picture"><PhotoPicker value={photo} onChange={setPhoto} purpose="rewards.gift" max={1} camera={false} label="Add a picture" /></Field>
        <div className="flex flex-wrap items-start gap-3">
          {!gift && <Field label="Opening stock" className="w-40" hint="Add more later from Stock."><Input type="number" min={0} value={f.stock} onChange={(e) => set({ stock: e.target.value })} /></Field>}
          <Field label="What it cost you (₹, each)" className="w-56" hint="Only you see it. Leave it empty if you do not want to record it." error={costOk ? undefined : 'At least ₹0.01, or leave it empty'}>
            <Input type="number" min={0.01} step="0.01" inputMode="decimal" value={f.cost} onChange={(e) => set({ cost: e.target.value })} placeholder="120" />
          </Field>
          <Field label="Tell me when stock is at or below" className="w-56" hint="Optional. You get one notice when the free stock falls to this number or fewer." error={lowOk ? undefined : 'A whole number, 0 or more'}>
            <Input type="number" min={0} step="1" value={f.lowAt} onChange={(e) => set({ lowAt: e.target.value })} placeholder="5" />
          </Field>
        </div>
        <Field label="For">
          <div className="flex flex-wrap gap-4 pt-1">
            <Checkbox checked={f.stages.includes('distributor')} onChange={(v) => toggle('distributor', v)} label="Distributors" />
            <Checkbox checked={f.stages.includes('dealer')} onChange={(v) => toggle('dealer', v)} label="Dealers" />
          </div>
        </Field>
        <Field label="Lowest tier" className="w-56" hint="Members below it see the gift, locked.">
          <Select value={f.minTier} onChange={(e) => set({ minTier: e.target.value })}>
            <option value="">Every tier</option>
            {(s.data?.tiers || []).map((t) => <option key={t.key} value={t.key}>{t.name} and above</option>)}
          </Select>
        </Field>
        <PartnerPick label="Only these partners (optional)" multi value={f.partners} onChange={(partners) => set({ partners })} />
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From (optional)" className="w-44"><Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} /></Field>
          <Field label="To (optional)" className="w-44" error={f.from && f.to && f.from > f.to ? 'Before the start' : undefined}><Input type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} /></Field>
        </div>
        <Switch checked={f.active} onChange={(active) => set({ active })} label="In the catalogue" hint="Off: partners cannot ask for it. Its stock can still be sent as a direct gift." />
      </div>
    </Dialog>
  )
}

function StockDialog({ gift, onClose }: { gift: Gift; onClose: () => void }) {
  const qc = useQueryClient()
  const [way, setWay] = useState<'add' | 'take'>('add')
  const [qty, setQty] = useState('')
  const [note, setNote] = useState('')
  const n = Math.floor(Number(qty) || 0)
  const tooMany = way === 'take' && n > gift.stock
  const m = useMutation({
    mutationFn: () => post<Gift>(`/rewards/gifts/${gift.id}/stock`, { change: way === 'add' ? n : -n, note: note.trim() }),
    onSuccess: (g) => { toast.success(`${g.name}: ${g.stock} free`); qc.invalidateQueries({ queryKey: ['rewards', 'gifts'] }); onClose() },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()} title={`Stock of ${gift.name}`} description={`${gift.stock} free · ${gift.reserved} promised to orders not yet dispatched`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={n < 1 || note.trim().length < 3 || tooMany}>{way === 'add' ? 'Add' : 'Take out'}</Button></>}>
      <div className="grid gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <Segmented label="Add or take out" value={way} onChange={setWay} options={[{ value: 'add', label: 'Add' }, { value: 'take', label: 'Take out' }]} />
          <Field label="Units" className="w-28" error={tooMany ? `${gift.stock} free` : undefined}><Input type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
        </div>
        <Field label="Why"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={way === 'add' ? 'New batch from the supplier' : 'Damaged in the store'} /></Field>
      </div>
    </Dialog>
  )
}

function StockLog({ gift, onClose }: { gift: Gift | null; onClose: () => void }) {
  const [page, setPage] = useState(1)
  const log = useQuery({
    queryKey: ['rewards', 'gifts', 'log', gift?.id, page],
    queryFn: () => get<{ items: GiftMove[]; total: number }>(`/rewards/gifts/${gift!.id}/stock${qs({ page, limit: 30 })}`),
    enabled: !!gift,
    placeholderData: keepPreviousData,
  })
  return (
    <Sheet open={!!gift} onOpenChange={(x) => { if (!x) { onClose(); setPage(1) } }} title={gift ? `Stock log · ${gift.name}` : 'Stock log'} description="Every change of the stock, newest first.">
      {log.error ? <ErrorState error={log.error} onRetry={() => log.refetch()} /> : !log.data ? <SkeletonRows /> : !log.data.items.length ? <p className="text-[13px] text-dim">No changes yet.</p> : (
        <>
          <ul className="divide-y divide-line rounded-xl border border-line text-[13px]">
            {log.data.items.map((x) => (
              <li key={x.id} className="flex items-start gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <b>{MOVE_LABEL[x.kind]} {x.qty}</b>{x.number && <span className="text-dim"> · {x.number}</span>}
                  <span className="block text-xs text-faint">{fmtDateTime(x.at)}{x.byName ? ` · ${x.byName}` : ''}{x.note ? ` · ${x.note}` : ''}</span>
                </div>
                <span className="shrink-0 text-right text-xs tabular-nums text-dim">{x.stock} free<br />{x.reserved} promised</span>
              </li>
            ))}
          </ul>
          <Pagination page={page} pages={Math.max(1, Math.ceil(log.data.total / 30))} total={log.data.total} onPage={setPage} />
        </>
      )}
    </Sheet>
  )
}
