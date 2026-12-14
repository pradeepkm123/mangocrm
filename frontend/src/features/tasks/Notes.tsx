import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type Ref } from 'react'
import * as D from '@radix-ui/react-dialog'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bell, CalendarDays, ChevronLeft, ChevronRight, CircleCheck, ListChecks, NotebookPen, Pin, Plus, Search, SquarePen, Trash2, UserRound } from 'lucide-react'
import { api, get, patch, post, qs } from '@/lib/api'
import { ago, cn, fmtYmd, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Sheet, useConfirm } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/form'
import { Avatar, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { errMsg, usePeople } from '../shared'
import { EmptyRow, TodoSection } from './todo-ui'

export type Note = {
  id: string
  title: string
  body: string
  day: string
  time?: string | null
  pinned: boolean
  userId: { id: string; name: string } | string
  createdBy: { id: string; name: string } | string
  createdAt?: string
  updatedAt: string
}
type List = { items: Note[]; today: string }

const nameOf = (v: Note['userId']) => (typeof v === 'object' && v ? v.name : '')
const idOf = (v: Note['userId']) => (typeof v === 'object' && v ? v.id : String(v))
const CHECK_OPEN = '☐ '
const CHECK_DONE = '☑ '
const TZ = 'Asia/Kolkata'

/** "8 December 2026 at 1:24 pm" (India time). */
const stamp = (d: string | Date) => {
  const x = new Date(d)
  return `${x.toLocaleDateString('en-IN', { timeZone: TZ, day: 'numeric', month: 'long', year: 'numeric' })} at ${x.toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase()}`
}
/** "17:00" → "5:00 PM" */
const hm12 = (t: string) => {
  const [h, m] = t.split(':').map(Number)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}
/** Start of the line the caret is on. */
const lineStart = (text: string, pos: number) => (pos <= 0 ? 0 : text.lastIndexOf('\n', pos - 1) + 1)

const isCheck = (l: string) => l.startsWith(CHECK_OPEN.trim()) || l.startsWith(CHECK_DONE.trim())
const isDone = (l: string) => l.startsWith(CHECK_DONE.trim())
/** Lines a card shows before "+ N more". */
const CARD_LINES = 6

/**
 * A note's body: plain lines and tappable checklist lines (☐ / ☑). On a card (`lines`) it shows the
 * first few lines and how many more there are; ticking a box saves the whole body through `onToggle`.
 */
function NoteBody({ body, onToggle, from = 0, lines: max }: { body: string; onToggle?: (body: string) => void; from?: number; lines?: number }) {
  const lines = body.split('\n')
  // Drop blank lines at the start (after a first line used as the card title) and at the end.
  let start = from
  while (start < lines.length && !lines[start].trim()) start++
  let end = lines.length
  while (end > start && !lines[end - 1].trim()) end--
  const shownEnd = max ? Math.min(end, start + max) : end
  const more = end - shownEnd
  return (
    <div className="mt-1.5 space-y-1 text-[13px] leading-snug text-dim">
      {lines.slice(start, shownEnd).map((l, k) => {
        const i = start + k
        if (!isCheck(l)) return l.trim() ? <p key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{l}</p> : <div key={i} className="h-2" aria-hidden />
        const done = isDone(l)
        const text = l.slice(1).trimStart()
        return (
          <label key={i} className={cn('pointer-events-auto relative z-10 -mx-1.5 flex w-fit max-w-[calc(100%+0.75rem)] items-start gap-2 rounded-lg px-1.5 py-0.5', onToggle && 'cursor-pointer hover:bg-hover')}>
            <input
              type="checkbox"
              checked={done}
              disabled={!onToggle}
              onChange={() => {
                const next = [...lines]
                next[i] = (done ? CHECK_OPEN : CHECK_DONE) + text
                onToggle?.(next.join('\n'))
              }}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--note,var(--accent))]"
            />
            <span className={cn('[overflow-wrap:anywhere]', done ? 'text-faint line-through' : 'text-fg')}>{text || '\u00a0'}</span>
          </label>
        )
      })}
      {more > 0 && <p className="text-[12px] font-bold text-faint">+ {more} more line{more === 1 ? '' : 's'}</p>}
    </div>
  )
}

