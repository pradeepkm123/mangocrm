import { useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Checkbox, Field, Input, Segmented } from '@/components/ui/form'
import { useBranches } from '../settings/Branches'
import { usePeople } from '../shared'
import type { AudienceInput, AudienceMode } from './types'



/**
 * Who a post or an event is for: every employee, the staff of chosen branches (their home branch), or chosen people.
 * The server works the audience out when it is read, so a person who joins later is in "every employee".
 */
export function AudiencePicker({ value, onChange, error }: { value: AudienceInput; onChange: (a: AudienceInput) => void; error?: string }) {
  const branches = useBranches()
  const people = usePeople()
  const [search, setSearch] = useState('')
  const active = (branches.data || []).filter((b) => b.active || value.branchIds.includes(b.id))
  const everyone = useMemo(() => people.data || [], [people.data])
  const named = useMemo(() => new Map(everyone.map((p) => [p.id, p])), [everyone])
  const words = search.trim().toLowerCase()
  const matches = everyone.filter((p) => !words || p.name.toLowerCase().includes(words) || p.title?.toLowerCase().includes(words))
  const found = matches.slice(0, 40)
  const toggle = (key: 'branchIds' | 'userIds', id: string, on: boolean) =>
    onChange({ ...value, [key]: on ? [...value[key], id] : value[key].filter((x) => x !== id) })
  const setMode = (mode: AudienceMode) => onChange({ ...value, mode })

  return (
    <Field label="Who is it for?" error={error}>
      <Segmented
        label="Audience"
        value={value.mode}
        onChange={setMode}
        options={[
          { value: 'all', label: 'Every employee' },
          { value: 'branches', label: 'Chosen branches', disabled: !active.length },
          { value: 'people', label: 'Chosen people' },
        ]}
      />
      {value.mode === 'all' && <p className="mt-1.5 text-xs text-faint">Everyone who works in the company, including people who join later. Vendors, distributors and dealers never see it.</p>}
      {value.mode === 'branches' && (
        <fieldset className="mt-2 rounded-xl border border-line p-2.5">
          <legend className="px-1 text-xs font-bold text-dim">Branches (the people whose home branch it is)</legend>
          {branches.isLoading ? <p className="text-xs text-faint">Loading the branches…</p> : (
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {active.map((b) => (
                <li key={b.id}>
                  <Checkbox className="w-full py-1.5" checked={value.branchIds.includes(b.id)} onChange={(on) => toggle('branchIds', b.id, on)} label={<span className="min-w-0 truncate">{b.name}</span>} />
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1.5 text-xs text-faint">{value.branchIds.length ? `${value.branchIds.length} chosen` : 'Choose at least one branch.'}</p>
        </fieldset>
      )}
      {value.mode === 'people' && (
        <div className="mt-2 space-y-2 rounded-xl border border-line p-2.5">
          {value.userIds.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" aria-label="Chosen people">
              {value.userIds.map((id) => (
                <li key={id} className="inline-flex items-center gap-0.5 rounded-full bg-tint py-0 pl-2.5 pr-0.5 text-xs font-bold text-accent">
                  {named.get(id)?.name || 'Former employee'}
                  <button type="button" onClick={() => toggle('userIds', id, false)} className="grid h-7 w-7 place-items-center rounded-full hover:bg-hover" aria-label={`Remove ${named.get(id)?.name || 'this person'}`}>
                    <X className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search people by name or job title" aria-label="Search people" className="pl-9" />
          </div>
          <ul className={cn('max-h-48 divide-y divide-line overflow-y-auto rounded-lg border border-line', !found.length && 'hidden')} aria-label="People">
            {found.map((p) => (
              <li key={p.id} className="px-2.5 py-1.5">
                <Checkbox
                  className="w-full"
                  checked={value.userIds.includes(p.id)}
                  onChange={(on) => toggle('userIds', p.id, on)}
                  label={<span className="min-w-0 truncate">{p.name}{p.title ? <span className="text-faint"> · {p.title}</span> : null}</span>}
                />
              </li>
            ))}
          </ul>
          {people.isLoading ? <p className="text-xs text-faint">Loading the people…</p> : !found.length ? <p className="text-xs text-faint">{everyone.length ? 'Nobody matches that search.' : 'No people to choose from.'}</p> : matches.length > found.length ? <p className="text-xs text-faint">Showing {found.length} of {matches.length}: type a name to find the others.</p> : null}
          <p className="text-xs text-faint">{value.userIds.length ? `${value.userIds.length} chosen` : 'Choose at least one person.'}</p>
        </div>
      )}
    </Field>
  )
}
