import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, KV, Pagination, SkeletonRows } from '@/components/ui/misc'
import { Table, th, type List } from '@/features/portal/ui'
import { ProductSearch, staffProducts } from '@/features/partners/trade'
import { SerialTextarea } from '@/features/billing/product/scan'
import { errMsg } from '@/features/shared'
import { TRANSFER_STATE, serialsIn, type Transfer, type WarehouseList } from './types'

const num = (n: number) => n.toLocaleString('en-IN')
const FILTERS = [{ value: 'open', label: 'Open' }, { value: '', label: 'All' }, { value: 'closed', label: 'Closed' }, { value: 'cancelled', label: 'Cancelled' }]
export const TransferBadge = ({ s }: { s: Transfer['state'] }) => <Badge tone={TRANSFER_STATE[s][1]}>{TRANSFER_STATE[s][0]}</Badge>

/** Transfers between the company's warehouses (5.6): asked for, approved and dispatched, received, shortages settled. */
export default function TransfersTab() {
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const [state, setState] = useState('open')
  const [page, setPage] = useState(1)
  const [making, setMaking] = useState(false)
  const open = sp.get('id')
  const setOpen = (id: string | null) => {
    const next = new URLSearchParams(sp)
    if (id) next.set('id', id)
    else next.delete('id')
    setSp(next, { replace: true })
  }
  const r = useQuery({ queryKey: ['warehouses', 'transfers', state, page], queryFn: () => get<List<Transfer>>(`/warehouses/transfers${qs({ state: state || undefined, page })}`), placeholderData: keepPreviousData })
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Transfers" value={state} onChange={(v) => { setState(v); setPage(1) }} options={FILTERS} />
        <span className="flex-1" />
        {can('inventory.adjust') && <Button onClick={() => setMaking(true)}><Plus className="h-4 w-4" /> New transfer</Button>}
      </div>
      {r.isError ? <ErrorState error={r.error} onRetry={() => r.refetch()} /> : !r.data ? <SkeletonRows rows={6} /> : !r.data.items.length ? <Empty title="No transfers here">A transfer moves stock from one of your warehouses to another. It is no sale: no points, no warranty.</Empty> : (
        <>
          <Table min={760} head={<tr><th className={th}>Transfer</th><th className={th}>From → to</th><th className={`${th} text-right`}>Units</th><th className={th}>Status</th><th className={th}>Asked by</th></tr>}>
            {r.data.items.map((t) => (
              <tr key={t.id} className="cursor-pointer border-t border-line hover:bg-hover" onClick={() => setOpen(t.id)}>
                <td className={th}><span className="font-semibold">{t.number}</span><span className="block text-xs text-dim">{fmtDate(t.requestedAt)}</span></td>
                <td className={th}>{t.from?.name} → {t.to?.name}</td>
                <td className={`${th} text-right tabular-nums`}>{num(t.units)}{t.lines.some((l) => l.short) && <span className="block text-xs text-bad">{num(t.lines.reduce((a, l) => a + l.short, 0))} short</span>}</td>
                <td className={th}><TransferBadge s={t.state} /></td>
                <td className={`${th} text-dim`}>{t.requestedByName}</td>
              </tr>
            ))}
          </Table>
          <Pagination page={r.data.page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
        </>
      )}
      {making && <NewTransfer onClose={() => setMaking(false)} onMade={(id) => { setMaking(false); setOpen(id) }} />}
      <TransferSheet id={open} onClose={() => setOpen(null)} />
    </div>
  )
}

type Row = { key: number; productId: string; name: string; qty: string; serials: string }
let k = 0

