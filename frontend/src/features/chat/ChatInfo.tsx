import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bell, BellOff, ExternalLink, FileText, LogOut, MessageSquare, MoreVertical, Shield, UserMinus, UserPlus } from 'lucide-react'
import { del, get, patch, post } from '@/lib/api'
import { fmtBytes } from '@/lib/files'
import { cn, fmtDateTime } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Sheet, useConfirm } from '@/components/ui/dialog'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Avatar, Badge, Empty } from '@/components/ui/misc'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { errMsg } from '../shared'
import { chatKeys, kindLabel, usePeopleSearch, useChat, type ChatDetail, type SharedFile } from './api'
import { PeoplePicker } from './People'

/** Chat details: rename, members (group admins manage them), mute, leave, and every file shared in the chat. */
export function ChatInfo({ chatId, open, onOpenChange, onLeft, onOpenChat }: { chatId: string; open: boolean; onOpenChange: (o: boolean) => void; onLeft: () => void; onOpenChat: (id: string) => void }) {
  const me = useAuth((s) => s.profile?.user.id)
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { data: chat } = useChat(chatId)
  const [tab, setTab] = useState<'members' | 'files'>('members')
  const [name, setName] = useState('')
  const [adding, setAdding] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  useEffect(() => {
    if (open) {
      setTab('members')
      setAdding(false)
      setPicked([])
    }
  }, [open])
  useEffect(() => setName(chat?.name || ''), [chat?.name])
  const files = useQuery({ queryKey: chatKeys.files(chatId), queryFn: () => get<SharedFile[]>(`/chats/${chatId}/files`), enabled: open && tab === 'files' })
  const people = usePeopleSearch('', open && adding)
  const set = (c: ChatDetail) => qc.setQueryData(chatKeys.detail(chatId), c)
  const rename = useMutation({ mutationFn: () => patch<ChatDetail>(`/chats/${chatId}`, { name: name.trim() }), onSuccess: (c) => { set(c); toast.success('Group renamed') }, onError: errMsg })
  const add = useMutation({ mutationFn: () => post<ChatDetail>(`/chats/${chatId}/members`, { userIds: picked }), onSuccess: (c) => { set(c); setAdding(false); setPicked([]); toast.success('Added to the group') }, onError: errMsg })
  const removeM = useMutation({ mutationFn: (userId: string) => del(`/chats/${chatId}/members/${userId}`), onSuccess: () => qc.invalidateQueries({ queryKey: chatKeys.detail(chatId) }), onError: errMsg })
  const role = useMutation({ mutationFn: ({ userId, role }: { userId: string; role: 'admin' | 'member' }) => patch<ChatDetail>(`/chats/${chatId}/members/${userId}`, { role }), onSuccess: set, onError: errMsg })
  const mute = useMutation({
    mutationFn: (muted: boolean) => post<{ muted: boolean }>(`/chats/${chatId}/mute`, { muted }),
    onSuccess: (r) => { toast.success(r.muted ? 'Notifications muted' : 'Notifications on'); qc.invalidateQueries({ queryKey: ['chat'] }) },
    onError: errMsg,
  })
  const leave = useMutation({
    mutationFn: () => post(`/chats/${chatId}/leave`),
    onSuccess: () => { toast.success(chat?.kind === 'record' ? 'You stopped following this discussion' : 'You left the group'); qc.invalidateQueries({ queryKey: ['chat', 'list'] }); onOpenChange(false); onLeft() },
    onError: errMsg,
  })
  const dm = useMutation({ mutationFn: (userId: string) => post<ChatDetail>('/chats/dm', { userId }), onSuccess: (c) => { onOpenChange(false); onOpenChat(c.id) }, onError: errMsg })

  if (!chat) return null
  const memberIds = chat.members.map((m) => m.id)
  const images = (files.data || []).filter((f) => f.mime.startsWith('image/'))
  const others = (files.data || []).filter((f) => !f.mime.startsWith('image/'))
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={chat.name} description={chat.kind === 'dm' ? chat.other?.title || 'Direct message' : kindLabel(chat)} className="max-w-md">
      {chat.canManage && (
        <form className="mb-4 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim() && name.trim() !== chat.name) rename.mutate() }}>
          <Field label="Group name" className="min-w-0 flex-1">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </Field>
          <Button type="submit" variant="secondary" loading={rename.isPending} disabled={!name.trim() || name.trim() === chat.name}>Save</Button>
        </form>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" loading={mute.isPending} onClick={() => mute.mutate(!chat.muted)}>
          {chat.muted ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />} {chat.muted ? 'Turn notifications on' : 'Mute'}
        </Button>
        {chat.link && (
          <Link to={chat.link} className={buttonClass({ variant: 'secondary', size: 'sm' })} onClick={() => onOpenChange(false)}>
            <ExternalLink className="h-4 w-4" /> Open the {chat.ref?.kind === 'service' ? 'ticket' : chat.ref?.kind}
          </Link>
        )}
        {chat.canLeave && (
          <Button
            variant="ghost"
            size="sm"
            className="text-bad"
            onClick={async () => (await confirm({ title: chat.kind === 'record' ? 'Stop following this discussion?' : `Leave “${chat.name}”?`, body: chat.kind === 'record' ? 'It leaves your chat list. Opening the record again adds you back.' : 'You will stop receiving messages from this group.', confirm: chat.kind === 'record' ? 'Stop following' : 'Leave', danger: true })).ok && leave.mutate()}
          >
            <LogOut className="h-4 w-4" /> {chat.kind === 'record' ? 'Stop following' : 'Leave group'}
          </Button>
        )}
      </div>

      <div className="mb-3 flex gap-1 border-b border-line" role="tablist">
        {(['members', 'files'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('-mb-px border-b-2 px-3 pb-2 text-[13px] font-bold capitalize', tab === t ? 'border-accent text-accent' : 'border-transparent text-dim hover:text-fg')}>
            {t === 'members' ? `${chat.kind === 'record' ? 'Participants' : 'Members'} (${chat.members.length})` : 'Files'}
          </button>
        ))}
      </div>

      {tab === 'members' && (
        <>
          {chat.canManage && !adding && (
            <Button size="sm" variant="soft" className="mb-3" onClick={() => setAdding(true)}>
              <UserPlus className="h-4 w-4" /> Add people
            </Button>
          )}
          {adding && (
            <div className="mb-4 rounded-2xl border border-line p-3">
              <PeoplePicker people={people.data?.filter((p) => !memberIds.includes(p.id))} loading={people.isLoading} selected={picked} onToggle={(id, on) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)))} emptyText="Everyone is already in this group" />
              <div className="mt-3 flex justify-end gap-2">
                <Button size="sm" variant="secondary" onClick={() => setAdding(false)}>Cancel</Button>
                <Button size="sm" disabled={!picked.length} loading={add.isPending} onClick={() => add.mutate()}>Add {picked.length || ''}</Button>
              </div>
            </div>
          )}
          {chat.kind === 'record' && <p className="mb-2 text-xs text-dim">Everyone who can see the record may read and post here. Participants get live updates and unread counts.</p>}
          <ul className="space-y-0.5">
            {chat.members.map((m) => (
              <li key={m.id} className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-hover">
                <Avatar name={m.name} size="sm" />
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[13.5px]">{m.id === me ? 'You' : m.name}{m.role === 'admin' && chat.kind === 'group' && <Badge tone="accent" className="ml-1.5 align-middle">Admin</Badge>}</b>
                  <span className="block truncate text-xs text-dim">{m.title || ' '}</span>
                </span>
                {m.id !== me && chat.kind !== 'dm' && (
                  <Button size="icon" variant="ghost" onClick={() => dm.mutate(m.id)} aria-label={`Message ${m.name}`}>
                    <MessageSquare className="h-4 w-4" />
                  </Button>
                )}
                {chat.canManage && m.id !== me && (
                  <Menu>
                    <MenuTrigger asChild>
                      <Button size="icon" variant="ghost" aria-label={`Manage ${m.name}`}>
                        <MoreVertical className="h-4 w-4" />
                      </Button>
                    </MenuTrigger>
                    <MenuContent>
                      <MenuItem onSelect={() => role.mutate({ userId: m.id, role: m.role === 'admin' ? 'member' : 'admin' })}>
                        <Shield className="h-4 w-4" /> {m.role === 'admin' ? 'Remove admin rights' : 'Make group admin'}
                      </MenuItem>
                      <MenuItem danger onSelect={async () => (await confirm({ title: `Remove ${m.name} from the group?`, confirm: 'Remove', danger: true })).ok && removeM.mutate(m.id)}>
                        <UserMinus className="h-4 w-4" /> Remove from group
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {tab === 'files' && (
        <>
          {files.isLoading && <p className="text-sm text-faint">Loading…</p>}
          {files.data && !files.data.length && <Empty title="No files yet">Photos, documents and voice notes shared in this chat appear here.</Empty>}
          {images.length > 0 && (
            <>
              <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Photos · {images.length}</p>
              <div className="mb-4 grid grid-cols-3 gap-1.5">
                {images.map((f) => (
                  <a key={f.id} href={f.url} target="_blank" rel="noreferrer" title={`${f.name} · ${f.sharedBy}`}>
                    <img src={f.url} alt={f.name} loading="lazy" className="aspect-square w-full rounded-xl object-cover" />
                  </a>
                ))}
              </div>
            </>
          )}
          {others.length > 0 && (
            <>
              <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Files and voice notes · {others.length}</p>
              <ul className="space-y-1.5">
                {others.map((f) => (
                  <li key={f.id} className="rounded-xl border border-line px-3 py-2 text-[13px]">
                    {f.mime.startsWith('audio/') ? (
                      <audio controls preload="none" src={f.url} className="h-9 w-full" aria-label={`Voice note from ${f.sharedBy}`} />
                    ) : (
                      <a href={f.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 font-bold hover:text-accent">
                        <FileText className="h-4 w-4 shrink-0 text-faint" />
                        <span className="min-w-0 flex-1 truncate">{f.name}</span>
                        <span className="shrink-0 text-xs font-semibold text-faint">{fmtBytes(f.size)}</span>
                      </a>
                    )}
                    <p className="mt-0.5 text-[11.5px] text-faint">{f.sharedBy} · {fmtDateTime(f.sharedAt)}</p>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </Sheet>
  )
}
