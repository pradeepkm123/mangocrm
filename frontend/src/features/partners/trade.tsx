import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Search, TicketPercent, Trash2 } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
import type { Page, Product } from '@/lib/types'
import { cn, toRupees } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/form'
import { errMsg } from '@/features/shared'
import { money, serialsOf, type Warranty } from '@/features/portal/ui'
import { SerialTextarea, barcodeProblem, isGtin, lookupIn, maybeBarcode, sameCode } from '@/features/billing/product/scan'

/**
 * The distributor and dealer network's shared shapes and the line editor used to send stock, sell
 * to a dealer, bill a retail customer and order (backend modules/partners). Money is paise.
 */

export type Ref = { id: string | null; name: string }
/** How the shipment is coming (backend partners/track.js): the courier's steps, entered by either side, never read from a courier. */
export type TrackStep = { status: string; label: string; at: string; by: 'seller' | 'buyer'; byName: string; note: string }
export type Tracking = {
  viewer: 'seller' | 'buyer' | 'staff'
  status: string
  statusLabel: string
  trail: TrackStep[]
  updatedAt: string
  updatedBy: 'seller' | 'buyer'
  late: boolean
  track: { courier: string; label: string; url: string; withNumber: boolean } | null
  next: { key: string; label: string }[]
}
export type Shipment = { courier: string; docket: string; challanNo: string; vehicle: string; note: string; dispatchedAt: string | null; expectedAt: string | null; receivedAt: string | null; tracking: Tracking | null }
/** `discount`: a coupon's, off the line's value before GST (Partner Rewards F3). */
export type Line = { productId: string; name: string; hsn: string; unit: string; qty: number; rate: number; gstRate: number; discount: number; taxable: number; tax: number; total: number; serials: string[]; batch: string }
export type Transfer = {
  id: string; number: string; date: string; dueDate: string | null; /** 'full': paid at once (due the day it is dated); 'credit': paid later, and counted against the credit limit. */ payment?: 'credit' | 'full' | null; state: 'packed' | 'dispatched' | 'received' | 'cancelled'
  seller: Ref; buyer: Ref & { kind: string | null }; invoice: { id: string; number: string; status: string } | null; orderId: string | null
  total: number; taxable: number; tax: number; paid: number; credited: number; balance: number; overdue: boolean; items: number
  shipment: Shipment; buyerRef: string; note: string; creditOverride: { at: string; reason: string } | null; lines?: Line[]
  coupon: { code: string; name: string; discount: number } | null
  /** A company sale's page only: what the company gave with it (backend rewards/sale.js `rewardsOf`): the bonus points, the gift, and the points it earned by the rules. */
  rewards?: {
    bonus: { points: number; note: string; given: boolean } | null
    gift: { name: string; qty: number; number: string; state: string } | null
    /** A coupon for the next order, for this buyer only: its code shows once it is made (when the sale is dispatched). */
    coupon: { offer: string; minValue: number; days: number; given: boolean; code: string; until: string | null } | null
    points: { waiting: number; counted: number } | null
  } | null
}
/** A return the buyer asks for, or a shortage it reported at the receipt (J3): the seller credits it or says it was delivered. */
export type ReturnKind = 'return' | 'shortage'
export type TransferView = Transfer & { lines: Line[]; returns: { id: string; number: string; kind?: ReturnKind; state: string; amount: number; createdAt: string }[]; mine: { seller: boolean; buyer: boolean } }
export type OrderV = { id: string; number: string; state: string; createdAt: string; note: string; decidedNote: string; decidedAt: string | null; buyer: Ref & { kind: string | null }; seller: Ref; lines: { productId: string; name: string; qty: number }[]; items: number; transferId: string | null; couponCode: string }
export type ReturnV = {
  id: string; number: string; kind?: ReturnKind; state: string; amount: number; reason: string; createdAt: string; decidedAt: string | null; decidedNote: string
  transfer: { id: string; number: string }; buyer: Ref; seller: Ref; lines: { productId: string | null; name: string; qty: number; rate: number; discountPct?: number; gstRate: number; total: number; serials: string[] }[]; hasCreditNote: boolean
  /** The company’s credit note for it, once issued. */
  creditNoteNumber?: string | null
  /** A shortage's serial numbers found in the company's stock since it was reported (a stock audit): credited, never said delivered. Staff see them while it waits. */
  found?: string[]
}
export type ClaimV = {
  id: string; number: string; serial: string; name: string; state: string; outcome: string | null; replacementSerial: string; problem: string
  customer: { name: string; phone: string } | null; createdAt: string; closedAt: string | null
  raisedBy: Ref; supplier: Ref | null; with: Ref; case: { id?: string; no: number | null; status: string | null } | null
  history: { at: string; state: string; text: string; byName: string }[]
  /** Staff only: the vendor's warranty on a unit bought on a purchase order (null when it was not). */
  vendorWarranty?: VendorCover | null
}
/** The vendor's warranty to the company on a unit, from its goods receipt (VENDOR_SCM_PLAN phase 7). */
export type VendorWarranty = { state: 'covered' | 'ended' | 'none'; months: number | null; endsAt: string | null }
/** On a claim or warranty case (staff only): the vendor's warranty, and whether it ran on the day it was raised. */
export type VendorCover = VendorWarranty & { vendor: string; coveredWhenRaised: boolean }
export type RetailV = {
  id: string; number: string; date: string; customer: { name: string; phone: string; email: string; address: string }
  total: number; taxable: number; tax: number; paid: number; mode: string; note: string; items: number
  lines: { productId: string; name: string; qty: number; rate: number; gstRate: number; total: number; serials: string[] }[]
  warranties: ({ serial: string; name: string } & Warranty)[]
}
export type Credit = {
  outstanding: number; creditLimit: number; creditDays: number; blockOverdue: boolean; available: number | null
  overdue: { n: number; amount: number; bills: { id: string; number: string; dueDate: string; balance: number }[] }
  overLimit: boolean; overdueBlock: boolean; blocked: boolean; why: string
}
export type Balance = { partnerId: string; name: string; billed: number; balance: number; overdue: number; overdueCount: number; advance: number }
export type Statement = { with: Ref; opening: number; rows: { date: string; kind: string; ref: string; refId?: string; note: string; debit: number; credit: number; balance: number }[]; closing: number; totals: { debit: number; credit: number }; from: string | null; to: string | null }