function NewTransfer({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['warehouses', 'list'], queryFn: () => get<WarehouseList>('/warehouses') })
  const active = list.data?.items.filter((w) => w.status === 'active') || []
  const [fromId, setFrom] = useState('')
  const [toId, setTo] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [note, setNote] = useState('')
  useEffect(() => {
    if (!fromId && active.length) setFrom(active.find((w) => w.main)?.id || active[0].id)
  }, [active, fromId])
  const set = (key: number, p: Partial<Row>) => setRows((rs) => rs.map((x) => (x.key === key ? { ...x, ...p } : x)))
  const make = useMutation({
    mutationFn: () => post<Transfer>('/warehouses/transfers', {
      fromId, toId, note,
      lines: rows.map((x) => {
        const serials = serialsIn(x.serials)
        return { productId: x.productId, qty: serials.length || Number(x.qty), ...(serials.length ? { serials } : {}) }
      }),
    }),
    onSuccess: (t) => { toast.success(`Transfer ${t.number} asked for`, { description: 'A supervisor approves and dispatches it.' }); qc.invalidateQueries({ queryKey: ['warehouses'] }); onMade(t.id) },
    onError: errMsg,
  })
  const bad = !fromId || !toId || fromId === toId || !rows.length || rows.some((x) => !(serialsIn(x.serials).length || Number(x.qty) > 0))
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="New transfer" description="Pick where the stock goes from and to, then the products. Scan or type serial numbers for serial-numbered goods." className="max-w-3xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={make.isPending} disabled={bad} onClick={() => make.mutate()}>Ask for the transfer</Button></>}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="From">
          <Select value={fromId} onChange={(e) => setFrom(e.target.value)}>
            {active.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        </Field>
        <Field label="To" error={fromId && fromId === toId ? 'Pick another warehouse' : undefined}>
          <Select value={toId} onChange={(e) => setTo(e.target.value)}>
            <option value="">Pick a warehouse</option>
            {active.filter((w) => w.id !== fromId).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        </Field>
      </div>
      <div className="mt-4 space-y-2">
        <ProductSearch
          search={staffProducts}
          onPick={(p) => setRows((rs) => (rs.some((x) => x.productId === p.id) ? rs : [...rs, { key: ++k, productId: p.id, name: p.name, qty: '1', serials: '' }]))}
          onScan={(p) => {
            // A barcode scanned again is one more unit; units with serial numbers are counted by their serials.
            const at = rows.find((x) => x.productId === p.id)
            if (at && serialsIn(at.serials).length) return void toast.info(`${p.name} is already listed: scan each unit's serial number into its row`)
            setRows((rs) => (rs.some((x) => x.productId === p.id) ? rs.map((x) => (x.productId === p.id ? { ...x, qty: String((Number(x.qty) || 0) + 1) } : x)) : [...rs, { key: ++k, productId: p.id, name: p.name, qty: '1', serials: '' }]))
          }}
        />
        {rows.map((x) => {
          const n = serialsIn(x.serials).length
          return (
            <div key={x.key} className="rounded-xl border border-line p-3">
              <div className="flex flex-wrap items-end gap-2">
                <span className="min-w-[12rem] flex-1 pb-2 font-semibold">{x.name}</span>
                <Field label="Units" className="w-24"><Input value={n ? String(n) : x.qty} disabled={n > 0} onChange={(e) => set(x.key, { qty: e.target.value.replace(/\D/g, '') })} inputMode="numeric" /></Field>
                <Button size="icon" variant="ghost" aria-label={`Remove ${x.name}`} onClick={() => setRows((rs) => rs.filter((y) => y.key !== x.key))}><Trash2 className="h-4 w-4" /></Button>
              </div>
              <Field label="Serial numbers" hint="One per line, or separated by spaces. The units are their count." className="mt-2">
                <SerialTextarea rows={2} value={x.serials} onValue={(v) => set(x.key, { serials: v })} placeholder="Scan here" />
              </Field>
            </div>
          )
        })}
      </div>
      <Field label="Note" className="mt-3"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why it moves" /></Field>
    </Dialog>
  )
}

function TransferSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const r = useQuery({ queryKey: ['warehouses', 'transfer', id], queryFn: () => get<Transfer>(`/warehouses/transfers/${id}`), enabled: !!id })
  const [step, setStep] = useState<'dispatch' | 'receive' | null>(null)
  const [settle, setSettle] = useState<{ productId: string; action: 'found' | 'write_off' } | null>(null)
  const done = (msg: string) => { toast.success(msg); qc.invalidateQueries({ queryKey: ['warehouses'] }) }
  const cancel = useMutation({ mutationFn: () => post(`/warehouses/transfers/${id}/cancel`, {}), onSuccess: () => done('Transfer cancelled'), onError: errMsg })
  const t = r.data
  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()} title={t ? `Transfer ${t.number}` : 'Transfer'} description={t ? `${t.from?.name} → ${t.to?.name}` : undefined} className="max-w-3xl"
      footer={t && (
        <div className="flex flex-wrap gap-2">
          {t.can.cancel && <Button variant="secondary" loading={cancel.isPending} onClick={async () => { if ((await confirm({ title: `Cancel ${t.number}?`, body: 'Nothing has moved yet.', confirm: 'Cancel it', danger: true })).ok) cancel.mutate() }}>Cancel transfer</Button>}
          <span className="flex-1" />
          {t.can.dispatch && <Button onClick={() => setStep('dispatch')}>Approve and dispatch</Button>}
          {t.can.receive && <Button onClick={() => setStep('receive')}>Confirm what arrived</Button>}
        </div>
      )}>
      {r.isError ? <ErrorState error={r.error} onRetry={() => r.refetch()} /> : !t ? <SkeletonRows rows={5} /> : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <KV k="Status" v={<TransferBadge s={t.state} />} />
            <KV k="Asked by" v={`${t.requestedByName}, ${fmtDate(t.requestedAt)}`} />
            <KV k="Dispatched" v={t.dispatchedAt ? `${t.dispatchedByName}, ${fmtDate(t.dispatchedAt)}${t.vehicle ? ` · ${t.vehicle}` : ''}` : '—'} />
            <KV k="Received" v={t.receivedAt ? `${t.receivedByName}, ${fmtDate(t.receivedAt)}` : '—'} />
          </div>
          {t.note && <p className="text-sm text-dim">{t.note}</p>}
          <Table min={620} head={<tr><th className={th}>Product</th><th className={`${th} text-right`}>Sent</th><th className={`${th} text-right`}>Received</th><th className={`${th} text-right`}>Short</th><th className={th} /></tr>}>
            {t.lines.map((l) => (
              <tr key={l.productId} className="border-t border-line align-top">
                <td className={th}>
                  <span className="font-semibold">{l.name}</span>
                  {l.serials.length > 0 && <span className="block text-xs text-dim">{l.serials.join(', ')}</span>}
                  {l.missingSerials.length > 0 && <span className="block text-xs text-bad">Not arrived: {l.missingSerials.join(', ')}</span>}
                  {(l.found > 0 || l.writtenOff > 0) && <span className="block text-xs text-dim">{[l.found && `${l.found} found later`, l.writtenOff && `${l.writtenOff} written off`].filter(Boolean).join(' · ')}</span>}
                </td>
                <td className={`${th} text-right tabular-nums`}>{num(l.qty)} {l.unit}</td>
                <td className={`${th} text-right tabular-nums`}>{t.receivedAt ? num(l.received) : '—'}</td>
                <td className={`${th} text-right tabular-nums ${l.short ? 'font-bold text-bad' : 'text-faint'}`}>{num(l.short)}</td>
                <td className={`${th} text-right`}>
                  {l.short > 0 && t.can.found && <Button size="sm" variant="secondary" onClick={() => setSettle({ productId: l.productId, action: 'found' })}>Found</Button>}
                  {l.short > 0 && t.can.writeOff && <Button size="sm" variant="ghost" className="ml-1" onClick={() => setSettle({ productId: l.productId, action: 'write_off' })}>Write off</Button>}
                </td>
              </tr>
            ))}
          </Table>
          {t.receiptNote && <p className="text-sm"><b>On receipt:</b> {t.receiptNote}</p>}
          <section>
            <h3 className="mb-2 text-sm font-bold">History</h3>
            <ul className="space-y-1 text-[13px]">{t.history.map((h, i) => <li key={i}><span className="text-dim">{fmtDateTime(h.at)} · {h.byName}</span> — {h.text}</li>)}</ul>
          </section>
          {step === 'dispatch' && <DispatchDialog t={t} onClose={() => setStep(null)} onDone={() => { setStep(null); done('Dispatched: it is on its way') }} />}
          {step === 'receive' && <ReceiveDialog t={t} onClose={() => setStep(null)} onDone={(short) => { setStep(null); done(short ? 'Received short: find or write off the rest' : 'Received in full') }} />}
          {settle && <SettleDialog t={t} {...settle} onClose={() => setSettle(null)} onDone={() => { setSettle(null); done(settle.action === 'found' ? 'Marked as found' : 'Written off') }} />}
        </div>
      )}
    </Sheet>
  )
}

