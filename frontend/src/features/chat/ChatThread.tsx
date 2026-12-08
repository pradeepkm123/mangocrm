import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowDown, ArrowLeft, CheckCheck, Copy, CornerUpLeft, FileText, Info, Loader2, MoreVertical, Paperclip, Pencil, SendHorizontal, Trash2, X } from 'lucide-react'
import { api, del, patch, post, qs } from '@/lib/api'
import { fmtBytes, uploadFile, uploadPhoto } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Textarea } from '@/components/ui/form'
import { Avatar, ErrorState } from '@/components/ui/misc'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { useConfirm } from '@/components/ui/dialog'
import { VoiceRecorder } from '@/components/media'
import { errMsg } from '../shared'
import { chatKeys, dayKey, dayLabel, kindLabel, MEDIA_PURPOSE, memberNames, previewOf, timeOf, useChat, voiceLabel, type ChatDetail, type ChatMessage, type MessagePage } from './api'
import { keptMentions, matchMembers, mentionAt, MentionPicker, WithMentions, type Tag } from './Mentions'

const URL_RX = /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g
const MAX_PENDING = 10
const GROUP_MS = 5 * 60_000

function Linkified({ text }: { text: string }) {
  const parts = text.split(URL_RX)
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="break-all underline underline-offset-2">
            {p}
          </a>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  )
}

function Attachments({ files, mine, onLoad }: { files: FileRef[]; mine: boolean; onLoad: () => void }) {
  const images = files.filter((f) => f.mime.startsWith('image/'))
  const media = files.filter((f) => f.mime.startsWith('audio/') || f.mime.startsWith('video/'))
  const docs = files.filter((f) => !images.includes(f) && !media.includes(f))
  return (
    <div className="space-y-1.5">
      {images.length > 0 && (
        <div className={cn('grid gap-1', images.length > 1 && 'grid-cols-2')}>
          {images.map((f) => (
            <a key={f.id} href={f.url} target="_blank" rel="noreferrer" title={f.name}>
              <img src={f.url} alt={f.name} loading="lazy" onLoad={onLoad} className="max-h-64 w-full rounded-xl object-cover" />
            </a>
          ))}
        </div>
      )}
      {media.map((f) =>
        f.mime.startsWith('audio/') ? (
          <audio key={f.id} controls preload="metadata" src={f.url} className="h-10 w-64 max-w-full" aria-label="Voice message" />
        ) : (
          <video key={f.id} controls preload="metadata" src={f.url} className="max-h-64 max-w-full rounded-xl" aria-label={f.name} />
        ),
      )}
      {docs.map((f) => (
        <a key={f.id} href={f.url} target="_blank" rel="noreferrer" className={cn('flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs font-bold', mine ? 'bg-white/15' : 'bg-surface')}>
          <FileText className="h-5 w-5 shrink-0 opacity-70" />
          <span className="min-w-0 flex-1 truncate">{f.name}</span>
          <span className="shrink-0 opacity-70">{fmtBytes(f.size)}</span>
        </a>
      ))}
    </div>
  )
}

type BubbleProps = {
  m: ChatMessage
  mine: boolean
  showName: boolean
  showAvatar: boolean
  receipt?: string
  canModerate: boolean
  onReply: () => void
  onEdit: () => void
  onDelete: () => void
  onJump: (id: string) => void
  onMedia: () => void
}

