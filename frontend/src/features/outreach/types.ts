import type { Tone } from '@/components/ui/misc'

/** Customer CRM (docs/CHANNEL_NETWORK_PLAN.md, phase C): what the API returns, and the words for it. */

export type Channel = 'whatsapp' | 'sms' | 'email'
export type Purpose = 'service' | 'promo'
export type Answer = 'yes' | 'no' | null
export type Prefs = Record<Channel, { service?: Answer; promo?: Answer }>

export const CHANNELS: Channel[] = ['whatsapp', 'sms', 'email']
export const CHANNEL_LABEL: Record<Channel, string> = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' }
export const PURPOSE_LABEL: Record<Purpose, string> = { service: 'Service', promo: 'Promotional' }

export const CATEGORIES = ['service_followup', 'maintenance', 'feedback', 'warranty', 'new_product', 'festival', 'invitation', 'announcement', 'other'] as const
export type Category = (typeof CATEGORIES)[number]
export const CATEGORY_LABEL: Record<Category, string> = {
  service_followup: 'Service follow-up', maintenance: 'Maintenance', feedback: 'Feedback', warranty: 'Warranty',
  new_product: 'New product', festival: 'Festival', invitation: 'Invitation', announcement: 'Announcement', other: 'Other',
}
export const PROMO_CATEGORIES: Category[] = ['new_product', 'festival', 'invitation', 'announcement']

export const FIELD_LABEL: Record<string, string> = {
  name: 'Customer name', first_name: 'First name', product: 'Product', serial: 'Serial number', warranty_end: 'Warranty end',
  service_date: 'Last service date', company: 'Company name', contact: 'Contact number', event_date: 'Event date', event_place: 'Event place',
  link: 'Their page (reply / enquire / stop)',
}
export const FIELD_KEYS = Object.keys(FIELD_LABEL)

export const SKIP_LABEL: Record<string, string> = {
  no_address: 'No number or email', said_no: 'Said no', no_consent: 'Not agreed to promotions', stopped: 'Replied STOP',
  not_ready: 'Channel not set up', duplicate: 'Already in the list', no_value: 'A needed field is empty', cancelled: 'Cancelled',
}

export type ContactRow = {
  id: string
  name: string
  phone: string | null
  whatsapp: string | null
  email: string | null
  city?: string
  district?: string
  state?: string
  kind: 'residential' | 'commercial' | null
  sources: ('customer' | 'retail')[]
  customerId: string | null
  dealers: { id: string; name: string | null; distributor: { id: string; name: string | null } | null }[]
  products: number
  product: { name: string; serial: string | null; brand: string | null } | null
  warranty: 'active' | 'ending' | 'ended' | 'none'
  warrantyEndsAt: string | null
  lastPurchaseAt: string | null
  lastServiceAt: string | null
  openServices: number
  services: number
  prefs: Prefs
  lastMessageAt: string | null
}

export type ContactDetail = ContactRow & {
  address?: string
  pincode?: string
  notes: string
  tags: string[]
  gone: boolean
  productList: { serial?: string; name: string; brand?: string; category?: string; soldAt?: string; warrantyEndsAt?: string | null; dealer: string | null }[]
  consentLog: { at: string; channel: Channel; purpose: Purpose; value: Answer; source: 'staff' | 'page' | 'import'; how?: string; byName?: string }[]
  messages: { id: string; channel: Channel; purpose: Purpose; status: MsgStatus; skip: string | null; error?: string; delivery: 'delivered' | 'read' | null; subject?: string; body?: string; sentAt?: string; createdAt: string; campaign: { id: string; name: string | null } | null; followUpId: string | null }[]
  replies: { id: string; kind: 'rsvp' | 'enquiry' | 'unsubscribe'; answer?: string; guests?: number; text?: string; channels?: string[]; scope?: string; leadId: string | null; at: string; campaignId: string | null }[]
  followUps: { id: string; kind: string; title: string; dueOn: string; status: string; outcome?: string; note?: string }[]
  serviceJobs: { id: string; ticketNo: number; status: string; product?: string; issueType?: string; at: string }[]
}

export type Filters = {
  q?: string
  groupId?: string
  dealerId?: string
  distributorId?: string
  city?: string
  district?: string
  state?: string
  brand?: string
  model?: string
  boughtFrom?: string
  boughtTo?: string
  warranty?: 'active' | 'ending' | 'ended' | 'none'
  openService?: boolean
  inactiveMonths?: number
  kind?: 'residential' | 'commercial' | 'unset'
  source?: 'customer' | 'retail'
  tag?: string
  consent?: string // channel.purpose.value
  campaign?: string // id.who
}

export type Options = {
  cities: string[]
  districts: string[]
  states: string[]
  brands: string[]
  dealers: { id: string; name: string; code: string | null }[]
  distributors: { id: string; name: string; code: string | null }[]
  campaigns: { id: string; name: string; at: string }[]
}

export type Group = { id: string; name: string; filters: Record<string, unknown>; people: number; createdByName?: string }

export type Template = {
  id: string
  name: string
  category: Category
  purpose: Purpose
  sms: { text: string; dltTemplateId: string } | null
  email: { subject: string; body: string } | null
  whatsapp: { numberId: string; templateId: string; fields: string[]; name?: string; body?: string } | null
  channels: Channel[]
  fields: string[]
  updatedByName: string | null
  updatedAt: string
}

