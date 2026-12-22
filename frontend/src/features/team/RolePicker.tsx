import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ChevronDown, Plus } from 'lucide-react'
import { post } from '@/lib/api'
import type { Role } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/form'
import { errMsg } from '../shared'
import type { RolesRes } from './RolesDialog'

export type RoleGroup = { label: string; roles: Role[] }
type Option = { kind: 'role'; role: Role } | { kind: 'create'; name: string }

/**
 * The Role field of Add / Edit member. Type to filter the roles the caller may give (grouped as
 * Admins and Staff), or pick from the list. Someone who manages roles can also type a new name and
 * create it here: the new role works like a built-in role (sees records like it and starts with its
 * features, which Roles & features can change later) and is picked at once.
 */
export function RolePicker({ value, onChange, groups, taken, bases, canCreate }: {
  value: string
  onChange: (roleId: string) => void
  groups: RoleGroup[]
  /** Every role name in the company, so a name already in use is never offered as new. */
  taken: string[]
  /** Built-in roles a new role may work like (only ones the caller may give). */
  bases: { key: string; name: string }[]
  canCreate: boolean
}) {
  const qc = useQueryClient()
  const uid = useId()
  const box = useRef<HTMLDivElement>(null)
  const [q, setQ] = useState<string | null>(null) // null: not typing, show the chosen role
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [draft, setDraft] = useState<{ name: string; worksLike: string } | null>(null)
  const all = groups.flatMap((g) => g.roles)
  const chosen = all.find((r) => r.id === value)

  useEffect(() => {
    const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) { setOpen(false); setQ(null) } }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])
  // Escape with the list open closes only the list. The dialog listens for Escape while capturing on
  // the document, so this listener runs first (on the window) and marks the key as handled.
  useEffect(() => {
    if (!open) return
    const h = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || !box.current?.contains(document.activeElement)) return
      e.preventDefault()
      setOpen(false)
      setQ(null)
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [open])

  const term = (q ?? '').trim()
  const lower = term.toLowerCase()
  const shown = groups.map((g) => ({ ...g, roles: g.roles.filter((r) => !lower || r.name.toLowerCase().includes(lower)) })).filter((g) => g.roles.length)
  const existing = taken.find((n) => n.trim().toLowerCase() === lower)
  const offerNew = canCreate && bases.length > 0 && term.length >= 2 && !existing
  const options: Option[] = [...shown.flatMap((g) => g.roles.map((role) => ({ kind: 'role' as const, role }))), ...(offerNew ? [{ kind: 'create' as const, name: term.slice(0, 60) }] : [])]

  const pick = (o: Option) => {
    if (o.kind === 'role') { onChange(o.role.id); setDraft(null) }
    else setDraft({ name: o.name, worksLike: bases.find((b) => b.key === 'sales_executive')?.key || bases[0].key })
    setQ(null)
    setOpen(false)
    setActive(-1)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, options.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, -1)) }
    else if (e.key === 'Enter') {
      e.preventDefault()
      const o = options[active] ?? (options.length === 1 ? options[0] : undefined) ?? (term ? options.find((x) => x.kind === 'role' && x.role.name.toLowerCase() === lower) : undefined)
      if (open && o) pick(o)
    }
  }

  const create = useMutation({
    mutationFn: (d: { name: string; worksLike: string }) => post<Role>('/roles', d),
    onSuccess: (role) => {
      const made = { ...role, users: 0 }
      qc.setQueryData<RolesRes>(['roles'], (old) => (old ? { ...old, roles: [...old.roles, made] } : old))
      qc.invalidateQueries({ queryKey: ['roles'] })
      onChange(made.id)
      setDraft(null)
      toast.success(`Role “${made.name}” created. Change its features any time in Roles & features.`)
    },
    onError: errMsg,
  })

  const indexOf = (r: Role) => options.findIndex((o) => o.kind === 'role' && o.role.id === r.id)
  const createAt = options.length - 1
  return (
    <div ref={box} className="relative">
      <Input
        role="combobox"
        aria-expanded={open}
        aria-controls={`${uid}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? `${uid}-o${active}` : undefined}
        className="pr-8"
        value={q ?? chosen?.name ?? ''}
        placeholder={canCreate ? 'Type to search or add a role' : 'Type to search roles'}
        autoComplete="off"
        onChange={(e) => { setQ(e.target.value); setOpen(true); setActive(-1) }}
        onFocus={(e) => e.target.select()}
        onClick={() => setOpen(true)}
        onKeyDown={onKey}
      />
      <ChevronDown className="pointer-events-none absolute right-3 top-5 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
      {open && (
        <div id={`${uid}-list`} role="listbox" aria-label="Roles" className="absolute inset-x-0 top-10 z-20 mt-1 max-h-72 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pop">
          {shown.map((g) => (
            <div key={g.label} role="group" aria-label={g.label}>
              <p className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wider text-faint" aria-hidden>{g.label}</p>
              {g.roles.map((r) => {
                const i = indexOf(r)
                return (
                  <button
                    key={r.id}
                    id={`${uid}-o${i}`}
                    type="button"
                    role="option"
                    aria-selected={r.id === value}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick({ kind: 'role', role: r })}
                    className={cn('flex w-full items-center rounded-lg px-3 py-2 text-left text-[13px] hover:bg-hover', i === active && 'bg-hover', r.id === value && 'font-bold text-accent')}
                  >
                    {r.name}
                  </button>
                )
              })}
            </div>
          ))}
          {offerNew && (
            <button
              id={`${uid}-o${createAt}`}
              type="button"
              role="option"
              aria-selected={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick({ kind: 'create', name: term.slice(0, 60) })}
              className={cn('flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-bold text-accent hover:bg-hover', createAt === active && 'bg-hover')}
            >
              <Plus className="h-4 w-4" /> Create role “{term.slice(0, 60)}”
            </button>
          )}
          {!options.length && (
            <p className="px-3 py-2 text-xs text-faint">
              {existing
                ? `A role named “${existing.trim()}” exists, but you can’t give it.`
                : `No role matches “${term}”.${canCreate && bases.length && term.length < 2 ? ' Type at least 2 letters to add it as a new role.' : ''}`}
            </p>
          )}
        </div>
      )}
      {draft && (
        <div className="mt-2 space-y-2 rounded-xl border border-line p-3" role="group" aria-label={`New role ${draft.name}`}>
          <b className="block text-[13px]">New role “{draft.name}”</b>
          <Select value={draft.worksLike} onChange={(e) => setDraft({ ...draft, worksLike: e.target.value })} aria-label="Works like">
            {bases.map((b) => <option key={b.key} value={b.key}>Works like: {b.name}</option>)}
          </Select>
          <p className="text-xs text-faint">Sees records like {bases.find((b) => b.key === draft.worksLike)?.name || 'that role'} and starts with the same features.</p>
          <div className="flex gap-2">
            <Button size="sm" loading={create.isPending} onClick={() => create.mutate(draft)}>Create role</Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  )
}
