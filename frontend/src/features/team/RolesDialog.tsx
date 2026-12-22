import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ChevronDown, ChevronRight, Lock, Plus, ShieldCheck, X } from 'lucide-react'
import { get, put } from '@/lib/api'
import type { Role } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/form'
import { Badge, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useSession } from '../auth/session'

/** `only`: role keys that may hold this feature (with the Super Admin and roles that work like them), e.g. approving leave: HR. */
export type CatalogItem = { key: string; label: string; group: string; feature?: string; only?: string[]; onlyLabel?: string }
/** The role a checklist is for: its key, or the built-in role it works like. */
export type ChecklistRole = { key?: string | null; worksLike?: string | null }
export type RolesRes = {
  roles: Role[]
  catalogue: Record<string, string[]>
  catalog: { groups: string[]; items: CatalogItem[] }
  standard: Record<string, string[]>
  worksLike: string[]
}
type SaveRes = RolesRes & { saved: number; peopleUpdated: number }

export const useRoles = () => useQuery({ queryKey: ['roles'], queryFn: () => get<RolesRes>('/roles') })

const kicker = 'text-[11px] font-bold uppercase tracking-[0.14em] text-faint'

/** On/off switch (role="switch"), drawn with the design tokens. */
export function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="flex w-full items-start gap-3 rounded-2xl text-left">
      <span className={cn('relative mt-0.5 h-6 w-11 shrink-0 rounded-full border border-line transition', checked ? 'bg-accent' : 'bg-s2')}>
        <span className={cn('absolute top-0.5 h-[18px] w-[18px] rounded-full bg-surface shadow transition-all', checked ? 'left-[22px]' : 'left-0.5')} />
      </span>
      <span>
        <b className="block text-[13.5px]">{label}</b>
        {hint && <span className="block text-xs text-faint">{hint}</span>}
      </span>
    </button>
  )
}

/**
 * The grouped features checklist (Menus, Actions, Billing, Settings lists, Attendance & pay, Features…).
 * `mark` adds a badge per row (e.g. "Added" / "Removed" against a role); features outside the plan say so.
 * Features kept to certain roles (`only`) are locked off for every other `role`.
 */
