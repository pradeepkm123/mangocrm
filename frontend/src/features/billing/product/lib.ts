import type { Id } from '@/lib/types'
import type { BProduct } from '../types'

/** Product fields the Billing desk reads beyond BProduct (amounts in paise, prices stored without GST). */
export type ProductX = BProduct & {
  kind?: 'product' | 'service'
  priceInclGst?: boolean
  purchaseInclGst?: boolean
  priceGross?: number | null
  purchaseGross?: number | null
  saleValue?: number
  updatedAt?: string
  /** Specifications in the order typed (Resolution: 4 MP); a value may be empty. */
  specs?: Spec[]
  /** EAN-13 / UPC-A / EAN-8 or Code 128 text; unique in the company (scan.tsx). */
  barcode?: string
  /** On the product just saved only: what keeping its barcode in one form did to it (hyphens or spaces taken out of a number that is a barcode). */
  warning?: string
}

export type Spec = { name: string; value: string; group?: string }

export type MoveKind = 'opening' | 'purchase' | 'sale' | 'sale_return' | 'purchase_return' | 'job_issue' | 'job_return' | 'adjustment' | 'transfer'

/** A stock movement as the product window and the stock timeline show it. */
export type MoveRow = {
  id: Id
  qty: number
  balance: number
  kind: MoveKind
  unitCost: number
  note: string
  ref: { kind: string; id: Id | null; label: string } | null
  link: { kind: 'doc' | 'purchase' | 'ticket'; id: Id } | null
  by: { id: Id; name: string } | null
  at: string
  product?: { id: Id; name: string; sku: string; unit: string; category: string; archived?: boolean }
}

export type PriceInfo = { without: number; withGst: number; gst: number; savedWithGst: boolean }

export type TicketUse = { id: Id; ticketNo: number; kind: string; status: string; customer: string; engineer: string; given: number; used: number; returned: number; withEngineer: number }

export type ProductDetail = {
  product: ProductX
  selling: PriceInfo
  purchase: PriceInfo
  margin: { amount: number; pctOnCost: number } | null
  sold: { qty: number; invoices: number; returned: number }
  service: { totals: { given: number; used: number; returned: number; withEngineers: number }; tickets: TicketUse[]; ticketCount: number; hiddenTickets: number } | null
  moves: MoveRow[]
  movesTotal: number
  canSeeStock: boolean
}

export type ProductFacets = {
  total: number
  low: number
  out: number
  categories: { name: string; count: number }[]
  categoryNames: string[]
  stock: { tracked: number; inStock: number; value: number; saleValue: number } | null
}

/** Stock movement kinds, as the timeline filter and rows name them. */
export const MOVE_LABEL: Record<MoveKind, string> = {
  job_issue: 'To engineer',
  job_return: 'Back from engineer',
  sale: 'Sale',
  sale_return: 'Sales return',
  purchase: 'Purchase',
  purchase_return: 'Purchase return',
  opening: 'Opening',
  adjustment: 'Adjustment',
  transfer: 'Transfer',
}

/** Badge tone per kind: stock coming in is green, going out is red, engineers are violet. */
export const MOVE_TONE: Record<MoveKind, 'ok' | 'bad' | 'warn' | 'info' | 'accent' | 'neutral'> = {
  job_issue: 'accent',
  job_return: 'accent',
  sale: 'bad',
  sale_return: 'ok',
  purchase: 'ok',
  purchase_return: 'bad',
  opening: 'info',
  adjustment: 'warn',
  transfer: 'neutral',
}

/** "Sale · INV/2026-27/0004", "To engineer · Ticket #63", "Opening · Opening stock" without repeating words. */
export function moveTitle(m: MoveRow) {
  const label = m.ref?.label || ''
  const kind = MOVE_LABEL[m.kind] || m.kind
  if (!label || label === 'Manual adjustment' || (m.kind === 'opening' && /^opening stock$/i.test(label))) return kind
  return `${kind} · ${label}`
}

/** Older records have no kind: a SAC code (HSN 99…) on an untracked item reads as a service. */
export const isService = (p: Pick<ProductX, 'kind' | 'hsn' | 'trackStock'>) => p.kind === 'service' || (!p.kind && !p.trackStock && /^99/.test(p.hsn || ''))

/** Quantities keep up to three decimals (metres of cable, kilograms). */
export const qtyText = (n: number) => String(Math.round(n * 1000) / 1000)
export const signedQty = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${qtyText(Math.abs(n))}`

/** Price with GST (paise) from the price without GST, or the typed amount when it still matches. */
export function withGst(net: number, rate: number, typed?: number | null) {
  if (typed != null && Math.round((typed * 100) / (100 + rate)) === net) return typed
  return Math.round((net * (100 + rate)) / 100)
}
