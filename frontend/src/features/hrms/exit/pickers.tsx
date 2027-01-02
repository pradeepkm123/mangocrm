import { useEffect, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Search, X } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Input } from '@/components/ui/form'
import { useDebounced } from '../util'
import type { ExitList, ExitRow, Listed } from './types'
import { fmtDay } from './util'

type Found<T> = { items: T[]; total: number }
export type PickedPerson = { id: string; name: string; title: string | null; employeeCode: string | null }

/**
 * Choose one record by searching the server (typing asks it, so a company with hundreds of people is searched, not scrolled). The chosen one shows
 * as a chip with a button to change it; the list is asked for only while the box is in use, never when the page opens. After choosing, keyboard
 * focus goes to the chip's Change button; after Change it goes back to the box.
 */
function SearchPicker<T extends { id: string }>({ label, value, onChange, keys, search, placeholder, noun, nouns, chip, row, invalid, describedBy, autoFocus }: {
  label: string
  value: T | null
  onChange: (v: T | null) => void
  keys: unknown[]
  search: (q: string) => Promise<Found<T>>
  placeholder: string
  noun: string
  nouns: string
  chip: (v: T) => { title: string; sub: string }
  row: (v: T) => { title: string; sub: string; badge?: ReactNode }
  invalid?: boolean
  describedBy?: string
  autoFocus?: boolean
}) {
  const [text, setText] = useState('')
  const [inside, setInside] = useState(false)
  const q = useDebounced(text.trim())
  const showList = inside
  const list = useQuery({ queryKey: ['hrms', 'exit', 'pick', ...keys, q], queryFn: () => search(q), placeholderData: keepPreviousData, enabled: !value && showList })
  const input = useRef<HTMLInputElement>(null)
  const change = useRef<HTMLButtonElement>(null)
  const goTo = useRef<'chip' | 'box' | null>(null)
  useEffect(() => {
    if (goTo.current === 'chip' && value) change.current?.focus()
    if (goTo.current === 'box' && !value) input.current?.focus()
    goTo.current = null
  }, [value])
  if (value) {
    const c = chip(value)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <b className="block wrap-anywhere text-[13.5px]">{c.title}</b>
          <span className="block wrap-anywhere text-xs text-dim">{c.sub}</span>
        </div>
        <button ref={change} type="button" onClick={() => { goTo.current = 'box'; onChange(null) }} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-faint hover:bg-hover hover:text-fg" aria-label={`Change the ${noun} (now ${c.title})`}>
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
    )
  }
  const found = list.data?.items || []
  const total = list.data?.total || 0
  // The matches float over what is below the box (nothing moves when they appear or go), so pressing a button elsewhere in the form is never missed.
  return (
    <div className="relative" onFocus={() => setInside(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setInside(false) }}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
        <Input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy} className="pl-9" autoFocus={autoFocus} autoComplete="off" />
      </div>
      {showList && (
        <div className="glass-frosted absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-xl border border-line shadow-lg">
          {list.error ? (
            <p role="alert" className="px-3 py-2.5 text-xs font-semibold text-bad">{(list.error as Error).message}</p>
          ) : !list.data ? (
            <p className="px-3 py-2.5 text-xs text-faint">Loading…</p>
          ) : !found.length ? (
            <p role="status" className="px-3 py-2.5 text-xs text-faint">{q ? `No ${noun} matches that search.` : `There is no ${noun} to choose from.`}</p>
          ) : (
            <>
              <ul className="max-h-48 divide-y divide-line overflow-y-auto" aria-label={`${label}: matching ${nouns}`}>
                {found.map((p) => {
                  const r = row(p)
                  return (
                    <li key={p.id}>
                      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { goTo.current = 'chip'; onChange(p) }} className="flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-hover">
                        <span className="min-w-0 flex-1">
                          <b className="block truncate font-semibold">{r.title}</b>
                          <small className="block truncate text-xs text-faint">{r.sub}</small>
                        </span>
                        {r.badge}
                      </button>
                    </li>
                  )
                })}
              </ul>
              {total > found.length && <p className="border-t border-line px-3 py-1.5 text-xs text-faint">Showing {found.length} of {total}: type more to narrow it.</p>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

type DirectoryRow = { id: string; name: string; title: string | null; employeeCode: string | null; status: string }

/** Choose one employee (`GET /hrms/employees`, which never lists a partner login). Active people only: a resignation, an approver and a new holder are all active employees. `except` leaves one out. */
export function PersonPicker({ value, onChange, label, except, invalid, describedBy, autoFocus }: {
  value: PickedPerson | null
  onChange: (p: PickedPerson | null) => void
  label: string
  except?: string
  invalid?: boolean
  describedBy?: string
  autoFocus?: boolean
}) {
  return (
    <SearchPicker<PickedPerson>
      label={label}
      value={value}
      onChange={onChange}
      keys={['people', except]}
      search={async (q) => {
        const r = await api<Listed<{ items: DirectoryRow[] }>>(`/hrms/employees${qs({ q, status: 'active', limit: except ? 9 : 8 })}`)
        const items = r.data.items.filter((p) => p.id !== except)
        return { items, total: r.meta.total - (r.data.items.length - items.length) }
      }}
      placeholder="Search by name, employee code or email"
      noun="person"
      nouns="people"
      chip={(p) => ({ title: p.name, sub: [p.employeeCode, p.title].filter(Boolean).join(' · ') || 'Employee' })}
      row={(p) => ({ title: p.name, sub: [p.employeeCode, p.title].filter(Boolean).join(' · ') || 'Employee' })}
      invalid={invalid}
      describedBy={describedBy}
      autoFocus={autoFocus}
    />
  )
}

/** Choose one open resignation (for an exit interview that is not yet on the list). Open cases come first in the server's list; only those are offered. */
export function CasePicker({ value, onChange, label, invalid, describedBy, autoFocus }: {
  value: ExitRow | null
  onChange: (c: ExitRow | null) => void
  label: string
  invalid?: boolean
  describedBy?: string
  autoFocus?: boolean
}) {
  return (
    <SearchPicker<ExitRow>
      label={label}
      value={value}
      onChange={onChange}
      keys={['cases']}
      search={async (q) => {
        const r = await api<Listed<ExitList>>(`/hrms/exits${qs({ q, limit: 20 })}`)
        const items = r.data.items.filter((c) => c.open).slice(0, 8)
        return { items, total: q ? items.length : r.data.counts.open }
      }}
      placeholder="Search by name, employee code or case number"
      noun="case"
      nouns="cases"
      chip={(c) => ({ title: `${c.caseNo}: ${c.employee?.name || 'a former employee'}`, sub: `${c.statusLabel} · last working day ${fmtDay(c.lastWorkingDay)}` })}
      row={(c) => ({ title: `${c.caseNo}: ${c.employee?.name || 'a former employee'}`, sub: `${c.statusLabel} · last working day ${fmtDay(c.lastWorkingDay)}` })}
      invalid={invalid}
      describedBy={describedBy}
      autoFocus={autoFocus}
    />
  )
}
