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
  auto?: AutoReplies
  verifiedName?: string
  qualityRating?: string
  lastTest?: { at: string; ok: boolean; error?: string | null }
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
  graphVersion: string
  defaultCountryCode: string
  chatVisibility: Visibility
  verifyToken: string
  webhookPath: string
  lastEventAt: string | null
  lastSignatureFailAt: string | null
  lastSignatureFailReason: string | null
  numbers: WaNumberFull[]
}
export type Thread = {
  id: string
  numberId: string
  number: { id: string; label: string; displayNumber?: string; sample?: boolean } | null
  phone: string
  name: string | null
  title: string
  lead: { id: string; leadNo?: number; name?: string; stage?: string } | null
  customer: { id: string; name?: string } | null
  assignee: { id: string; name?: string } | null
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
export type ThreadList = { data: Thread[]; meta: { total: number; page: number; pages: number; limit: number; tabs: Record<string, number>; unread: Record<string, number> } }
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
  header?: { format?: string; text?: string; example?: string }
  body: string
  footer?: string
  buttons: TplButton[]
  examples: string[]
  paramCount: number
  headerParamCount: number
  submittedAt?: string
  syncedAt?: string
  sample?: boolean
}
export type TemplateList = { items: Template[]; counts: Partial<Record<TplStatus, number>>; syncErrors: { wabaId?: string; error: string }[] }
export type Person = { id: string; name: string; role?: string }

export const useWaStatus = () => useQuery({ queryKey: ['whatsapp', 'status'], queryFn: () => get<WaStatus>('/whatsapp/status'), staleTime: 30_000 })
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
  PENDING: 'In review',
  IN_APPEAL: 'In appeal',
  REJECTED: 'Rejected',
  PAUSED: 'Paused',
  DISABLED: 'Disabled',
  DRAFT: 'Draft',
}

/** Browsers on Windows often report .csv files as Excel; the API stores text/csv only. */
export const asCsv = (f: File) => (f.type === 'text/csv' ? f : new File([f], f.name, { type: 'text/csv' }))
