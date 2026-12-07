import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckSquare, NotebookPen, Pin, PinOff, Plus, Search, Trash2 } from 'lucide-react'
import { api, get, patch, post, qs } from '@/lib/api'
import { cn, fmtDateTime, fmtYmd, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg, usePeople } from '../shared'

export type Note = {
  id: string
  title: string
  body: string
  day: string
  pinned: boolean
  userId: { id: string; name: string } | string
  createdBy: { id: string; name: string } | string
  updatedAt: string
}
type List = { items: Note[]; today: string }

const nameOf = (v: Note['userId']) => (typeof v === 'object' && v ? v.name : '')
const idOf = (v: Note['userId']) => (typeof v === 'object' && v ? v.id : String(v))
const CHECK_OPEN = '☐ '
const CHECK_DONE = '☑ '

/** Note body with tappable checklist lines (☐ / ☑). */
function NoteBody({ note, onToggle, clamp }: { note: Note; onToggle?: (body: string) => void; clamp?: boolean }) {
  const lines = note.body.split('\n')
  return (
    <div className={cn('space-y-0.5 text-[13px] text-dim', clamp && 'max-h-28 overflow-hidden')}>
      {lines.map((l, i) => {
        const open = l.startsWith(CHECK_OPEN.trim()), done = l.startsWith(CHECK_DONE.trim())
        if (!open && !done) return l ? <p key={i} className="whitespace-pre-wrap break-words">{l}</p> : <br key={i} />
        const text = l.slice(1).trimStart()
        return (
          <label key={i} className="flex cursor-pointer items-start gap-2">
            <input
              type="checkbox"
              checked={done}
              disabled={!onToggle}
              onChange={() => {
                const next = [...lines]
                next[i] = (done ? CHECK_OPEN : CHECK_DONE) + text
                onToggle?.(next.join('\n'))
              }}
              className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
            />
            <span className={cn(done && 'line-through opacity-60')}>{text}</span>
          </label>
        )
      })}
    </div>
  )
}

