import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ChevronDown, ChevronRight, RotateCcw } from 'lucide-react'
import { get, put } from '@/lib/api'
import type { Member } from '@/lib/types'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Badge, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { FeatureChecklist, useRoles } from './RolesDialog'

type Features = {
  userId: string
  name: string
  role: { id: string; name: string; key: string; worksLike?: string | null; permissions: string[] } | null
  grants: string[]
  revokes: string[]
  effective: string[]
  locked: 'admin' | 'self' | null
}

/**
 * One person's features, shown in their edit dialog for people with roles.manage: what they inherit
 * from their role, what was added or removed for them only, and "Reset to role". The server applies
 * the same rules (never yourself, never a Super Admin, never more than you hold).
 */
export function MemberFeatures({ member }: { member: Member }) {
  const can = useCan()
  const allowed = can('roles.manage') && can('team.view')
  const qc = useQueryClient()
  const roles = useRoles()
  const q = useQuery({ queryKey: ['member-features', member.id], queryFn: () => get<Features>(`/users/${member.id}/features`), enabled: allowed })
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState<Set<string>>(new Set())
  useEffect(() => { if (q.data) setValue(new Set(q.data.effective)) }, [q.data])

  const done = (f: Features, msg: string) => {
    qc.setQueryData(['member-features', member.id], f)
    qc.invalidateQueries({ queryKey: ['users'] })
    toast.success(msg)
  }
  const save = useMutation({ mutationFn: () => put<Features>(`/users/${member.id}/features`, { permissions: [...value] }), onSuccess: (f) => done(f, `${member.name}’s features saved`), onError: errMsg })
  const reset = useMutation({ mutationFn: () => put<Features>(`/users/${member.id}/features`, { reset: true }), onSuccess: (f) => done(f, `${member.name} now has the ${f.role?.name} features`), onError: errMsg })

  if (!allowed) return null
  const f = q.data
  const inRole = new Set(f?.role?.permissions || [])
  const changed = f ? f.grants.length + f.revokes.length : 0
  const dirty = !!f && (value.size !== f.effective.length || f.effective.some((p) => !value.has(p)))
  const locked = f?.locked

  return (
    <section className="col-span-2 rounded-2xl border border-line p-4">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 text-left">
        {open ? <ChevronDown className="h-4 w-4 text-faint" /> : <ChevronRight className="h-4 w-4 text-faint" />}
        <b className="flex-1 text-[13.5px]">Features</b>
        {f && <span className="text-xs text-faint">{f.effective.length} on</span>}
        {changed > 0 && <Badge tone="accent">{changed} changed for {member.name.split(' ')[0]}</Badge>}
      </button>
      {open && (
        <div className="mt-3">
          {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !f || !roles.data ? <SkeletonRows rows={3} /> : (
            <>
              <p className="mb-3 text-[13px] text-dim">
                {locked === 'admin' ? 'A Super Admin always has every feature.'
                  : locked === 'self' ? 'You can’t change your own features. Another administrator can.'
                  : <>Ticked features come from the <b>{f.role?.name}</b> role unless marked. Changes here apply to {member.name} only.</>}
              </p>
              <div className="max-h-[45vh] overflow-y-auto pr-1">
                <FeatureChecklist
                  catalog={roles.data.catalog}
                  role={f.role}
                  value={value}
                  disabled={!!locked}
                  onToggle={(k, on) => { const n = new Set(value); if (on) n.add(k); else n.delete(k); setValue(n) }}
                  mark={(k) => (locked ? null : value.has(k) && !inRole.has(k) ? <Badge tone="ok">Added</Badge> : !value.has(k) && inRole.has(k) ? <Badge tone="bad">Removed</Badge> : null)}
                />
              </div>
              {!locked && (
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <Button size="sm" variant="secondary" disabled={!changed} loading={reset.isPending} onClick={() => reset.mutate()}><RotateCcw className="h-4 w-4" /> Reset to role</Button>
                  <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>Save features</Button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}