export const KIND_LABEL: Record<string, string> = { distributor: 'Distributor', dealer: 'Dealer', vendor: 'Vendor' }

// ------------------------------------------------------------------ the line editor

/** A product to pick: the company's catalogue (price is the company's list price, before GST). */
export type Pick = { id: string; name: string; sku?: string; unit?: string; price: number; gstRate: number; available?: number; barcode?: string }
/** base: the catalogue price (rupees); fromList: the price list the rate came from (phase H1); edited: typed by hand. */
export type Draft = { key: number; productId: string; name: string; unit: string; qty: string; rate: string; gstRate: number; serials: string; available?: number; base?: string; fromList?: string | null; edited?: boolean }
/** A line's price from the seller's price lists for the buyer (POST /pricing/quote, /portal/pricing/quote). */
export type Quoted = { productId: string; qty: number; listPrice: number | null; price: number | null; list: { id: string; name: string; kind: string; to?: string } | null }
let k = 0

/** Products for the portal (with the partner's own stock) or for staff (the product list). */
export const portalCatalog = async (q: string): Promise<Pick[]> =>
  (await get<{ items: Pick[] }>(`/portal/trade/catalog${qs({ q: q || undefined, limit: 20 })}`)).items
export const staffProducts = async (q: string): Promise<Pick[]> =>
  (await api<Page<Product>>(`/products${qs({ q: q || undefined, active: 'true', limit: 20 })}`)).data.map((p) => ({ id: p.id, name: p.name, sku: p.sku, unit: p.unit, price: p.price, gstRate: p.gstRate, barcode: (p as { barcode?: string }).barcode }))

export const draftOf = (p: Pick, qty = 1): Draft => ({ key: ++k, productId: p.id, name: p.name, unit: p.unit || 'Nos', qty: String(qty), rate: toRupees(p.price), base: toRupees(p.price), gstRate: p.gstRate, serials: '', available: p.available })

/** The lines as the API takes them (rupees; serial numbers only when given). */
export const linesOut = (rows: Draft[], { rates = true, serials = true } = {}) =>
  rows.map((r) => ({
    productId: r.productId,
    qty: Number(r.qty),
    ...(rates && r.rate !== '' ? { rate: Number(r.rate) } : {}),
    ...(serials && serialsOf(r.serials).length ? { serials: serialsOf(r.serials) } : {}),
  }))

export const draftTotal = (rows: Draft[]) =>
  rows.reduce((a, r) => {
    const taxable = Math.round((Number(r.qty) || 0) * Math.round(Number(r.rate || 0) * 100))
    return a + taxable + Math.round((taxable * r.gstRate) / 100)
  }, 0)

