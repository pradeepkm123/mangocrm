/** AI calls (backend modules/aicalls): campaigns of calls placed by the company's Bolna voice agent. */

export type Purpose = 'qualify' | 'followup' | 'payment' | 'feedback'
export type Lang = 'auto' | 'en' | 'ta' | 'hi'
export type CampaignStatus = 'draft' | 'running' | 'paused' | 'done' | 'cancelled'
export type ItemStatus = 'pending' | 'calling' | 'finishing' | 'done' | 'no_answer' | 'busy' | 'failed' | 'skipped' | 'cancelled'
export type Outcome =
  | 'interested'
  | 'not_interested'
  | 'callback'
  | 'promised_payment'
  | 'paid_already'
  | 'feedback_given'
  | 'complaint'
  | 'wrong_number'
  | 'opted_out'
  | 'no_conversation'
  | 'other'

export type Counts = Record<ItemStatus | 'total', number>

export type Campaign = {
  id: string
  name: string
  purpose: Purpose
  language: Lang
  instructions?: string
  createLeads: boolean
  status: CampaignStatus
  blockedReason?: string | null
  fileName?: string
  ignoredRows: number
  createdBy: { id: string; name?: string } | null
  createdAt: string
  startedAt?: string
  finishedAt?: string | null
  sample?: boolean
  counts: Counts
  outcomes?: Partial<Record<Outcome, number>>
}

export type Match = { kind: 'lead' | 'customer'; id: string; label: string }

/** What the CRM knows about a matched person, as the viewer may see it. */
export type Details =
  | {
      kind: 'lead'
      id: string
      label: string
      name: string
      company: string | null
      stage: string
      priority: string
      interest: string | null
      source: string | null
      location: string | null
      value: number | null
      followUp: string | null
      assignee: { id: string; name: string } | null
      notes: string[]
    }
  | {
      kind: 'customer'
      id: string
      label: string
      name: string
      company: string | null
      address: string | null
      owner: { id: string; name: string } | null
      outstanding?: { total: number; invoices: { number: string; balance: number; dueDate: string | null }[] }
      lastService: { ticketNo: number; issueType: string | null; status: string; completedAt: string | null; technician: string | null } | null
    }

export type SheetRow = {
  line: number
  name: string
  phone: string
  company: string
  email: string
  language: 'en' | 'ta' | 'hi' | null
  note: string
  amount: number | null
  phoneKey: string | null
  problem: string | null
  match: Match | null
  details: Details | null
  optedOut: boolean
}

export const FIELDS = ['name', 'phone', 'company', 'email', 'language', 'note', 'amount'] as const
export type FieldKey = (typeof FIELDS)[number]
export type Mapping = Record<FieldKey, string>

export type Preview = {
  headings: string[]
  mapping: Mapping
  counts: { rows: number; ready: number; problems: number; optedOut: number; leads: number; customers: number; notInCrm: number }
  rows: SheetRow[]
}

export type CallResult = {
  outcome: Outcome
  summary?: string
  interest?: 'high' | 'medium' | 'low' | 'none' | null
  requirement?: string | null
  budget?: string | null
  timeline?: string | null
  followUpDate?: string | null
  callbackDate?: string | null
  callbackTime?: string | null
  humanRequested?: boolean
  paymentPromiseDate?: string | null
  paymentPromiseAmount?: number | null
  rating?: number | null
  complaint?: string | null
  optOut?: boolean
  wrongNumber?: boolean
  language?: string | null
}

export type Item = {
  id: string
  campaignId: string
  line: number
  name?: string
  phone: string
  company?: string
  email?: string
  language?: 'en' | 'ta' | 'hi' | null
  note?: string
  amount?: number
  match?: Match
  status: ItemStatus
  attempts: number
  nextAttemptAt?: string | null
  lastAttemptAt?: string
  calledAt?: string
  providerStatus?: string | null
  endedReason?: string
  durationSec?: number
  cost?: number
  recordingUrl?: string
  providerSummary?: string
  transferred?: boolean
  result?: CallResult
  analysis?: { status: 'done' | 'off' | 'failed'; reason?: string; model?: string }
  saved?: { text: string; link?: string }[]
  error?: string | null
}

