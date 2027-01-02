import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import type { FileRef } from '@/lib/types'

/** Shapes returned by /api/v1/whatsapp/*. Every query key starts with 'whatsapp' so socket 'changed' events refresh them. */
export type WaNumber = { id: string; label: string; displayNumber?: string; enabled: boolean; sample?: boolean; ready: boolean }
export type AutoReplies = {
  welcome?: { enabled: boolean; text?: string }
  away?: { enabled: boolean; text?: string; days: number[]; from: string; to: string }
  keywords?: { keyword: string; reply: string }[]
}
export type WaNumberFull = WaNumber & {
  phoneNumberId?: string
  wabaId?: string
  access: 'everyone' | 'selected'
  memberIds: string[]
  autoLead: boolean
  defaultAssigneeId: string | null
  auto?: AutoReplies
  verifiedName?: string
  qualityRating?: string
  lastTest?: { at: string; ok: boolean; error?: string | null }
  /** Branches this number serves; a new-number lead gets the branch when there is exactly one. */
  branchIds?: string[]
  /** True when the number uses a WhatsApp Business Account other than the main one. */
  ownAccount?: boolean
  /** Chats on this number. */
  chats?: number
}
export type Visibility = 'mine_new' | 'mine' | 'all'
export type WaStatus = {
  configured: boolean
  canReceive: boolean
  numbers: WaNumber[]
  chatVisibility: Visibility
  defaultCountryCode: string
  can: { send: boolean; bulk: boolean; templates: boolean; manage: boolean; leads: boolean }
}
export type WaSettings = {
  hasAccessToken: boolean
  hasAppSecret: boolean
  /** Masked, e.g. ••••ZDZD. The full token and secret never leave the server. */
  accessTokenHint: string | null
  appSecretHint: string | null
  /** Main WhatsApp Business Account ID; numbers without their own use it. */
  wabaId: string | null
  graphVersion: string
  defaultCountryCode: string
  chatVisibility: Visibility
  bulkMonthlyLimit: number
  templateMonthlyLimit: number
  verifyToken: string
  webhookPath: string
  /** Full callback URL from the server's public address; null when the server does not know it. */
  webhookUrl: string | null
  lastEventAt: string | null
  lastSignatureFailAt: string | null
  lastSignatureFailReason: string | null
  numbers: WaNumberFull[]
}
/** GET /whatsapp/settings/events: the latest webhook deliveries Meta really sent (newest first, capped). */
export type HookEvent = { id: string; kind: 'message' | 'status' | 'template' | 'other' | 'rejected'; ok: boolean; type: string | null; number: string | null; phoneNumberId: string | null; from: string | null; detail: string | null; at: string }
export type HookEvents = { keep: number; items: HookEvent[] }
export type Thread = {
  id: string
  numberId: string
  number: { id: string; label: string; displayNumber?: string; sample?: boolean } | null
  phone: string
  name: string | null
  title: string
  /** `open: false` (chat detail only): this login cannot open that record, so it is named without a link. */
  lead: { id: string; leadNo?: number; name?: string; stage?: string; open?: boolean } | null
  customer: { id: string; name?: string; open?: boolean } | null
  /** The main person handling the chat. */
  assignee: { id: string; name?: string } | null
  /** Others handling it with the main person (they see the chat too). */
  helpers?: { id: string; name?: string }[]
  labelIds: string[]
  status: 'open' | 'closed'
  unread: number
  lastMessageAt?: string
  lastPreview?: string
  lastDirection?: 'in' | 'out' | 'note'
  lastInboundAt?: string
  windowOpen: boolean
  windowEndsAt: string | null
  sample?: boolean
  optedOut?: boolean
  leadElsewhere?: boolean // linked to a lead this login cannot read (another branch's)
}
export type MsgStatus = 'received' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'note'
export type WaMsg = {
  id: string
  threadId: string
  direction: 'in' | 'out' | 'note'
  type: 'text' | 'image' | 'document' | 'audio' | 'video' | 'sticker' | 'location' | 'template' | 'button' | 'reaction' | 'unsupported' | 'system'
  body?: string
  file?: FileRef | null
  media?: { waMediaId?: string; mime?: string; name?: string; size?: number; error?: string }
  location?: { lat?: number; lng?: number; name?: string; address?: string }
  template?: { name: string; language: string; params: string[]; category?: string }
  replyTo?: { id: string; direction: string; preview: string } | null
  status: MsgStatus
  error?: { code?: string; message?: string }
  sentByName?: string
  at?: string
  createdAt: string
  sentAt?: string
  deliveredAt?: string
  readAt?: string
  auto?: boolean
  campaignId?: string
  sample?: boolean
}
export type ThreadPage = { thread: Thread; messages: WaMsg[]; more: boolean }
export type ThreadList = {
  data: Thread[]
  meta: { total: number; page: number; pages: number; limit: number; tabs: Record<string, number>; unread: Record<string, number>; unreadMessages: Record<string, number> }
}
export type Label = { id: string; name: string; color?: string }
export type QuickReply = { id: string; title: string; body: string }
export type TplStatus = 'APPROVED' | 'PENDING' | 'IN_APPEAL' | 'REJECTED' | 'PAUSED' | 'DISABLED' | 'DRAFT'
export type TplButton = { type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER'; text: string; url?: string; phone?: string }
export type Template = {
  id: string
  wabaId: string
  metaId?: string
  name: string
  language: string
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'
  status: TplStatus
  reason?: string
  /** format TEXT (heading) or IMAGE (photo; fileId = the photo kept in the CRM, headerFile below). */
  header?: { format?: string; text?: string; example?: string; fileId?: string }
  headerFile?: FileRef | null
  body: string
  footer?: string
  buttons: TplButton[]
  examples: string[]
  paramCount: number
  headerParamCount: number
  submittedAt?: string
  syncedAt?: string
  sample?: boolean
  readyMade?: boolean
  /** Messages Meta accepted with this template (all time). */
  sent?: number
}
export type TemplateList = { items: Template[]; counts: Partial<Record<TplStatus, number>>; syncErrors: { wabaId?: string; error: string }[] }
/** Someone who can see a number's chats; manages / scope / managerId tell who would see a chat. */
export type Person = { id: string; name: string; role?: string; manages?: boolean; scope?: 'all' | 'branch' | 'team' | 'own'; managerId?: string | null }
/** Everyone handling a chat, main person first. */
export const handlersOf = (t: Pick<Thread, 'assignee' | 'helpers'>) => [...(t.assignee ? [t.assignee] : []), ...(t.helpers || [])]

/** This month's CRM limits for paid messages (from WhatsApp settings) and what is used, counted by the server. */
export type LimitPart = { limit: number; sent: number; reserved: number; left: number }
export type Limits = { month: string; resetsOn: string; bulk: LimitPart; template: LimitPart; canEdit: boolean }
export const useLimits = () => useQuery({ queryKey: ['whatsapp', 'limits'], queryFn: () => get<Limits>('/whatsapp/limits'), staleTime: 30_000 })

/** `enabled` false: a screen that only sometimes shows a chat does not ask for a login that has no WhatsApp. */
export const useWaStatus = (enabled = true) => useQuery({ queryKey: ['whatsapp', 'status'], queryFn: () => get<WaStatus>('/whatsapp/status'), staleTime: 30_000, enabled })
export const useLabels = () => useQuery({ queryKey: ['whatsapp', 'labels'], queryFn: () => get<Label[]>('/whatsapp/labels'), staleTime: 60_000 })
export const useQuickReplies = () => useQuery({ queryKey: ['whatsapp', 'quick'], queryFn: () => get<QuickReply[]>('/whatsapp/quick-replies'), staleTime: 60_000 })

export const numberName = (n?: { label: string; displayNumber?: string } | null) => (n ? (n.displayNumber && n.displayNumber !== 'Sample' ? `${n.label} · ${n.displayNumber}` : n.label) : '—')
export const fmtPhone = (e164?: string) => (e164 ? `+${e164}` : '')

/** Template text with {{n}} replaced by the given values (blanks left visible when empty). */
export const fillTemplate = (text: string, values: string[]) => text.replace(/\{\{(\d+)\}\}/g, (m, n) => values[Number(n) - 1] || m)

export const TPL_TONE: Record<TplStatus, 'ok' | 'warn' | 'bad' | 'neutral' | 'info'> = {
  APPROVED: 'ok',
  PENDING: 'warn',
  IN_APPEAL: 'warn',
  REJECTED: 'bad',
  PAUSED: 'bad',
  DISABLED: 'bad',
  DRAFT: 'neutral',
}
export const TPL_LABEL: Record<TplStatus, string> = {
  APPROVED: 'Approved',
  PENDING: 'Pending',
  IN_APPEAL: 'In appeal',
  REJECTED: 'Rejected',
  PAUSED: 'Paused',
  DISABLED: 'Disabled',
  DRAFT: 'Draft',
}

/** Browsers on Windows often report .csv files as Excel; the API stores text/csv only. */
export const asCsv = (f: File) => (f.type === 'text/csv' ? f : new File([f], f.name, { type: 'text/csv' }))

// ---------- Dates (IST, like the rest of the app) ----------
const TZ = 'Asia/Kolkata'
const dayKey = (d: string | Date) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ })
const isToday = (d: string | Date) => dayKey(d) === dayKey(new Date())
const isYesterday = (d: string | Date) => dayKey(d) === dayKey(new Date(Date.now() - 864e5))
/** "11:24 am" */
export const timeOnly = (d?: string | Date | null) => (d ? new Date(d).toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase() : '')
/** Chat list: "11:24 am" today, "Yesterday", otherwise "3 Dec" (with the year when it is not this year). */
export const chatTime = (d?: string | Date | null) => {
  if (!d) return ''
  if (isToday(d)) return timeOnly(d)
  if (isYesterday(d)) return 'Yesterday'
  const sameYear = dayKey(d).slice(0, 4) === dayKey(new Date()).slice(0, 4)
  return new Date(d).toLocaleDateString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
}
/** Message date separators: "Today", "Yesterday", "Thu, 3 Dec". */
export const dayLabel = (d: string | Date) => {
  if (isToday(d)) return 'Today'
  if (isYesterday(d)) return 'Yesterday'
  const sameYear = dayKey(d).slice(0, 4) === dayKey(new Date()).slice(0, 4)
  return new Date(d).toLocaleDateString('en-GB', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
}
export { dayKey }
/** "1 Jan" for a YYYY-MM-DD day. */
export const shortDay = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })

// ---------- Names ----------
/** First name for greetings: drops a title such as "Mr." (same rule as the server). */
export const firstNameOf = (name?: string | null) => String(name || '').trim().replace(/^(mr|ms|mrs|miss|dr|m\/s)\.?\s+/i, '').split(/\s+/)[0] || ''
/** The best name the CRM has for a chat: linked lead, customer, then the WhatsApp profile name. */
export const contactName = (t: Pick<Thread, 'lead' | 'customer' | 'name'>) => t.lead?.name || t.customer?.name || t.name || ''
/** Replace {name} with the first name; without a name the placeholder is dropped cleanly. */
export const withName = (text: string, name?: string | null) => {
  const first = firstNameOf(name)
  const out = text.replace(/\{name\}/gi, first)
  return first ? out : out.replace(/[ \t]+([,.!?])/g, '$1').replace(/[ \t]{2,}/g, ' ')
}
