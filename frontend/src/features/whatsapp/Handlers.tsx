import { useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowUp, Eye, Search, X } from 'lucide-react'
import { get, patch, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/form'
import { Avatar, Badge, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { handlersOf, type Person, type Thread, type Visibility } from './api'

/**
 * Why a person can see this chat with these handlers, under the organisation's chat visibility —
 * the same rules the server applies (WhatsApp managers and "all chats" see everything; otherwise the
 * people handling it, team leaders of those people, people whose role sees all records, and — with
 * "assigned + new" — everyone on the number while nobody handles the chat). Null: cannot see it.
 */
function seeReason(p: Person, picked: string[], byId: Map<string, Person>, visibility: Visibility): string | null {
  if (picked[0] === p.id) return 'Main'
  if (picked.includes(p.id)) return 'Helping'
  if (p.manages) return 'WhatsApp manager'
  if (visibility === 'all') return 'Sees all chats'
  if (p.scope === 'all') return 'Sees everyone’s chats'
  if (p.scope === 'team' && picked.some((id) => byId.get(id)?.managerId === p.id)) return 'Team leader'
  if (visibility === 'mine_new' && !picked.length) return 'Nobody handles it yet'
  return null
}

const VIS_TEXT: Record<Visibility, string> = {
  all: 'Everyone on this number sees all its chats (WhatsApp settings).',
  mine_new: 'Staff see the chats they handle, plus new chats nobody handles yet.',
  mine: 'Staff see only the chats they handle.',
}

/**
 * "Who handles this chat?": one or more people, the first is the main person (the chat's assignee),
 * the others help and see it too. WhatsApp managers pick anyone who can see the number; other staff
 * can only add or remove themselves. Shows who would see the chat with the people picked.
 */
export function HandlersDialog({
  thread, visibility, manage, open, onOpenChange, onSaved, onLeft,
}: {
  thread: Thread
  visibility: Visibility
  manage: boolean
  open: boolean
  onOpenChange: (o: boolean) => void
  onSaved: () => void
  /** Called when, after saving, this person no longer sees the chat. */
  onLeft: () => void
}) {
  const me = useAuth((s) => s.profile?.user.id) || ''
  const current = useMemo(() => handlersOf(thread).map((h) => h.id), [thread])
  // Mounted only while open (see ThreadHeader), so each opening starts from the chat as it is.
  const [picked, setPicked] = useState<string[]>(current)
  const [q, setQ] = useState('')
  const people = useQuery({
    queryKey: ['whatsapp', 'people', thread.numberId],
    queryFn: () => get<Person[]>(`/whatsapp/people${qs({ numberId: thread.numberId })}`),
    enabled: open,
    staleTime: 60_000,
  })
  const byId = useMemo(() => new Map((people.data || []).map((p) => [p.id, p])), [people.data])
  // Names for people already on the chat even before the list loads (or if they left the number).
  const nameOf = (id: string) => byId.get(id)?.name || handlersOf(thread).find((h) => h.id === id)?.name || 'Someone'
  const save = useMutation({
    mutationFn: () => patch<Thread & { hidden?: boolean }>(`/whatsapp/threads/${thread.id}`, { handlerIds: picked }),
    onSuccess: (t) => {
      onSaved()
      onOpenChange(false)
      if (t.hidden) {
        toast.success('Saved. You no longer see this chat.')
        onLeft()
      } else toast.success(picked.length ? `${nameOf(picked[0])} handles this chat${picked.length > 1 ? ` with ${picked.length - 1} more` : ''}` : 'Nobody handles this chat now')
    },
    onError: errMsg,
  })

  // Staff (not managers) may only add or remove themselves, and cannot take the main place from someone.
  const mayToggle = (id: string) => manage || id === me
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  const makeMain = (id: string) => setPicked((p) => [id, ...p.filter((x) => x !== id)])
  const mayMakeMain = (id: string) => manage || (id === me && (!current[0] || current[0] === me))

  const list = (people.data || []).filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()))
  const viewers = (people.data || []).map((p) => ({ p, why: seeReason(p, picked, byId, visibility) })).filter((v) => v.why)
  const changed = picked.join() !== current.join()

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Who handles this chat?"
      description="Pick one or more people. The first one is the main person; the others help and see the chat too."
      className="max-w-xl"
      footer={
        <>
          <Button variant="ghost" className="mr-auto" disabled={!picked.length || (!manage && picked.some((id) => id !== me))} onClick={() => setPicked([])}>
            Clear
          </Button>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!changed} loading={save.isPending} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <section aria-label="People handling this chat">
          <p className="mb-1.5 text-xs font-bold text-dim">Handling it</p>
          {picked.length ? (
            <ol className="space-y-1.5">
              {picked.map((id, i) => (
                <li key={id} className="flex items-center gap-2.5 rounded-xl border border-line px-3 py-2">
                  <Avatar name={nameOf(id)} size="sm" />
                  <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">
                    {nameOf(id)}
                    {id === me && <span className="font-normal text-faint"> (you)</span>}
                  </span>
                  {i === 0 ? (
                    <Badge tone="accent">Main</Badge>
                  ) : (
                    mayMakeMain(id) && (
                      <Button size="sm" variant="ghost" onClick={() => makeMain(id)} aria-label={`Make ${nameOf(id)} the main person`}>
                        <ArrowUp className="h-3.5 w-3.5" /> Make main
                      </Button>
                    )
                  )}
                  {mayToggle(id) && (
                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => toggle(id)} aria-label={`Remove ${nameOf(id)}`}>
                      <X className="h-4 w-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className="rounded-xl bg-s2 px-3 py-2.5 text-[13px] text-dim">Nobody. The chat stays in Unassigned until someone takes it.</p>
          )}
        </section>

        <section aria-label="Pick people">
          <Field label="Add people">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" className="pl-9" maxLength={60} />
            </div>
          </Field>
          {!manage && <p className="mt-1.5 text-xs text-faint">Only WhatsApp managers can add or remove other people. You can join or leave.</p>}
          <div className="mt-2 max-h-56 overflow-y-auto rounded-xl border border-line">
            {people.isLoading ? (
              <div className="p-3"><SkeletonRows rows={3} /></div>
            ) : people.error ? (
              <div className="p-3"><ErrorState error={people.error} onRetry={() => people.refetch()} /></div>
            ) : !list.length ? (
              <p className="px-3 py-4 text-center text-[13px] text-faint">{q ? 'Nobody with that name.' : 'Nobody else can see this number.'}</p>
            ) : (
              <ul className="divide-y divide-line">
                {list.map((p) => {
                  const on = picked.includes(p.id)
                  const pos = picked.indexOf(p.id)
                  return (
                    <li key={p.id}>
                      <label className={cn('flex items-center gap-3 px-3 py-2 text-[13.5px]', mayToggle(p.id) ? 'cursor-pointer hover:bg-hover' : 'opacity-60')}>
                        <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={on} disabled={!mayToggle(p.id)} onChange={() => toggle(p.id)} />
                        <span className="min-w-0 flex-1 truncate font-semibold">
                          {p.name}
                          {p.id === me && <span className="font-normal text-faint"> (you)</span>}
                        </span>
                        {p.role && <span className="truncate text-xs text-faint">{p.role}</span>}
                        {pos === 0 && <Badge tone="accent">Main</Badge>}
                        {pos > 0 && <Badge>Helping</Badge>}
                      </label>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </section>

        <section aria-label="Who can see this chat" className="rounded-2xl bg-s2 p-3">
          <p className="flex items-center gap-1.5 text-xs font-bold text-dim">
            <Eye className="h-3.5 w-3.5" /> Who can see this chat {changed ? 'after saving' : 'now'}
          </p>
          <p className="mt-0.5 text-xs text-faint">{VIS_TEXT[visibility]}</p>
          {people.data && (
            <ul className="mt-2 flex flex-wrap gap-1.5" data-testid="chat-viewers">
              {viewers.map(({ p, why }) => (
                <li key={p.id} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface py-0.5 pl-0.5 pr-2.5 text-xs">
                  <Avatar name={p.name} size="sm" className="h-5 w-5 text-[8px]" />
                  <b className="font-semibold">{p.name}</b>
                  <span className="text-faint">· {why}</span>
                </li>
              ))}
              {!viewers.length && <li className="text-xs text-faint">Nobody but WhatsApp managers.</li>}
            </ul>
          )}
        </section>
      </div>
    </Dialog>
  )
}
