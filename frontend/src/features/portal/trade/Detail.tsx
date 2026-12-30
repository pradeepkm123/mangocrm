import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FileDown, MessagesSquare, PackageCheck, PackageX, Truck, Undo2, X } from 'lucide-react'
import { ApiError, get, post } from '@/lib/api'
import { cn, fmtDate, fmtDateTime, ymd } from '@/lib/utils'
import { openPdf } from '@/features/billing/kit'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import type { TransferView } from '@/features/partners/trade'
import { Back, Can, ReturnBadge, Row, StateBadge, Table, money, serialsOf, th } from '../ui'
import { MessageAbout, type To } from '@/features/messages/Inbox'
import { usePortalSource } from '../Messages'

const fail = (e: unknown) => toast.error((e as Error).message)

/** Courier, docket and challan of a shipment, then it is on its way (stock leaves the seller). */
export function DispatchDialog({ path, number, open, onOpenChange, onDone }: { path: string; number: string; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [v, setV] = useState({ courier: '', docket: '', challanNo: '', vehicle: '', expectedAt: '', note: '' })
  useEffect(() => {
    if (open) setV({ courier: '', docket: '', challanNo: '', vehicle: '', expectedAt: '', note: '' })
  }, [open])
  const m = useMutation({
    mutationFn: () => post(path, Object.fromEntries(Object.entries({ ...v, expectedAt: v.expectedAt ? new Date(`${v.expectedAt}T12:00:00+05:30`).toISOString() : '' }).filter(([, x]) => x !== ''))),
    onSuccess: () => {
      toast.success(`${number} dispatched`)
      onOpenChange(false)
      onDone()
    },
    onError: fail,
  })
  const s = (key: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [key]: e.target.value })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Dispatch ${number}`}
      description="The goods leave your stock and show as on the way to the buyer, who marks them received."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={m.isPending} onClick={() => m.mutate()}>
            <Truck className="h-4 w-4" /> Dispatch
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Courier or transport">
          <Input value={v.courier} onChange={s('courier')} maxLength={80} autoFocus />
        </Field>
        <Field label="Docket / LR no.">
          <Input value={v.docket} onChange={s('docket')} maxLength={60} />
        </Field>
        <Field label="Challan no.">
          <Input value={v.challanNo} onChange={s('challanNo')} maxLength={60} />
        </Field>
        <Field label="Vehicle no.">
          <Input value={v.vehicle} onChange={s('vehicle')} maxLength={30} />
        </Field>
        <Field label="Expected on">
          <Input type="date" value={v.expectedAt} min={ymd()} onChange={s('expectedAt')} />
        </Field>
        <Field label="Note">
          <Input value={v.note} onChange={s('note')} maxLength={300} />
        </Field>
      </div>
    </Dialog>
  )
}

/** The buyer marks a shipment received; scanning its serial numbers checks every unit arrived. */
function ReceiveDialog({ t, open, onOpenChange, onDone }: { t: TransferView; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  useEffect(() => {
    if (open) {
      setText('')
      setProblem('')
    }
  }, [open])
  const expected = t.lines.reduce((a, l) => a + l.serials.length, 0)
  const scanned = serialsOf(text)
  const m = useMutation({
    mutationFn: () => post(`/portal/trade/transfers/${t.id}/receive`, scanned.length ? { serials: scanned } : {}),
    onSuccess: () => {
      toast.success(`${t.number} received into your stock`)
      onOpenChange(false)
      onDone()
    },
    onError: (e) => (e instanceof ApiError && e.code === 'SERIAL_MISMATCH' ? setProblem(e.message) : fail(e)),
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Receive ${t.number}`}
      description={`${t.items} item${t.items === 1 ? '' : 's'} from ${t.seller.name}. They go into your stock when you confirm.`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={m.isPending} onClick={() => m.mutate()}>
            <PackageCheck className="h-4 w-4" /> {scanned.length ? 'Check and receive' : 'Receive'}
          </Button>
        </>
      }
    >
      {expected > 0 ? (
        <Field label={`Scan the serial numbers to check them (${scanned.length} of ${expected})`} hint="Optional. Leave it empty to receive without checking." error={problem || undefined}>
          <Textarea rows={6} value={text} onChange={(e) => { setText(e.target.value); setProblem('') }} className="font-mono text-[12.5px]" autoFocus />
        </Field>
      ) : (
        <p className="text-[13.5px] text-dim">These goods have no serial numbers. Count them, then receive.</p>
      )}
    </Dialog>
  )
}

