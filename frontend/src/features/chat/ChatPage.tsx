import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BellOff, FolderKanban, MessageSquare, Plus, Search, Target, Users, Wrench } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Avatar, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { chatKeys, listTime, type ChatSummary } from './api'
import { ChatThread } from './ChatThread'
import { ChatInfo } from './ChatInfo'
import { NewChatDialog } from './NewChatDialog'

type ListResult = { data: ChatSummary[]; meta: { unread: number } }

function ChatIcon({ c }: { c: ChatSummary }) {
  if (c.kind === 'dm') return <Avatar name={c.name} />
  const Icon = c.kind === 'group' ? Users : c.ref?.kind === 'project' ? FolderKanban : c.ref?.kind === 'service' ? Wrench : Target
  return (
    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-tint text-accent">
      <Icon className="h-[18px] w-[18px]" />
    </span>
  )
}

function ChatRow({ c, active, onOpen }: { c: ChatSummary; active: boolean; onOpen: () => void }) {
  const last = c.lastMessage
  const prefix = last && last.kind !== 'system' ? (last.mine ? 'You: ' : c.kind !== 'dm' && last.byName ? `${last.byName.split(' ')[0]}: ` : '') : ''
  const preview = last ? `${prefix}${last.text}` : 'Say hi 👋'
  return (
    <li>
      <button
        onClick={onOpen}
        aria-current={active ? 'true' : undefined}
        className={cn('flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors', active ? 'bg-tint' : 'hover:bg-hover')}
      >
        <ChatIcon c={c} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <b className={cn('min-w-0 flex-1 truncate text-[13.5px]', c.unread > 0 && 'text-fg')}>{c.name}</b>
            <span className={cn('shrink-0 text-[11px]', c.unread > 0 && !c.muted ? 'font-bold text-accent' : 'text-faint')}>{listTime(c.lastMessageAt || c.updatedAt)}</span>
          </span>
          <span className="mt-0.5 flex items-center gap-2">
            <span className={cn('min-w-0 flex-1 truncate text-[12.5px]', c.unread > 0 ? 'font-semibold text-fg' : 'text-dim')}>{preview}</span>
            {c.muted && <BellOff className="h-3.5 w-3.5 shrink-0 text-faint" aria-label="Muted" />}
            {c.unread > 0 && (
              <span className={cn('grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-[11px] font-bold', c.muted ? 'bg-s2 text-dim' : 'bg-accent text-accent-fg')} aria-label={`${c.unread} unread`}>
                {c.unread > 99 ? '99+' : c.unread}
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  )
}

/** Team chat: conversation list beside the open conversation (one pane at a time on phones). */
export default function ChatPage() {
  const [sp, setSp] = useSearchParams()
  const open = sp.get('c')
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const t = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [creating, setCreating] = useState(false)
  const [info, setInfo] = useState(false)
  useEffect(() => () => clearTimeout(t.current), [])
  useEffect(() => setInfo(false), [open])
  const list = useQuery({ queryKey: chatKeys.list(dq), queryFn: () => api<ListResult>(`/chats${qs({ q: dq })}`) })
  const select = (id: string | null) => {
    const n = new URLSearchParams(sp)
    if (id) n.set('c', id)
    else n.delete('c')
    setSp(n, { replace: !id || !!open })
  }
  const chats = list.data?.data || []

  return (
    <div className="page-in -mx-4 flex h-[calc(100dvh-11.5rem)] overflow-hidden border-y border-line bg-surface md:mx-0 md:h-[calc(100dvh-8.5rem)] md:rounded-3xl md:border">
      <aside className={cn('flex w-full min-w-0 flex-col border-line md:w-80 md:shrink-0 md:border-r lg:w-96', open && 'hidden md:flex')} aria-label="Conversations">
        <div className="flex items-center gap-2 px-4 pb-2 pt-4">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-wider text-faint">Team chat</p>
            <h1 className="text-xl font-extrabold tracking-tight">
              Chats{list.data && list.data.meta.unread > 0 && <span className="ml-2 align-middle text-sm font-bold text-accent">{list.data.meta.unread} unread</span>}
            </h1>
          </div>
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" /> New
          </Button>
        </div>
        <div className="px-4 pb-2">
          <Field label={<span className="sr-only">Search chats</span>} className="relative [&>label]:mb-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input
              type="search"
              value={q}
              className="pl-9"
              placeholder="Search chats…"
              onChange={(e) => {
                setQ(e.target.value)
                clearTimeout(t.current)
                t.current = setTimeout(() => setDq(e.target.value.trim()), 250)
              }}
            />
          </Field>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {list.error ? (
            <ErrorState error={list.error} onRetry={list.refetch} />
          ) : list.isLoading ? (
            <div className="space-y-2 p-2">
              {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14 rounded-2xl" />)}
            </div>
          ) : !chats.length ? (
            dq ? (
              <Empty title="No chats match">Try another name.</Empty>
            ) : (
              <Empty title="No conversations yet" icon={<MessageSquare className="h-6 w-6" />} action={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Start a chat</Button>}>
                Message a colleague or start a group for your team.
              </Empty>
            )
          ) : (
            <ul className="space-y-0.5">
              {chats.map((c) => <ChatRow key={c.id} c={c} active={c.id === open} onOpen={() => select(c.id)} />)}
            </ul>
          )}
        </div>
      </aside>
      <section className={cn('min-w-0 flex-1 flex-col', open ? 'flex' : 'hidden md:flex')}>
        {open ? (
          <ChatThread key={open} chatId={open} onBack={() => select(null)} onInfo={() => setInfo(true)} className="h-full" />
        ) : (
          <div className="grid h-full place-items-center p-6">
            <Empty title="Pick a conversation" icon={<MessageSquare className="h-6 w-6" />}>
              Choose a chat on the left, or start a new one.
            </Empty>
          </div>
        )}
      </section>
      {open && <ChatInfo chatId={open} open={info} onOpenChange={setInfo} onLeft={() => select(null)} onOpenChat={(id) => select(id)} />}
      <NewChatDialog open={creating} onOpenChange={setCreating} onOpened={(id) => { setCreating(false); select(id) }} />
    </div>
  )
}
