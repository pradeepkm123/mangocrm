import type { FileRef, Id, Ref, Service, ServiceStatus } from '@/lib/types'
import { inr } from '@/lib/utils'

/** Types and helpers for service operations (backend module `serviceops`). */

export type Geo = { lat: number; lng: number; accuracy?: number; at?: string }

export type JobMaterial = {
  id: Id
  productId?: Id | null
  name: string
  unit: string
  status: 'requested' | 'issued' | 'rejected'
  bought: boolean
  requested: number
  issued: number
  used: number
  returned: number
  rate: number
  gstRate: number
  chargeable: boolean
  charged: number
  note?: string
  decisionNote?: string
  requestedBy?: Id
  requestedByName?: string
  requestedAt?: string
  issuedByName?: string
  issuedAt?: string
}
export type ExtraCharge = { id: Id; label: string; amount: number; by?: Id; byName?: string; at: string }
export type DiscountRequest = {
  amount: number
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn'
  requestedBy?: Id
  requestedByName?: string
  requestedAt?: string
  approvedAmount?: number
  note?: string
  decidedByName?: string
  decidedAt?: string
}

/** A ticket with the job workflow fields. */
export type Job = Service & {
  customerId: Service['customerId'] & { whatsapp?: string }
  startedAt?: string
  doneAt?: string
  completedAt?: string
  startLocation?: Geo
  siteLocation?: Geo
  materials: JobMaterial[]
  extras: ExtraCharge[]
  discountRequest?: DiscountRequest
  pendingReason?: string
  review?: { rating: number; comment?: string; byName?: string; at: string }
  billDocId?: { id: Id; number: string; status: string; type: string; totals?: { grandTotal: number }; amountPaid: number } | null
}

export type MaterialIssue = {
  id: Id
  serviceId: { id: Id; ticketNo: number; status: ServiceStatus; issueType?: string } | null
  ticketNo: number
  customerId?: { id: Id; name: string; phone?: string } | null
  lineId: Id
  name: string
  unit?: string
  qty: number
  receivedQty: number
  unitCost: number
  technicianId?: Ref
  helperId?: Ref
  status: 'open' | 'with_technician' | 'awaiting_decision' | 'closed'
  reason?: { kind: IssueReason; note: string; byName?: string; at: string }
  outcome?: 'returned' | 'written_off' | 'deducted'
  deductions?: { userId: Id; name?: string; amount: number }[]
  decidedByName?: string
  decidedAt?: string
  decisionNote?: string
  createdAt: string
  history?: { text: string; byName?: string; at: string }[]
}
export type IssueReason = 'will_return' | 'lost' | 'damaged' | 'used_extra'
export const REASON_LABEL: Record<IssueReason, string> = { will_return: 'Will return it', lost: 'Lost', damaged: 'Damaged', used_extra: 'Used more on the job' }
export const ISSUE_STATUS: Record<MaterialIssue['status'], { label: string; color: string }> = {
  open: { label: 'Reason needed', color: '#d9363e' },
  with_technician: { label: 'Technician will return', color: '#b07d0e' },
  awaiting_decision: { label: 'Manager to decide', color: '#8a63d2' },
  closed: { label: 'Closed', color: '#2e9e6a' },
}

export type JobDetail = {
  photos: (FileRef & { stage: 'before' | 'after'; at: string; by: Id })[]
  signature: (FileRef & { name: string; at: string }) | null
  parts: { base: number; extras: number; materials: number; total: number }
  issues: MaterialIssue[]
  cases: { id: Id; caseNo: number; item: string; status: string; partnerId?: { id: Id; name: string } | null }[]
  collections: { id: Id; paymentId: Id; amount: number; mode: string; status: 'with_collector' | 'confirmed'; userId?: { id: Id; name: string }; confirmedByName?: string; createdAt: string }[]
  previous: number
  custody: { id: Id; name: string; qty: number; unit: string }[]
  can: { crew: boolean; work: boolean; decide: boolean; issue: boolean; request: boolean; price: boolean; collect: boolean; bill: boolean; warranty: boolean }
}

export type JobCard = {
  id: Id
  ticketNo: number
  kind: 'Service' | 'Job'
  status: ServiceStatus
  priority: Service['priority']
  issueType?: string
  description?: string
  scheduledAt?: string
  startedAt?: string
  doneAt?: string
  createdAt: string
  address?: string
  customer: { id: Id; name: string; company?: string; phone?: string; whatsapp?: string; address?: string; city?: string }
  technician?: Ref
  helper?: Ref
  siteLocation?: Geo
  role: 'tech' | 'helper'
  due: number
  pendingReason?: string
  discountPending: boolean
  custody: number
}

