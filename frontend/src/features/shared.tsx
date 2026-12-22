import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { FieldValues, Path, UseFormSetError } from 'react-hook-form'
import { toast } from 'sonner'
import { Search, X } from 'lucide-react'
import { ApiError, get, qs } from '@/lib/api'
import type { Customer } from '@/lib/types'
import { useAuth } from '@/store/auth'
import { Input } from '@/components/ui/form'
import { cn } from '@/lib/utils'

export const usePeople = () =>
  useQuery({ queryKey: ['people'], queryFn: () => get<{ id: string; name: string; title?: string; photoUrl?: string | null; branchId?: string | null }[]>('/users/people'), staleTime: 5 * 60_000 })

export const useOrgSettings = () => useAuth((s) => s.profile?.tenant.settings)

/** Map server validation errors onto form fields; toast everything else. Returns true if handled. */
export function applyServerErrors<T extends FieldValues>(e: unknown, setError?: UseFormSetError<T>) {
  if (e instanceof ApiError) {
    const fe = e.fieldErrors()
    if (setError && Object.keys(fe).length) {
      for (const [k, v] of Object.entries(fe)) setError(k as Path<T>, { message: v })
      toast.error(e.message)
      return true
    }
    toast.error(e.message)
    return true
  }
  toast.error((e as Error)?.message || 'Something went wrong')
  return false
}

export const errMsg = (e: unknown) => applyServerErrors(e)

/** Debounced customer search + pick (used by service tickets and billing documents). */
export function CustomerPicker({ value, onChange, placeholder = 'Search customer by name, phone or company…', invalid }: { value: Customer | null; onChange: (c: Customer | null) => void; placeholder?: string; invalid?: boolean }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [dq, setDq] = useState('')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const t = setTimeout(() => setDq(q), 200)
    return () => clearTimeout(t)
  }, [q])
  useEffect(() => {
    const h = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])
  const { data, isFetching } = useQuery({ queryKey: ['customers', 'pick', dq], queryFn: () => get<Customer[]>(`/customers/pick${qs({ q: dq })}`), enabled: open })
  if (value)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[13.5px]">{value.name}</b>
          <span className="block truncate text-xs text-dim">{[value.company, value.phone, value.gstin].filter(Boolean).join(' · ')}</span>
        </div>
        <button type="button" onClick={() => onChange(null)} className="rounded-lg p-1 text-faint hover:bg-hover" aria-label="Change customer">
          <X className="h-4 w-4" />
        </button>
      </div>
    )
  return (
    <div className="relative" ref={box}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
      <Input value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => setOpen(true)} placeholder={placeholder} className="pl-9" aria-invalid={invalid} />
      {open && (
        <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pop">
          {isFetching && !data && <p className="px-3 py-2 text-xs text-faint">Searching…</p>}
          {data?.length === 0 && <p className="px-3 py-2 text-xs text-faint">No customers found</p>}
          {data?.map((c) => (
            <button
              type="button"
              key={c.id}
              onClick={() => {
                onChange(c)
                setOpen(false)
                setQ('')
              }}
              className={cn('block w-full rounded-lg px-3 py-2 text-left hover:bg-hover')}
            >
              <b className="block truncate text-[13px]">{c.name}</b>
              <span className="block truncate text-xs text-dim">{[c.company, c.phone].filter(Boolean).join(' · ')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Optional string → undefined (so zod optional fields are omitted rather than ""). */
export const clean = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined)) as Partial<T>