function Bubble({ m, mine, showName, showAvatar, receipt, canModerate, onReply, onEdit, onDelete, onJump, onMedia }: BubbleProps) {
  const actions = !m.deleted
  return (
    <div id={`msg-${m.id}`} className={cn('group flex items-end gap-2', mine ? 'justify-end' : 'justify-start', showAvatar ? 'mt-2.5' : 'mt-0.5')}>
      {!mine && <div className="w-7 shrink-0">{showAvatar && <Avatar name={m.userName} size="sm" />}</div>}
      <div className={cn('flex max-w-[82%] items-center gap-1 sm:max-w-[70%]', mine && 'flex-row-reverse')}>
        <div className={cn('min-w-0 rounded-2xl px-3 py-2 text-[13.5px] leading-relaxed', mine ? 'rounded-br-md bg-accent text-accent-fg' : 'rounded-bl-md bg-s2 text-fg', m.deleted && 'italic opacity-70')}>
          {showName && !mine && (
            <div className="mb-0.5 truncate text-[11.5px] font-extrabold text-accent">
              {m.userName}
              {m.userRole && <span className="font-bold text-dim"> · {m.userRole}</span>}
            </div>
          )}
          {m.replyTo && !m.deleted && (
            <button type="button" onClick={() => onJump(m.replyTo!.id)} className={cn('mb-1.5 block w-full rounded-lg border-l-[3px] px-2 py-1 text-left text-xs', mine ? 'border-white/70 bg-white/15' : 'border-accent bg-surface')}>
              <b className="block">{m.replyTo.userName || 'Message'}</b>
              <span className="line-clamp-2 opacity-80">{m.replyTo.deleted ? 'Message deleted' : m.replyTo.text}</span>
            </button>
          )}
          {m.deleted ? (
            <span>Message deleted</span>
          ) : (
            <>
              {m.files.length > 0 && <Attachments files={m.files} mine={mine} onLoad={onMedia} />}
              {m.kind === 'voice' && m.duration != null && <p className={cn('mt-1 text-[11.5px] font-bold', mine ? 'text-accent-fg/80' : 'text-dim')}>{voiceLabel(m.duration)}</p>}
              {m.text && (
                <p className={cn('whitespace-pre-wrap break-words', m.files.length > 0 && 'mt-1.5')}>
                  <WithMentions text={m.text} mentions={m.mentions || []} mine={mine} plain={(t) => <Linkified text={t} />} />
                </p>
              )}
            </>
          )}
          <div className={cn('mt-0.5 flex items-center justify-end gap-1 text-[10.5px]', mine ? 'text-accent-fg/75' : 'text-faint')}>
            {m.editedAt && !m.deleted && <span>edited ·</span>}
            <time dateTime={m.createdAt}>{timeOf(m.createdAt)}</time>
          </div>
        </div>
        {actions && (
          <Menu>
            <MenuTrigger asChild>
              <button type="button" className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-faint opacity-60 hover:bg-hover hover:text-fg group-hover:opacity-100 focus-visible:opacity-100" aria-label="Message actions">
                <MoreVertical className="h-4 w-4" />
              </button>
            </MenuTrigger>
            <MenuContent align={mine ? 'end' : 'start'}>
              <MenuItem onSelect={onReply}><CornerUpLeft className="h-4 w-4" /> Reply</MenuItem>
              {m.text && (
                <MenuItem onSelect={() => (navigator.clipboard ? navigator.clipboard.writeText(m.text).then(() => toast.success('Copied'), () => toast.error('Could not copy')) : toast.error('Copying is not available here'))}>
                  <Copy className="h-4 w-4" /> Copy text
                </MenuItem>
              )}
              {mine && m.kind !== 'voice' && <MenuItem onSelect={onEdit}><Pencil className="h-4 w-4" /> Edit</MenuItem>}
              {(mine || canModerate) && <MenuItem danger onSelect={onDelete}><Trash2 className="h-4 w-4" /> Delete{mine ? '' : ' (admin)'}</MenuItem>}
            </MenuContent>
          </Menu>
        )}
      </div>
      {receipt && <span className="sr-only">{receipt}</span>}
    </div>
  )
}

/** Read receipt under the caller's latest message: "Seen" in a DM, "Seen by N" in groups. */
function receiptFor(chat: ChatDetail | undefined, m: ChatMessage, me?: string) {
  if (!chat) return ''
  const others = chat.members.filter((x) => x.id !== me)
  const seen = others.filter((x) => x.lastReadAt && new Date(x.lastReadAt) >= new Date(m.createdAt))
  if (!seen.length) return ''
  if (chat.kind === 'dm') return 'Seen'
  return seen.length === others.length ? 'Seen by everyone' : `Seen by ${seen.length}`
}

/**
 * A conversation: messages (with day separators, replies, attachments and voice notes), read
 * receipts and the composer. Used by the Chat page and by record discussions (RecordChat).
 */
