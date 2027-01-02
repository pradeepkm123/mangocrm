import type { FileRef, Id, Ref, Service, ServiceStatus } from '@/lib/types'
import { inr } from '@/lib/utils'

/** Types and helpers for service operations (backend module `serviceops`). */

export type Geo = { lat: number; lng: number; accuracy?: number; at?: string; byName?: string; source?: string }

export type VisitMode = 'onsite' | 'carry_in' | 'remote'
export const VISIT_MODE: Record<VisitMode, string> = { onsite: 'On site', carry_in: 'Carry-in', remote: 'Remote' }
export type PhotoStage = 'before' | 'after' | 'report'
export const STAGE_LABEL: Record<PhotoStage, string> = { before: 'Before', after: 'After', report: 'Report' }
export type JobPhoto = FileRef & { stage: PhotoStage; at: string; by?: Id }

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

/**
 * The server sends no customer when this login may not see them (another branch’s customer) or the
 * record was removed. The ticket still opens: a labelled stand-in, with `hidden` keeping out whatever
 * needs the real customer.
 */
export const withCustomer = (s: Job): Job => (s.customerId ? s : { ...s, customerId: { id: '', name: 'Customer not shown', hidden: true } })

/** A ticket with the job workflow fields. */
export type Job = Service & {
  /** `hidden` marks the stand-in that `withCustomer` puts where the server sent none. */
  customerId: NonNullable<Service['customerId']> & { whatsapp?: string; city?: string; hidden?: boolean }
  visitMode?: VisitMode
  reportNo?: number
  createdBy?: Id
  startedAt?: string
  doneAt?: string
  completedAt?: string
  startLocation?: Geo
  siteLocation?: Geo
  /** The Google Maps link given when the ticket was booked. */
  mapUrl?: string
  materials: JobMaterial[]
  extras: ExtraCharge[]
  discountRequest?: DiscountRequest
  pendingReason?: string
  review?: { rating: number; engineerRating?: number; comment?: string; byName?: string; at: string; approvedByName?: string; approvedAt?: string }
  billDocId?: { id: Id; number: string; status: string; type: string; totals?: { grandTotal: number }; amountPaid: number } | null
  /** Office billing: the office prices the work and makes the bill before payment. */
  billing?: 'site' | 'office'
  quote?: { lines: BillLine[]; notes?: string; savedAt?: string; savedByName?: string }
  bill?: { no: number; lines: BillLine[]; total: number; notes?: string; at: string; byName?: string }
  closedAt?: string
}

/** A line of the office's quotation or bill (rate in paise, GST inclusive). */
export type BillLine = { label: string; qty: number; unit?: string; rate: number; productId?: Id; gstRate?: number }
export const lineAmount = (l: Pick<BillLine, 'qty' | 'rate'>) => Math.round((Number(l.qty) || 0) * (Number(l.rate) || 0))

/** Desk stages: the status cards and the pipeline columns. */
export type Stage = 'new' | 'assigned' | 'in_progress' | 'pending' | 'billing' | 'payment' | 'resolved' | 'cancelled'
export const STAGE: Record<Stage, { label: string; color: string }> = {
  new: { label: 'New', color: '#4a6fd1' },
  assigned: { label: 'Assigned', color: '#8a63d2' },
  in_progress: { label: 'On-process', color: '#e07b2e' },
  pending: { label: 'Pending', color: '#b07d0e' },
  billing: { label: 'Billing', color: '#0e7fa8' },
  payment: { label: 'Payment', color: '#d9363e' },
  resolved: { label: 'Resolved', color: '#2e9e6a' },
  cancelled: { label: 'Cancelled', color: '#8b8a9b' },
}

/**
 * Who may re-allocate, and when: open tickets, and finished work waiting for the office bill
 * (Billing) or for payment (Payment), until the office has made the bill.
 */
export const canReallocate = (s: Job, job?: JobDetail) =>
  !!job?.can.reallocate && (['New', 'Assigned', 'In Progress', 'Work Pending'].includes(s.status) || (s.status === 'Awaiting Payment' && !s.bill?.no))

/** A ticket on the desk's cards (list and pipeline). */
export type DeskTicket = Job & { stage: Stage; due: number; createdByName: string | null; createdByRole: string | null }