export type TechDashboard = {
  date: string
  counts: { new: number; inProgress: number; pending: number; awaiting: number; doneToday: number; doneMonth: number; doneTotal: number }
  today: JobCard[]
  upcoming: JobCard[]
  collections: { today: number; todayCount: number; withMe: number; withMeByMode: { mode: string; total: number; n: number }[] }
  custody: { serviceId: Id; ticketNo: number; name: string; qty: number; unit: string }[]
  openIssues: number
  discounts: { mine: { serviceId: Id; ticketNo: number; amount: number; reason: string; at: string }[]; toDecide: number }
  materialRequests: number
}

export type PickProduct = { id: Id; name: string; sku?: string; unit?: string; category?: string; price: number; gstRate: number; rate: number; stock: number; trackStock: boolean; shortlisted: boolean }

export type ServiceConfig = { jobTypes: string[]; overdueDays: number; issueTypes: string[]; products: { id: Id; name: string; sku?: string; unit?: string; stock: number; trackStock: boolean; active: boolean }[] }

export const PAY_MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'] as const

export const due = (s: { charges: number; discount: number; paid: number }) => s.charges - s.discount - s.paid
export const outstanding = (m: JobMaterial) => (m.status === 'issued' && !m.bought ? Math.max(0, Math.round((m.issued - m.used - m.returned) * 1000) / 1000) : 0)
export const qty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''))

/** Indian mobile numbers without a country code get 91 in front for wa.me / tel links. */
export function intlPhone(phone?: string | null) {
  const d = (phone || '').replace(/\D/g, '')
  if (!d) return ''
  if (d.length === 10) return `91${d}`
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`
  return d
}
export const waLink = (phone: string | undefined | null, text: string) => {
  const p = intlPhone(phone)
  return p ? `https://wa.me/${p}?text=${encodeURIComponent(text)}` : ''
}
/** Directions to the pinned site, or a search for the address. */
export const mapsFor = (loc?: Geo | null, address?: string | null) =>
  loc?.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lng}` : address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}` : ''

/** Plain-text job report for WhatsApp click-to-chat. */
export function jobReport(s: Job, org?: string) {
  const used = (s.materials || []).filter((m) => m.status === 'issued' && m.used > 0)
  const lines = [
    `${org ? `${org} — ` : ''}${s.kind} report #${s.ticketNo}`,
    `Customer: ${s.customerId.name}`,
    s.issueType ? `Work: ${s.issueType}` : '',
    s.resolution ? `Done: ${s.resolution}` : '',
    used.length ? `Material used: ${used.map((m) => `${m.name} × ${qty(m.used)} ${m.unit}`).join(', ')}` : '',
    s.technicianId?.name ? `Technician: ${s.technicianId.name}` : '',
    `Total: ${inr(s.charges - s.discount)}${s.discount ? ` (after ${inr(s.discount)} discount)` : ''}`,
    `Paid: ${inr(s.paid)}${due(s) > 0 ? ` · Balance: ${inr(due(s))}` : ''}`,
    'Thank you for choosing us.',
  ]
  return lines.filter(Boolean).join('\n')
}

// ---------------- Warranty & service ----------------

/** What the UI calls each case status (the API keeps the workflow names, e.g. "With partner"). */
const CASE_LABEL: Record<string, string> = { Received: 'New', 'In repair': 'In progress', 'With partner': 'With vendor', 'Back from partner': 'Back from vendor' }
export const caseLabel = (s: string) => CASE_LABEL[s] || s
/** Case type: "Repair" in the API is shown as Service. */
export const kindLabel = (k: string) => (k === 'Repair' ? 'Service' : 'Warranty')

// GSTIN of a W&S vendor

/** GST state codes (first two digits of a GSTIN). Mirrors backend/src/modules/serviceops/gstin.js. */
export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
  '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland',
  '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha',
  '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '25': 'Dadra and Nagar Haveli and Daman and Diu', '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra', '28': 'Andhra Pradesh', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
}
export const INDIAN_STATES = [...new Set(Object.values(GST_STATES))].sort()

const GST_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
/** Check character of a GSTIN (mod-36 over the first 14 characters). */
export function gstinCheckChar(first14: string) {
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const p = GST_CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1)
    sum += Math.floor(p / 36) + (p % 36)
  }
  return GST_CHARS[(36 - (sum % 36)) % 36]
}
/** null when the GSTIN is valid (format, state code, check digit), else the reason. */
export function gstinProblem(raw: string) {
  const g = raw.trim().toUpperCase()
  if (!/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/.test(g)) return 'Enter a valid 15-character GSTIN'
  if (!GST_STATES[g.slice(0, 2)]) return 'The first two digits are not a GST state code'
  if (gstinCheckChar(g) !== g[14]) return 'The GSTIN check digit does not match: check for a typing mistake'
  return null
}
export type GstinLookup = { gstin: string; state: string | null; provider: boolean; legalName?: string; tradeName?: string; address?: string; city?: string; pincode?: string; status?: string }