export type ChannelState = { ready: boolean; problem?: string; from?: string }
export type Settings = {
  promoDefault: 'ask' | 'send'
  smsMonthlyLimit: number
  emailMonthlyLimit: number
  ratePerMinute: number
  contactPhone: string
  sms: { enabled: boolean; url?: string; method?: 'GET' | 'POST'; format?: 'form' | 'json'; params?: { name: string; value: string }[]; headers?: { name: string; value: string }[]; senderId?: string; entityId?: string; successText?: string; apiKeySet?: boolean }
  status: Record<Channel, ChannelState>
  usage: { sms: { sent: number; waiting: number; limit: number }; email: { sent: number; waiting: number; limit: number }; resetsOn: string }
  whatsapp: { connected: boolean; numbers: { id: string; label: string; display: string | null; wabaId: string; sendable: boolean }[]; templates: { id: string; name: string; language: string; wabaId: string; category?: string; body: string; paramCount: number }[] }
  placeholders: string[]
  canEdit: boolean
}

export type Stats = { total: number; queued: number; sent: number; failed: number; skipped: number; delivered: number; read: number; replied: number }
export type Replies = { attending: number; notAttending: number; interested: number; guests: number; enquiries: number; unsubscribes: number }
export type CampaignStatus = 'scheduled' | 'sending' | 'sent' | 'stopped' | 'cancelled'
export type Campaign = {
  id: string
  name: string
  category: Category
  purpose: Purpose
  channels: Channel[]
  rule: 'each' | 'first'
  status: CampaignStatus
  scheduledAt: string | null
  startedAt: string | null
  finishedAt: string | null
  stoppedAt: string | null
  lastError: string | null
  event: { date: string | null; place: string | null } | null
  people: number
  total: number
  createdByName: string
  createdAt: string
  audience: { label: string | null; picked: number; groupId: string | null }
  stats: Stats
  byChannel: Partial<Record<Channel, Stats>>
  replies: Replies
}
export const CAMPAIGN_TONE: Record<CampaignStatus, Tone> = { scheduled: 'info', sending: 'accent', sent: 'ok', stopped: 'warn', cancelled: 'neutral' }
export const CAMPAIGN_LABEL: Record<CampaignStatus, string> = { scheduled: 'Scheduled', sending: 'Sending', sent: 'Sent', stopped: 'Stopped', cancelled: 'Cancelled' }

export type MsgStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'skipped'
export const MSG_TONE: Record<MsgStatus, Tone> = { queued: 'neutral', sending: 'info', sent: 'ok', failed: 'bad', skipped: 'warn' }
export const MSG_LABEL: Record<MsgStatus, string> = { queued: 'Waiting', sending: 'Sending', sent: 'Sent', failed: 'Failed', skipped: 'Left out' }

export type Preview = {
  people: number
  queued: number
  channels: Partial<Record<Channel, ChannelState & { queued: number; skipped: Record<string, number> }>>
  limits: { sms: { sent: number; waiting: number; limit: number }; email: { sent: number; waiting: number; limit: number }; whatsapp: { limit: number; sent: number; left: number } | null }
  sample: { channel: Channel; name: string; to: string; subject: string | null; body: string }[]
}

export type FollowUpKind = 'installation' | 'maintenance' | 'feedback' | 'warranty_end' | 'custom'
export const FOLLOWUP_LABEL: Record<FollowUpKind, string> = { installation: 'Installation check', maintenance: 'Maintenance visit', feedback: 'Feedback after service', warranty_end: 'Warranty ending', custom: 'Follow-up' }
export const OUTCOMES = ['reached', 'no_answer', 'not_interested', 'service_booked', 'other'] as const
export const OUTCOME_LABEL: Record<(typeof OUTCOMES)[number], string> = { reached: 'Reached', no_answer: 'No answer', not_interested: 'Not interested', service_booked: 'Service booked', other: 'Other' }
export type FollowUp = {
  id: string
  kind: FollowUpKind
  title: string
  dueOn: string
  status: 'open' | 'done' | 'cancelled'
  outcome: (typeof OUTCOMES)[number] | null
  note: string | null
  auto: boolean
  about: { serial: string | null; product: string | null; ticketNo: number | null; warrantyEndsAt: string | null }
  contact: { id: string; name: string; phone: string | null; whatsapp: string | null; email: string | null; city?: string } | null
  assignee: { id: string; name: string | null } | null
  doneAt: string | null
  doneByName: string | null
  previousId: string | null
  nextId: string | null
}

export type Rule = { enabled: boolean; days?: number; months?: number; assigneeId: string | null; templateId: string | null; channels: Channel[] }
export type Automations = { installation: Rule; maintenance: Rule; feedback: Rule; warranty_end: Rule }

export type Overview = {
  contacts: number
  promoYes: number
  groups: number
  campaignsThisMonth: number
  sentThisMonth: number
  byChannel: Partial<Record<Channel, { sent: number; delivered: number }>>
  repliesThisMonth: number
  followUps: { due: number; overdue: number }
  channels: Record<Channel, ChannelState> | null
  syncedAt: string | null
}

/** "+91 98400 70001" from E.164 digits. */
export const showPhone = (p?: string | null) => {
  if (!p) return ''
  if (p.startsWith('91') && p.length === 12) return `+91 ${p.slice(2, 7)} ${p.slice(7)}`
  return `+${p}`
}
