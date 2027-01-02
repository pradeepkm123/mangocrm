import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ExternalLink, Gift as GiftIcon, Lock } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { AddressFields, addressBody, addressLine, addressReady } from '@/features/rewards/address'
import { ORDER_TONE, PORTAL_ORDER_LABEL, REASON_LABEL, pts, type Address, type GiftOrder, type PortalCatalogue, type PortalGift } from '@/features/rewards/types'
import { Can, type List } from '../ui'

const fail = (e: unknown) => toast.error((e as Error).message)
const LIMIT = 20

function Picture({ photo, className = 'h-28' }: { photo: PortalGift['photo']; className?: string }) {
  return photo
    ? <img src={photo.url} alt="" className={`${className} w-full rounded-xl border border-line object-cover`} loading="lazy" />
    : <span className={`${className} grid w-full place-items-center rounded-xl bg-s2 text-faint`} aria-hidden><GiftIcon className="h-7 w-7" /></span>
}

/** The gifts this partner can ask for, with the points it still needs for each. `frozen`: the company froze its rewards, so nothing can be asked for. */
export function GiftShop({ onAsked, frozen }: { onAsked: () => void; frozen?: boolean }) {
  const c = useQuery({ queryKey: ['portal', 'rewards', 'gifts'], queryFn: () => get<PortalCatalogue>('/portal/rewards/gifts') })
  const [pick, setPick] = useState<PortalGift | null>(null)
  if (c.error) return <ErrorState error={c.error} onRetry={() => c.refetch()} />
  if (!c.data) return <SkeletonRows />
  const v = c.data
  if (!v.items.length) return <Empty title="No gifts yet">The company has not added gifts for you yet.</Empty>
  return (
    <>
      {!v.enabled && <p className="mb-3 rounded-2xl bg-warn-d px-4 py-3 text-[13px] text-warn">The rewards programme is paused: gifts cannot be asked for now.</p>}
      {frozen && <p className="mb-3 rounded-2xl bg-warn-d px-4 py-3 text-[13px] text-warn">Your rewards are frozen: gifts cannot be asked for now.</p>}
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {v.items.map((g) => {
          const out = g.stock < 1
          return (
            <li key={g.id} className="flex flex-col rounded-panel border border-card-line bg-surface p-3 shadow-panel">
              <Picture photo={g.photo} />
              <b className="mt-2 text-[14px]">{g.name}</b>
              {g.description && <p className="text-[12.5px] text-dim">{g.description}</p>}
              <p className="mt-1 text-[14px] font-extrabold text-accent">{pts(g.points)} points</p>
              <p className="text-xs text-faint">
                {g.lockedTo ? `For ${g.lockedTo} members and above` : out ? 'Out of stock' : g.needed > 0 ? `${pts(g.needed)} more points needed` : g.stock <= 5 ? `Only ${g.stock} left` : 'You have the points'}
                {g.to ? ` · until ${fmtDate(g.to)}` : ''}
              </p>
              <div className="mt-auto pt-2">
                {g.lockedTo
                  ? <Badge><Lock className="h-3 w-3" /> {g.lockedTo}</Badge>
                  : <Can perm="rewards.manage"><Button size="sm" disabled={frozen || !v.enabled || out || g.needed > 0} onClick={() => setPick(g)}>Ask for it</Button></Can>}
              </div>
            </li>
          )
        })}
      </ul>
      {pick && <Redeem gift={pick} available={v.available} address={v.address} onClose={() => setPick(null)} onDone={() => { setPick(null); onAsked() }} />}
    </>
  )
}

function Redeem({ gift, available, address: start, onClose, onDone }: { gift: PortalGift; available: number; address: Address; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient()
  const most = Math.max(1, Math.min(20, gift.stock, Math.floor(available / gift.points)))
  const [qty, setQty] = useState('1')
  const [address, setAddress] = useState<Address>(start)
  const n = Math.floor(Number(qty) || 0)
  const ok = n >= 1 && n <= most && addressReady(address)
  const m = useMutation({
    mutationFn: () => post<GiftOrder>(`/portal/rewards/gifts/${gift.id}/redeem`, { qty: n, address: addressBody(address) }),
    onSuccess: (o) => {
      toast.success(`${o.number}: asked for. The company will approve it.`)
      qc.invalidateQueries({ queryKey: ['portal', 'rewards'] })
      onDone()
    },
    onError: fail,
  })
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()} title={`Ask for ${gift.name}`} description={`${pts(gift.points * Math.max(1, n))} points are held for it until the company decides; they come back if it is not approved.`} className="max-w-xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!ok}>Ask for it</Button></>}>
      <div className="grid gap-3">
        <Field label="How many" className="w-28" hint={`Up to ${most}`} error={n > most ? `Up to ${most}` : undefined}><Input type="number" min={1} max={most} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
        <div>
          <p className="mb-1.5 text-[13px] font-bold">Send it to</p>
          <AddressFields value={address} onChange={setAddress} />
        </div>
      </div>
    </Dialog>
  )
}

