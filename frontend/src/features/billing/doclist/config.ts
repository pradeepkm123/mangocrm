import { addDays, ymd } from '@/lib/utils'
import type { DocType } from '@/lib/types'
import type { BDoc, Delivery, Purchase } from '../types'

/** A row of a document list: the server adds who made it; the timestamps come with every record. */
export type ListDoc = BDoc & { createdByName?: string | null; createdAt?: string }
export type ListPurchase = Purchase & { createdByName?: string | null; createdAt?: string }
/** List meta with summary=true: each status tab's count and the totals of what is in view. */
export type ListMeta = { total: number; page: number; limit: number; pages: number; tabs?: Record<string, number>; sums?: Record<string, number> }
export type ListPage<T> = { data: T[]; meta: ListMeta }

export type TabDef = { key: string; label: string }
const ALL: TabDef = { key: 'all', label: 'All' }
const CANCELLED: TabDef = { key: 'cancelled', label: 'Cancelled' }
const DRAFTS: TabDef = { key: 'drafts', label: 'Drafts' }
const OPEN: TabDef = { key: 'open', label: 'Open' }
const CLOSED: TabDef = { key: 'closed', label: 'Closed' }

/**
 * Status tabs per list, the same buckets as the server (DOC_TABS / PURCHASE_TABS).
 * Quotations: Open = sent, Closed = approved or converted, Lost = rejected. Proforma and challans
 * cannot be rejected (no Lost tab); purchases are never drafts (no Drafts tab).
 */
export const DOC_TABS: Record<DocType, TabDef[]> = {
  invoice: [ALL, { key: 'unpaid', label: 'Unpaid' }, { key: 'partial', label: 'Partial' }, { key: 'paid', label: 'Paid' }, { key: 'overdue', label: 'Overdue' }, CANCELLED, DRAFTS],
  quotation: [ALL, OPEN, CLOSED, { key: 'lost', label: 'Lost' }, CANCELLED, DRAFTS],
  proforma: [ALL, OPEN, CLOSED, CANCELLED, DRAFTS],
  challan: [ALL, OPEN, CLOSED, CANCELLED, DRAFTS],
  credit_note: [ALL, CANCELLED, DRAFTS],
}
export const PURCHASE_TABS: TabDef[] = [ALL, { key: 'unpaid', label: 'Unpaid' }, { key: 'partial', label: 'Partial' }, { key: 'paid', label: 'Paid' }, { key: 'overdue', label: 'Overdue' }, CANCELLED]

/** Every status a document of the type can have (the filter panel's Status). */
export const DOC_STATUSES: Record<DocType, string[]> = {
  quotation: ['Draft', 'Sent', 'Approved', 'Rejected', 'Converted', 'Cancelled'],
  proforma: ['Draft', 'Sent', 'Converted', 'Cancelled'],
  invoice: ['Draft', 'Unpaid', 'Partially Paid', 'Paid', 'Cancelled'],
  challan: ['Draft', 'Issued', 'Sent', 'Converted', 'Cancelled'],
  credit_note: ['Draft', 'Issued', 'Sent', 'Cancelled'],
}
export const PURCHASE_STATUSES = ['Unpaid', 'Partially Paid', 'Paid', 'Cancelled']

/** Plural names for headings and empty states. */
export const DOC_PLURAL: Record<DocType, string> = { invoice: 'invoices', quotation: 'quotations', proforma: 'proforma invoices', challan: 'delivery challans', credit_note: 'credit notes' }
/** What a document can be converted into (as on the document page). */
export const CONVERT: Partial<Record<DocType, DocType[]>> = { quotation: ['invoice', 'proforma', 'challan'], proforma: ['invoice', 'challan'], challan: ['invoice'] }

/** Delivery, as recorded in the delivery details: a vehicle or driver = by transport; a hand-over without one = collected. */
export const DELIVERY_OPTIONS = [
  { value: '', label: 'Any' },
  { value: 'transport', label: 'By transport' },
  { value: 'collected', label: 'Collected (no vehicle)' },
  { value: 'none', label: 'Not set' },
]

/** How the goods went out, from the delivery details (no vehicle and no driver = collected). */
export function deliveryOf(d?: Delivery | null): 'transport' | 'collected' | null {
  if (!d) return null
  if (d.vehicle || d.driver) return 'transport'
  if (d.deliveredTo || d.deliveredAt || d.signatureId || d.photoIds?.length) return 'collected'
  return null
}

/**
 * Past its due date, as the server counts it (the due time has gone by), and by how many calendar
 * days (IST); 0 days = due today and already past the due time.
 */
export function lateness(due?: string | null): { late: boolean; days: number } {
  if (!due || new Date(due).getTime() >= Date.now()) return { late: false, days: 0 }
  const days = Math.round((new Date(`${ymd()}T12:00:00Z`).getTime() - new Date(`${ymd(new Date(due))}T12:00:00Z`).getTime()) / 864e5)
  return { late: true, days: Math.max(0, days) }
}

// ---------------- Period ----------------
export const PERIODS = [
  { key: 'month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'quarter', label: 'This quarter' },
  { key: 'year', label: 'This year' },
  { key: 'fy', label: 'This FY' },
  { key: 'all', label: 'All time' },
] as const
export type PeriodKey = (typeof PERIODS)[number]['key']
export const DEFAULT_PERIOD: PeriodKey = 'year'
export const isPeriod = (k: string | null): k is PeriodKey => PERIODS.some((p) => p.key === k)

const monthEnd = (first: string, months = 1) => {
  const [y, m] = first.split('-').map(Number)
  const next = new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 10)
  return addDays(next, -1)
}

/** The whole period (to its last day, so documents dated later this month still show), IST dates. */
export function periodRange(key: PeriodKey, today = ymd()): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number)
  const first = `${today.slice(0, 7)}-01`
  switch (key) {
    case 'month':
      return { from: first, to: monthEnd(first) }
    case 'last_month': {
      const end = addDays(first, -1)
      return { from: `${end.slice(0, 7)}-01`, to: end }
    }
    case 'quarter': {
      const q = `${y}-${String(Math.floor((m - 1) / 3) * 3 + 1).padStart(2, '0')}-01`
      return { from: q, to: monthEnd(q, 3) }
    }
    case 'year':
      return { from: `${y}-01-01`, to: `${y}-12-31` }
    case 'fy': {
      const start = m >= 4 ? y : y - 1
      return { from: `${start}-04-01`, to: `${start + 1}-03-31` }
    }
    default:
      return { from: '', to: '' }
  }
}