/** The buyer asks to send goods back against a purchase it received (the seller decides). */
function ReturnDialog({ t, open, onOpenChange, onDone }: { t: TransferView; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [rows, setRows] = useState<Record<string, { qty: string; serials: string }>>({})
  const [reason, setReason] = useState('')
  useEffect(() => {
    if (open) {
      setRows({})
      setReason('')
    }
  }, [open])
  const lines = t.lines
    .map((l) => ({ l, r: rows[l.productId] || { qty: '', serials: '' } }))
    .filter(({ r }) => Number(r.qty) > 0)
    .map(({ l, r }) => ({ productId: l.productId, qty: Number(r.qty), ...(l.serials.length ? { serials: serialsOf(r.serials) } : {}) }))
  const m = useMutation({
    mutationFn: () => post('/portal/trade/returns', { transferId: t.id, lines, reason }),
    onSuccess: () => {
      toast.success(`Return asked from ${t.seller.name}`)
      onOpenChange(false)
      onDone()
    },
    onError: fail,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-2xl"
      title={`Return goods from ${t.number}`}
      description={`${t.seller.name} decides. When accepted, the goods leave your stock and their value is credited to you.`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!lines.length || reason.trim().length < 2} loading={m.isPending} onClick={() => m.mutate()}>
            <Undo2 className="h-4 w-4" /> Ask to return
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        {t.lines.map((l) => {
          const r = rows[l.productId] || { qty: '', serials: '' }
          return (
            <div key={l.productId} className="rounded-xl border border-line p-3">
              <div className="flex items-end gap-3">
                <p className="min-w-0 flex-1 truncate text-[13.5px] font-bold">
                  {l.name} <span className="text-xs font-normal text-dim">· bought {l.qty} at {money(l.rate)}</span>
                </p>
                <label className="w-24 text-xs font-bold text-dim">
                  Return
                  <Input inputMode="numeric" value={r.qty} onChange={(e) => setRows({ ...rows, [l.productId]: { ...r, qty: e.target.value.replace(/[^0-9]/g, '').slice(0, 5) } })} aria-label={`Quantity of ${l.name} to return`} />
                </label>
              </div>
              {l.serials.length > 0 && Number(r.qty) > 0 && (
                <Textarea rows={2} className="mt-2 font-mono text-[12.5px]" placeholder="Serial numbers of the units you send back, one per unit" value={r.serials} onChange={(e) => setRows({ ...rows, [l.productId]: { ...r, serials: e.target.value } })} aria-label={`Serial numbers of ${l.name} to return`} />
              )}
            </div>
          )
        })}
        <Field label="Why are they coming back?">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </Field>
      </div>
    </Dialog>
  )
}

/** The body of a sale: what was sent, the shipment, the money and returns. Used by the portal and staff. */
export function TransferBody({ t }: { t: TransferView }) {
  const sh = t.shipment
  const discounted = t.lines.some((l) => l.discount > 0)
  return (
    <>
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Bill" className="lg:col-span-2">
          <dl className="grid gap-4 sm:grid-cols-3">
            <KV k="From" v={t.seller.name} />
            <KV k="To" v={t.buyer.name} />
            <KV k="Date" v={fmtDate(t.date)} />
            <KV k="Pay by" v={t.dueDate ? fmtDate(t.dueDate) : ''} />
            {t.invoice && <KV k="Company invoice" v={`${t.invoice.number} · ${t.invoice.status}`} />}
            {t.note && <KV k="Note" v={t.note} />}
          </dl>
          {t.coupon && (
            <p className="mt-3 rounded-lg bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] px-3 py-2 text-xs">
              Coupon <b className="font-mono">{t.coupon.code}</b>{t.coupon.name ? ` (${t.coupon.name})` : ''}: <b className="tabular-nums">{money(t.coupon.discount)}</b> off before GST
            </p>
          )}
          {t.creditOverride && <p className="mt-3 rounded-lg bg-[color-mix(in_srgb,var(--warn)_12%,transparent)] px-3 py-2 text-xs font-semibold text-warn">Sold beyond the credit terms on {fmtDate(t.creditOverride.at)}: {t.creditOverride.reason}</p>}
        </Panel>
        <Panel title="Amounts">
          <dl className="space-y-1.5 text-[13.5px]">
            {t.coupon && <Row k={`Coupon ${t.coupon.code}`} v={-t.coupon.discount} />}
            <Row k="Taxable value" v={t.taxable} />
            <Row k="GST" v={t.tax} />
            <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold">
              <dt>Total</dt>
              <dd className="tabular-nums">{money(t.total)}</dd>
            </div>
            <Row k="Paid" v={t.paid} />
            {t.credited > 0 && <Row k="Returns credited" v={t.credited} />}
            <div className="flex justify-between font-bold">
              <dt>Balance</dt>
              <dd className={cn('tabular-nums', t.balance > 0 && (t.overdue ? 'text-bad' : 'text-warn'))}>{money(t.balance)}</dd>
            </div>
          </dl>
        </Panel>
      </div>
      <Panel title="Shipment" className="mt-4">
        <ol className="grid gap-3 sm:grid-cols-3">
          {[
            ['Billed and packed', t.date, true],
            ['Dispatched', sh.dispatchedAt, !!sh.dispatchedAt],
            ['Received', sh.receivedAt, !!sh.receivedAt],
          ].map(([label, at, done]) => (
            <li key={String(label)} className={cn('rounded-xl border px-3 py-2.5', done ? 'border-[color-mix(in_srgb,var(--ok)_40%,transparent)] bg-[color-mix(in_srgb,var(--ok)_8%,transparent)]' : 'border-line')}>
              <p className="text-xs font-bold uppercase tracking-wider text-faint">{String(label)}</p>
              <p className="mt-0.5 text-[13.5px] font-semibold">{done && at ? fmtDateTime(String(at)) : t.state === 'cancelled' ? 'Cancelled' : 'Not yet'}</p>
            </li>
          ))}
        </ol>
        {(sh.courier || sh.docket || sh.challanNo || sh.vehicle || sh.expectedAt || sh.note) && (
          <dl className="mt-4 grid gap-4 sm:grid-cols-3">
            <KV k="Courier" v={sh.courier} />
            <KV k="Docket" v={sh.docket} />
            <KV k="Challan" v={sh.challanNo} />
            <KV k="Vehicle" v={sh.vehicle} />
            <KV k="Expected" v={sh.expectedAt ? fmtDate(sh.expectedAt) : ''} />
            <KV k="Note" v={sh.note} />
          </dl>
        )}
      </Panel>
      <Panel title="Items" className="mt-4">
        <Table
          min={640}
          head={
            <tr>
              <th className={th}>Item</th>
              <th className={`${th} text-right`}>Qty</th>
              <th className={`${th} text-right`}>Rate</th>
              {discounted && <th className={`${th} text-right`}>Discount</th>}
              <th className={`${th} text-right`}>GST</th>
              <th className={`${th} text-right`}>Amount</th>
            </tr>
          }
        >
          {t.lines.map((l) => (
            <tr key={l.productId} className="border-t border-line align-top">
              <td className={th}>
                <b>{l.name}</b>
                {l.hsn && <span className="text-xs text-faint"> · HSN {l.hsn}</span>}
                {l.serials.length > 0 && <span className="mt-1 block font-mono text-[11.5px] leading-relaxed text-dim">{l.serials.join(', ')}</span>}
              </td>
              <td className={`${th} text-right tabular-nums`}>
                {l.qty} {l.unit}
              </td>
              <td className={`${th} text-right tabular-nums`}>{money(l.rate)}</td>
              {discounted && <td className={`${th} text-right tabular-nums`}>{l.discount ? `− ${money(l.discount)}` : ''}</td>}
              <td className={`${th} text-right tabular-nums`}>{l.gstRate}%</td>
              <td className={`${th} text-right font-semibold tabular-nums`}>{money(l.total)}</td>
            </tr>
          ))}
        </Table>
      </Panel>
      {t.returns.length > 0 && (
        <Panel title="Returns" className="mt-4">
          <ul className="divide-y divide-line">
            {t.returns.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[13.5px]">
                <b>{r.number}</b>
                <ReturnBadge s={r.state} />
                <span className="text-dim">{fmtDate(r.createdAt)}</span>
                <span className="ml-auto font-bold tabular-nums">{money(r.amount)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  )
}

/** /portal/buying/:id and /portal/selling/:id: one sale, with the actions open to this side. */
export function TradeTransferPage({ side }: { side: 'buy' | 'sell' }) {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const q = useQuery({ queryKey: ['portal', 'trade', 'transfer', id], queryFn: () => get<TransferView>(`/portal/trade/transfers/${id}`) })
  const [dialog, setDialog] = useState<'receive' | 'return' | 'dispatch' | 'message' | 'report' | null>(null)
  const navigate = useNavigate()
  const source = usePortalSource()
  const done = () => qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
  const cancel = useMutation({ mutationFn: () => post(`/portal/trade/sales/${id}/cancel`), onSuccess: () => { toast.success('Sale cancelled'); done() }, onError: fail })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const t = q.data
  // The other side of this shipment: the buyer writes to whoever supplied it (the company or its
  // distributor); a distributor writes to its dealer.
  const other: { to: To; name: string } | null = t.mine.buyer
    ? (t.seller.id ? { to: { kind: 'partner', id: t.seller.id }, name: t.seller.name } : { to: { kind: 'company' }, name: t.seller.name || 'the company' })
    : t.mine.seller && t.buyer.id ? { to: { kind: 'partner', id: t.buyer.id }, name: t.buyer.name } : null
  const serials = (t.lines || []).flatMap((l) => l.serials || [])
  return (
    <div className="page-in">
      <Back to={side === 'buy' ? '/portal/buying' : '/portal/selling'}>{side === 'buy' ? 'Buying' : 'Selling'}</Back>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-[26px] font-extrabold tracking-tight">{t.number}</h1>
        <StateBadge s={t.state} />
        <span className="flex-1" />
        {t.mine.buyer && t.invoice && (
          <Button variant="secondary" onClick={() => openPdf(`/portal/trade/bills/${t.invoice!.id}/pdf`)}>
            <FileDown className="h-4 w-4" /> Invoice PDF
          </Button>
        )}
        {t.mine.buyer && t.state === 'dispatched' && (
          <Button onClick={() => setDialog('receive')}>
            <PackageCheck className="h-4 w-4" /> Mark received
          </Button>
        )}
        {other && t.state !== 'cancelled' && (
          <Can perm="messages.manage">
            <Button variant="ghost" onClick={() => setDialog('message')}>
              <MessagesSquare className="h-4 w-4" /> Message
            </Button>
          </Can>
        )}
        {t.mine.buyer && other && (t.state === 'dispatched' || t.state === 'received') && (
          <Can perm="messages.manage">
            <Button variant="secondary" onClick={() => setDialog('report')}>
              <PackageX className="h-4 w-4" /> Report a problem
            </Button>
          </Can>
        )}
        {t.mine.buyer && t.state === 'received' && (
          <Button variant="secondary" onClick={() => setDialog('return')}>
            <Undo2 className="h-4 w-4" /> Return goods
          </Button>
        )}
        {t.mine.seller && t.state === 'packed' && (
          <>
            <Button
              variant="ghost"
              loading={cancel.isPending}
              onClick={async () => {
                if ((await confirm({ title: `Cancel ${t.number}?`, body: 'The goods are free in your stock again and the dealer is told.', confirm: 'Cancel sale', danger: true })).ok) cancel.mutate()
              }}
            >
              <X className="h-4 w-4" /> Cancel
            </Button>
            <Button onClick={() => setDialog('dispatch')}>
              <Truck className="h-4 w-4" /> Dispatch
            </Button>
          </>
        )}
      </div>
      <TransferBody t={t} />
      {t.mine.buyer && <ReceiveDialog t={t} open={dialog === 'receive'} onOpenChange={(o) => !o && setDialog(null)} onDone={done} />}
      {t.mine.buyer && <ReturnDialog t={t} open={dialog === 'return'} onOpenChange={(o) => !o && setDialog(null)} onDone={done} />}
      {other && (dialog === 'message' || dialog === 'report') && (
        <MessageAbout source={source} open onClose={() => setDialog(null)} to={other.to} toName={other.name}
          refTo={{ kind: 'TradeTransfer', id: t.id, number: t.number }} report={dialog === 'report'} serials={serials}
          onDone={(c) => { setDialog(null); navigate(`/portal/messages?c=${c.id}`) }} />
      )}
      {t.mine.seller && <DispatchDialog path={`/portal/trade/sales/${t.id}/dispatch`} number={t.number} open={dialog === 'dispatch'} onOpenChange={(o) => !o && setDialog(null)} onDone={done} />}
    </div>
  )
}