/** The partner's gift orders: its requests and the gifts the company sends it. */
export function MyGiftOrders() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [page, setPage] = useState(1)
  const [receiving, setReceiving] = useState<GiftOrder | null>(null)
  const list = useQuery({ queryKey: ['portal', 'rewards', 'orders', page], queryFn: () => get<List<GiftOrder>>(`/portal/rewards/orders${qs({ page, limit: LIMIT })}`), placeholderData: keepPreviousData })
  const cancel = useMutation({
    mutationFn: (id: string) => post<GiftOrder>(`/portal/rewards/orders/${id}/cancel`),
    onSuccess: (o) => { toast.success(`${o.number} cancelled: your points are back`); qc.invalidateQueries({ queryKey: ['portal', 'rewards'] }) },
    onError: fail,
  })
  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />
  if (!list.data) return <SkeletonRows />
  if (!list.data.items.length) return <Empty title="No gift orders yet">Gifts you ask for, and gifts the company sends you, show here.</Empty>
  return (
    <>
      <ul className="grid gap-3">
        {list.data.items.map((o) => (
          <li key={o.id}>
            <Panel>
              <div className="flex flex-wrap items-start gap-3">
                <div className="w-16 shrink-0"><Picture photo={o.photo} className="h-16" /></div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <b className="text-[14px]">{o.name}{o.qty > 1 ? ` ×${o.qty}` : ''}</b>
                    <Badge tone={ORDER_TONE[o.state]}>{PORTAL_ORDER_LABEL[o.state]}</Badge>
                    {o.kind === 'direct' && <Badge tone="accent">{o.reason === 'purchase' ? 'A gift with your purchase' : `${o.reason ? `${REASON_LABEL[o.reason]} gift` : 'A gift'} from the company`}</Badge>}
                  </div>
                  <p className="text-xs text-dim">{o.number} · {fmtDate(o.createdAt)}{o.kind === 'redemption' ? ` · ${pts(o.points)} points` : ''}</p>
                  {o.decisionNote && <p className="mt-0.5 text-xs text-bad">{o.decisionNote}</p>}
                  {(o.carrier || o.tracking) && (
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-dim">
                      <span>Sent{o.carrier ? ` by ${o.carrier}` : ''}{o.tracking ? `, tracking ${o.tracking}` : ''}</span>
                      {o.track && (
                        <a href={o.track.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-bold text-accent hover:underline">
                          <ExternalLink className="h-3 w-3" aria-hidden /> {o.track.label}
                        </a>
                      )}
                    </p>
                  )}
                  <p className="mt-0.5 text-xs text-faint">To {addressLine(o.address) || '—'}</p>
                  <details className="mt-1 text-xs">
                    <summary className="cursor-pointer text-faint">History</summary>
                    <ol className="mt-1 grid gap-0.5">
                      {o.history.map((h, i) => <li key={i}><span className="text-faint">{fmtDateTime(h.at)}</span> · {h.text}{h.by === 'partner' && h.byName ? ` (${h.byName})` : ''}</li>)}
                    </ol>
                  </details>
                </div>
                <Can perm="rewards.manage"><div className="flex gap-2">
                  {o.canCancel && (
                    <Button size="sm" variant="ghost" loading={cancel.isPending && cancel.variables === o.id}
                      onClick={async () => { if ((await confirm({ title: `Cancel ${o.number}?`, body: `Your ${pts(o.points)} points come back.`, confirm: 'Cancel the request', danger: true })).ok) cancel.mutate(o.id) }}>
                      Cancel
                    </Button>
                  )}
                  {o.canConfirm && <Button size="sm" onClick={() => setReceiving(o)}>I received it</Button>}
                </div></Can>
              </div>
            </Panel>
          </li>
        ))}
      </ul>
      <Pagination page={page} pages={Math.max(1, Math.ceil(list.data.total / LIMIT))} total={list.data.total} onPage={setPage} />
      {receiving && <Received o={receiving} onClose={() => setReceiving(null)} />}
    </>
  )
}

function Received({ o, onClose }: { o: GiftOrder; onClose: () => void }) {
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  const m = useMutation({
    mutationFn: () => post<GiftOrder>(`/portal/rewards/orders/${o.id}/delivered`, { note: note.trim() || undefined }),
    onSuccess: () => { toast.success('Thank you: marked as received'); qc.invalidateQueries({ queryKey: ['portal', 'rewards', 'orders'] }); onClose() },
    onError: fail,
  })
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()} title={`Received ${o.name}?`} description={o.number}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending}>Yes, received</Button></>}>
      <Field label="Note (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} rows={2} placeholder="Arrived in good shape" /></Field>
    </Dialog>
  )
}
