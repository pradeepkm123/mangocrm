import { useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import type { FileRef, Id } from '@/lib/types'

export type ChatKind = 'dm' | 'group' | 'record'
export type RecordKind = 'lead' | 'service' | 'project'

export type ChatSummary = {
  id: Id
  kind: ChatKind
  name: string
  ref: { kind: RecordKind; id: Id } | null
  link: string | null
  other: { id: Id; name: string; title: string; active: boolean } | null
  memberCount: number
  unread: number
  muted: boolean
  lastMessage: { text: string; kind: string; byName: string; mine: boolean } | null
  lastMessageAt: string | null
  updatedAt: string
}

export type ChatMember = { id: Id; name: string; title: string; role: 'admin' | 'member'; lastReadAt: string | null; joinedAt: string }

export type ChatDetail = ChatSummary & {
  members: ChatMember[]
  me: { role: 'admin' | 'member' | null; muted: boolean; lastReadAt: string | null }
  canManage: boolean
  canLeave: boolean
}

export type ChatMessage = {
  id: Id
  chatId: Id
  kind: 'text' | 'attachment' | 'voice' | 'system'
  userId: Id | null
  userName: string
  /** The sender's role (or job title), shown next to their name. */
  userRole: string
  text: string
  files: FileRef[]
  /** Voice messages: length in seconds. */
  duration: number | null
  /** Members tagged with @ in this message. */
  mentions: { id: Id; name: string }[]
  replyTo: { id: Id; userName: string; text: string; deleted: boolean } | null
  editedAt: string | null
  deleted: boolean
  createdAt: string
}

export type MessagePage = { data: ChatMessage[]; meta: { hasMore: boolean } }
export type SharedFile = FileRef & { messageId: Id; sharedBy: string; sharedAt: string }
export type Person = { id: Id; name: string; title: string; role: string }

/** Query keys start with "chat" so the server's `changed { entity: 'chat' }` events refresh them. */
export const chatKeys = {
  list: (q = '') => ['chat', 'list', q] as const,
  detail: (id: Id) => ['chat', id] as const,
  messages: (id: Id) => ['chat', id, 'messages'] as const,
  files: (id: Id) => ['chat', id, 'files'] as const,
}

export const MEDIA_PURPOSE = 'chat.media'

export const useChat = (id: Id | null | undefined) =>
  useQuery({ queryKey: chatKeys.detail(id || ''), queryFn: () => get<ChatDetail>(`/chats/${id}`), enabled: !!id })

/** Active colleagues of the same organization (search is server-side). Not keyed under "chat" so chat events do not refetch it. */
export const usePeopleSearch = (q: string, enabled = true) =>
  useQuery({ queryKey: ['chat-people', q], queryFn: () => get<Person[]>(`/chats/people${qs({ q })}`), enabled, staleTime: 60_000 })

const TZ = 'Asia/Kolkata'
export const dayKey = (d: string) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ })
export const timeOf = (d: string) => new Date(d).toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true })

/** "Today", "Yesterday", or a date, for day separators. */
export function dayLabel(key: string) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ })
  const y = new Date(Date.now() - 864e5).toLocaleDateString('en-CA', { timeZone: TZ })
  if (key === today) return 'Today'
  if (key === y) return 'Yesterday'
  return new Date(`${key}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** Short time for the chat list: time today, weekday this week, else date. */
export function listTime(d?: string | null) {
  if (!d) return ''
  const key = dayKey(d)
  const label = dayLabel(key)
  if (label === 'Today') return timeOf(d)
  if (label === 'Yesterday') return 'Yesterday'
  const age = Date.now() - new Date(d).getTime()
  if (age < 6 * 864e5) return new Date(d).toLocaleDateString('en-IN', { weekday: 'short', timeZone: TZ })
  return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: TZ })
}

export const kindLabel = (c: Pick<ChatSummary, 'kind' | 'ref' | 'memberCount'>) =>
  c.kind === 'dm'
    ? 'Direct message'
    : c.kind === 'group'
      ? `Group · ${c.memberCount} members`
      : c.ref?.kind === 'project'
        ? 'Project team'
        : c.ref?.kind === 'service'
          ? 'Ticket discussion'
          : 'Lead discussion'

/** 14 → "0:14", 75 → "1:15". */
export const clock = (sec: number) => {
  const t = Math.round(sec)
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

export const voiceLabel = (duration?: number | null) => `🎤 Voice message${duration != null ? ` (${clock(duration)})` : ''}`

export const previewOf = (m: Pick<ChatMessage, 'text' | 'kind' | 'files'> & { duration?: number | null }) =>
  m.text || (m.kind === 'voice' ? voiceLabel(m.duration) : m.files.length > 1 ? `${m.files.length} attachments` : m.files[0]?.mime.startsWith('image/') ? 'Photo' : 'Attachment')

/** First names of a chat's members for the thread header: "You, Ravi, Anu +2". */
export function memberNames(members: Pick<ChatMember, 'id' | 'name'>[], me?: Id, max = 4) {
  const first = (n: string) => n.trim().split(/\s+/)[0] || n
  const others = members.filter((m) => m.id !== me).map((m) => first(m.name))
  const all = [...(members.some((m) => m.id === me) ? ['You'] : []), ...others]
  return all.length > max ? `${all.slice(0, max).join(', ')} +${all.length - max}` : all.join(', ')
}