export type ItemFull = Item & {
  transcript?: string
  details: Details | null
  campaign: { id: string; name: string; purpose: Purpose; status: CampaignStatus; sample?: boolean } | null
}

export type ItemPage = { items: Item[]; total: number; page: number; limit: number }

export type Settings = {
  provider: 'Bolna'
  agentId: string
  fromNumber: string
  agentName: string
  callStart: string
  callEnd: string
  days: number[]
  maxAttempts: number
  retryGapMin: number
  transferNumber: string
  officeStart: string
  officeEnd: string
  hasApiKey: boolean
  apiKeyHint: string | null
  webhookUrl: string | null
  configured: boolean
  missing: string[]
  aiReady: boolean
  agentPrompt: string
  welcomeMessage: string
  /** Prompt and welcome message per language, for a multilingual Bolna agent. */
  languages?: Record<'en' | 'ta' | 'hi', { prompt: string; welcome: string }>
}

export type OptOut = {
  id: string
  phoneKey: string
  phone?: string
  name?: string
  reason?: string
  source: 'call' | 'manual'
  by: { id: string; name?: string } | null
  createdAt: string
}

export const PURPOSES: { value: Purpose; label: string; hint: string }[] = [
  { value: 'qualify', label: 'Qualify new leads', hint: 'Find out who is interested, what they need, their budget and when.' },
  { value: 'followup', label: 'Follow up enquiries', hint: 'Check on an enquiry or quotation and agree the next step.' },
  { value: 'payment', label: 'Payment reminders', hint: 'Politely remind about pending bills and note the promised date.' },
  { value: 'feedback', label: 'Service feedback', hint: 'Ask how a service or visit went, a rating and any complaint.' },
]
export const PURPOSE_LABEL = Object.fromEntries(PURPOSES.map((p) => [p.value, p.label])) as Record<Purpose, string>
export const LANG_LABEL: Record<Lang, string> = { auto: 'From the list (else English)', en: 'English', ta: 'Tamil', hi: 'Hindi' }

export const STATUS_LABEL: Record<CampaignStatus, string> = { draft: 'Draft', running: 'Calling', paused: 'Paused', done: 'Done', cancelled: 'Cancelled' }
export const STATUS_TONE = { draft: 'neutral', running: 'info', paused: 'warn', done: 'ok', cancelled: 'neutral' } as const

export const ITEM_LABEL: Record<ItemStatus, string> = {
  pending: 'Waiting',
  calling: 'On call',
  finishing: 'Saving results',
  done: 'Reached',
  no_answer: 'No answer',
  busy: 'Busy',
  failed: 'Failed',
  skipped: 'Skipped',
  cancelled: 'Cancelled',
}
export const ITEM_TONE = {
  pending: 'neutral',
  calling: 'info',
  finishing: 'info',
  done: 'ok',
  no_answer: 'warn',
  busy: 'warn',
  failed: 'bad',
  skipped: 'neutral',
  cancelled: 'neutral',
} as const

export const OUTCOME_LABEL: Record<Outcome, string> = {
  interested: 'Interested',
  not_interested: 'Not interested',
  callback: 'Call back',
  promised_payment: 'Promised to pay',
  paid_already: 'Says already paid',
  feedback_given: 'Gave feedback',
  complaint: 'Complaint',
  wrong_number: 'Wrong number',
  opted_out: 'Do not call',
  no_conversation: 'No real talk',
  other: 'Other',
}
export const OUTCOME_TONE = {
  interested: 'ok',
  not_interested: 'neutral',
  callback: 'accent',
  promised_payment: 'ok',
  paid_already: 'info',
  feedback_given: 'ok',
  complaint: 'bad',
  wrong_number: 'warn',
  opted_out: 'warn',
  no_conversation: 'neutral',
  other: 'neutral',
} as const

export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
