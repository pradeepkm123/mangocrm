export type Id = string
export type Ref = { id: Id; name: string; phone?: string } | null

/** Record visibility of a role: everything, their branch only (branch admins), own + reports, or own. */
export type RoleScope = 'all' | 'branch' | 'team' | 'own'

export type Profile = {
  user: { id: Id; name: string; email: string; phone?: string; title?: string; photoUrl?: string | null; emailVerified: boolean; branchId?: Id | null; twoFactor?: { enabled: boolean; enabledAt: string | null }; prefs?: { theme?: 'light' | 'dark' | 'system'; language?: string; notifySound?: boolean } }
  tenant: { id: Id; name: string; slug: string; plan: string; planInfo: { name: string; maxUsers: number }; settings: OrgSettings }
  role: { id: Id; name: string; key: string; scope: RoleScope; worksLike?: string | null }
  permissions: string[]
  /** Plan features: leads, service, billing, attendance, field, whatsapp, automation, ai. */
  features: string[]
  /** Plans & billing on for the platform. Off (the default): no Plan & billing page, trial strip or limits. */
  plans?: boolean
  /** Plan period (null for the platform owner). kind 'none' = assigned plan with no end date;
   *  'unlimited' = plans & billing are off, so everything is on and nothing ends. */
  subscription?: PlanState | null
  platformRole: 'superadmin' | null
  /** Held to their home branch (role scope 'branch'): the branch switcher cannot widen what they see. */
  branchLocked?: boolean
  /** AI calls switched on for the platform (AI_CALLS_ENABLED on the server). Off: no AI calls page. */
  aiCalls?: boolean
  /** Set for a vendor's, distributor's or dealer's partner portal login: the app shows the portal only. */
  partner?: {
    id: Id; kind: 'vendor' | 'distributor' | 'dealer'; name: string
    /** Its role inside the partner: can is null for the business administrator, who may do everything. */
    role?: { name: string; admin: boolean; can: string[] | null }
  } | null
  /** The company requires two-factor sign-in of this person and it is not set up yet: only its set-up is open. */
  twoFactorSetup?: boolean
}

export type PlanState = {
  kind: 'trial' | 'paid' | 'free' | 'none' | 'unlimited'
  /** What the plan was before it ended (free after expiry). */
  was: 'trial' | 'paid' | null
  plan: string
  until: string | null
  daysLeft: number | null
  expired: boolean
  seats: number
  all: boolean
}

/** A stored file as returned by the API. `url` is a signed, time-limited link usable in <img>/<audio>. */
export type FileRef = { id: Id; name: string; mime: string; size: number; purpose?: string; url: string; createdAt?: string }

export type OrgSettings = {
  gstin?: string
  legalName?: string
  address?: string
  state?: string
  phone?: string
  email?: string
  /** Printed on tax invoices and ledgers besides the above (Settings > Business & GST details); each may be empty. */
  pincode?: string
  altPhone?: string
  pan?: string
  cin?: string
  udyam?: string
  invoiceTerms?: string
  leadSources?: string[]
  /** "Interested in" choices on the lead form (Settings → Lead sources, interests & call reasons). */
  interests?: string[]
  issueTypes?: string[]
  leadAutoAssign?: 'off' | 'round_robin'
}

export type Page<T> = { data: T[]; meta: { total: number; page: number; limit: number; pages: number } }

export type Note = { id: Id; text: string; byName?: string; at: string }
export type History = { from?: string | null; to: string; byName?: string; at: string; note?: string }