/** What is wrong with the lines, in words (empty when they can be sent). */
export function linesProblem(rows: Draft[], { rates = true, serials = true, stock = false } = {}) {
  if (!rows.length) return 'Add at least one item'
  for (const r of rows) {
    const q = Number(r.qty)
    if (!(q >= 1) || !Number.isInteger(q)) return `${r.name}: enter a whole quantity`
    if (rates && !(Number(r.rate) >= 0 && r.rate !== '')) return `${r.name}: enter a price`
    if (stock && r.available !== undefined && q > r.available) return `${r.name}: you have ${r.available} available`
    const n = serialsOf(r.serials).length
    if (serials && n && n !== q) return `${r.name}: ${q} to send but ${n} serial number${n === 1 ? '' : 's'} given`
  }
  return ''
}

/** Why a number the size of a barcode is not one (a wrong check digit: a misread scan), or '' for any other text, which may be a name. */
const misread = (code: string) => (/^\d[\d\s-]*$|^\d+(\.\d+)?E\+\d+$/i.test(code) && code.replace(/[\s-]/g, '').length >= 8 ? barcodeProblem(code) : '')

/**
 * Picks a product by search. A barcode scanned in (a keyboard-wedge scanner types the code and presses
 * Enter) picks its product at once: `onScan` when given (a scan may add one more), else `onPick`. A scan
 * that matches nothing (a misread number, a code no product has) says so and clears the box, so the next
 * scan starts clean; a name typed and sent with Enter stays while it finds something.
 */
