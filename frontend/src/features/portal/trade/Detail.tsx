import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Download, FileText, MessagesSquare, PackageCheck, PackageX, Printer, Truck, Undo2, X } from 'lucide-react'
import { ApiError, get, post } from '@/lib/api'
import { cn, fmtDate, fmtDateTime, ymd } from '@/lib/utils'
import { openPdf } from '@/features/billing/kit'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input, Switch, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import type { TransferView } from '@/features/partners/trade'
import { SerialTextarea, portalBarcode } from '@/features/billing/product/scan'
import { Back, Can, Row, StateBadge, Table, money, serialsOf, th, usePortalCan } from '../ui'
import { invoicePage, savePdf } from '../invoice/api'
import { ReturnState } from './Buying'
import { ShipmentTrack } from './Track'
import { WithSale } from './WithSale'
import { MessageAbout, type To } from '@/features/messages/Inbox'
import { usePortalSource } from '../Messages'

const fail = (e: unknown) => toast.error((e as Error).message)

/**
 * Print and Download PDF of one invoice, from the server's PDF of it (`pdf` is the path the server sent with the invoice). Print opens the
 * PDF to print, so the printed pages are the PDF's own; each button says which invoice it is for, so a screen reader reads more than "Print".
 */
export function InvoicePdfButtons({ pdf, label }: { pdf: string; label: string }) {
  const [saving, setSaving] = useState(false)
  return (
    <>
      <Button variant="secondary" onClick={() => void openPdf(pdf)} title="Opens the PDF to print, so the printed pages are the PDF’s pages" aria-label={`Print ${label}`}>
        <Printer className="h-4 w-4" aria-hidden /> Print
      </Button>
      <Button
        variant="secondary"
        loading={saving}
        aria-label={`Download PDF of ${label}`}
        onClick={async () => {
          setSaving(true)
          try {
            await savePdf(pdf, 'Invoice.pdf')
          } catch (e) {
            fail(e)
          } finally {
            setSaving(false)
          }
        }}
      >
        {!saving && <Download className="h-4 w-4" aria-hidden />} Download PDF
      </Button>
    </>
  )
}

/**
 * The company's tax invoice of a sale, for the distributor or dealer that bought it: View invoice (the paper), Print and Download PDF. Only for a
 * sale the company made (a sale between a distributor and its dealer has no tax invoice yet, so it shows nothing) and not for one cancelled.
 * The PDF is the sale's own (`transfers/:id/pdf`), open to whoever may open this page, not the bill's (which needs the Money permission).
 */
function CompanyInvoice({ t }: { t: TransferView }) {
  const can = usePortalCan()
  if (!t.mine.buyer || t.seller.id || !t.invoice || t.invoice.status === 'Cancelled' || t.state === 'cancelled') return null
  if (!['buying.view', 'selling.view', 'stock.view', 'money.view'].some(can)) return null
  const label = `invoice ${t.invoice.number}`
  return (
    <div role="group" aria-label={`The company's ${label}`} className="flex flex-wrap items-center gap-2">
      <Link to={invoicePage.transfer(t.id)} className={buttonClass({ variant: 'secondary' })} aria-label={`View ${label}`}>
        <FileText className="h-4 w-4" aria-hidden /> View invoice
      </Link>
      <InvoicePdfButtons pdf={`/portal/trade/transfers/${t.id}/pdf`} label={label} />
    </div>
  )
}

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

type ShortLine = { productId: string; qty: number; serials?: string[] }
type ReceiveBody = { serials?: string[]; short?: ShortLine[]; shortReason?: string }
const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [])
const plural = (n: number, word = 'item') => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * The buyer marks a shipment received; scanning its serial numbers checks every unit arrived. What did
 * not arrive is marked here too (J3): the serial numbers that are missing, or how many of goods without
 * them. That stays out of the buyer's stock, and a shortage note at the bill's prices goes to the
 * seller, who credits it or says it was delivered.
 */