/** Service engineers right now (GET /crew/engineers). */
export type EngineerJob = { id: Id; ticketNo: number; kind: string; status: ServiceStatus; issueType: string | null; customer: string | null; role: 'tech' | 'helper'; partner: string | null; scheduledAt: string | null; open?: boolean }
export type Engineer = {
  id: Id; name: string; phone: string | null; role: string | null; photoUrl?: string | null; state: 'free' | 'busy' | 'away'
  jobs: EngineerJob[]; checkIn: string | null; checkOut: string | null
  leave: { kind: 'leave' | 'weekoff'; half: 'first' | 'second' | null } | null
  lastDone: { at: string; ticketNo: number } | null
}
/** needsCheckIn: the company uses attendance (someone checked in this past week), so Free also means checked in. */
export type EngineersBoard = { engineers: Engineer[]; counts: { free: number; busy: number; away: number; all: number }; attendance: boolean; needsCheckIn: boolean; today: string }

export type MaterialIssue = {
  id: Id
  serviceId: { id: Id; ticketNo: number; status: ServiceStatus; issueType?: string; open?: boolean } | null // open false: a ticket this login cannot open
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
  deductions?: { userId: Id; name?: string; amount: number; advanceId?: Id }[]
  receipts?: { qty: number; note?: string; byName?: string; at: string }[]
  foundByName?: string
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

export type Allocation = {
  id: Id
  technicianId?: Id
  technicianName?: string
  helperId?: Id
  helperName?: string
  status: ServiceStatus
  /** The desk stage it was in ("billing" = done, waiting for the office bill). */
  stage?: Stage
  assignedAt?: string
  startedAt?: string
  pendingReason?: string
  startLocation?: Geo
  photos: JobPhoto[]
  charges?: number
  paid?: number
  /** Finished work taken back from Billing: when and how it was done and how it was being billed. */
  doneAt?: string
  doneByName?: string
  resolution?: string
  billing?: 'site' | 'office'
  quoteTotal?: number
  byName?: string
  at: string
}
export type VoiceNote = FileRef & { seconds: number; by: Id; byName?: string; at: string }
export type WaNumberRef = { id: Id; label: string; displayNumber: string; ready: boolean }

export type JobDetail = {
  photos: JobPhoto[]
  signature: (FileRef & { name: string; at: string }) | null
  engineerSignature: (FileRef & { name: string; at: string }) | null
  parts: { base: number; extras: number; materials: number; total: number }
  issues: MaterialIssue[]
  cases: { id: Id; caseNo: number; item: string; status: string; partnerId?: { id: Id; name: string } | null; open?: boolean }[]
  collections: { id: Id; paymentId: Id; amount: number; mode: string; status: 'with_collector' | 'confirmed'; userId?: { id: Id; name: string }; confirmedByName?: string; createdAt: string }[]
  previous: number
  createdByName: string | null
  /** Job title (else role name) of the person who created the ticket. */
  createdByRole?: string | null
  assignedAt: string | null
  allocations: Allocation[]
  voice: VoiceNote[]
  location: (Geo & { fromTicketNo: number | null }) | null
  wa: { available: false } | { available: true; number: WaNumberRef | null }
  report: { no: number; path: string } | null
  custody: { id: Id; name: string; qty: number; unit: string }[]
  /** Lines to start the office's quotation from (the ticket's charges). */
  quoteSuggest: BillLine[]
  /** Sent for office billing and the bill is not made yet. */
  awaitingBill: boolean
  /** What the store holds now of each stocked product on the work form (by product id). */
  stock?: Record<string, number>
  can: {
    crew: boolean; work: boolean; decide: boolean; issue: boolean; request: boolean; price: boolean; collect: boolean; bill: boolean; warranty: boolean
    reallocate: boolean; editCustomer: boolean; voice: boolean; approveReview: boolean; cancel: boolean; remove: boolean
    /** May write the quotation and make the bill (office billing). */
    quote: boolean
    /** May confirm a technician's cash hand-over (accounts). */
    confirmCollection: boolean
  }
}

/** An earlier ticket of the same customer (customer history). */
export type PrevVisit = {
  id: Id; ticketNo: number; kind: string; issueType?: string; description?: string; status: ServiceStatus; technician?: string; helper?: string
  createdAt: string; doneAt?: string; resolution?: string; total: number; paid: number; rating?: number; visitMode: VisitMode
  branch: string | null; photos: number; allocations: number; materials: { name: string; used: number; unit: string }[]
  readable?: boolean; open?: boolean // false: this login cannot open the visit / that ticket's own page
}
/** One earlier visit, opened from the customer history. */
export type PastVisit = {
  canOpen: boolean
  id: Id; ticketNo: number; kind: string; issueType?: string; product?: string; status: ServiceStatus; visitMode: VisitMode; branch: string | null
  customer: { name: string; phone?: string; area: string }
  times: { created: string; assigned: string | null; started: string | null; finished: string | null; resolved: string | null }
  engineer: string | null; helper: string | null; createdBy: string | null
  problem: string; workDone: string; photos: JobPhoto[]; materials: { name: string; qty: number; unit: string }[]
  total: number; paid: number; rating: number | null
  review: { rating: number; engineerRating: number | null; comment: string } | null
  signatures: { engineer: VisitSignature | null; customer: VisitSignature | null }
  /** The team's chat on that ticket (null when there is none, or for people without team chat). */
  chat: { count: number; messages: { id: Id; by: string; kind: 'text' | 'attachment' | 'voice'; text: string; files: number; at: string }[] } | null
  timeline: { from?: string; to?: string; byName?: string; at: string; note?: string }[]
  report: { no: number; path: string } | null
}
export type VisitSignature = { url: string; name: string; at: string | null }

/** A ticket's issue types: "Camera Issue, Automation Issue" → ['Camera Issue', 'Automation Issue']. */
export const issueList = (v?: string | null) => (v || '').split(',').map((x) => x.trim()).filter(Boolean)

/** The customer's service report (public page, no login). */
export type PublicReport = {
  org: { name: string; address: string; phone: string; gstin: string; logo: string | null }
  reportNo: number | null
  ticketNo: number
  kind: string
  issueType: string
  paidService: boolean
  visitMode: VisitMode
  engineer: string | null
  helper: string | null
  customer: { name: string; phone: string; area: string }
  times: { created: string; assigned: string | null; started: string | null; finished: string | null; resolved: string | null }
  problem: string
  workDone: string
  materials: { name: string; qty: number; unit: string }[]
  signatures: { engineer: { url: string; name: string; at: string } | null; customer: { url: string; name: string; at: string } | null }
  feedback: { phone: string; message: string }
  seal: { url: string; name: string } | null
  review: { url: string } | null
}

/** Timestamp tiles that happened, in order. */
export function timeTiles(t: { created: string; assigned: string | null; started: string | null; finished: string | null; resolved: string | null }) {
  return [
    ['Ticket created', t.created],
    ['Assigned', t.assigned],
    ['Work started', t.started],
    ['Finished', t.finished],
    ['Resolved', t.resolved],
  ].filter((x): x is [string, string] => !!x[1])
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
  mapUrl?: string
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
/** Directions to the pinned site, else the ticket's Google Maps link, else a search for the address. */
export const mapsFor = (loc?: Geo | null, address?: string | null, mapUrl?: string | null) =>
  loc?.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lng}` : mapUrl || (address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}` : '')

/** Plain-text job report for WhatsApp click-to-chat (with the customer's report link when there is one). */
export function jobReport(s: Job, org?: string, reportUrl?: string) {
  const used = (s.materials || []).filter((m) => m.status === 'issued' && m.used > 0)
  const lines = [
    `${org ? `${org} — ` : ''}${s.kind} report #${s.ticketNo}`,
    s.customerId.hidden ? '' : `Customer: ${s.customerId.name}`,
    s.issueType ? `Work: ${s.issueType}` : '',
    s.resolution ? `Done: ${s.resolution}` : '',
    used.length ? `Material used: ${used.map((m) => `${m.name} × ${qty(m.used)} ${m.unit}`).join(', ')}` : '',
    s.technicianId?.name ? `Technician: ${s.technicianId.name}` : '',
    `Total: ${inr(s.charges - s.discount)}${s.discount ? ` (after ${inr(s.discount)} discount)` : ''}`,
    `Paid: ${inr(s.paid)}${due(s) > 0 ? ` · Balance: ${inr(due(s))}` : ''}`,
    reportUrl ? `Service report: ${reportUrl}` : '',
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