export function FeatureChecklist({ catalog, value, onToggle, disabled, mark, role }: {
  catalog: RolesRes['catalog']
  value: Set<string>
  onToggle?: (key: string, on: boolean) => void
  disabled?: boolean
  mark?: (key: string) => ReactNode
  role?: ChecklistRole | null
}) {
  const features = useAuth((s) => s.profile?.features)
  const kept = (i: CatalogItem) => !!i.only && !i.only.some((k) => k === role?.key || k === role?.worksLike)
  return (
    <div className="grid gap-3">
      {catalog.groups.map((g) => (
        <section key={g}>
          <h4 className="mb-1.5 text-[10.5px] font-bold uppercase tracking-wider text-faint">{g}</h4>
          <ul className="grid gap-1.5">
            {catalog.items.filter((i) => i.group === g).map((i) => {
              const off = i.feature && features && !features.includes(i.feature)
              const lock = kept(i)
              return (
                <li key={i.key}>
                  <label className={cn('flex items-center gap-2.5 rounded-xl border border-line bg-s2 px-3 py-2 text-[13px] font-semibold', disabled || lock ? 'cursor-default' : 'cursor-pointer hover:border-accent/40', lock && 'text-dim')}>
                    <input type="checkbox" className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)] disabled:cursor-default" checked={value.has(i.key) && !lock} disabled={disabled || lock} onChange={(e) => onToggle?.(i.key, e.target.checked)} />
                    <span className="min-w-0 flex-1">{i.label}</span>
                    {lock && <Badge><Lock className="mr-1 inline h-3 w-3" />{i.onlyLabel || 'Not for this role'}</Badge>}
                    {off && <Badge>Not in your plan</Badge>}
                    {mark?.(i.key)}
                  </label>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}

const countIn = (catalog: RolesRes['catalog'], set: Set<string>) => catalog.items.filter((i) => set.has(i.key)).length
const same = (a: Set<string>, b: string[]) => a.size === b.length && b.every((x) => a.has(x))

type Draft = { permissions: Set<string>; name: string; worksLike: string | null; reset: boolean; remove: boolean; open: boolean }
type NewRole = { tempId: number; name: string; worksLike: string; permissions: Set<string>; open: boolean }

/** "Roles & features" button for the Team page (roles.manage only). */
export function RolesButton() {
  const can = useCan()
  const [open, setOpen] = useState(false)
  if (!can('roles.manage')) return null
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}><ShieldCheck className="h-4 w-4" /> Roles &amp; features</Button>
      <RolesDialog open={open} onOpenChange={setOpen} />
    </>
  )
}

export function RolesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const { reloadProfile } = useSession()
  const { data, error, refetch } = useRoles()
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [fresh, setFresh] = useState<NewRole[]>([])
  const [applyToExisting, setApply] = useState(false)
  const [tried, setTried] = useState(false)
  const [ready, setReady] = useState(false)

  // Start from the saved roles each time the dialog opens (a background refetch must not wipe edits).
  useEffect(() => {
    if (!open) return setReady(false)
    if (!data || ready) return
    setDrafts(Object.fromEntries(data.roles.map((r) => [r.id, { permissions: new Set(r.permissions), name: r.name, worksLike: r.worksLike || null, reset: false, remove: false, open: false }])))
    setFresh([])
    setApply(false)
    setTried(false)
    setReady(true)
  }, [open, data, ready])

  // The five built-ins to tune. The Super Admin always has every feature, so it is not listed.
  const systemRoles = useMemo(() => (data?.roles || []).filter((r) => r.system && r.key !== 'tenant_admin'), [data])
  const customRoles = useMemo(() => (data?.roles || []).filter((r) => !r.system), [data])
  const nameOf = (key: string) => systemRoles.find((r) => r.key === key)?.name || key
  const upd = (id: string, p: Partial<Draft>) => setDrafts((d) => ({ ...d, [id]: { ...d[id], ...p } }))
  const updNew = (tempId: number, p: Partial<NewRole>) => setFresh((l) => l.map((x) => (x.tempId === tempId ? { ...x, ...p } : x)))
  const startingSet = (key: string) => new Set(drafts[systemRoles.find((r) => r.key === key)?.id || '']?.permissions || data?.standard[key] || [])

  const changes = useMemo(() => {
    if (!data) return null
    const roles: { id: string; name?: string; worksLike?: string; permissions?: string[]; reset?: boolean }[] = []
    const remove: string[] = []
    for (const r of data.roles) {
      const d = drafts[r.id]
      if (!d || r.key === 'tenant_admin') continue
      if (d.remove) { remove.push(r.id); continue }
      const e: (typeof roles)[number] = { id: r.id }
      if (d.reset && data.standard[r.key] && same(d.permissions, data.standard[r.key])) e.reset = true
      else if (!same(d.permissions, r.permissions)) e.permissions = [...d.permissions]
      if (d.name.trim() !== r.name) e.name = d.name.trim()
      if (!r.system && d.worksLike && d.worksLike !== (r.worksLike || null)) e.worksLike = d.worksLike
      if (Object.keys(e).length > 1) roles.push(e)
    }
    const create = fresh.map((n) => ({ name: n.name.trim(), worksLike: n.worksLike, permissions: [...n.permissions] }))
    return { roles, create, remove }
  }, [data, drafts, fresh])
  const badNames = fresh.some((n) => n.name.trim().length < 2) || customRoles.some((r) => !drafts[r.id]?.remove && (drafts[r.id]?.name.trim().length ?? 2) < 2)
  const dirty = !!changes && (changes.roles.length + changes.create.length + changes.remove.length > 0)

  const save = useMutation({
    mutationFn: () => put<SaveRes>('/roles', { ...changes, applyToExisting }),
    onSuccess: async (r) => {
      qc.setQueryData(['roles'], r)
      qc.invalidateQueries({ queryKey: ['users'] })
      qc.invalidateQueries({ queryKey: ['member-features'] })
      await reloadProfile().catch(() => undefined)
      toast.success('Roles saved', {
        description: r.peopleUpdated ? (applyToExisting ? `${r.peopleUpdated} people with these roles got the new features.` : `${r.peopleUpdated} people who already had these roles kept their features.`) : undefined,
      })
      onOpenChange(false)
    },
    onError: errMsg,
  })

  const addRole = () => {
    const base = data?.worksLike.includes('sales_executive') ? 'sales_executive' : data?.worksLike[0] || 'staff'
    setFresh((l) => [...l, { tempId: Date.now(), name: '', worksLike: base, permissions: startingSet(base), open: true }])
  }

  const worksLikeSelect = (value: string, onChange: (v: string) => void) => (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Works like">
      {(data?.worksLike || []).map((k) => <option key={k} value={k}>Works like: {nameOf(k)}</option>)}
    </Select>
  )
  const toggleIn = (set: Set<string>, key: string, on: boolean) => { const n = new Set(set); if (on) n.add(key); else n.delete(key); return n }
  const featuresToggle = (openNow: boolean, n: number, onClick: () => void) => (
    <button type="button" onClick={onClick} aria-expanded={openNow} className="mt-2 inline-flex items-center gap-1 text-[13px] font-bold text-dim hover:text-fg">
      {openNow ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />} {n} feature{n === 1 ? '' : 's'}
    </button>
  )

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-3xl"
      title="Roles & features"
      description="Choose which features each role gets when you add a person. You can still change features for one person in their profile."
      footer={
        <div className="flex w-full flex-col gap-3">
          <Switch checked={applyToExisting} onChange={setApply} label="Also give these features to people who already have the role" hint={applyToExisting ? 'On = everyone with the role gets the new features; their one-person changes to those features are cleared' : 'Off = only new people get them; people who already have the role keep what they have'} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button loading={save.isPending} disabled={!dirty || badNames} onClick={() => { setTried(true); if (!badNames) save.mutate() }}>Save roles</Button>
          </div>
        </div>
      }
    >
      {error ? <ErrorState error={error} onRetry={refetch} /> : !data || !ready ? <SkeletonRows /> : (
        <div className="grid gap-6">
          <section>
            <h3 className={cn(kicker, 'mb-2')}>Add a new role</h3>
            {!customRoles.length && !fresh.length && <p className="mb-3 text-[13.5px] text-dim">No extra roles yet.</p>}
            <div className="grid gap-3">
              {customRoles.map((r) => {
                const d = drafts[r.id]
                if (!d) return null
                return (
                  <div key={r.id} className={cn('rounded-2xl border border-line p-4', d.remove && 'opacity-60')}>
                    <div className="flex flex-wrap items-start gap-2">
                      <Field className="min-w-48 flex-1" error={tried && d.name.trim().length < 2 ? 'Give the role a name' : undefined}>
                        <Input value={d.name} disabled={d.remove} onChange={(e) => upd(r.id, { name: e.target.value })} placeholder="Role name, e.g. Marketing Executive" aria-label="Role name" maxLength={60} />
                      </Field>
                      <div className="min-w-48 flex-1">{worksLikeSelect(d.worksLike || 'staff', (v) => upd(r.id, { worksLike: v }))}</div>
                      <Button size="icon" variant="ghost" aria-label={d.remove ? `Keep ${r.name}` : `Delete ${r.name}`} title={r.users ? `Move its ${r.users} people to another role first` : undefined} disabled={!!r.users && !d.remove} onClick={() => upd(r.id, { remove: !d.remove })}>
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      {featuresToggle(d.open, countIn(data.catalog, d.permissions), () => upd(r.id, { open: !d.open }))}
                      <span className="mt-2 text-xs text-faint">{d.remove ? 'Will be deleted' : `${r.users} ${r.users === 1 ? 'person' : 'people'}`}</span>
                    </div>
                    {d.open && !d.remove && <div className="mt-3"><FeatureChecklist catalog={data.catalog} role={{ key: r.key, worksLike: d.worksLike }} value={d.permissions} onToggle={(k, on) => upd(r.id, { permissions: toggleIn(d.permissions, k, on) })} /></div>}
                  </div>
                )
              })}
              {fresh.map((n) => (
                <div key={n.tempId} className="rounded-2xl border border-accent/40 p-4">
                  <div className="flex flex-wrap items-start gap-2">
                    <Field className="min-w-48 flex-1" error={tried && n.name.trim().length < 2 ? 'Give the role a name' : undefined}>
                      <Input autoFocus value={n.name} onChange={(e) => updNew(n.tempId, { name: e.target.value })} placeholder="Role name, e.g. Marketing Executive" aria-label="Role name" maxLength={60} />
                    </Field>
                    <div className="min-w-48 flex-1">{worksLikeSelect(n.worksLike, (v) => updNew(n.tempId, { worksLike: v, permissions: startingSet(v) }))}</div>
                    <Button size="icon" variant="ghost" aria-label="Remove this new role" onClick={() => setFresh((l) => l.filter((x) => x.tempId !== n.tempId))}><X className="h-4 w-4" /></Button>
                  </div>
                  <p className="mt-1 text-xs text-faint">Sees records like a {nameOf(n.worksLike)} and starts with the same features.</p>
                  {featuresToggle(n.open, countIn(data.catalog, n.permissions), () => updNew(n.tempId, { open: !n.open }))}
                  {n.open && <div className="mt-3"><FeatureChecklist catalog={data.catalog} role={{ worksLike: n.worksLike }} value={n.permissions} onToggle={(k, on) => updNew(n.tempId, { permissions: toggleIn(n.permissions, k, on) })} /></div>}
                </div>
              ))}
            </div>
            <Button variant="secondary" size="sm" className="mt-3" onClick={addRole}><Plus className="h-4 w-4" /> Add role</Button>
          </section>

          <section className="border-t border-line pt-5">
            <h3 className={cn(kicker, 'mb-2')}>Built-in roles</h3>
            <div className="grid gap-3">
              {systemRoles.map((r) => {
                const d = drafts[r.id]
                if (!d) return null
                const admin = r.key === 'tenant_admin'
                const n = countIn(data.catalog, d.permissions)
                const isStandard = !!data.standard[r.key] && same(d.permissions, data.standard[r.key])
                return (
                  <div key={r.id} className="rounded-2xl border border-line p-4">
                    <div className="flex items-start justify-between gap-3">
                      <b className="text-[15px]">{r.name}</b>
                      <span className="text-xs text-faint">{r.users} {r.users === 1 ? 'person' : 'people'}</span>
                    </div>
                    {admin ? (
                      <p className="mt-2 flex items-start gap-2 text-[13px] text-dim"><Lock className="mt-0.5 h-4 w-4 shrink-0 text-faint" /> All {n} features, always. This role can’t be narrowed, so there is always someone who can manage the organization and fix roles.</p>
                    ) : (
                      <>
                        {featuresToggle(d.open, n, () => upd(r.id, { open: !d.open }))}
                        {d.open && (
                          <div className="mt-3">
                            <FeatureChecklist catalog={data.catalog} role={{ key: r.key }} value={d.permissions} onToggle={(k, on) => upd(r.id, { permissions: toggleIn(d.permissions, k, on), reset: false })} />
                            <button type="button" disabled={isStandard} onClick={() => upd(r.id, { permissions: new Set(data.standard[r.key] || []), reset: true })} className="mt-3 text-xs font-bold text-accent underline-offset-2 hover:underline disabled:cursor-default disabled:text-faint disabled:no-underline">
                              {isStandard ? 'Standard features' : 'Reset to standard'}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        </div>
      )}
    </Dialog>
  )
}