function ReceiveDialog({ t, open, onOpenChange, onDone, onReport }: { t: TransferView; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void; onReport?: () => void }) {
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  // From the last SERIAL_MISMATCH: on the shipment but not scanned, and scanned but not on it.
  const [unscanned, setUnscanned] = useState<string[]>([])
  const [extra, setExtra] = useState<string[]>([])
  const [short, setShort] = useState(false)
  const [gone, setGone] = useState<string[]>([])
  // How many did not arrive, per product of the lines without serial numbers.
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  // The shipment's serial numbers: scanning one is never looked up; any other code is checked against
  // the catalogue, so a product's barcode is not taken for a unit.
  const known = useMemo(() => t.lines.flatMap((l) => l.serials), [t.lines])
  useEffect(() => {
    if (open) {
      setText('')
      setProblem('')
      setUnscanned([])
      setExtra([])
      setShort(false)
      setGone([])
      setCounts({})
      setReason('')
    }
  }, [open])
  const touched = () => {
    setProblem('')
    setUnscanned([])
    setExtra([])
  }
  const total = t.lines.reduce((a, l) => a + l.qty, 0)
  const expected = t.lines.reduce((a, l) => a + l.serials.length, 0)
  const missingSet = new Set(short ? gone : [])
  const typed = serialsOf(text)
  // A unit marked missing did not arrive, whatever was scanned.
  const scanned = typed.filter((s) => !missingSet.has(s))
  const scannedMissing = typed.length - scanned.length
  // Goods without serial numbers are counted per product: the server takes them off that product's
  // lines in order, first line first, at each line's price (one product may be on two lines).
  const plain = new Map<string, { name: string; unit: string; qty: number; first: number; lines: TransferView['lines'] }>()
  t.lines.forEach((l, i) => {
    if (l.serials.length) return
    const g = plain.get(l.productId) || { name: l.name, unit: l.unit, qty: 0, first: i, lines: [] }
    g.qty += l.qty
    g.lines.push(l)
    plain.set(l.productId, g)
  })
  const countOf = (productId: string) => Number(counts[productId] || 0)
  const lines: ShortLine[] = !short
    ? []
    : [
        ...t.lines.flatMap((l) => {
          const serials = l.serials.filter((s) => missingSet.has(s))
          return serials.length ? [{ productId: l.productId, qty: serials.length, serials }] : []
        }),
        ...[...plain].flatMap(([productId, g]) => {
          const qty = Math.min(countOf(productId), g.qty)
          return qty > 0 ? [{ productId, qty }] : []
        }),
      ]
  const missing = lines.reduce((a, l) => a + l.qty, 0)
  const missingSerials = lines.reduce((a, l) => a + (l.serials?.length || 0), 0)
  const tooMany = short ? [...plain].find(([productId, g]) => countOf(productId) > g.qty)?.[1] : undefined
  const everything = short && missing >= total
  // What the note will be worth, from the bill's lines (the server works it out exactly).
  const share = (l: TransferView['lines'][number], n: number) => (l.qty ? Math.round((l.total * n) / l.qty) : 0)
  const worth = !short
    ? 0
    : t.lines.reduce((a, l) => a + (l.serials.length ? share(l, l.serials.filter((s) => missingSet.has(s)).length) : 0), 0) +
      [...plain].reduce((a, [productId, g]) => {
        let n = Math.min(countOf(productId), g.qty)
        return a + g.lines.reduce((b, l) => {
          const take = Math.min(n, l.qty)
          n -= take
          return b + share(l, take)
        }, 0)
      }, 0)
  // Why it cannot be sent yet (everything missing is said on its own, with what to do instead).
  const why = !short ? '' : tooMany ? `${tooMany.name}: more marked missing than were sent.` : !missing ? 'Mark what did not arrive, or switch this off.' : ''
  const blocked = !!why || everything
  const m = useMutation({
    mutationFn: (body: ReceiveBody) => post<TransferView>(`/portal/trade/transfers/${t.id}/receive`, body),
    onSuccess: (_x, body) => {
      const n = (body.short || []).reduce((a, l) => a + l.qty, 0)
      if (n) {
        toast.success(`${t.number} received, ${plural(n)} reported missing`, {
          description: `A shortage note went to ${t.seller.name}. They either credit it, or say it was delivered and it comes into your stock; you are told either way. Follow it in Buying › Returns.`,
          duration: 12000,
        })
      } else toast.success(`${t.number} received into your stock`)
      onOpenChange(false)
      onDone()
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'SERIAL_MISMATCH') {
        setProblem(e.message)
        setUnscanned(strings(e.details?.missing))
        setExtra(strings(e.details?.extra))
      } else fail(e)
    },
  })
  const submit = () =>
    m.mutate({
      ...(scanned.length ? { serials: scanned } : {}),
      ...(lines.length ? { short: lines, ...(reason.trim() ? { shortReason: reason.trim() } : {}) } : {}),
    })
  /** The serial numbers the server found not scanned become the shortage. */
  const reportUnscanned = () => {
    setShort(true)
    setGone((g) => [...new Set([...g, ...unscanned])])
    setUnscanned([])
    setProblem(extra.length ? `Not on this shipment: ${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ` and ${extra.length - 5} more` : ''}. Take them out of the list.` : '')
  }
  const toggle = (s: string) => {
    touched()
    setGone((g) => (g.includes(s) ? g.filter((x) => x !== s) : [...g, s]))
  }
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-xl"
      title={`Receive ${t.number}`}
      description={`${plural(t.items)} from ${t.seller.name}. They go into your stock when you confirm.`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={m.isPending} disabled={blocked} onClick={submit}>
            <PackageCheck className="h-4 w-4" /> {missing ? 'Receive and report the shortage' : scanned.length ? 'Check and receive' : 'Receive'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {expected > 0 ? (
          <div>
            <Field
              label={`Scan the serial numbers to check them (${scanned.length} of ${expected - missingSerials})`}
              hint={short ? 'Optional. Scan what arrived; what you mark missing below is left out.' : 'Optional. Leave it empty to receive without checking.'}
              error={problem || undefined}
            >
              <SerialTextarea rows={5} value={text} onValue={(v) => { setText(v); touched() }} known={known} lookup={portalBarcode} className="font-mono text-[12.5px]" autoFocus />
            </Field>
            {unscanned.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-s2/50 px-3 py-2">
                <p className="min-w-0 flex-1 text-xs text-dim">Did {unscanned.length === 1 ? 'it' : 'they'} not arrive? Report {unscanned.length === 1 ? 'it' : 'them'} to {t.seller.name} with this receipt.</p>
                <Button size="sm" variant="secondary" onClick={reportUnscanned}>
                  <PackageX className="h-4 w-4" /> Report {unscanned.length === 1 ? 'it' : `them (${unscanned.length})`} as missing
                </Button>
              </div>
            )}
            {scannedMissing > 0 && <p className="mt-1 text-xs font-semibold text-warn">{plural(scannedMissing, 'scanned serial number')} also marked missing below: counted as missing, not received.</p>}
          </div>
        ) : (
          <p className="text-[13.5px] text-dim">These goods have no serial numbers. Count them, then receive.</p>
        )}
        <Switch
          checked={short}
          onChange={(v) => { setShort(v); touched() }}
          label="Something is missing"
          hint={`Mark what did not arrive. It stays out of your stock and ${t.seller.name} gets a shortage note to credit it.`}
        />
        {short && (
          <div className="space-y-2">
            {t.lines.map((l, i) => {
              // Goods without serial numbers: one count per product, at its first line.
              const g = l.serials.length ? null : plain.get(l.productId)
              if (g && g.first !== i) return null
              const marked = l.serials.filter((s) => missingSet.has(s)).length
              const over = !!g && countOf(l.productId) > g.qty
              return (
                <div key={`${l.productId}-${i}`} className="rounded-xl border border-line p-3">
                  {l.serials.length ? (
                    <>
                      <p className="mb-2 text-[13.5px] font-bold">
                        {l.name} <span className={cn('text-xs font-normal', marked ? 'font-semibold text-bad' : 'text-dim')}>· {marked} of {l.qty} missing</span>
                      </p>
                      <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto" role="group" aria-label={`Serial numbers of ${l.name} that did not arrive`}>
                        {l.serials.map((s) => (
                          <button
                            key={s}
                            type="button"
                            onClick={() => toggle(s)}
                            aria-pressed={missingSet.has(s)}
                            className={cn('rounded-lg border px-2 py-1 font-mono text-[12px] font-bold', missingSet.has(s) ? 'border-bad bg-bad-d text-bad' : 'border-line text-dim hover:bg-hover')}
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : g ? (
                    <div className="flex items-end gap-3">
                      <p className="min-w-0 flex-1 text-[13.5px] font-bold">
                        <span className="block truncate">{g.name} <span className="text-xs font-normal text-dim">· {g.qty} {g.unit} sent</span></span>
                        {g.lines.length > 1 && <span className="block text-xs font-normal text-dim">On {g.lines.length} lines of this bill: what is missing comes off the first line first, at its price.</span>}
                      </p>
                      <label className="w-28 text-xs font-bold text-dim">
                        Missing (of {g.qty})
                        <Input
                          inputMode="numeric"
                          value={counts[l.productId] ?? ''}
                          placeholder="0"
                          onChange={(e) => { setCounts({ ...counts, [l.productId]: e.target.value.replace(/[^0-9]/g, '').slice(0, 5) }); touched() }}
                          aria-label={`How many of ${g.name} did not arrive`}
                          aria-invalid={over || undefined}
                        />
                      </label>
                    </div>
                  ) : null}
                  {over && g && <p className="mt-1 text-xs font-semibold text-bad">{g.qty} were sent: at most {g.qty} can be missing.</p>}
                </div>
              )
            })}
            <Field label="What happened? (optional)" hint={`${t.seller.name} sees it with the shortage note.`}>
              <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Did not arrive" />
            </Field>
            {why ? (
              <p className={cn('text-xs font-semibold', tooMany ? 'text-bad' : 'text-warn')}>{why}</p>
            ) : everything ? (
              <div className="rounded-xl bg-bad-d px-3 py-2 text-xs text-bad">
                <p className="font-semibold">Everything on {t.number} is marked missing, so there is nothing to receive.</p>
                <p className="mt-0.5">If nothing arrived, leave it as on the way and report it to {t.seller.name}.</p>
                {onReport && (
                  <Can perm="messages.manage">
                    <Button size="sm" variant="secondary" className="mt-2" onClick={onReport}>
                      <PackageX className="h-4 w-4" /> Report a problem
                    </Button>
                  </Can>
                )}
              </div>
            ) : (
              <p className="rounded-xl bg-[color-mix(in_srgb,var(--warn)_12%,transparent)] px-3 py-2 text-xs">
                <b>{plural(missing)}</b> of {total} reported missing, worth about <b className="tabular-nums">{money(worth)}</b> at this bill's prices. The rest go into your stock;{' '}
                {t.seller.name} credits the shortage or says it was delivered.
              </p>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}

/**
 * The buyer asks to send goods back against a purchase it received (the seller decides). One row per
 * product, even when the bill has it on two lines (two prices): the server takes the units off the
 * line each serial number was sold on, or those without them first line first, at each line's price.
 */
function ReturnDialog({ t, open, onOpenChange, onDone }: { t: TransferView; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [rows, setRows] = useState<Record<string, { qty: string; serials: string }>>({})
  const [reason, setReason] = useState('')
  useEffect(() => {
    if (open) {
      setRows({})
      setReason('')
    }
  }, [open])
  const products = [...t.lines.reduce((m, l) => {
    const g = m.get(l.productId) || { productId: l.productId, name: l.name, qty: 0, rates: [] as number[], serials: false, lines: 0 }
    g.qty += l.qty
    if (!g.rates.includes(l.rate)) g.rates.push(l.rate)
    g.serials = g.serials || l.serials.length > 0
    g.lines += 1
    return m.set(l.productId, g)
  }, new Map<string, { productId: string; name: string; qty: number; rates: number[]; serials: boolean; lines: number }>()).values()]
  const lines = products
    .map((g) => ({ g, r: rows[g.productId] || { qty: '', serials: '' } }))
    .filter(({ r }) => Number(r.qty) > 0)
    .map(({ g, r }) => {
      const serials = g.serials ? serialsOf(r.serials) : []
      return { productId: g.productId, qty: Number(r.qty), ...(serials.length ? { serials } : {}) }
    })
  const over = products.find((g) => Number(rows[g.productId]?.qty || 0) > g.qty)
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
          <Button disabled={!lines.length || !!over || reason.trim().length < 2} loading={m.isPending} onClick={() => m.mutate()}>
            <Undo2 className="h-4 w-4" /> Ask to return
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        {products.map((g) => {
          const r = rows[g.productId] || { qty: '', serials: '' }
          const tooMany = Number(r.qty || 0) > g.qty
          return (
            <div key={g.productId} className="rounded-xl border border-line p-3">
              <div className="flex items-end gap-3">
                <p className="min-w-0 flex-1 text-[13.5px] font-bold">
                  <span className="block truncate">
                    {g.name} <span className="text-xs font-normal text-dim">· bought {g.qty} at {g.rates.map((x) => money(x)).join(' and ')}</span>
                  </span>
                  {g.lines > 1 && <span className="block text-xs font-normal text-dim">On {g.lines} lines of this bill: each unit comes back at the price it was bought at.</span>}
                </p>
                <label className="w-24 text-xs font-bold text-dim">
                  Return
                  <Input
                    inputMode="numeric"
                    value={r.qty}
                    onChange={(e) => setRows({ ...rows, [g.productId]: { ...r, qty: e.target.value.replace(/[^0-9]/g, '').slice(0, 5) } })}
                    aria-label={`Quantity of ${g.name} to return`}
                    aria-invalid={tooMany || undefined}
                  />
                </label>
              </div>
              {tooMany && <p className="mt-1 text-xs font-semibold text-bad">{g.qty} were bought: at most {g.qty} can be returned.</p>}
              {g.serials && Number(r.qty) > 0 && (
                <Textarea rows={2} className="mt-2 font-mono text-[12.5px]" placeholder="Serial numbers of the units you send back, one per unit" value={r.serials} onChange={(e) => setRows({ ...rows, [g.productId]: { ...r, serials: e.target.value } })} aria-label={`Serial numbers of ${g.name} to return`} />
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
export function TransferBody({ t, trackUrl, onTracked }: { t: TransferView; /** The route that records a courier step; without it the steps are shown and not entered. */ trackUrl?: string; onTracked?: () => void }) {
  const sh = t.shipment
  const discounted = t.lines.some((l) => l.discount > 0)
  return (
    <>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="Bill" className="lg:col-span-2">
          <dl className="grid gap-4 sm:grid-cols-3">
            <KV k="From" v={t.seller.name} />
            <KV k="To" v={t.buyer.name} />
            <KV k="Date" v={fmtDate(t.date)} />
            <KV k={t.payment === 'full' ? 'Payment' : 'Pay by'} v={t.payment === 'full' ? 'Full payment, at once' : t.dueDate ? fmtDate(t.dueDate) : ''} />
            {t.invoice && <KV k="Company invoice" v={`${t.invoice.number} · ${t.invoice.status}`} />}
            {t.note && <KV k="Note" v={t.note} />}
          </dl>
          {t.coupon && (
            <p className="mt-3 rounded-lg bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] px-3 py-2 text-xs">
              Coupon <b className="font-mono">{t.coupon.code}</b>{t.coupon.name ? ` (${t.coupon.name})` : ''}: <b className="tabular-nums">{money(t.coupon.discount)}</b> off before GST
            </p>
          )}
          <WithSale rewards={t.rewards} />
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
            {t.credited > 0 && <Row k="Returns and shortages credited" v={t.credited} />}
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
        {sh.tracking && <ShipmentTrack t={trackUrl ? sh.tracking : { ...sh.tracking, next: [] }} docket={sh.docket} url={trackUrl || ''} onChanged={onTracked || (() => {})} />}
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
          {t.lines.map((l, i) => (
            <tr key={`${l.productId}-${i}`} className="border-t border-line align-top">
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
        <Panel title={t.returns.some((r) => r.kind === 'shortage') ? 'Returns and shortages' : 'Returns'} className="mt-4">
          <ul className="divide-y divide-line">
            {t.returns.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[13.5px]">
                <b>{r.number}</b>
                {r.kind === 'shortage' && <Badge tone="warn">Shortage</Badge>}
                <ReturnState r={r} reader={t.mine.seller ? 'seller' : 'buyer'} />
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
        <CompanyInvoice t={t} />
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
      <TransferBody t={t} trackUrl={`/portal/trade/transfers/${t.id}/track`} onTracked={done} />
      {t.mine.buyer && <ReceiveDialog t={t} open={dialog === 'receive'} onOpenChange={(o) => !o && setDialog(null)} onDone={done} onReport={other ? () => setDialog('report') : undefined} />}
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
