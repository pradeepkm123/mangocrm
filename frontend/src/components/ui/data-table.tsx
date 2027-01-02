import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Columns3 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Checkbox } from './form'
import { Button } from './button'
import { Menu, MenuTrigger, MenuContent, MenuCheck, MenuLabel } from './menu'
import { Empty, SkeletonRows } from './misc'

export type Column<T> = {
  key: string
  header: ReactNode
  cell: (row: T) => ReactNode
  className?: string
  /** Server sort field; makes the header clickable. */
  sort?: string
  /** Hidden by default (user can enable via column menu). */
  hidden?: boolean
  /** A hidden-by-default column added after people could have saved a choice in the older format: it stays hidden for them, unlike the older ones they may have turned on. */
  added?: boolean
  /** Cannot be hidden. */
  fixed?: boolean
}

type Props<T extends { id: string }> = {
  id: string // used to persist column visibility
  rows: T[] | undefined
  columns: Column<T>[]
  loading?: boolean
  onRowClick?: (row: T) => void
  selectable?: boolean
  selected?: Set<string>
  onSelectedChange?: (s: Set<string>) => void
  sort?: string
  onSort?: (s: string) => void
  empty?: ReactNode
  toolbar?: ReactNode
}

/**
 * Reusable data table: sticky header, persisted column visibility, server-side sort,
 * row selection for bulk actions, skeleton + empty states. Collapses to cards on mobile.
 */
export function DataTable<T extends { id: string }>({ id, rows, columns, loading, onRowClick, selectable, selected, onSelectedChange, sort, onSort, empty, toolbar }: Props<T>) {
  const storageKey = `cols:${id}`
  const [hidden, setHidden] = useState<Set<string>>(() => {
    const byDefault = columns.filter((c) => c.hidden).map((c) => c.key)
    try {
      const raw = localStorage.getItem(storageKey)
      if (raw) {
        // Saved as { hidden, seen }: "seen" is every column the person has been offered. A column added later that starts hidden stays
        // hidden until they turn it on (else it would appear for everyone who had saved a choice). The older format is a bare list of
        // hidden columns, so a column left out of it was turned on: only the columns marked `added` are ones it never offered.
        const saved = JSON.parse(raw) as string[] | { hidden: string[]; seen: string[] }
        const list = Array.isArray(saved) ? saved : saved.hidden
        const seen = new Set(Array.isArray(saved) ? columns.filter((c) => !c.added).map((c) => c.key) : saved.seen)
        return new Set([...list, ...byDefault.filter((k) => !seen.has(k))])
      }
    } catch {
      /* ignore */
    }
    return new Set(byDefault)
  })
  const seenKeys = columns.map((c) => c.key).join("|")
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify({ hidden: [...hidden], seen: seenKeys.split("|") }))
  }, [hidden, storageKey, seenKeys])

  const visible = useMemo(() => columns.filter((c) => !hidden.has(c.key)), [columns, hidden])
  const allIds = rows?.map((r) => r.id) || []
  const allOn = selectable && allIds.length > 0 && allIds.every((i) => selected?.has(i))
  const someOn = selectable && allIds.some((i) => selected?.has(i))
  const toggle = (rid: string, on: boolean) => {
    const n = new Set(selected)
    if (on) n.add(rid)
    else n.delete(rid)
    onSelectedChange?.(n)
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{toolbar}</div>
        <Menu>
          <MenuTrigger asChild>
            <Button variant="secondary" size="sm" aria-label="Choose columns">
              <Columns3 className="h-4 w-4" /> Columns
            </Button>
          </MenuTrigger>
          <MenuContent>
            <MenuLabel>Show columns</MenuLabel>
            {columns
              .filter((c) => !c.fixed)
              .map((c) => (
                <MenuCheck
                  key={c.key}
                  checked={!hidden.has(c.key)}
                  onChange={(v) => {
                    const n = new Set(hidden)
                    if (v) n.delete(c.key)
                    else n.add(c.key)
                    setHidden(n)
                  }}
                >
                  {c.header}
                </MenuCheck>
              ))}
          </MenuContent>
        </Menu>
      </div>

      {loading && !rows ? (
        <SkeletonRows />
      ) : !rows?.length ? (
        empty || <Empty title="Nothing here yet" />
      ) : (
        // scroll-pt: a row focused by Tab or Shift+Tab is scrolled clear of the sticky header (WCAG 2.4.11)
        <div className="max-h-[calc(100vh-260px)] scroll-pt-11 overflow-auto rounded-2xl border border-line scrollbar-thin">
          <table className="w-full border-collapse text-left text-[13px]">
            {/* The header stays while rows scroll under it, so its tint rests on a solid colour: a see-through header lets the rows show through the words. */}
            <thead className="sticky top-0 z-10 bg-s2 [&_th]:[background:linear-gradient(var(--s2),var(--s2)),var(--surface-opaque)]">
              <tr>
                {selectable && (
                  <th className="w-10 px-3 py-2.5">
                    <Checkbox checked={!!allOn} indeterminate={!allOn && someOn} onChange={(v) => onSelectedChange?.(v ? new Set(allIds) : new Set())} />
                  </th>
                )}
                {visible.map((c) => {
                  const active = sort === c.sort || sort === `-${c.sort}`
                  return (
                    <th key={c.key} className={cn('whitespace-nowrap px-3 py-2.5 text-[11px] font-extrabold uppercase tracking-wider text-faint', c.className)}>
                      {c.sort && onSort ? (
                        <button className="inline-flex items-center gap-1 uppercase hover:text-fg" onClick={() => onSort(sort === `-${c.sort}` ? c.sort! : `-${c.sort}`)}>
                          {c.header}
                          {active && (sort!.startsWith('-') ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
                        </button>
                      ) : (
                        c.header
                      )}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody className="bg-surface">
              {rows.map((r) => (
                <tr
                  key={r.id}
                  onClick={() => onRowClick?.(r)}
                  // A clickable row opens from the keyboard too. Only a key pressed on the row itself counts, so Enter and Space
                  // still work on the buttons, links and checkboxes inside it. The row keeps its table role: a button or link role
                  // would hide those inner controls from a screen reader.
                  tabIndex={onRowClick ? 0 : undefined}
                  onKeyDown={onRowClick ? (e) => {
                    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
                    e.preventDefault()
                    onRowClick(r)
                  } : undefined}
                  // The focus ring is drawn inside the row (important: the global :focus-visible rule is unlayered), as the scroll box would clip it outside.
                  className={cn('border-t border-line transition-colors', onRowClick && 'cursor-pointer hover:bg-hover/60 focus-visible:bg-hover/60 focus-visible:-outline-offset-2!', selected?.has(r.id) && 'bg-tint')}
                >
                  {selectable && (
                    <td className="px-3 py-2.5">
                      <Checkbox checked={!!selected?.has(r.id)} onChange={(v) => toggle(r.id, v)} />
                    </td>
                  )}
                  {visible.map((c) => (
                    <td key={c.key} className={cn('px-3 py-2.5 align-middle', c.className)}>
                      {c.cell(r)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