function DispatchDialog({ t, onClose, onDone }: { t: Transfer; onClose: () => void; onDone: () => void }) {
  const [vehicle, setVehicle] = useState('')
  const [note, setNote] = useState('')
  const m = useMutation({ mutationFn: () => post(`/warehouses/transfers/${t.id}/dispatch`, { vehicle, note }), onSuccess: onDone, onError: errMsg })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Approve and dispatch ${t.number}`} description={`${num(t.units)} units leave ${t.from?.name} now and are on the way to ${t.to?.name}.`}
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button loading={m.isPending} onClick={() => m.mutate()}>Dispatch</Button></>}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Vehicle"><Input value={vehicle} onChange={(e) => setVehicle(e.target.value.toUpperCase())} placeholder="TN01AB1234" /></Field>
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Dialog>
  )
}

function ReceiveDialog({ t, onClose, onDone }: { t: Transfer; onClose: () => void; onDone: (short: boolean) => void }) {
  const [got, setGot] = useState<Record<string, string>>(() => Object.fromEntries(t.lines.map((l) => [l.productId, l.serials.length ? l.serials.join('\n') : String(l.qty)])))
  const [note, setNote] = useState('')
  const lines = t.lines.map((l) => (l.serials.length ? { productId: l.productId, serials: serialsIn(got[l.productId] || '') } : { productId: l.productId, received: Number(got[l.productId] || 0) }))
  const short = t.lines.some((l, i) => (lines[i].serials ? lines[i].serials!.length : lines[i].received!) < l.qty)
  const m = useMutation({ mutationFn: () => post(`/warehouses/transfers/${t.id}/receive`, { lines, note }), onSuccess: () => onDone(short), onError: errMsg })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`What arrived on ${t.number}`} description="Enter what arrived, or scan the serial numbers that did. What did not arrive stays short until found or written off." className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button loading={m.isPending} onClick={() => m.mutate()}>{short ? 'Received, some short' : 'Received in full'}</Button></>}>
      <div className="space-y-3">
        {t.lines.map((l) => (
          <div key={l.productId} className="rounded-xl border border-line p-3">
            <p className="font-semibold">{l.name} <span className="text-xs font-normal text-dim">{num(l.qty)} sent</span></p>
            {l.serials.length ? (
              <Field label="Serial numbers that arrived" hint={`${serialsIn(got[l.productId] || '').length} of ${l.qty}`} className="mt-2"><SerialTextarea rows={3} value={got[l.productId] || ''} onValue={(v) => setGot((g) => ({ ...g, [l.productId]: v }))} known={l.serials} /></Field>
            ) : (
              <Field label="Units that arrived" className="mt-2 w-32"><Input value={got[l.productId]} onChange={(e) => setGot((g) => ({ ...g, [l.productId]: e.target.value.replace(/\D/g, '') }))} inputMode="numeric" /></Field>
            )}
          </div>
        ))}
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="A box was open…" /></Field>
      </div>
    </Dialog>
  )
}

function SettleDialog({ t, productId, action, onClose, onDone }: { t: Transfer; productId: string; action: 'found' | 'write_off'; onClose: () => void; onDone: () => void }) {
  const l = t.lines.find((x) => x.productId === productId)!
  const [qty, setQty] = useState(String(l.short))
  const [serials, setSerials] = useState(l.missingSerials.join('\n'))
  const [reason, setReason] = useState('')
  const m = useMutation({
    mutationFn: () => post(`/warehouses/transfers/${t.id}/shortage`, { productId, action, reason, ...(l.serials.length ? { serials: serialsIn(serials) } : { qty: Number(qty) }) }),
    onSuccess: onDone, onError: errMsg,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={action === 'found' ? `Found: ${l.name}` : `Write off: ${l.name}`}
      description={action === 'found' ? `They arrived at ${t.to?.name} after all.` : 'Gone: they come off the stock as an adjustment.'}
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button variant={action === 'found' ? 'primary' : 'danger'} loading={m.isPending} disabled={action === 'write_off' && reason.trim().length < 2} onClick={() => m.mutate()}>{action === 'found' ? 'Mark as found' : 'Write off'}</Button></>}>
      <div className="space-y-3">
        {l.serials.length ? (
          <Field label="Serial numbers" hint={`Short: ${l.missingSerials.join(', ')}`}><SerialTextarea rows={3} value={serials} onValue={setSerials} known={l.serials} /></Field>
        ) : (
          <Field label="Units" hint={`${l.short} short`} className="w-32"><Input value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} inputMode="numeric" /></Field>
        )}
        {action === 'write_off' && <Field label="Why"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Broken in transit" /></Field>}
      </div>
    </Dialog>
  )
}