/** Editor dialog with autosave. Creating a note happens on the first save that has content. */
export function NoteEditor({ open, onOpenChange, note, day }: { open: boolean; onOpenChange: (o: boolean) => void; note?: Note | null; day: string }) {
  const qc = useQueryClient()
  const can = useCan()
  const me = useAuth((s) => s.profile?.user)
  const { data: people } = usePeople()
  const confirm = useConfirm()
  const [v, setV] = useState({ title: '', body: '', day, pinned: false, userId: '' })
  const [id, setId] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle')
  const timer = useRef<number | undefined>(undefined)
  const body = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!open) return
    setV({ title: note?.title || '', body: note?.body || '', day: note?.day || day, pinned: note?.pinned || false, userId: '' })
    setId(note?.id || null)
    setState('idle')
  }, [open, note, day])

  const save = async (next = v) => {
    if (!id && !next.title.trim() && !next.body.trim()) return
    setState('saving')
    try {
      if (id) await patch(`/notes/${id}`, { title: next.title, body: next.body, day: next.day, pinned: next.pinned })
      else {
        const created = await post<Note>('/notes', { title: next.title, body: next.body, day: next.day, pinned: next.pinned, userId: next.userId || undefined })
        setId(created.id)
      }
      setState('saved')
      qc.invalidateQueries({ queryKey: ['notes'] })
    } catch (e) {
      setState('error')
      errMsg(e)
    }
  }
  const change = (patchV: Partial<typeof v>) => {
    const next = { ...v, ...patchV }
    setV(next)
    setState('dirty')
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => save(next), 700)
  }
  const close = async (o: boolean) => {
    if (!o) {
      window.clearTimeout(timer.current)
      if (state === 'dirty') await save()
    }
    onOpenChange(o)
  }
  const addCheckbox = () => {
    const el = body.current
    const pos = el?.selectionStart ?? v.body.length
    const start = v.body.lastIndexOf('\n', pos - 1) + 1
    const line = v.body.slice(start)
    if (line.startsWith('☐') || line.startsWith('☑')) return
    change({ body: v.body.slice(0, start) + CHECK_OPEN + v.body.slice(start) })
    requestAnimationFrame(() => el?.focus())
  }
  const remove = async () => {
    if (!id) return onOpenChange(false)
    const r = await confirm({ title: 'Delete this note?', danger: true, confirm: 'Delete' })
    if (!r.ok) return
    await api(`/notes/${id}`, { method: 'DELETE' })
    qc.invalidateQueries({ queryKey: ['notes'] })
    toast.success('Note deleted')
    onOpenChange(false)
  }
  const forOther = note && idOf(note.userId) !== me?.id ? nameOf(note.userId) : null
  const fromOther = note && idOf(note.createdBy) !== me?.id ? nameOf(note.createdBy) : null

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title={id ? 'Note' : 'New note'}
      description={state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : state === 'dirty' ? 'Editing…' : state === 'error' ? 'Not saved — check your connection' : note ? `Edited ${fmtDateTime(note.updatedAt)}` : 'Saves automatically as you type'}
      footer={
        <>
          <Button variant="ghost" onClick={remove} className="mr-auto text-bad">
            <Trash2 className="h-4 w-4" /> Delete
          </Button>
          <Button onClick={() => close(false)}>Done</Button>
        </>
      }
    >
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={v.pinned ? 'soft' : 'secondary'} onClick={() => change({ pinned: !v.pinned })} aria-pressed={v.pinned}>
            {v.pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />} {v.pinned ? 'Unpin' : 'Pin'}
          </Button>
          <Button size="sm" variant="secondary" onClick={addCheckbox}>
            <CheckSquare className="h-4 w-4" /> Checkbox
          </Button>
          {forOther && <Badge tone="info">For {forOther}</Badge>}
          {fromOther && <Badge tone="accent">From {fromOther}</Badge>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Day">
            <Input type="date" value={v.day} onChange={(e) => e.target.value && change({ day: e.target.value })} />
          </Field>
          {!id && can('tasks.assign') && people && people.length > 1 && (
            <Field label="For">
              <Select value={v.userId} onChange={(e) => setV({ ...v, userId: e.target.value })}>
                <option value="">Me</option>
                {people.filter((p) => p.id !== me?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          )}
        </div>
        <Field label="Title">
          <Input value={v.title} onChange={(e) => change({ title: e.target.value })} placeholder="Title" autoFocus={!id} />
        </Field>
        <Field label="Note" hint="Tap Checkbox to start a checklist line.">
          <Textarea ref={body} rows={9} value={v.body} onChange={(e) => change({ body: e.target.value })} />
        </Field>
      </div>
    </Dialog>
  )
}

function NoteCard({ note, onOpen, showOwner }: { note: Note; onOpen: () => void; showOwner?: boolean }) {
  const qc = useQueryClient()
  // Optimistic: the tick shows at once; it rolls back if the save fails.
  const [draft, setDraft] = useState<string | null>(null)
  const toggle = useMutation({
    mutationFn: (body: string) => patch(`/notes/${note.id}`, { body }),
    onMutate: (body) => setDraft(body),
    onError: (e) => { setDraft(null); errMsg(e) },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notes'] }).then(() => setDraft(null)),
  })
  const shown = draft == null ? note : { ...note, body: draft }
  return (
    <li className="rounded-2xl border border-line bg-surface px-3 py-2.5">
      <button className="mb-1 flex w-full items-center gap-1.5 text-left" onClick={onOpen}>
        {note.pinned && <Pin className="h-3.5 w-3.5 shrink-0 text-accent" aria-label="Pinned" />}
        <b className="min-w-0 flex-1 truncate">{note.title || note.body.split('\n')[0].replace(/^[☐☑]\s*/, '') || 'Untitled'}</b>
        {showOwner && <span className="shrink-0 text-xs text-faint">{nameOf(note.userId)}</span>}
      </button>
      {shown.body && <NoteBody note={shown} clamp onToggle={(b) => toggle.mutate(b)} />}
    </li>
  )
}

/** Notes for the selected day, shown on the To-do page. */
export function DayNotes({ date }: { date: string }) {
  const [editor, setEditor] = useState<{ open: boolean; note?: Note | null }>({ open: false })
  const [all, setAll] = useState(false)
  const notes = useQuery({ queryKey: ['notes', 'day', date], queryFn: () => get<List>(`/notes${qs({ day: date })}`) })
  return (
    <Panel
      title="Notes"
      actions={
        <div className="flex items-center gap-2">
          <button onClick={() => setAll(true)} className="text-xs font-bold text-accent">All notes</button>
          <Button size="icon" variant="ghost" aria-label="New note" onClick={() => setEditor({ open: true, note: null })}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>
      }
    >
      {!notes.data ? (
        <SkeletonRows rows={2} />
      ) : notes.data.items.length === 0 ? (
        <button onClick={() => setEditor({ open: true, note: null })} className="flex w-full items-center gap-3 rounded-2xl border border-dashed border-line p-3 text-left text-[13px] hover:border-accent/50">
          <NotebookPen className="h-5 w-5 text-accent" />
          <span><b className="block">Write a note for this day</b><span className="text-dim">Lists, ideas, anything to remember.</span></span>
        </button>
      ) : (
        <ul className="space-y-2">
          {notes.data.items.map((n) => <NoteCard key={n.id} note={n} onOpen={() => setEditor({ open: true, note: n })} />)}
        </ul>
      )}
      <NoteEditor open={editor.open} onOpenChange={(o) => setEditor({ open: o })} note={editor.note} day={date} />
      <AllNotes open={all} onOpenChange={setAll} />
    </Panel>
  )
}

/** Every note, grouped by day, with search; managers can switch to notes they wrote or a person's notes. */
function AllNotes({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const can = useCan()
  const me = useAuth((s) => s.profile?.user)
  const { data: people } = usePeople()
  const [q, setQ] = useState('')
  const [who, setWho] = useState('me')
  const [editor, setEditor] = useState<{ open: boolean; note?: Note | null }>({ open: false })
  const notes = useQuery({ queryKey: ['notes', 'all', q, who], queryFn: () => get<List>(`/notes${qs({ q, user: who })}`), enabled: open })
  const items = notes.data?.items || []
  const pinned = items.filter((n) => n.pinned)
  const byDay = new Map<string, Note[]>()
  for (const n of items.filter((x) => !x.pinned)) byDay.set(n.day, [...(byDay.get(n.day) || []), n])
  const today = ymd()
  const label = (d: string) => (d === today ? 'Today' : fmtYmd(d))
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="All notes" description={`${items.length} note${items.length === 1 ? '' : 's'}`}>
      <div className="mb-4 grid gap-2 sm:grid-cols-[1fr_auto]">
        <Field label="Search notes">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" />
          </div>
        </Field>
        {can('tasks.assign') && (
          <Field label="Whose notes">
            <Select value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="me">My notes</option>
              <option value="sent">Notes I wrote for staff</option>
              {people?.filter((p) => p.id !== me?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        )}
      </div>
      {!notes.data ? (
        <SkeletonRows />
      ) : items.length === 0 ? (
        <Empty title={q ? 'No notes match your search' : 'No notes yet'} icon={<NotebookPen className="h-6 w-6" />} />
      ) : (
        <div className="space-y-5">
          {pinned.length > 0 && (
            <section>
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-faint">Pinned</h3>
              <ul className="space-y-2">{pinned.map((n) => <NoteCard key={n.id} note={n} showOwner={who !== 'me'} onOpen={() => setEditor({ open: true, note: n })} />)}</ul>
            </section>
          )}
          {[...byDay.entries()].map(([d, list]) => (
            <section key={d}>
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-faint">{label(d)}</h3>
              <ul className="space-y-2">{list.map((n) => <NoteCard key={n.id} note={n} showOwner={who !== 'me'} onOpen={() => setEditor({ open: true, note: n })} />)}</ul>
            </section>
          ))}
        </div>
      )}
      <NoteEditor open={editor.open} onOpenChange={(o) => setEditor({ open: o })} note={editor.note} day={today} />
    </Sheet>
  )
}