type Draft = { title: string; body: string; day: string; time: string; pinned: boolean; userId: string }
const blank = (day: string): Draft => ({ title: '', body: '', day, time: '', pinned: false, userId: '' })
const fromNote = (n: Note): Draft => ({ title: n.title, body: n.body, day: n.day, time: n.time || '', pinned: n.pinned, userId: idOf(n.userId) })

const chip = (on?: boolean) =>
  cn('inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-bold transition', on ? 'border-accent/40 bg-tint text-accent' : 'border-line bg-s2 text-fg hover:border-accent/40')
const barBtn = 'grid h-10 w-10 place-items-center rounded-xl transition hover:bg-hover disabled:opacity-40'

/**
 * Full-page style note editor: ‹ Notes, Pin, Done; the edit time; Today / Me chips (day, reminder
 * time, and who the note is for); title and body; checklist, delete and new-note buttons at the
 * bottom. Saves as you type. Creating a note happens on the first save that has content.
 */
export function NoteEditor({ open, onOpenChange, note, day, onBack }: { open: boolean; onOpenChange: (o: boolean) => void; note?: Note | null; day: string; onBack?: () => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const me = useAuth((s) => s.profile?.user)
  const { data: people } = usePeople()
  const confirm = useConfirm()
  const [v, setV] = useState<Draft>(() => blank(day))
  const [cur, setCurState] = useState<Note | null>(null)
  const [openedAt, setOpenedAt] = useState(() => new Date())
  const [panel, setPanel] = useState<'when' | 'who' | null>(null)
  const [state, setState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle')
  const timer = useRef<number | undefined>(undefined)
  const curRef = useRef<Note | null>(null)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const title = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLTextAreaElement>(null)
  const setCur = (n: Note | null) => { curRef.current = n; setCurState(n) }

  useEffect(() => {
    if (!open) return
    curRef.current = note || null
    setCurState(note || null)
    setV(note ? fromNote(note) : blank(day))
    setOpenedAt(new Date())
    setPanel(null)
    setState('idle')
  }, [open, note, day])

  // Saves run one after another, so a slow first save can't create the note twice.
  const save = (next: Draft) => {
    queue.current = queue.current.then(() => persist(next))
    return queue.current
  }
  const persist = async (next: Draft) => {
    const was = curRef.current
    if (!was && !next.title.trim() && !next.body.trim()) return
    setState('saving')
    try {
      const fields = { title: next.title, body: next.body, day: next.day, time: next.time || null, pinned: next.pinned }
      const handOff = was && next.userId && next.userId !== idOf(was.userId) ? { userId: next.userId } : {}
      const saved = was ? await patch<Note>(`/notes/${was.id}`, { ...fields, ...handOff }) : await post<Note>('/notes', { ...fields, userId: next.userId && next.userId !== me?.id ? next.userId : undefined })
      setCur(saved)
      setState('saved')
      qc.invalidateQueries({ queryKey: ['notes'] })
    } catch (e) {
      setState('error')
      errMsg(e)
      // A refused hand-off falls back to the note's current person.
      if (was) setV((d) => ({ ...d, userId: idOf(was.userId) }))
    }
  }
  const change = (p: Partial<Draft>, now = false) => {
    const next = { ...v, ...p }
    setV(next)
    setState('dirty')
    window.clearTimeout(timer.current)
    if (now) void save(next)
    else timer.current = window.setTimeout(() => void save(next), 700)
  }
  const flush = async () => {
    window.clearTimeout(timer.current)
    if (state === 'dirty') await save(v)
    else await queue.current
  }
  const close = async (o: boolean) => {
    if (!o) await flush()
    onOpenChange(o)
  }
  const back = async () => {
    await flush()
    onOpenChange(false)
    onBack?.()
  }
  const newNote = async () => {
    await flush()
    setCur(null)
    setV(blank(day))
    setOpenedAt(new Date())
    setPanel(null)
    setState('idle')
    requestAnimationFrame(() => title.current?.focus())
  }
  const remove = async () => {
    window.clearTimeout(timer.current)
    await queue.current
    const n = curRef.current
    if (!n) return onOpenChange(false)
    if (!(await confirm({ title: 'Delete this note?', danger: true, confirm: 'Delete' })).ok) return
    try {
      await api(`/notes/${n.id}`, { method: 'DELETE' })
    } catch (e) {
      return errMsg(e)
    }
    qc.invalidateQueries({ queryKey: ['notes'] })
    toast.success('Note deleted')
    onOpenChange(false)
  }

  // The caret moves in the same commit as the text it belongs to (a layout effect, not a later
  // animation frame), so a key typed straight after Checklist / Enter can't land before it.
  const caret = useRef<number | null>(null)
  const [caretTick, setCaretTick] = useState(0)
  const caretTo = (p: number) => { caret.current = p; setCaretTick((n) => n + 1) }
  useLayoutEffect(() => {
    const p = caret.current
    if (p == null) return
    caret.current = null
    body.current?.focus()
    body.current?.setSelectionRange(p, p)
  }, [caretTick])
  /** Checklist button: turn the caret's line into a ☐ item, or back into plain text. */
  const toggleChecklist = () => {
    const text = v.body
    const pos = body.current?.selectionStart ?? text.length
    const start = lineStart(text, pos)
    const m = /^[☐☑] ?/.exec(text.slice(start))
    if (m) {
      change({ body: text.slice(0, start) + text.slice(start + m[0].length) })
      caretTo(Math.max(start, pos - m[0].length))
    } else {
      change({ body: text.slice(0, start) + CHECK_OPEN + text.slice(start) })
      caretTo(pos + CHECK_OPEN.length)
    }
  }
  /** Enter on a checklist line starts the next item; Enter on an empty item ends the list. */
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    const el = e.currentTarget, text = v.body, pos = el.selectionStart
    if (pos !== el.selectionEnd) return
    const start = lineStart(text, pos)
    const m = /^[☐☑] ?/.exec(text.slice(start))
    if (!m || pos < start + m[0].length) return
    e.preventDefault()
    const end = text.indexOf('\n', start) === -1 ? text.length : text.indexOf('\n', start)
    if (!text.slice(start + m[0].length, end).trim()) {
      change({ body: text.slice(0, start) + text.slice(start + m[0].length) })
      caretTo(start)
    } else {
      change({ body: `${text.slice(0, pos)}\n${CHECK_OPEN}${text.slice(pos)}` })
      caretTo(pos + 1 + CHECK_OPEN.length)
    }
  }
  /** Tapping a box (☐ / ☑) at the start of a line ticks or unticks it. */
  const onBodyClick = (e: MouseEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget, text = v.body, pos = el.selectionStart
    if (pos !== el.selectionEnd) return
    const start = lineStart(text, pos)
    const box = text[start]
    if (pos - start > 1 || (box !== '☐' && box !== '☑')) return
    change({ body: text.slice(0, start) + (box === '☐' ? '☑' : '☐') + text.slice(start + 1) })
    caretTo(pos)
  }

  const today = ymd()
  const ownerId = v.userId || me?.id || ''
  const ownerName = ownerId === me?.id ? 'Me' : people?.find((p) => p.id === ownerId)?.name || (cur ? nameOf(cur.userId) : '') || 'Someone else'
  const fromOther = cur && idOf(cur.createdBy) !== me?.id ? nameOf(cur.createdBy) : null
  // Notes for other people: only with "send … notes & to-dos to other staff"; an existing note can be handed on only by its author.
  const canPick = can('tasks.assign') && (people?.length || 0) > 1 && (!cur || idOf(cur.createdBy) === me?.id)
  const status = state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : state === 'error' ? 'Not saved — check your connection' : ''

  return (
    <D.Root open={open} onOpenChange={close}>
      <D.Portal>
        <D.Overlay className="scrim fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[3px]" />
        <D.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex h-[min(760px,92vh)] w-[calc(100vw-24px)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[28px] glass-frosted dlg shadow-pop outline-none"
        >
          <D.Title className="sr-only">{cur ? cur.title || 'Note' : 'New note'}</D.Title>
          <div className="flex items-center gap-1 border-b border-line px-2 py-2">
            <button type="button" onClick={back} className="flex items-center rounded-xl py-1.5 pl-1 pr-2.5 text-[15px] font-bold text-accent transition hover:bg-hover">
              <ChevronLeft className="h-5 w-5" /> Notes
            </button>
            <div className="ml-auto flex items-center gap-1">
              <button type="button" aria-pressed={v.pinned} onClick={() => change({ pinned: !v.pinned }, true)} className={cn('flex h-9 items-center gap-1.5 rounded-xl px-3 text-[13px] font-bold transition', v.pinned ? 'bg-tint text-accent' : 'text-dim hover:bg-hover hover:text-fg')}>
                <Pin className={cn('h-4 w-4', v.pinned && 'fill-current')} /> {v.pinned ? 'Pinned' : 'Pin'}
              </button>
              <button type="button" onClick={() => close(false)} className="h-9 rounded-xl px-3 text-[15px] font-extrabold text-accent transition hover:bg-hover">
                Done
              </button>
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-4 pt-3">
            <p className="text-center text-xs text-faint">
              {stamp(cur?.updatedAt || openedAt)}
              <span aria-live="polite">{status && ` · ${status}`}</span>
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <button type="button" className={chip(panel === 'when' || !!v.time)} aria-expanded={panel === 'when'} onClick={() => setPanel(panel === 'when' ? null : 'when')}>
                {v.time ? <Bell className="h-3.5 w-3.5" /> : <CalendarDays className="h-3.5 w-3.5" />}
                {v.day === today ? 'Today' : fmtYmd(v.day)}
                {v.time && ` · ${hm12(v.time)}`}
              </button>
              {canPick ? (
                <button type="button" className={chip(panel === 'who')} aria-expanded={panel === 'who'} onClick={() => setPanel(panel === 'who' ? null : 'who')}>
                  <UserRound className="h-3.5 w-3.5" /> {ownerName}
                </button>
              ) : (
                <span className={chip()}><UserRound className="h-3.5 w-3.5" /> {ownerName}</span>
              )}
              {fromOther && <span className={chip()}>From {fromOther}</span>}
            </div>

            {panel === 'when' && (
              <div className="mt-3 grid gap-2 rounded-2xl bg-s2 p-3">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Day">
                    <Input type="date" value={v.day} onChange={(e) => e.target.value && change({ day: e.target.value })} />
                  </Field>
                  <Field label="Remind me at" hint="Optional">
                    <Input type="time" value={v.time} onChange={(e) => change({ time: e.target.value })} />
                  </Field>
                </div>
                {v.time && (
                  <button type="button" className="justify-self-start text-xs font-bold text-accent hover:underline" onClick={() => change({ time: '' })}>
                    No reminder
                  </button>
                )}
              </div>
            )}
            {panel === 'who' && canPick && (
              <div className="mt-3 rounded-2xl bg-s2 p-3">
                <Field label="For" hint={cur ? 'They get a notification and the note moves to their list.' : 'They get a notification when the note is saved.'}>
                  <Select value={ownerId} onChange={(e) => change({ userId: e.target.value === me?.id ? (cur ? e.target.value : '') : e.target.value }, !!cur)}>
                    <option value={me?.id || ''}>Me</option>
                    {people?.filter((p) => p.id !== me?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                </Field>
              </div>
            )}

            <input
              ref={title}
              value={v.title}
              onChange={(e) => change({ title: e.target.value })}
              placeholder="Title"
              aria-label="Title"
              autoFocus={!note}
              maxLength={200}
              className="mt-4 w-full bg-transparent text-2xl font-extrabold tracking-tight outline-none placeholder:text-faint"
            />
            <textarea
              ref={body}
              value={v.body}
              onChange={(e) => change({ body: e.target.value })}
              onKeyDown={onKey}
              onClick={onBodyClick}
              placeholder="Start writing…"
              aria-label="Note"
              className="mt-2 min-h-[220px] w-full flex-1 resize-none bg-transparent text-[15px] leading-relaxed outline-none placeholder:text-faint"
            />
          </div>

          <div className="flex items-center justify-between border-t border-line px-3 py-2">
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={toggleChecklist} className={cn(barBtn, 'text-accent')} aria-label="Checklist" title="Checklist — tap a box to tick it">
              <ListChecks className="h-5 w-5" />
            </button>
            <button type="button" onClick={remove} disabled={!cur} className={cn(barBtn, 'text-bad')} aria-label="Delete note" title="Delete note">
              <Trash2 className="h-5 w-5" />
            </button>
            <button type="button" onClick={newNote} className={cn(barBtn, 'text-accent')} aria-label="New note" title="New note">
              <SquarePen className="h-5 w-5" />
            </button>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

/** The paper colours of notes (index.css); a note's colour comes from its id, so it never changes. */
const NOTE_TONES = ['--note-mango', '--note-sky', '--note-mint', '--note-pink', '--note-lilac']
const toneOf = (id: string) => `var(${NOTE_TONES[[...id].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 100003, 7) % NOTE_TONES.length]})`

/**
 * A note as a sheet of coloured paper (tape on pinned notes): title (or the first line), up to six
 * lines of the body with tappable checklist boxes, a progress bar for a checklist, then who it is
 * from, the reminder time and when it was last edited. The whole card opens the note; the boxes
 * tick without opening it.
 */
function NoteCard({ note, onOpen, showOwner }: { note: Note; onOpen: () => void; showOwner?: boolean }) {
  const qc = useQueryClient()
  const me = useAuth((s) => s.profile?.user)
  // Optimistic: the tick shows at once; it rolls back if the save fails.
  const [draft, setDraft] = useState<string | null>(null)
  const toggle = useMutation({
    mutationFn: (body: string) => patch(`/notes/${note.id}`, { body }),
    onMutate: (body) => setDraft(body),
    onError: (e) => { setDraft(null); errMsg(e) },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notes'] }).then(() => setDraft(null)),
  })
  const body = draft ?? note.body
  const lines = body.split('\n')
  const first = lines.findIndex((l) => l.trim())
  // No title: a first plain line becomes the title (as in a notes app); a checklist stays in the body.
  const titleFromBody = !note.title.trim() && first >= 0 && !isCheck(lines[first])
  const title = note.title.trim() || (titleFromBody ? lines[first].trim() : first >= 0 ? 'Checklist' : 'Empty note')
  const checks = lines.filter(isCheck)
  const done = checks.filter(isDone).length
  const owner = nameOf(note.userId)
  const author = typeof note.createdBy === 'object' && note.createdBy ? note.createdBy : null
  const fromOther = author && author.id !== idOf(note.userId) && author.id !== me?.id
  const person = showOwner ? owner : fromOther ? author.name : ''
  return (
    <li
      className="note-paper group relative flex flex-col rounded-[22px] transition duration-200 ease-out hover:-translate-y-1 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/40"
      style={{ '--note': toneOf(note.id) } as CSSProperties}
    >
      {note.pinned && <span aria-hidden className="note-tape pointer-events-none absolute -top-2 left-1/2 z-10 h-4 w-16 -translate-x-1/2 -rotate-2 rounded-[3px]" />}
      <button type="button" onClick={onOpen} aria-label={`Open note: ${title}`} className="absolute inset-0 rounded-[22px] outline-none" />
      <div className="pointer-events-none relative flex flex-1 flex-col px-4 pb-3 pt-4">
        <div className="flex items-start gap-2">
          <b className={cn('min-w-0 flex-1 text-[15px] font-extrabold leading-snug tracking-tight [overflow-wrap:anywhere]', !note.title.trim() && !titleFromBody && 'text-dim')}>{title}</b>
          {note.pinned && <Pin className="note-ink mt-0.5 h-3.5 w-3.5 shrink-0 rotate-45 fill-current" aria-label="Pinned" />}
        </div>
        {first >= 0 && <NoteBody body={body} from={titleFromBody ? first + 1 : 0} lines={CARD_LINES} onToggle={(b) => toggle.mutate(b)} />}
        {/* Pushes the progress bar and the footer to the bottom, so the cards of a row line up. */}
        <div className="min-h-2 flex-1" aria-hidden />
        {checks.length > 0 && (
          <div className="mt-2">
            <div className="note-ink flex items-center gap-1 text-[11.5px] font-bold">
              {done === checks.length ? <CircleCheck className="h-3.5 w-3.5" aria-hidden /> : <ListChecks className="h-3.5 w-3.5" aria-hidden />} {done} of {checks.length} done
            </div>
            <div className="note-track mt-1.5 h-1.5 overflow-hidden rounded-full" role="progressbar" aria-label="Checklist" aria-valuemin={0} aria-valuemax={checks.length} aria-valuenow={done}>
              <div className="note-fill h-full rounded-full transition-[width] duration-300" style={{ width: `${(done / checks.length) * 100}%` }} />
            </div>
          </div>
        )}
        <div className="note-rule mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-dashed pt-2.5 text-[11.5px] text-dim">
          {person && (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <Avatar name={person} size="sm" className="h-5 w-5 text-[8px]" />
              <span className="truncate">{showOwner ? person : `From ${person}`}</span>
            </span>
          )}
          {note.time && (
            <span className="note-ink inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--surface-opaque)_70%,transparent)] px-2 py-0.5 font-bold" title="Reminder">
              <Bell className="h-3 w-3" aria-hidden /> {hm12(note.time)}
            </span>
          )}
          <span className="ml-auto whitespace-nowrap">Edited {ago(note.updatedAt)}</span>
        </div>
      </div>
    </li>
  )
}

/** The board's last tile: adds a note for the day shown. */
function NewNoteTile({ date, onClick }: { date: string; onClick: () => void }) {
  return (
    <li className="flex">
      <button
        type="button"
        onClick={onClick}
        className="dash-box group flex min-h-[150px] w-full flex-col items-center justify-center gap-2 rounded-[22px] p-4 text-center transition hover:border-accent/60 hover:bg-tint"
      >
        <span className="grid h-11 w-11 place-items-center rounded-full bg-surface text-accent shadow-panel transition duration-200 group-hover:scale-105">
          <Plus className="h-5 w-5" aria-hidden />
        </span>
        <b className="text-[13.5px] text-accent">Add a note</b>
        <span className="text-[12px] text-dim">{date === ymd() ? 'For today' : `For ${fmtYmd(date)}`}</span>
      </button>
    </li>
  )
}

/** Notes laid out as a board: as many columns as the width holds, the cards of a row of equal height. */
const BOARD = 'grid gap-4 pt-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,290px),1fr))]'

/** What the To-do page can do with its Notes section (the "New note" action card). */
export type DayNotesHandle = { newNote: () => void }

/**
 * Notes for the selected day, shown on the To-do page: the day's notes as cards, or a "Write a note
 * for this day" placeholder, and "All notes ›" for every note. `ref.newNote()` opens the editor on a
 * new note for the day.
 */
export function DayNotes({ date, ref }: { date: string; ref?: Ref<DayNotesHandle> }) {
  const [editor, setEditor] = useState<{ open: boolean; note?: Note | null }>({ open: false })
  const [all, setAll] = useState(false)
  const notes = useQuery({ queryKey: ['notes', 'day', date], queryFn: () => get<List>(`/notes${qs({ day: date })}`) })
  useImperativeHandle(ref, () => ({ newNote: () => setEditor({ open: true, note: null }) }), [])
  return (
    <TodoSection
      id="todo-notes"
      title="Notes"
      count={notes.data?.items.length}
      aside={
        <button onClick={() => setAll(true)} className="inline-flex items-center gap-0.5 text-[12.5px] font-bold text-accent hover:underline">
          All notes <ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </button>
      }
    >
      {notes.error ? (
        <ErrorState error={notes.error} onRetry={notes.refetch} />
      ) : !notes.data ? (
        <SkeletonRows rows={1} />
      ) : notes.data.items.length === 0 ? (
        <EmptyRow icon={<NotebookPen className="h-5 w-5" />} title="Write a note for this day" hint="Jot anything down — lists, ideas, things to remember." onClick={() => setEditor({ open: true, note: null })} />
      ) : (
        <ul className={BOARD}>
          {notes.data.items.map((n) => <NoteCard key={n.id} note={n} onOpen={() => setEditor({ open: true, note: n })} />)}
          <NewNoteTile date={date} onClick={() => setEditor({ open: true, note: null })} />
        </ul>
      )}
      <NoteEditor open={editor.open} onOpenChange={(o) => setEditor({ open: o })} note={editor.note} day={date} onBack={() => setAll(true)} />
      <AllNotes open={all} onOpenChange={setAll} />
    </TodoSection>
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
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="All notes"
      description={`${items.length} note${items.length === 1 ? '' : 's'}`}
      footer={
        <Button onClick={() => setEditor({ open: true, note: null })}>
          <SquarePen className="h-4 w-4" /> New note
        </Button>
      }
    >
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
              <ul className="grid gap-3 pt-2">{pinned.map((n) => <NoteCard key={n.id} note={n} showOwner={who !== 'me'} onOpen={() => setEditor({ open: true, note: n })} />)}</ul>
            </section>
          )}
          {[...byDay.entries()].map(([d, list]) => (
            <section key={d}>
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-faint">{label(d)}</h3>
              <ul className="grid gap-3 pt-2">{list.map((n) => <NoteCard key={n.id} note={n} showOwner={who !== 'me'} onOpen={() => setEditor({ open: true, note: n })} />)}</ul>
            </section>
          ))}
        </div>
      )}
      <NoteEditor open={editor.open} onOpenChange={(o) => setEditor({ open: o })} note={editor.note} day={today} />
    </Sheet>
  )
}
