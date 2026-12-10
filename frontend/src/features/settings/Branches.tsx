import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Building2, ChevronDown, Check, Lock, Pencil, Trash2 } from 'lucide-react'
import { del, get, patch, post } from '@/lib/api'
import { useBranch } from '@/store/branch'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Badge, Panel } from '@/components/ui/misc'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { Dialog } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

/**
 * Branches (brands / offices) for multi-branch companies. A company with no branches sees nothing
 * here except the Settings panel to add the first one.
 */
export type Branch = { id: string; name: string; code: string; phone: string; address: string; active: boolean; members: number }

export function useBranches() {
  return useQuery({ queryKey: ['branches'], queryFn: () => get<Branch[]>('/branches'), staleTime: 5 * 60_000 })
}

/** Name of a branch id, for chips on records ("Heaven"). */
export function useBranchName() {
  const { data } = useBranches()
  return (id?: string | null) => (id ? data?.find((b) => b.id === id)?.name || '' : '')
}

/**
 * Topbar switcher: "All branches" or one branch. Narrows every list; new records join that branch.
 * Someone held to their branch (Admin staff, Sales admin) sees their branch as a fixed chip: the API
 * keeps them in it whatever is picked, so the menu is not offered.
 */
export function BranchSwitcher({ className }: { className?: string }) {
  const { data } = useBranches()
  const { branchId, setBranch } = useBranch()
  const profile = useAuth((s) => s.profile)
  const locked = !!profile?.branchLocked
  const home = profile?.user.branchId || null
  const qc = useQueryClient()
  const active = (data || []).filter((b) => b.active)
  const current = active.find((b) => b.id === branchId)

  // Forget a branch that was switched off, deleted, or belongs to another company; a branch-held
  // user always works in their home branch.
  useEffect(() => {
    if (locked) { if (home && branchId !== home) setBranch(home); return }
    if (data && branchId && !current) setBranch(null)
  }, [data, branchId, current, setBranch, locked, home])

  if (locked) {
    const name = (data || []).find((b) => b.id === home)?.name
    if (!name) return null
    return (
      <span className={cn('flex h-10 items-center gap-1.5 rounded-full bg-surface px-3.5 text-[13px] font-semibold text-fg shadow-sm', className)} title="You work in this branch only" aria-label={`Branch: ${name}`}>
        <Building2 className="h-4 w-4 text-accent" />
        <span className="max-w-[9rem] truncate">{name}</span>
        <Lock className="h-3.5 w-3.5 text-faint" />
      </span>
    )
  }
  if (!active.length) return null
  const pick = (id: string | null) => {
    if (id === branchId) return
    setBranch(id)
    qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'branches' })
  }
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" className={cn('flex h-10 items-center gap-1.5 rounded-full bg-surface px-3.5 text-[13px] font-semibold text-fg shadow-sm hover:bg-hover', className)} aria-label="Branch">
          <Building2 className="h-4 w-4 text-accent" />
          <span className="max-w-[9rem] truncate">{current ? current.name : 'All branches'}</span>
          <ChevronDown className="h-3.5 w-3.5 text-faint" />
        </button>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuItem onSelect={() => pick(null)}>
          <span className="flex w-full items-center justify-between gap-6">All branches {!current && <Check className="h-4 w-4 text-accent" />}</span>
        </MenuItem>
        {active.map((b) => (
          <MenuItem key={b.id} onSelect={() => pick(b.id)}>
            <span className="flex w-full items-center justify-between gap-6">{b.name} {current?.id === b.id && <Check className="h-4 w-4 text-accent" />}</span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

/** Small chip naming a record's branch; renders nothing for untagged records or single-branch companies. */
export function BranchChip({ id, className }: { id?: string | null; className?: string }) {
  const name = useBranchName()(id)
  return name ? <Badge tone="neutral" className={className}>{name}</Badge> : null
}

/**
 * Branch picker for record forms; renders nothing for companies without branches.
 * '' = automatic: the branch being viewed in the switcher, else the creator's own branch.
 */
export function BranchField({ value, onChange, className }: { value: string; onChange: (v: string) => void; className?: string }) {
  const branches = (useBranches().data || []).filter((b) => b.active || b.id === value)
  const viewing = useBranch((s) => s.branchId)
  if (!branches.length) return null
  const auto = branches.find((b) => b.id === viewing)?.name
  return (
    <Field label="Branch" className={className}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{auto ? `${auto} (current)` : 'Automatic — your branch'}</option>
        {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </Select>
    </Field>
  )
}

/** Request body fragment for BranchField: only sent when a branch was picked. */
export const branchBody = (v: string) => (v ? { branchId: v } : {})

type Draft = { id?: string; name: string; code: string; phone: string; address: string }
const empty: Draft = { name: '', code: '', phone: '', address: '' }

/** Settings → Branches (admins with settings.manage). */
export function BranchesPanel() {
  const can = useCan()
  const qc = useQueryClient()
  const { data } = useBranches()
  const [edit, setEdit] = useState<Draft | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['branches'] })

  const save = useMutation({
    mutationFn: (d: Draft) => {
      const body = { name: d.name, code: d.code || undefined, phone: d.phone || undefined, address: d.address || undefined }
      return d.id ? patch(`/branches/${d.id}`, body) : post('/branches', body)
    },
    onSuccess: () => { toast.success('Branch saved'); setEdit(null); refresh() },
    onError: (e: Error) => toast.error(e.message),
  })
  const toggle = useMutation({
    mutationFn: (b: Branch) => patch(`/branches/${b.id}`, { active: !b.active }),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: (b: Branch) => del(`/branches/${b.id}`),
    onSuccess: () => { toast.success('Branch deleted'); refresh() },
    onError: (e: Error) => toast.error(e.message),
  })
  if (!can('settings.manage')) return null
  const rows = data || []

  return (
    <Panel title="Branches" actions={<Button size="sm" variant="secondary" onClick={() => setEdit(empty)}>+ Add branch</Button>}>
      <p className="mb-3 text-sm text-dim">
        Run more than one brand or office? Add each as a branch. The top bar then gets a branch switcher, team members get a home branch,
        and new leads, customers, tickets, bills, projects and warranty cases are tagged with it.
      </p>
      {rows.length === 0 ? (
        <p className="text-sm text-faint">No branches yet — everything is one company.</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{b.name} {b.code && <span className="text-xs font-normal text-faint">· {b.code}</span>}</div>
                <div className="text-xs text-dim">{b.members} member{b.members === 1 ? '' : 's'}{b.phone ? ` · ${b.phone}` : ''}{b.address ? ` · ${b.address}` : ''}</div>
              </div>
              {!b.active && <Badge tone="neutral">Off</Badge>}
              <Button size="sm" variant="ghost" onClick={() => toggle.mutate(b)}>{b.active ? 'Switch off' : 'Switch on'}</Button>
              <Button size="icon" variant="ghost" aria-label={`Edit ${b.name}`} onClick={() => setEdit({ id: b.id, name: b.name, code: b.code, phone: b.phone, address: b.address })}><Pencil className="h-4 w-4" /></Button>
              <Button size="icon" variant="ghost" aria-label={`Delete ${b.name}`} onClick={() => { if (confirm(`Delete ${b.name}?`)) remove.mutate(b) }}><Trash2 className="h-4 w-4 text-bad" /></Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={!!edit}
        onOpenChange={(o) => !o && setEdit(null)}
        title={edit?.id ? 'Edit branch' : 'New branch'}
        footer={<Button loading={save.isPending} disabled={!edit?.name.trim()} onClick={() => edit && save.mutate(edit)}>Save</Button>}
      >
        {edit && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name *" className="sm:col-span-2"><Input value={edit.name} maxLength={80} placeholder="e.g. Heaven Automation" onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Short code"><Input value={edit.code} maxLength={12} placeholder="e.g. HVN" onChange={(e) => setEdit({ ...edit, code: e.target.value })} /></Field>
            <Field label="Phone"><Input value={edit.phone} maxLength={20} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field>
            <Field label="Address" className="sm:col-span-2"><Input value={edit.address} maxLength={300} onChange={(e) => setEdit({ ...edit, address: e.target.value })} /></Field>
          </div>
        )}
      </Dialog>
    </Panel>
  )
}
