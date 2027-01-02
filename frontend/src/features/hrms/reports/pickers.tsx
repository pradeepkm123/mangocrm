import { useEffect, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Search, X } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Input } from '@/components/ui/form'
import { Badge } from '@/components/ui/misc'
import { POST_STATE, useDebounced } from '../util'
import type { Listed, ManagePostList, PostState } from '../types'

export type PickedPost = { id: string; title: string; state: PostState; categoryLabel: string }

/**
 * Choose one announcement (`GET /hrms/announcements`, asked only when the box is used: a filter left alone asks for nothing). The chosen one
 * shows as a chip with a button to change it; after choosing, focus goes to that button, and after changing it goes back to the box.
 */
export function AnnouncementPicker({ label, value, onChange, invalid, describedBy }: {
  label: string
  value: PickedPost | null
  onChange: (p: PickedPost | null) => void
  invalid?: boolean
  describedBy?: string
}) {
  const [text, setText] = useState('')
  const [inside, setInside] = useState(false)
  const q = useDebounced(text.trim())
  const showList = inside || Boolean(text.trim())
  const list = useQuery({
    queryKey: ['hrms', 'reports', 'pick-announcement', q],
    queryFn: async () => {
      const r = await api<Listed<ManagePostList>>(`/hrms/announcements${qs({ q, limit: 8 })}`)
      return { items: r.data.items.map((p): PickedPost => ({ id: p.id, title: p.title, state: p.state, categoryLabel: p.categoryLabel })), total: r.meta.total }
    },
    placeholderData: keepPreviousData,
    enabled: !value && showList,
  })
  const input = useRef<HTMLInputElement>(null)
  const change = useRef<HTMLButtonElement>(null)
  const goTo = useRef<'chip' | 'box' | null>(null)
  useEffect(() => {
    if (goTo.current === 'chip' && value) change.current?.focus()
    if (goTo.current === 'box' && !value) input.current?.focus()
    goTo.current = null
  }, [value])

  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <b className="block text-[13.5px] [overflow-wrap:anywhere]">{value.title}</b>
          <span className="block text-xs text-dim">{value.categoryLabel} · {POST_STATE[value.state].label}</span>
        </div>
        <button ref={change} type="button" onClick={() => { goTo.current = 'box'; onChange(null) }} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-faint hover:bg-hover hover:text-fg" aria-label={`Change the announcement (now ${value.title})`}>
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
    )
  }
  const found = list.data?.items || []
  const total = list.data?.total || 0
  return (
    <div className="space-y-1.5" onFocus={() => setInside(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setInside(false) }}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
        <Input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder="Search announcements by title" aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy} className="pl-9" autoComplete="off" />
      </div>
      <p className="sr-only" role="status" aria-live="polite">{!showList ? '' : list.isFetching ? 'Searching' : `${total} ${total === 1 ? 'announcement' : 'announcements'} found`}</p>
      {!showList ? null : list.error ? (
        <p role="alert" className="text-xs font-semibold text-bad">{(list.error as Error).message}</p>
      ) : !list.data ? (
        <p className="text-xs text-faint">Loading…</p>
      ) : !found.length ? (
        <p className="text-xs text-faint">{q ? 'No announcement matches that search.' : 'There is no announcement to choose from.'}</p>
      ) : (
        <>
          <ul className="max-h-48 divide-y divide-line overflow-y-auto rounded-xl border border-line" aria-label={`${label}: matching announcements`}>
            {found.map((p) => (
              <li key={p.id}>
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { goTo.current = 'chip'; onChange(p) }} className="flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-hover">
                  <span className="min-w-0 flex-1">
                    <b className="block font-semibold [overflow-wrap:anywhere]">{p.title}</b>
                    <small className="block text-xs text-faint">{p.categoryLabel}</small>
                  </span>
                  <Badge tone={POST_STATE[p.state].tone}>{POST_STATE[p.state].label}</Badge>
                </button>
              </li>
            ))}
          </ul>
          {total > found.length && <p className="text-xs text-faint">Showing {found.length} of {total}: type more to narrow it.</p>}
        </>
      )}
    </div>
  )
}