export function ChatThread({ chatId, onBack, onInfo, header = true, className, emptyHint }: { chatId: string; onBack?: () => void; onInfo?: () => void; header?: boolean; className?: string; emptyHint?: ReactNode }) {
  const me = useAuth((s) => s.profile?.user.id)
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { data: chat, error: chatError, refetch } = useChat(chatId)
  const msgs = useInfiniteQuery({
    queryKey: chatKeys.messages(chatId),
    queryFn: ({ pageParam }) => api<MessagePage>(`/chats/${chatId}/messages${qs({ before: pageParam, limit: 40 })}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.meta.hasMore ? last.data[0]?.id : undefined),
  })
  const items = useMemo(() => {
    const seen = new Set<string>()
    return (msgs.data ? [...msgs.data.pages].reverse().flatMap((p) => p.data) : []).filter((m) => !seen.has(m.id) && seen.add(m.id))
  }, [msgs.data])

  // ---- scrolling: stick to the bottom unless the reader scrolled up; keep position when older messages load
  const box = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const prev = useRef<{ first?: string; last?: string; height: number; top: number }>({ height: 0, top: 0 })
  const [newBelow, setNewBelow] = useState(false)
  const toBottom = useCallback(() => {
    const el = box.current
    if (el) el.scrollTop = el.scrollHeight
    setNewBelow(false)
  }, [])
  const first = items[0]?.id
  const last = items[items.length - 1]
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const p = prev.current
    if (p.first && first !== p.first && last?.id === p.last) el.scrollTop = p.top + (el.scrollHeight - p.height)
    else if (last && last.id !== p.last) {
      if (!p.last || stick.current || last.userId === me) toBottom()
      else setNewBelow(true)
    }
    prev.current = { first, last: last?.id, height: el.scrollHeight, top: el.scrollTop }
  }, [first, last, me, toBottom])

  // ---- read state: mark read when the newest message from someone else is on screen
  const sentRead = useRef<string | undefined>(undefined)
  const tryRead = useCallback(() => {
    if (!chat || !last || document.hidden || !stick.current || sentRead.current === last.id) return
    const mineRead = chat.me.lastReadAt ? new Date(chat.me.lastReadAt) : null
    const unreadOther = items.some((m) => m.userId !== me && m.kind !== 'system' && (!mineRead || new Date(m.createdAt) > mineRead))
    if (!unreadOther) return
    sentRead.current = last.id
    post(`/chats/${chatId}/read`, { messageId: last.id }).catch(() => (sentRead.current = undefined))
  }, [chat, last, items, me, chatId])
  useEffect(() => {
    tryRead()
    const onVis = () => tryRead()
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [tryRead])
  const onScroll = () => {
    const el = box.current
    if (!el) return
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    prev.current = { ...prev.current, height: el.scrollHeight, top: el.scrollTop }
    if (stick.current) {
      setNewBelow(false)
      tryRead()
    }
    if (el.scrollTop < 60 && msgs.hasNextPage && !msgs.isFetchingNextPage) msgs.fetchNextPage()
  }

  // ---- composer
  const [text, setText] = useState('')
  const [reply, setReply] = useState<ChatMessage | null>(null)
  const [editing, setEditing] = useState<ChatMessage | null>(null)
  const [pending, setPending] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  // @mentions: the "@query" being typed (null when the picker is closed), the highlighted row and the members picked so far.
  const [tagging, setTagging] = useState<{ start: number; query: string } | null>(null)
  const [tagRow, setTagRow] = useState(0)
  const [tags, setTags] = useState<Tag[]>([])
  const tagList = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setText('')
    setReply(null)
    setEditing(null)
    setPending([])
    setTags([])
    setTagging(null)
    stick.current = true
    prev.current = { height: 0, top: 0 }
    sentRead.current = undefined
  }, [chatId])
  useEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(140, el.scrollHeight)}px`
  }, [text])

  const patchCache = (fn: (m: ChatMessage) => ChatMessage) =>
    qc.setQueryData<InfiniteData<MessagePage>>(chatKeys.messages(chatId), (d) => d && { ...d, pages: d.pages.map((p) => ({ ...p, data: p.data.map(fn) })) })
  const send = useMutation({
    mutationFn: (b: { text?: string; fileIds?: string[]; replyTo?: string | null; mentions?: string[]; duration?: number }) => post<ChatMessage>(`/chats/${chatId}/messages`, b),
    onSuccess: (m) => {
      stick.current = true
      qc.setQueryData<InfiniteData<MessagePage>>(chatKeys.messages(chatId), (d) =>
        d && { ...d, pages: d.pages.map((p, i) => (i === 0 && !p.data.some((x) => x.id === m.id) ? { ...p, data: [...p.data, m] } : p)) },
      )
      qc.invalidateQueries({ queryKey: chatKeys.list() })
    },
    onError: errMsg,
  })
  const edit = useMutation({
    mutationFn: ({ id, text }: { id: string; text: string }) => patch<ChatMessage>(`/chat-messages/${id}`, { text }),
    onSuccess: (m) => patchCache((x) => (x.id === m.id ? m : x)),
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/chat-messages/${id}`),
    onSuccess: (_d, id) => patchCache((x) => (x.id === id ? { ...x, deleted: true, text: '', files: [] } : x)),
    onError: errMsg,
  })

  const submit = async () => {
    const body = text.trim()
    if (editing) {
      if (!body && !editing.files.length) return toast.error('A message cannot be empty — delete it instead')
      await edit.mutateAsync({ id: editing.id, text: body }).then(() => { setEditing(null); setText('') }, () => undefined)
      return
    }
    if (!body && !pending.length) return input.current?.focus()
    const mentions = keptMentions(body, tags)
    await send.mutateAsync({ text: body || undefined, fileIds: pending.map((f) => f.id), replyTo: reply?.id || null, ...(mentions.length ? { mentions } : {}) }).then(
      () => { setText(''); setPending([]); setReply(null); setTags([]); setTagging(null); input.current?.focus() },
      () => undefined,
    )
  }
  const tagOptions = tagging && chat && !editing ? matchMembers(chat.members, tagging.query, me) : []
  const watchTag = (value: string, caret: number) => setTagging(editing ? null : mentionAt(value, caret))
  const pickTag = (t: Tag) => {
    if (!tagging) return
    const caret = tagging.start + 1 + tagging.query.length
    const next = `${text.slice(0, tagging.start)}@${t.name} ${text.slice(caret)}`
    const pos = tagging.start + t.name.length + 2
    setText(next)
    setTags((x) => (x.some((y) => y.id === t.id) ? x : [...x, t]))
    setTagging(null)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(pos, pos)
    })
  }
  const pick = async (list: FileList | null) => {
    if (!list?.length) return
    const room = MAX_PENDING - pending.length
    if (room <= 0) return toast.error(`Send at most ${MAX_PENDING} files at a time`)
    setUploading(true)
    const added: FileRef[] = []
    try {
      for (const f of Array.from(list).slice(0, room)) added.push(f.type.startsWith('image/') ? await uploadPhoto(f, MEDIA_PURPOSE) : await uploadFile(f, MEDIA_PURPOSE))
    } catch (e) {
      errMsg(e)
    } finally {
      setUploading(false)
      if (fileInput.current) fileInput.current.value = ''
      if (added.length) setPending((p) => [...p, ...added])
    }
  }
  const jump = (id: string) => {
    const el = document.getElementById(`msg-${id}`)
    if (!el) return toast('That message is further up. Scroll up to load it.')
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.classList.add('ring-2', 'ring-accent', 'rounded-2xl')
    setTimeout(() => el.classList.remove('ring-2', 'ring-accent', 'rounded-2xl'), 1400)
  }
  const askDelete = async (m: ChatMessage) => {
    if ((await confirm({ title: 'Delete this message?', body: 'It is removed for everyone in the chat.', confirm: 'Delete', danger: true })).ok) remove.mutate(m.id)
  }
  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches

  if (chatError)
    return (
      <div className={cn('p-4', className)}>
        {onBack && (
          <Button variant="ghost" size="sm" className="mb-2 md:hidden" onClick={onBack}>
            <ArrowLeft className="h-4 w-4" /> Back to chats
          </Button>
        )}
        <ErrorState error={chatError} onRetry={refetch} />
      </div>
    )

  const myLast = [...items].reverse().find((m) => m.userId === me && !m.deleted && m.kind !== 'system')
  const receipt = myLast ? receiptFor(chat, myLast, me) : ''
  // Under the title: the DM partner's role, or the kind of chat and its members' first names ("Lead discussion · You, Ravi, Anu +2").
  const sub = chat ? (chat.kind === 'dm' ? chat.other?.title || 'Direct message' : `${chat.kind === 'group' ? 'Group' : kindLabel(chat)} · ${memberNames(chat.members, me)}`) : ''

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      {header && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
          {onBack && (
            <button type="button" onClick={onBack} className="grid h-9 w-9 place-items-center rounded-xl text-dim hover:bg-hover md:hidden" aria-label="Back to chats">
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <button type="button" onClick={onInfo} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1 py-0.5 text-left hover:bg-hover" disabled={!onInfo}>
            <Avatar name={chat?.name} />
            <span className="min-w-0">
              <b className="block truncate text-[14.5px]">{chat?.name || '…'}</b>
              <span className="block truncate text-xs text-dim">{sub}{chat?.muted ? ' · muted' : ''}</span>
            </span>
          </button>
          {onInfo && (
            <Button variant="ghost" size="icon" onClick={onInfo} aria-label="Chat details">
              <Info className="h-5 w-5" />
            </Button>
          )}
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <div ref={box} onScroll={onScroll} className="scrollbar-thin h-full overflow-y-auto px-3 py-3" aria-live="polite" aria-label="Messages">
          {msgs.isFetchingNextPage && <p className="py-2 text-center text-xs text-faint"><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />Loading earlier messages…</p>}
          {msgs.hasNextPage && !msgs.isFetchingNextPage && (
            <div className="py-1 text-center">
              <Button size="sm" variant="ghost" onClick={() => msgs.fetchNextPage()}>Load earlier messages</Button>
            </div>
          )}
          {msgs.isLoading && <p className="py-10 text-center text-sm text-faint"><Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />Loading messages…</p>}
          {msgs.error && <ErrorState error={msgs.error} onRetry={() => msgs.refetch()} />}
          {!msgs.isLoading && !items.length && !msgs.error && (
            <div className="grid h-full place-items-center px-6 text-center text-sm text-dim">
              <div>
                <p className="font-extrabold text-fg">No messages yet</p>
                <p className="mt-1">{emptyHint || 'Say hello. You can also send photos, files and voice notes.'}</p>
              </div>
            </div>
          )}
          {items.map((m, i) => {
            const p = items[i - 1]
            const day = dayKey(m.createdAt)
            const newDay = !p || dayKey(p.createdAt) !== day
            const sep = newDay && (
              <div className="my-3 flex justify-center">
                <span className="rounded-full bg-s2 px-3 py-0.5 text-[11px] font-bold text-dim">{dayLabel(day)}</span>
              </div>
            )
            if (m.kind === 'system')
              return (
                <Fragment key={m.id}>
                  {sep}
                  <p className="my-2 text-center text-[11.5px] text-faint">{m.text} · {timeOf(m.createdAt)}</p>
                </Fragment>
              )
            const cont = !newDay && p && p.kind !== 'system' && p.userId === m.userId && new Date(m.createdAt).getTime() - new Date(p.createdAt).getTime() < GROUP_MS
            const mine = m.userId === me
            return (
              <Fragment key={m.id}>
                {sep}
                <Bubble
                  m={m}
                  mine={mine}
                  showAvatar={!cont}
                  showName={!cont && chat?.kind !== 'dm'}
                  receipt={m.id === myLast?.id ? receipt : undefined}
                  canModerate={can('settings.manage')}
                  onReply={() => { setEditing(null); setReply(m); input.current?.focus() }}
                  onEdit={() => { setReply(null); setEditing(m); setText(m.text); input.current?.focus() }}
                  onDelete={() => askDelete(m)}
                  onJump={jump}
                  onMedia={() => stick.current && toBottom()}
                />
                {m.id === myLast?.id && receipt && (
                  <p className="mt-0.5 flex items-center justify-end gap-1 pr-8 text-[10.5px] font-bold text-faint" aria-hidden>
                    <CheckCheck className="h-3.5 w-3.5 text-accent" /> {receipt}
                  </p>
                )}
              </Fragment>
            )
          })}
        </div>
        {newBelow && (
          <button type="button" onClick={toBottom} className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-xs font-bold text-accent-fg shadow-pop">
            <ArrowDown className="h-3.5 w-3.5" /> New messages
          </button>
        )}
      </div>

      <div className="border-t border-line bg-surface px-3 pb-3 pt-2">
        {(reply || editing) && (
          <div className="mb-2 flex items-start gap-2 rounded-xl border-l-[3px] border-accent bg-s2 px-3 py-2 text-xs">
            <div className="min-w-0 flex-1">
              <b className="block">{editing ? 'Editing your message' : `Replying to ${reply!.userId === me ? 'yourself' : reply!.userName}`}</b>
              <span className="line-clamp-1 text-dim">{previewOf((editing || reply)!)}</span>
            </div>
            <button type="button" onClick={() => { setReply(null); if (editing) { setEditing(null); setText('') } }} className="rounded-lg p-1 text-faint hover:bg-hover" aria-label={editing ? 'Cancel editing' : 'Cancel reply'}>
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {pending.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {pending.map((f) => (
              <span key={f.id} className="relative inline-flex items-center gap-2 rounded-xl border border-line bg-s2 py-1 pl-1 pr-7 text-xs font-bold">
                {f.mime.startsWith('image/') ? <img src={f.url} alt="" className="h-9 w-9 rounded-lg object-cover" /> : <FileText className="ml-1 h-5 w-5 text-faint" />}
                <span className="max-w-[9rem] truncate">{f.name}</span>
                <button type="button" onClick={() => setPending((p) => p.filter((x) => x.id !== f.id))} className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-faint hover:text-bad" aria-label={`Remove ${f.name}`}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            ))}
          </div>
        )}
        <form
          className="flex items-end gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          {!editing && (
            <>
              <Button type="button" variant="ghost" size="icon" onClick={() => fileInput.current?.click()} loading={uploading} aria-label="Attach photos or files">
                {!uploading && <Paperclip className="h-5 w-5" />}
              </Button>
              <input ref={fileInput} type="file" multiple hidden accept="image/*,application/pdf,audio/*,video/mp4,video/webm,.docx,.xlsx,.csv,.txt" onChange={(e) => pick(e.target.files)} aria-label="Attach photos or files" />
            </>
          )}
          <Field label={<span className="sr-only">Message</span>} className="relative min-w-0 flex-1 [&>label]:mb-0">
            <MentionPicker id={tagList} items={tagOptions} active={Math.min(tagRow, Math.max(0, tagOptions.length - 1))} onPick={pickTag} onHover={setTagRow} />
            <Textarea
              ref={input}
              rows={1}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                watchTag(e.target.value, e.target.selectionStart)
                setTagRow(0)
              }}
              onSelect={(e) => tagging && watchTag(e.currentTarget.value, e.currentTarget.selectionStart)}
              onBlur={() => setTagging(null)}
              onKeyDown={(e) => {
                if (tagOptions.length) {
                  const n = tagOptions.length
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    setTagRow((r) => (Math.min(r, n - 1) + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
                    return
                  }
                  if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault()
                    const m = tagOptions[Math.min(tagRow, n - 1)]
                    pickTag({ id: m.id, name: m.name })
                    return
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setTagging(null)
                    return
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey && !coarse) {
                  e.preventDefault()
                  submit()
                }
                if (e.key === 'Escape' && (reply || editing)) {
                  setReply(null)
                  if (editing) { setEditing(null); setText('') }
                }
              }}
              maxLength={4000}
              placeholder={editing ? 'Edit message' : 'Message · @ to tag'}
              aria-autocomplete="list"
              aria-expanded={tagOptions.length > 0}
              aria-controls={tagOptions.length ? tagList : undefined}
              aria-activedescendant={tagOptions.length ? `${tagList}-${tagOptions[Math.min(tagRow, tagOptions.length - 1)].id}` : undefined}
              className="max-h-36 min-h-10 resize-none py-2"
            />
          </Field>
          {!editing && !text.trim() && !pending.length ? (
            <VoiceRecorder purpose={MEDIA_PURPOSE} onRecorded={(f, { seconds }) => send.mutate({ fileIds: [f.id], replyTo: reply?.id || null, duration: seconds }, { onSuccess: () => setReply(null) })} />
          ) : (
            <Button type="submit" size="icon" loading={send.isPending || edit.isPending} aria-label={editing ? 'Save edit' : 'Send message'}>
              {!(send.isPending || edit.isPending) && <SendHorizontal className="h-5 w-5" />}
            </Button>
          )}
        </form>
      </div>
    </div>
  )
}