export const LEAD_STAGES = ['New Enquiry', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation', 'Closed Won', 'Closed Lost'] as const
export type LeadStage = (typeof LEAD_STAGES)[number]
export const STAGE_COLOR: Record<LeadStage, string> = {
  'New Enquiry': '#4a6fd1',
  Contacted: '#2fa38a',
  'Site Visit': '#8a63d2',
  Quotation: '#b07d0e',
  Negotiation: '#e07b2e',
  'Closed Won': '#2e9e6a',
  'Closed Lost': '#d9363e',
}

export type Lead = {
  id: Id
  branchId?: Id | null
  leadNo: number
  title?: string
  firstName: string
  lastName?: string
  name?: string
  company?: string
  email?: string
  phone?: string
  whatsapp?: string
  location?: string
  source?: string
  industry?: string
  interest?: string
  value: number
  priority: 'Hot' | 'Warm' | 'Cold'
  stage: LeadStage
  score: number
  followUp?: string | null
  lostReason?: string
  assigneeId?: Ref
  tags?: string[]
  notes?: Note[]
  history?: History[]
  convertedAt?: string
  customerId?: { id: Id; name: string } | null
  /** The site, pinned on a site visit. */
  siteLocation?: { lat: number; lng: number; accuracy?: number; at?: string; byName?: string } | null
  createdAt: string
  updatedAt: string
}

export type Customer = {
  id: Id
  branchId?: Id | null
  name: string
  company?: string
  email?: string
  phone?: string
  whatsapp?: string
  gstin?: string
  address?: string
  /** empty = goods go to the billing address */
  shippingAddress?: string
  city?: string
  pincode?: string
  state?: string
  tags?: string[]
  notes?: Note[]
  tickets?: number
  due?: number
  createdAt: string
}

export const SERVICE_STATUSES = ['New', 'Assigned', 'In Progress', 'Work Pending', 'Awaiting Payment', 'Resolved', 'Cancelled'] as const
export type ServiceStatus = (typeof SERVICE_STATUSES)[number]
export const SERVICE_COLOR: Record<ServiceStatus, string> = {
  New: '#4a6fd1',
  Assigned: '#8a63d2',
  'In Progress': '#e07b2e',
  'Work Pending': '#b07d0e',
  'Awaiting Payment': '#d9363e',
  Resolved: '#2e9e6a',
  Cancelled: '#8b8a9b',
}
/** Valid next statuses, mirroring the server's workflow. */
export const SERVICE_FLOW: Record<ServiceStatus, ServiceStatus[]> = {
  New: ['Assigned', 'Cancelled'],
  Assigned: ['In Progress', 'New', 'Cancelled'],
  'In Progress': ['Work Pending', 'Awaiting Payment', 'Resolved', 'Cancelled'],
  'Work Pending': ['In Progress', 'Cancelled'],
  'Awaiting Payment': ['Resolved', 'In Progress'],
  Resolved: ['In Progress'],
  Cancelled: ['New'],
}

export type Service = {
  id: Id
  branchId?: Id | null
  ticketNo: number
  kind: 'Service' | 'Job'
  /** null when this login may not see the customer (another branch’s) or it was removed. */
  customerId: { id: Id; name: string; company?: string; phone?: string; address?: string } | null
  /** One or more issue types, comma-separated ("Camera Issue, Automation Issue"). */
  issueType?: string
  /** The product or model being serviced, as written. */
  product?: string
  description?: string
  priority: 'Low' | 'Normal' | 'High' | 'Urgent'
  status: ServiceStatus
  technicianId?: Ref
  helperId?: Ref
  scheduledAt?: string
  address?: string
  charges: number
  discount: number
  paid: number
  resolution?: string
  cancelReason?: string
  notes?: Note[]
  history?: History[]
  payments?: Payment[]
  createdAt: string
}

export const DOC_TYPES = ['quotation', 'proforma', 'invoice', 'challan', 'credit_note'] as const
export type DocType = (typeof DOC_TYPES)[number]
export const DOC_LABEL: Record<DocType, string> = { quotation: 'Quotation', proforma: 'Proforma', invoice: 'Invoice', challan: 'Delivery challan', credit_note: 'Credit note' }

export type LineItem = {
  productId?: Id | null
  name: string
  /** Printed under the name: serial numbers, warranty, model details (one per line). */
  description?: string
  hsn?: string
  qty: number
  unit?: string
  unitPrice: number
  discountPct?: number
  gstRate: number
  amount?: number
  taxable?: number
  cgst?: number
  sgst?: number
  igst?: number
  total?: number
}
/** taxable includes other charges (charges, absent on older documents) and the GST includes their tax. */
export type Totals = { subTotal: number; discount: number; taxable: number; cgst: number; sgst: number; igst: number; charges?: number; roundOff: number; grandTotal: number }
export type BillingDoc = {
  id: Id
  type: DocType
  number: string
  date: string
  dueDate?: string
  validUntil?: string
  customerId: Id
  customerSnapshot: { name: string; company?: string; gstin?: string; address?: string; shippingAddress?: string; city?: string; pincode?: string; state?: string; phone?: string; email?: string }
  status: string
  interState: boolean
  items: LineItem[]
  extraDiscount: number
  totals: Totals
  amountPaid: number
  balance: number
  notes?: string
  terms?: string
  payments?: Payment[]
  sourceDocId?: Id
}

export type Product = { id: Id; name: string; sku?: string; hsn?: string; category?: string; unit?: string; price: number; gstRate: number; active: boolean }

export type Payment = {
  id: Id
  amount: number
  mode: string
  reference?: string
  receivedAt: string
  note?: string
  customerId?: { id: Id; name: string; phone?: string } | Id
  docId?: { id: Id; number: string } | Id | null
  serviceId?: { id: Id; ticketNo: number } | Id | null
  receivedBy?: { id: Id; name: string } | Id
  /** The cash or bank account the money went into (named when the API includes it). */
  accountId?: { id: Id; name: string; kind?: string } | Id | null
}

export type Task = {
  id: Id
  title: string
  description?: string
  date: string
  time?: string
  priority: 'Low' | 'Normal' | 'High'
  type: 'Task' | 'Call' | 'Meeting' | 'Follow-up'
  assigneeId: Ref | Id
  done: boolean
  recurrence: 'none' | 'daily' | 'weekly' | 'monthly'
  /** `open: false`: this login cannot open the record, so show its name without a link. */
  related?: { kind: 'lead' | 'customer' | 'service'; id: Id; label: string; open?: boolean } | null
  createdBy?: Ref | Id
  /** Voice message: signed, time-limited URL of the recording. */
  voiceUrl?: string | null
  voiceSeconds?: number
  /** A sub-task's parent (populated in the day view: its title). */
  parentId?: Id | { id: Id; title: string; done: boolean; date: string } | null
  /** The to-dos this one waits for. */
  blockedBy?: Id[]
  proof?: { need: ProofNeed; docId?: Id; paymentId?: Id; fileIds?: Id[]; note?: string; at?: string }
  /** Signed links to the proof files. */
  proofUrls?: string[]
  verify?: { state: 'waiting_proof' | 'waiting_check' | 'verified' | 'disputed'; byName?: string; at?: string; note?: string }
  blocker?: { reason: string; at: string; byName?: string }
  history?: { at: string; byName?: string; what: string }[]
}
export type ProofNeed = 'invoice' | 'payment' | 'dispatch' | 'photo' | 'document' | 'customer_reply'

export type Member = {
  id: Id
  photoUrl?: string | null
  name: string
  email: string
  phone?: string
  /** Date of birth (YYYY-MM-DD); only sent to people who edit members. */
  dob?: string | null
  title?: string
  status: 'invited' | 'active' | 'disabled'
  roleId: { id: Id; name: string; key: string; scope: string }
  managerId?: { id: Id; name: string } | null
  branchId?: { id: Id; name: string; code?: string | null } | null
  lastLoginAt?: string
  /** One-person feature overrides on top of the role (Roles & features). */
  permGrants?: string[]
  permRevokes?: string[]
  /** Two-factor sign-in on (the key itself never leaves the server). */
  twoFactor?: { enabled: boolean; enabledAt: string | null }
  /** The last invitation email to this login (a member who has not joined yet): what happened to it. */
  lastInviteMail?: { at: string; delivered: boolean; via: 'platform' | 'company' | null; reason: string | null } | null
}

export type Role = { id: Id; key: string; name: string; system: boolean; scope: RoleScope; permissions: string[]; users: number; worksLike?: string | null }

export type Notification = { id: Id; type: string; title: string; body?: string; link?: string; readAt?: string | null; createdAt: string }
export type AuditEntry = { id: Id; userName?: string; action: string; entity?: string; entityId?: Id; summary?: string; createdAt: string; changes?: unknown; open?: boolean }
export type SearchHit = { kind: string; id: Id; title: string; sub: string; link: string; docType?: string }
