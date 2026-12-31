import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { cn, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/form'
import type { BProduct } from '../types'
import type { ProductX } from '../product/lib'
import { barcodeProblem, isGtin, maybeBarcode, productByBarcode, sameCode } from '../product/scan'

/** Digits of an EAN-8, UPC-A or EAN-13's length whose check digit is wrong: a scan that was misread. */
const misread = (s: string) => /^\d+$/.test(s) && [8, 12, 13].includes(s.length) && barcodeProblem(s) !== ''

/**
 * Search a product (name, SKU or HSN), set the quantity and add it to the bill.
 * Text that matches no product is added as a free line with that name.
 * A scanned barcode (a keyboard-wedge scanner types it and presses Enter) adds its product: through
 * onScan when given (one unit), else with the quantity typed. A number of a barcode's length with a
 * wrong check digit is a misread scan, never a line's name: it says so and adds nothing.
 * `into`: what it adds to ("bill", or "order" on a purchase order). `price`: the price each result
 * shows: the selling price, or the purchase price ("cost") where goods are bought.
 */
export function ProductAdder({ bos, onAdd, onAddText, onCreate, onScan, into = 'bill', price = 'selling' }: { bos: boolean; onAdd: (p: BProduct, qty: string) => void; onAddText: (name: string, qty: string) => void; onCreate?: (name: string, qty: string) => void; onScan?: (p: BProduct) => void; into?: string; price?: 'selling' | 'cost' }) {
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [qty, setQty] = useState('1')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [picked, setPicked] = useState<BProduct | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const uid = useId()
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  useEffect(() => {
    const h = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])
  const found = useQuery({
    queryKey: ['products', 'search', dq],
    queryFn: () => api<Page<BProduct>>(`/products${qs({ active: 'true', q: dq || undefined, limit: 20 })}`),
    enabled: open,
    staleTime: 30_000,
  })
  const list = found.data?.data || []
  const qtyOk = Number(qty) > 0

  const reset = () => {
    setQ('')
    setDq('')
    setQty('1')
    setPicked(null)
    setActive(-1)
    setOpen(false)
    input.current?.focus()
  }
  const choose = (p: BProduct) => {
    setPicked(p)
    setQ(p.name)
    setOpen(false)
    setActive(-1)
  }
  const scanned = (p: BProduct, n: string) => {
    if (!p.active) toast.error(`${p.name} is switched off: make it active in Products to bill it`)
    else if (onScan) onScan(p)
    else onAdd(p, n)
  }
  const add = async () => {
    const name = q.trim()
    if (!name || !qtyOk) return
    const exact = picked && picked.name === name ? picked : list.find((p) => p.name.toLowerCase() === name.toLowerCase())
    if (exact) {
      onAdd(exact, qty)
      reset()
      return
    }
    const shown = list.find((p) => sameCode((p as ProductX).barcode, name))
    if (shown || !maybeBarcode(name)) {
      if (shown) scanned(shown, qty)
      else if (misread(name)) toast.error(`${name}: ${barcodeProblem(name)}`)
      else onAddText(name, qty)
      reset()
      return
    }
    // It may be a scanned barcode: the box is cleared at once so the next scan can follow.
    const n = qty
    reset()
    const hit = await productByBarcode(name).catch(() => null)
    if (hit) scanned(hit, n)
    else if (isGtin(name)) toast.error(`No product has the barcode ${name}`)
    else onAddText(name, n)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setActive((i) => Math.min(i + 1, list.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, -1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (open && active >= 0 && list[active]) choose(list[active])
      else void add()
    } else if (e.key === 'Escape') setOpen(false)
  }

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
      <div className="relative min-w-0 flex-1" ref={box}>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
        <Input
          ref={input}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${uid}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? `${uid}-o${active}` : undefined}
          aria-label="Search product by name, SKU or HSN, or scan a barcode"
          className="pl-9"
          value={q}
          placeholder="Search by name, SKU or HSN, or scan a barcode"
          onChange={(e) => {
            setQ(e.target.value)
            setPicked(null)
            setOpen(true)
            setActive(-1)
          }}
          onClick={() => setOpen(true)}
          onKeyDown={onKey}
        />
        {open && (
          <div id={`${uid}-list`} role="listbox" aria-label="Products" className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-xl border border-line bg-[var(--surface-opaque)] p-1 shadow-pop">
            {found.isFetching && !found.data && <p className="px-3 py-2 text-xs text-faint">Searching…</p>}
            {found.isError && <p className="px-3 py-2 text-xs text-bad">Could not load products</p>}
            {found.data && list.length === 0 && <p className="px-3 py-2 text-xs text-faint">{dq ? `No product matches. Add it to the ${into} as a line${onCreate ? ', or create the product' : ''}.` : 'No products yet'}</p>}
            {list.map((p, i) => (
              <button
                type="button"
                role="option"
                aria-selected={i === active}
                id={`${uid}-o${i}`}
                key={p.id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(p)}
                className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover', i === active && 'bg-hover')}
              >
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[13px]">{p.name}</b>
                  <span className="block truncate text-xs text-dim">{[p.sku && `SKU ${p.sku}`, p.hsn && `HSN ${p.hsn}`, p.trackStock ? `${p.stock} ${p.unit || ''} in stock` : null].filter(Boolean).join(' · ') || p.category || '—'}</span>
                </span>
                <span className="shrink-0 text-right text-xs">
                  {(price === 'selling' || !!p.purchasePrice) && <b className="block tabular-nums text-[13px]">{inr(price === 'cost' ? p.purchasePrice : p.price, { decimals: true })}</b>}
                  {!bos && <span className="text-faint">GST {p.gstRate}%</span>}
                </span>
              </button>
            ))}
            {q.trim() && !list.some((p) => p.name.toLowerCase() === q.trim().toLowerCase()) && onCreate && (
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onCreate(q.trim(), qtyOk ? qty : '1'); reset() }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-bold text-accent hover:bg-hover">
                <Plus className="h-4 w-4" /> Create product “{q.trim()}”
              </button>
            )}
          </div>
        )}
      </div>
      <div className="flex gap-2">
        <Input className="w-20 text-right sm:w-24" inputMode="decimal" aria-label="Quantity to add" aria-invalid={!qtyOk || undefined} value={qty} onChange={(e) => setQty(e.target.value.replace(/[^0-9.]/g, ''))} onKeyDown={(e) => e.key === 'Enter' && void add()} />
        <Button className="flex-1 sm:flex-none" onClick={() => void add()} disabled={!q.trim() || !qtyOk}>
          <Plus className="h-4 w-4" /> Add to {into}
        </Button>
      </div>
    </div>
  )
}
