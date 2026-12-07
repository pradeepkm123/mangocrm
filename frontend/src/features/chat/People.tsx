import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Field, Input } from '@/components/ui/form'
import { Avatar } from '@/components/ui/misc'

export type PickPerson = { id: string; name: string; title?: string; role?: string }

/** Searchable list of people with checkboxes (multi) or buttons (single). Search runs locally over the list given. */
export function PeoplePicker({
  people,
  selected,
  onToggle,
  onPick,
  loading,
  emptyText = 'No one to add',
  className,
}: {
  people: PickPerson[] | undefined
  selected?: string[]
  onToggle?: (id: string, on: boolean) => void
  onPick?: (p: PickPerson) => void
  loading?: boolean
  emptyText?: string
  className?: string
}) {
  const [q, setQ] = useState('')
  const list = useMemo(() => {
    const s = q.trim().toLowerCase()
    return (people || []).filter((p) => !s || [p.name, p.title, p.role].some((x) => x?.toLowerCase().includes(s)))
  }, [people, q])
  return (
    <div className={className}>
      <Field label={<span className="sr-only">Search people</span>} className="[&>label]:mb-0">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" className="pl-9" />
        </div>
      </Field>
      <ul className="scrollbar-thin mt-2 max-h-[45vh] space-y-0.5 overflow-y-auto">
        {loading && <li className="px-2 py-3 text-sm text-faint">Loading…</li>}
        {!loading && !list.length && <li className="px-2 py-3 text-sm text-faint">{q ? 'No one matches your search' : emptyText}</li>}
        {list.map((p) => {
          const on = !!selected?.includes(p.id)
          const body = (
            <>
              <Avatar name={p.name} size="sm" />
              <span className="min-w-0 flex-1">
                <b className="block truncate text-[13.5px]">{p.name}</b>
                <span className="block truncate text-xs text-dim">{[p.title, p.role].filter(Boolean).join(' · ') || ' '}</span>
              </span>
            </>
          )
          return (
            <li key={p.id}>
              {onToggle ? (
                <label className={cn('flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 hover:bg-hover', on && 'bg-tint')}>
                  {body}
                  <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={on} onChange={(e) => onToggle(p.id, e.target.checked)} aria-label={`Select ${p.name}`} />
                </label>
              ) : (
                <button type="button" onClick={() => onPick?.(p)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-hover">
                  {body}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