export function ProductSearch({ search, onPick, onScan, stock }: { search: (q: string) => Promise<Pick[]>; onPick: (p: Pick) => void; onScan?: (p: Pick) => void; stock?: boolean }) {
  const [q, setQ] = useState('')
  const [deb, setDeb] = useState('')
  const [open, setOpen] = useState(false)
  const latest = useRef({ onPick, onScan })
  latest.current = { onPick, onScan }
  useEffect(() => {
    const t = setTimeout(() => setDeb(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  const r = useQuery({ queryKey: ['partners', 'pick', search === portalCatalog ? 'portal' : 'staff', deb], queryFn: () => search(deb), enabled: open, staleTime: 30_000 })
  const scan = async () => {
    const code = q.trim()
    // Only the scanned code is cleared: the next scan may already be typing into the box.
    const clear = () => setQ((cur) => (cur.trim() === code ? '' : cur))
    const wrong = misread(code)
    if (!wrong && !maybeBarcode(code)) return
    let found: Pick[]
    try {
      found = await search(code)
    } catch (e) {
      errMsg(e)
      return
    }
    const hit = found.find((p) => sameCode(p.barcode, code))
    if (hit) {
      const { onPick: pick, onScan: scanned } = latest.current
      ;(scanned ?? pick)(hit)
      clear()
    } else if (wrong) {
      // A number the size of a barcode with a wrong check digit is a misread scan, unless it finds something else (a numeric SKU).
      if (found.length) return
      toast.error(wrong)
      clear()
    } else if (isGtin(code) || !found.length) {
      toast.error(`No product has the barcode ${code}`)
      clear()
    }
  }
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
      <Input
        className="pl-9"
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true) }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          void scan()
        }}
        placeholder="Add a product: search name, SKU or brand, or scan a barcode…"
        aria-label="Search products"
      />
      {open && (
        <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pop">
          {r.isLoading ? (
            <li className="px-3 py-2 text-[13px] text-dim">Searching…</li>
          ) : !r.data?.length ? (
            <li className="px-3 py-2 text-[13px] text-dim">No product found</li>
          ) : (
            r.data.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] hover:bg-hover"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onPick(p)
                    setQ('')
                    setOpen(false)
                  }}
                >
                  <span className="min-w-0 flex-1">
                    <b className="block truncate">{p.name}</b>
                    <span className="block truncate text-xs text-dim">{[p.sku, `${money(p.price)} + ${p.gstRate}% GST`].filter(Boolean).join(' · ')}</span>
                  </span>
                  {stock && p.available !== undefined && <span className={cn('text-xs font-bold tabular-nums', p.available > 0 ? 'text-ok' : 'text-faint')}>{p.available} in stock</span>}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}

/**
 * Product lines: pick a product, set the quantity, the price before GST (when the sale has one) and,
 * for serialised goods, scan or type one serial number per unit. With `quote` (a sale to a chosen
 * buyer), each price not typed by hand is the seller's price list for that buyer and quantity, and the
 * line says which list; the server takes the same price and notes the list on the sale.
 */
export function LinesEditor({ rows, onChange, search, rates = true, serials = true, stock = false, quote }: { rows: Draft[]; onChange: (r: Draft[]) => void; search: (q: string) => Promise<Pick[]>; rates?: boolean; serials?: boolean; stock?: boolean; quote?: { path: string; buyerId: string } | null }) {
  const set = (key: number, p: Partial<Draft>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...p } : r)))
  /** A product's barcode scanned into a serial box is refused (looked up through the same search). */
  const barcodeOf = useMemo(() => lookupIn(search), [search])
  const total = useMemo(() => draftTotal(rows), [rows])
  const qkey = rows.map((r) => `${r.productId}:${Math.max(1, Number(r.qty) || 1)}`).join(',')
  const [deb, setDeb] = useState(qkey)
  useEffect(() => {
    const t = setTimeout(() => setDeb(qkey), 300)
    return () => clearTimeout(t)
  }, [qkey])
  const priced = useQuery({
    queryKey: ['price-quote', quote?.path, quote?.buyerId, deb],
    queryFn: () => post<{ lines: Quoted[] }>(quote!.path, { buyerId: quote!.buyerId, lines: deb.split(',').map((x) => ({ productId: x.split(':')[0], qty: Number(x.split(':')[1]) })) }),
    enabled: Boolean(rates && quote?.buyerId && deb && deb === qkey),
    staleTime: 30_000,
    retry: false,
  })
  useEffect(() => {
    const got = priced.data?.lines
    if (!got) return
    const by = new Map(got.map((l) => [l.productId, l]))
    let changed = false
    const next = rows.map((r) => {
      const q = by.get(r.productId)
      if (!q || r.edited) return r
      const rate = q.price != null ? toRupees(q.price) : r.base ?? r.rate
      const fromList = q.list?.name || null
      if (rate === r.rate && fromList === (r.fromList ?? null)) return r
      changed = true
      return { ...r, rate, fromList }
    })
    if (changed) onChange(next)
    // Only when a new quote arrives: the rows it is for are the ones on screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priced.data])
  return (
    <div className="space-y-2">
      {rows.map((r) => {
        const n = serialsOf(r.serials).length
        return (
          <div key={r.key} className="rounded-xl border border-line bg-s2/50 p-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-40 flex-1">
                <p className="truncate text-[13.5px] font-bold">{r.name}</p>
                {stock && r.available !== undefined && <p className="text-xs text-dim">{r.available} available with you</p>}
              </div>
              <label className="w-20 text-xs font-bold text-dim">
                Qty
                <Input inputMode="numeric" value={r.qty} onChange={(e) => set(r.key, { qty: e.target.value.replace(/[^0-9]/g, '').slice(0, 5) })} aria-label={`Quantity of ${r.name}`} />
              </label>
              {rates && (
                <label className="w-28 text-xs font-bold text-dim">
                  Price (₹)
                  <Input inputMode="decimal" value={r.rate} onChange={(e) => set(r.key, { rate: e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1'), edited: true })} aria-label={`Price of ${r.name} before GST`} />
                  {quote?.buyerId && <span className="mt-0.5 block truncate text-[11px] font-semibold text-faint" title={r.fromList || undefined}>{r.edited ? 'Typed' : r.fromList || 'List price'}</span>}
                </label>
              )}
              {rates && <p className="w-24 pb-2 text-right text-[13px] font-bold tabular-nums">{money(Math.round((Number(r.qty) || 0) * Math.round(Number(r.rate || 0) * 100) * (1 + r.gstRate / 100)))}</p>}
              <Button size="icon" variant="ghost" aria-label={`Remove ${r.name}`} onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
            {serials && (
              <div className="mt-2">
                <SerialTextarea rows={2} value={r.serials} onValue={(v) => set(r.key, { serials: v })} lookup={barcodeOf} placeholder="Serial numbers, one per unit (scan or type; leave empty for goods without serials)" aria-label={`Serial numbers of ${r.name}`} className="font-mono text-[12.5px]" />
                {n > 0 && <p className={cn('mt-1 text-xs', n === Number(r.qty) ? 'text-ok' : 'font-semibold text-warn')}>{n} of {r.qty || 0} serial numbers</p>}
              </div>
            )}
          </div>
        )
      })}
      <ProductSearch
        search={search}
        stock={stock}
        onPick={(p) => onChange(rows.some((r) => r.productId === p.id) ? rows : [...rows, draftOf(p)])}
        onScan={(p) => {
          const at = rows.find((r) => r.productId === p.id)
          if (!at) return onChange([...rows, draftOf(p)])
          // Units with serial numbers are counted by their serials, never by the product's barcode.
          if (serials && serialsOf(at.serials).length) return void toast.info(`${p.name} is already listed: scan each unit's serial number into its row`)
          set(at.key, { qty: String((Number(at.qty) || 0) + 1) })
        }}
      />
      {rates && rows.length > 0 && (
        <p className="flex items-center justify-end gap-2 pt-1 text-[13.5px]">
          <span className="text-dim">Total with GST</span> <b className="tabular-nums">{money(total)}</b>
        </p>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ a coupon on a sale (Partner Rewards F3)

/** What a coupon gives on the lines being billed: the server works it out (POST …/coupons/check). */
export type CouponCheck = {
  code: string; name: string; offer: string; discount: number
  lines: { productId: string; name: string; discount: number; taxable: number; total: number }[]
  totals: { taxable: number; grandTotal: number; before: number }
}

/**
 * A coupon on a sale being prepared: the code typed, the one applied, and its discount on the lines
 * as they are now (checked again, after a pause, when they change). `problem` blocks the sale while
 * the applied coupon is being checked or does not apply; `code` is what the sale sends ('' for none).
 */
export function useCouponCheck(path: string, buyerId: string, lines: ReturnType<typeof linesOut>, ready: boolean, terms?: { payment?: 'full'; dueDate?: string }) {
  const [text, setText] = useState('')
  const [code, setCode] = useState('')
  // `terms`: how the company's sale is paid, for a coupon that is only for credit or only for full payment.
  const body = JSON.stringify({ buyerId, lines, ...terms })
  const [deb, setDeb] = useState(body)
  useEffect(() => {
    const t = setTimeout(() => setDeb(body), 400)
    return () => clearTimeout(t)
  }, [body])
  const q = useQuery({
    queryKey: ['coupon-check', path, code, deb],
    queryFn: () => post<CouponCheck>(path, { code, ...JSON.parse(deb) }),
    enabled: Boolean(code && buyerId && ready && deb === body),
    retry: false,
    staleTime: 30_000,
  })
  const current = deb === body && !q.isFetching
  // The server's own reason, as text (errMsg shows a toast and gives back true, so it must not be used in the sentence).
  const why = q.error?.message || ''
  const problem = !code ? '' : !buyerId || !ready ? '' : q.error && current ? (why.includes(code) ? why : `Coupon ${code}: ${why}`) : !current || !q.data ? 'Checking the coupon…' : ''
  return {
    text, setText, code, check: q, problem,
    apply: () => setCode(text.trim().toUpperCase()),
    reset: (c = '') => { setText(c); setCode(c) },
    /** The sale's total with the coupon, once checked for these lines. */
    total: code && current && q.data && !q.error ? q.data.totals.grandTotal : null,
  }
}

export function CouponBox({ c, hint }: { c: ReturnType<typeof useCouponCheck>; hint?: string }) {
  const applied = !!c.code
  const d = c.check.data
  const ok = applied && d && !c.check.error && !c.problem
  return (
    <div className="rounded-xl border border-line p-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-40 flex-1 text-xs font-bold text-dim">
          Coupon (optional)
          <div className="relative">
            <TicketPercent className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
            <Input
              className="pl-9 font-mono uppercase"
              value={c.text}
              disabled={applied}
              maxLength={30}
              onChange={(e) => c.setText(e.target.value.replace(/[^A-Za-z0-9-]/g, ''))}
              onKeyDown={(e) => { if (e.key === 'Enter' && c.text.trim().length >= 3) { e.preventDefault(); c.apply() } }}
              placeholder="Coupon code"
              aria-label="Coupon code"
            />
          </div>
        </label>
        {applied ? (
          <Button variant="secondary" onClick={() => c.reset('')}>
            Remove
          </Button>
        ) : (
          <Button variant="secondary" disabled={c.text.trim().length < 3} onClick={c.apply}>
            Apply
          </Button>
        )}
      </div>
      {ok ? (
        <p className="mt-2 text-xs text-ok">
          <b>{d.code}</b> · {d.offer}: <b className="tabular-nums">{money(d.discount)}</b> off before GST. Total {money(d.totals.before)} → <b className="tabular-nums">{money(d.totals.grandTotal)}</b>
        </p>
      ) : applied && c.problem ? (
        <p className={cn('mt-2 text-xs', c.problem.startsWith('Checking') ? 'text-dim' : 'font-semibold text-bad')}>{c.problem.startsWith('Checking') ? c.problem : `${c.problem.replace(/\.$/, '')}. Remove it to bill without one.`}</p>
      ) : (
        hint && <p className="mt-2 text-xs text-dim">{hint}</p>
      )}
    </div>
  )
}
