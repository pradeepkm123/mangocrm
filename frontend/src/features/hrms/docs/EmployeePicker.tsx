import { useEffect, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Search, X } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Input } from '@/components/ui/form'
import type { EmployeeList, Listed } from './types'
import { useDebounced } from '../util'

export type Picked = { id: string; name: string; employeeCode?: string | null; title?: string | null }

/**
 * Choose one employee by searching the directory (`GET /hrms/employees`, which never lists a partner login). Typing asks the
 * server, so a company with hundreds of people is searched, not scrolled. `value` shows as a chip with a button to change it.
 */
export function EmployeePicker({ value, onChange, label, invalid, describedBy, autoFocus, onlyActive = true }: {
  value: Picked | null
  onChange: (p: Picked | null) => void
  label: string
  invalid?: boolean
  describedBy?: string
  autoFocus?: boolean
  onlyActive?: boolean
}) {
  const [text, setText] = useState('')
  // The list of people is shown while the box is in use (focused), so a filter in a page does not carry a long list around.
  const [inside, setInside] = useState(false)
  const q = useDebounced(text.trim())
  // The box and the chip replace each other, so the control that was pressed is gone: focus goes to the one that took its place
  // (the chip's button after a pick, the search box after "Change"), not to the top of the dialog.
  const chip = useRef<HTMLButtonElement>(null)
  const picked = useRef(false)
  const [changing, setChanging] = useState(false)
  useEffect(() => {
    if (value && picked.current) {
      picked.current = false
      chip.current?.focus()
    }
  }, [value])
  const list = useQuery({
    queryKey: ['hrms', 'employees', 'pick', { q, onlyActive }],
    queryFn: () => api<Listed<EmployeeList>>(`/hrms/employees${qs({ q, status: onlyActive ? 'active' : '', limit: 8 })}`),
    placeholderData: keepPreviousData,
    enabled: !value && inside,
  })
  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[13.5px]">{value.name}</b>
          <span className="block truncate text-xs text-dim">{[value.employeeCode, value.title].filter(Boolean).join(' · ') || 'Employee'}</span>
        </div>
        <button ref={chip} type="button" onClick={() => { setChanging(true); onChange(null) }} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-faint hover:bg-hover hover:text-fg" aria-label={`Change the employee (now ${value.name})`}>
          <X className="h-4 w-4" />
        </button>
      </div>
    )
  }
  const found = list.data?.data.items || []
  const total = list.data?.meta.total || 0
  const showList = inside
  // The matches float over what is below the box (nothing moves when they appear or go), so pressing a button elsewhere in the form is never missed.
  return (
    <div className="relative" onFocus={() => setInside(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setInside(false) }}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Search by name, employee code or email" aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy} className="pl-9" autoFocus={autoFocus || changing} autoComplete="off" />
      </div>
      <p className="sr-only" role="status" aria-live="polite">{list.isFetching ? 'Searching' : `${total} ${total === 1 ? 'person' : 'people'} found`}</p>
      {showList && (
        <div className="glass-frosted absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-xl border border-line shadow-lg">
          {list.error ? (
            <p role="alert" className="px-3 py-2.5 text-xs font-semibold text-bad">{(list.error as Error).message}</p>
          ) : !list.data ? (
            <p className="px-3 py-2.5 text-xs text-faint">Loading…</p>
          ) : !found.length ? (
            <p className="px-3 py-2.5 text-xs text-faint">{q ? 'Nobody matches that search.' : 'There are no employees to choose from.'}</p>
          ) : (
            <>
              <ul className="max-h-48 divide-y divide-line overflow-y-auto" aria-label={`${label}: matching employees`}>
                {found.map((p) => (
                  <li key={p.id}>
                    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { picked.current = true; onChange({ id: p.id, name: p.name, employeeCode: p.employeeCode, title: p.title }) }} className="flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-hover">
                      <span className="min-w-0 flex-1 truncate font-semibold">{p.name}</span>
                      <span className="max-w-[45%] shrink-0 truncate text-xs text-faint">{[p.employeeCode, p.title].filter(Boolean).join(' · ')}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {total > found.length && <p className="border-t border-line px-3 py-1.5 text-xs text-faint">Showing {found.length} of {total}: type more of the name to narrow it.</p>}
            </>
          )}
        </div>
      )}
    </div>
  )
}
