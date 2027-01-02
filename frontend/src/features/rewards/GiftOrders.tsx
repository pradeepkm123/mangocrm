import { useEffect, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Box, Check, ExternalLink, Gift as GiftIcon, PackageCheck, Truck, X } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { cn, fmtDate, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { AddressFields, addressBody, addressLine, addressReady } from './address'
import { PartnerPick } from './kit'
import { ORDER_LABEL, ORDER_TONE, REASON_LABEL, pts, type Address, type Gift, type GiftCounts, type GiftOrder, type GiftReason, type MemberDetail, type OrderState } from './types'

const LIMIT = 20
type StateFilter = 'open' | 'to_dispatch' | OrderState | ''

/**
 * Gift orders: partners' redemptions of points and the company's direct gifts. Someone with
 * rewards.approve approves or rejects them (and cancels an approved one that cannot be sent); someone
 * with rewards.manage sends direct gifts, dispatches and marks them delivered.
 */
export default function GiftOrders() {
  const can = useCan()
  const [state, setState] = useState<StateFilter>('open')
  const [kind, setKind] = useState<'' | 'redemption' | 'direct'>('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(null)
  const [direct, setDirect] = useState(false)
  const list = useQuery({
    queryKey: ['rewards', 'orders', state, kind, page],
    queryFn: () => get<{ items: GiftOrder[]; total: number; counts: GiftCounts }>(`/rewards/orders${qs({ state: state || undefined, kind: kind || undefined, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const c = list.data?.counts
  const pick = (s: StateFilter, k: typeof kind = '') => { setState(s); setKind(k); setPage(1) }
  return (
    <div>
      {c && (
        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Chip label="Gift requests waiting" n={c.requests} alarm={c.requests > 0} on={state === 'requested' && kind === 'redemption'} onClick={() => pick('requested', 'redemption')} />
          <Chip label="Direct gifts to approve" n={c.direct} alarm={c.direct > 0} on={state === 'requested' && kind === 'direct'} onClick={() => pick('requested', 'direct')} />
          <Chip label="To dispatch" n={c.toDispatch} on={state === 'to_dispatch'} onClick={() => pick('to_dispatch')} />
          <Chip label="On the way" n={c.onTheWay} on={state === 'dispatched'} onClick={() => pick('dispatched')} />
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select className="w-52" aria-label="State" value={state} onChange={(e) => pick(e.target.value as StateFilter, kind)}>
          <option value="open">Open (not delivered yet)</option>
          <option value="to_dispatch">To dispatch (approved or packed)</option>
          {(Object.keys(ORDER_LABEL) as OrderState[]).map((s) => <option key={s} value={s}>{ORDER_LABEL[s]}</option>)}
          <option value="">All</option>
        </Select>
        <Segmented label="Kind" value={kind} onChange={(k) => pick(state, k)} options={[{ value: '', label: 'All' }, { value: 'redemption', label: 'Redemptions' }, { value: 'direct', label: 'Direct gifts' }]} />
        <span className="flex-1" />
        {can('rewards.manage') && <Button size="sm" onClick={() => setDirect(true)}><GiftIcon className="h-4 w-4" /> Send a direct gift</Button>}
      </div>
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data ? <SkeletonRows /> : !list.data.items.length ? (
        <Empty title="No gift orders here">Partners ask for gifts with their points in the portal; direct gifts are sent from here.</Empty>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {list.data.items.map((o) => (
              <li key={o.id}>
                <button type="button" className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-hover" onClick={() => setOpen(o.id)}>
                  <Thumb o={o} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="text-[13.5px]">{o.name}{o.qty > 1 ? ` ×${o.qty}` : ''}</b>
                      <Badge tone={ORDER_TONE[o.state]}>{ORDER_LABEL[o.state]}</Badge>
                      {o.kind === 'direct' && <Badge>{o.reason ? REASON_LABEL[o.reason] : 'Direct gift'}</Badge>}
                    </div>
                    <p className="truncate text-xs text-dim">{o.number} · {o.partner?.name} · {fmtDate(o.createdAt)}</p>
                  </div>
                  <span className="shrink-0 text-right text-[13px] tabular-nums">{o.kind === 'redemption' ? `${pts(o.points)} points` : 'No points'}</span>
                </button>
              </li>
            ))}
          </ul>
          <Pagination page={page} pages={Math.max(1, Math.ceil(list.data.total / LIMIT))} total={list.data.total} onPage={setPage} />
        </>
      )}
      <OrderSheet id={open} onClose={() => setOpen(null)} />
      {direct && <DirectGift onClose={() => setDirect(false)} />}
    </div>
  )
}

function Chip({ label, n, on, alarm, onClick }: { label: string; n: number; on: boolean; alarm?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={cn('rounded-2xl border px-3 py-2.5 text-left transition', on ? 'border-accent bg-tint' : 'border-line bg-surface hover:border-edge')}>
      <small className="block truncate text-[11.5px] font-bold text-dim">{label}</small>
      <b className={cn('text-[20px] font-extrabold tabular-nums', alarm && 'text-warn')}>{n.toLocaleString('en-IN')}</b>
    </button>
  )
}

export function Thumb({ o }: { o: { photo: GiftOrder['photo']; name: string } }) {
  return o.photo
    ? <img src={o.photo.url} alt="" className="h-10 w-10 shrink-0 rounded-xl border border-line object-cover" loading="lazy" />
    : <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-s2 text-faint" aria-hidden><GiftIcon className="h-4 w-4" /></span>
}

function OrderSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [sending, setSending] = useState(false)
  const o = useQuery({ queryKey: ['rewards', 'order', id], queryFn: () => get<GiftOrder>(`/rewards/orders/${id}`), enabled: !!id })
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => post<GiftOrder>(`/rewards/orders/${id}/${path}`, body || {}),
    onSuccess: (r) => {
      toast.success(`${r.number}: ${ORDER_LABEL[r.state].toLowerCase()}`)
      qc.setQueryData(['rewards', 'order', id], r)
      qc.invalidateQueries({ queryKey: ['rewards'] })
      qc.invalidateQueries({ queryKey: ['dashboard', 'network'] })
    },
    onError: (e) => errMsg(e),
  })
  const v = o.data
  const withReason = async (path: 'reject' | 'cancel') => {
    const r = await confirm({
      title: path === 'reject' ? `Reject ${v?.number}?` : `Cancel ${v?.number}?`,
      body: v?.kind === 'redemption' ? `The partner's ${pts(v.points)} points go back to it${v.gift ? ', and the gift back to the stock' : ''}. It sees the reason.` : v?.gift ? 'The gift goes back to the stock.' : undefined,
      confirm: path === 'reject' ? 'Reject' : 'Cancel the order',
      danger: true,
      reason: { label: 'Why (the partner sees it)', required: true },
    })
    if (!r.ok) return
    if ((r.reason || '').trim().length < 3) return toast.error('Say why, in a few words')
    act.mutate({ path, body: { reason: r.reason } })
  }
  const busy = act.isPending
  return (
    <Sheet open={!!id} onOpenChange={(x) => !x && onClose()} title={v ? `${v.number} · ${v.name}${v.qty > 1 ? ` ×${v.qty}` : ''}` : 'Gift order'} description={v ? `${v.kind === 'redemption' ? 'Redemption' : `Direct gift${v.reason ? ` · ${REASON_LABEL[v.reason]}` : ''}`} · ${v.partner?.name}` : undefined}>
      {o.error ? <ErrorState error={o.error} onRetry={() => o.refetch()} /> : !v ? <SkeletonRows /> : (
        <div className="grid gap-4 text-[13px]">
          <div className="flex items-start gap-3">
            {v.photo ? <img src={v.photo.url} alt="" className="h-20 w-20 rounded-2xl border border-line object-cover" /> : <Thumb o={v} />}
            <div className="grid gap-1">
              <Badge tone={ORDER_TONE[v.state]}>{ORDER_LABEL[v.state]}</Badge>
              <span className="text-dim">{v.kind === 'redemption' ? `${pts(v.points)} points (${pts(v.pointsEach)} each)` : 'Sent without points'}</span>
              {v.note && <span className="text-dim">Note: {v.note}</span>}
              {v.decisionNote && <span className="text-bad">Why: {v.decisionNote}</span>}
            </div>
          </div>
          <div>
            <p className="mb-1 text-xs font-bold text-faint">Deliver to</p>
            <p>{addressLine(v.address) || '—'}</p>
          </div>
          {(v.carrier || v.tracking) && (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span><span className="text-faint">Sent by </span>{[v.carrier, v.tracking && `tracking ${v.tracking}`].filter(Boolean).join(', ')}</span>
              {v.track && (
                <a href={v.track.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-bold text-accent hover:underline">
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden /> {v.track.label}
                </a>
              )}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {v.state === 'requested' && can('rewards.approve') && (
              <>
                <Button size="sm" onClick={() => act.mutate({ path: 'approve' })} loading={busy && act.variables?.path === 'approve'}><Check className="h-4 w-4" /> Approve</Button>
                <Button size="sm" variant="secondary" onClick={() => withReason('reject')} disabled={busy}><X className="h-4 w-4" /> Reject</Button>
              </>
            )}
            {/* Packing is a step of its own, but optional: an approved gift can be dispatched at once. A gift sent with a sale is packed with the shipment. */}
            {v.state === 'approved' && v.reason !== 'purchase' && can('rewards.manage') && (
              <Button size="sm" variant="secondary" onClick={() => act.mutate({ path: 'pack' })} loading={busy && act.variables?.path === 'pack'} disabled={busy}><Box className="h-4 w-4" /> Mark packed</Button>
            )}
            {(v.state === 'approved' || v.state === 'packed') && can('rewards.manage') && <Button size="sm" onClick={() => setSending(true)} disabled={busy}><Truck className="h-4 w-4" /> Dispatch</Button>}
            {(v.state === 'approved' || v.state === 'packed') && can('rewards.approve') && <Button size="sm" variant="ghost" onClick={() => withReason('cancel')} disabled={busy}>Cancel order</Button>}
            {v.state === 'dispatched' && can('rewards.manage') && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={async () => { if ((await confirm({ title: `Mark ${v.number} delivered?`, body: 'Do this when the partner has it but has not confirmed it in its portal.', confirm: 'Delivered' })).ok) act.mutate({ path: 'deliver' }) }}>
                <PackageCheck className="h-4 w-4" /> Mark delivered
              </Button>
            )}
          </div>
          <div>
            <p className="mb-1.5 text-xs font-bold text-faint">History</p>
            <ol className="grid gap-1.5">
              {v.history.map((h, i) => (
                <li key={i} className="flex gap-2">
                  <span className="w-32 shrink-0 text-xs text-faint">{fmtDateTime(h.at)}</span>
                  <span>{h.text}{h.byName ? <span className="text-faint"> · {h.byName}{h.by === 'partner' ? ' (partner)' : ''}</span> : null}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
      {sending && v && <DispatchDialog onClose={() => setSending(false)} onSend={(body) => act.mutate({ path: 'dispatch', body }, { onSuccess: () => setSending(false) })} busy={busy} />}
    </Sheet>
  )
}

function DispatchDialog({ onClose, onSend, busy }: { onClose: () => void; onSend: (b: { carrier?: string; tracking?: string; note?: string }) => void; busy: boolean }) {
  const [carrier, setCarrier] = useState('')
  const [tracking, setTracking] = useState('')
  const [note, setNote] = useState('')
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()} title="Dispatch the gift" description="The partner is told it is on its way, with the carrier and tracking number."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => onSend({ carrier: carrier.trim() || undefined, tracking: tracking.trim() || undefined, note: note.trim() || undefined })}>Dispatch</Button></>}>
      <div className="grid gap-3">
        <Field label="Carrier (optional)"><Input value={carrier} onChange={(e) => setCarrier(e.target.value)} maxLength={80} placeholder="DTDC, Blue Dart, hand delivery…" /></Field>
        <Field label="Tracking number (optional)" hint="For Blue Dart, Delhivery, DTDC, India Post, Xpressbees, FedEx, DHL and UPS the order gets a link to the courier's own tracking page; for any other carrier the number is shown as text."><Input value={tracking} onChange={(e) => setTracking(e.target.value)} maxLength={80} /></Field>
        <Field label="Note (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={2} /></Field>
      </div>
    </Dialog>
  )
}

/** A gift without points: from the gift stock or a named item, for an occasion; it waits for approval. */
function DirectGift({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const [partner, setPartner] = useState<{ id: string; name: string }[]>([])
  const [from, setFrom] = useState<'stock' | 'item'>('stock')
  const [giftId, setGiftId] = useState('')
  const [itemName, setItemName] = useState('')
  const [qty, setQty] = useState('1')
  const [reason, setReason] = useState<GiftReason>('festival')
  const [note, setNote] = useState('')
  const [address, setAddress] = useState<Address | null>(null)
  const pid = partner[0]?.id
  const stock = useQuery({ queryKey: ['rewards', 'gifts', 'all'], queryFn: () => get<{ items: Gift[] }>('/rewards/gifts?limit=100'), staleTime: 30_000 })
  // The partner's own address, filled in once for each partner chosen; then it is the form's.
  const member = useQuery({ queryKey: ['rewards', 'member', pid], queryFn: () => get<MemberDetail>(`/rewards/members/${pid}`), enabled: !!pid })
  const [filledFor, setFilledFor] = useState<string | null>(null)
  useEffect(() => {
    if (pid && member.data && filledFor !== pid) {
      setAddress(member.data.address)
      setFilledFor(pid)
    }
  }, [pid, member.data, filledFor])
  const gift = stock.data?.items.find((g) => g.id === giftId)
  const n = Math.floor(Number(qty) || 0)
  const ok = !!pid && n >= 1 && (from === 'stock' ? !!gift && n <= gift.stock : itemName.trim().length >= 2) && !!address && addressReady(address)
  const m = useMutation({
    mutationFn: () => post<GiftOrder>('/rewards/direct-gifts', {
      partnerId: pid, ...(from === 'stock' ? { giftId } : { itemName: itemName.trim() }), qty: n, reason, note: note.trim() || undefined, address: address ? addressBody(address) : undefined,
    }),
    onSuccess: (r) => { toast.success(`${r.number} is waiting for approval`); qc.invalidateQueries({ queryKey: ['rewards'] }); onClose() },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()} title="Send a direct gift" description="No points are used. It is sent once someone with approval rights approves it." className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!ok}>Ask for approval</Button></>}>
      <div className="grid gap-3">
        <PartnerPick label="Distributor or dealer" value={partner} onChange={(v) => { setPartner(v); if (!v.length) { setAddress(null); setFilledFor(null) } }} />
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Occasion">
            <Select value={reason} onChange={(e) => setReason(e.target.value as GiftReason)}>
              {(Object.keys(REASON_LABEL) as GiftReason[]).filter((r) => r !== 'purchase').map((r) => <option key={r} value={r}>{REASON_LABEL[r]}</option>)}
            </Select>
          </Field>
          <Field label="What">
            <Segmented label="What" value={from} onChange={setFrom} options={[{ value: 'stock', label: 'From the gift stock' }, { value: 'item', label: 'A named item' }]} />
          </Field>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {from === 'stock' ? (
            <Field label="Gift" className="min-w-[240px] flex-1">
              <Select value={giftId} onChange={(e) => setGiftId(e.target.value)}>
                <option value="">Choose a gift</option>
                {(stock.data?.items || []).map((g) => <option key={g.id} value={g.id} disabled={g.stock < 1}>{g.name} · {g.stock} free{g.active ? '' : ' · not in the catalogue'}</option>)}
              </Select>
            </Field>
          ) : (
            <Field label="Item" className="min-w-[240px] flex-1"><Input value={itemName} onChange={(e) => setItemName(e.target.value)} maxLength={120} placeholder="Diwali sweets box" /></Field>
          )}
          <Field label="How many" className="w-28" error={gift && n > gift.stock ? `${gift.stock} free` : undefined}><Input type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
        </div>
        <Field label="Note (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} /></Field>
        {address ? (
          <div>
            <p className="mb-1.5 text-[13px] font-bold">Deliver to</p>
            <AddressFields value={address} onChange={setAddress} />
          </div>
        ) : pid ? <SkeletonRows /> : null}
      </div>
    </Dialog>
  )
}
