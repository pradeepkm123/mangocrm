import { Fragment, useEffect, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Avatar } from '@/components/ui/misc'
import type { ChatMember } from './api'

export type Tag = { id: string; name: string }

/** The "@query" being typed just before the caret, or null. Names may not contain "@". */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([^\s@]{0,30})$/.exec(text.slice(0, caret))
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null
}

/** Members to offer for "@query": name or any word of it starts with the query. */
export function matchMembers(members: Pick<ChatMember, 'id' | 'name' | 'title'>[], query: string, me?: string) {
  const q = query.toLowerCase()
  return members
    .filter((m) => m.id !== me && (!q || m.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || m.name.toLowerCase().startsWith(q)))
    .slice(0, 8)
}

/** Ids of the picked tags whose "@Name" is still in the text when it is sent. */
export const keptMentions = (text: string, tags: Tag[]) => [...new Set(tags.filter((t) => text.includes(`@${t.name}`)).map((t) => t.id))]

/** Pop-up list of members above the composer while typing "@…". Keyboard handling stays in the textarea. */
export function MentionPicker({ id, items, active, onPick, onHover }: { id: string; items: Pick<ChatMember, 'id' | 'name' | 'title'>[]; active: number; onPick: (m: Tag) => void; onHover: (i: number) => void }) {
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])
  if (!items.length) return null
  return (
    <ul ref={list} id={id} role="listbox" aria-label="Tag a member" className="scrollbar-thin absolute bottom-full left-0 right-0 z-20 mb-2 max-h-56 overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 shadow-pop">
      {items.map((m, i) => (
        <li key={m.id} id={`${id}-${m.id}`} role="option" aria-selected={i === active}>
          <button
            type="button"
            tabIndex={-1}
            // Keep focus in the textarea so the caret position survives the click.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick({ id: m.id, name: m.name })}
            onMouseEnter={() => onHover(i)}
            className={cn('flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left', i === active ? 'bg-hover' : '')}
          >
            <Avatar name={m.name} size="sm" />
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[13px]">{m.name}</b>
              {m.title && <span className="block truncate text-[11.5px] text-dim">{m.title}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Message text with "@Name" of tagged members highlighted; `plain` renders the rest (e.g. with links). */
export function WithMentions({ text, mentions, mine, plain }: { text: string; mentions: Tag[]; mine: boolean; plain: (t: string) => ReactNode }) {
  const names = [...new Set(mentions.map((m) => m.name).filter(Boolean))].sort((a, b) => b.length - a.length)
  if (!names.length) return <>{plain(text)}</>
  const parts = text.split(new RegExp(`(@(?:${names.map(escape).join('|')}))`, 'g'))
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <span key={i} className={cn('rounded px-0.5 font-bold', mine ? 'bg-white/20' : 'bg-tint text-accent')}>
            {p}
          </span>
        ) : (
          <Fragment key={i}>{plain(p)}</Fragment>
        ),
      )}
    </>
  )
}
