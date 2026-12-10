import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, X } from 'lucide-react'
import { api, ApiError, get, post } from '@/lib/api'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Input } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useSession } from '../auth/session'
import type { ServiceConfig } from '../services/ops'

type Kind = 'issue' | 'job'
type Types = Pick<ServiceConfig, 'issueTypes' | 'jobTypes'>

const KINDS = {
  issue: { title: 'Issue types', what: 'service', key: 'issueTypes', label: 'issue type', placeholder: 'e.g. Biometric issue', max: 100, maxLen: 100 },
  job: { title: 'Job types', what: 'job', key: 'jobTypes', label: 'job type', placeholder: 'e.g. Video door phone fitting', max: 60, maxLen: 60 },
} as const

const tidy = (s: string) => s.trim().replace(/\s+/g, ' ')

/** Who may see, add to and remove from the issue / job types. The API checks the same permissions. */
function useServiceTypesAccess() {
  const profile = useAuth((s) => s.profile)
  return {
    show: allowed(profile, { perm: 'services.view', feature: 'service' }),
    canAdd: allowed(profile, { perm: 'services.create', feature: 'service' }),
    canRemove: allowed(profile, { perm: 'settings.manage', feature: 'service' }),
  }
}

/**
 * Profile → Issue types / Job types: the choices offered when creating a service or a job.
 * Anyone who creates services can add a missing one; only an admin (Organization settings) can remove one.
 */
export function ServiceTypesCard({ kind, className }: { kind: Kind; className?: string }) {
  const k = KINDS[kind]
  const { show, canAdd, canRemove } = useServiceTypesAccess()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { reloadProfile } = useSession()
  const [v, setV] = useState('')
  const [err, setErr] = useState('')
  const q = useQuery({ queryKey: ['service-config'], queryFn: () => get<ServiceConfig>('/service-config'), enabled: show, staleTime: 60_000 })
  const done = async (r: Types) => {
    qc.setQueryData<ServiceConfig>(['service-config'], (old) => (old ? { ...old, ...r } : old))
    // The new-service form reads issue types from the organization settings in the profile.
    if (kind === 'issue') await reloadProfile()
  }
  const add = useMutation({
    mutationFn: (name: string) => post<Types>(`/service-config/types/${kind}`, { name }),
    onSuccess: async (r, name) => {
      await done(r)
      setV('')
      toast.success(`Added “${name}”`)
    },
    onError: (e) => (e instanceof ApiError && (e.status === 400 || e.status === 409) ? setErr(e.message) : errMsg(e)),
  })
  const remove = useMutation({
    mutationFn: async (name: string) => (await api<{ data: Types }>(`/service-config/types/${kind}?name=${encodeURIComponent(name)}`, { method: 'DELETE' })).data,
    onSuccess: async (r, name) => {
      await done(r)
      toast.success(`Removed “${name}”`)
    },
    onError: errMsg,
  })
  if (!show) return null
  const list = q.data?.[k.key] ?? []
  const text = tidy(v)
  const dup = !!text && list.some((x) => x.toLowerCase() === text.toLowerCase())
  const full = list.length >= k.max
  const submit = () => {
    if (!text || dup || full || add.isPending) return
    add.mutate(text)
  }
  const ask = async (x: string) => {
    const ok = (await confirm({ title: `Remove “${x}”?`, body: `It stops showing when creating a ${k.what}. ${kind === 'issue' ? 'Services' : 'Jobs'} that already use it keep it.`, confirm: 'Remove', danger: true })).ok
    if (ok) remove.mutate(x)
  }
  const message = dup ? 'Already in the list' : err
  return (
    <Panel title={k.title} className={className}>
      <p className="mb-3 text-[13px] text-dim">
        Choices shown when creating a <b className="text-fg">{k.what}</b>. Only an admin can remove one.
      </p>
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <SkeletonRows rows={2} />
      ) : (
        <>
          <ul className="flex flex-wrap gap-1.5" aria-label={k.title}>
            {list.map((x) => (
              <li key={x} className="inline-flex items-center gap-1 rounded-lg bg-s2 px-2 py-1 text-xs font-bold">
                {x}
                {canRemove && (
                  <button type="button" onClick={() => ask(x)} disabled={remove.isPending} aria-label={`Remove ${x}`} className="rounded text-faint hover:text-bad focus-visible:text-bad disabled:opacity-50">
                    <X className="h-3 w-3" />
                  </button>
                )}
              </li>
            ))}
            {!list.length && (
              <li className="text-[13px] text-faint">{kind === 'job' ? 'No job types yet: new jobs offer the issue types.' : 'No issue types yet.'}</li>
            )}
          </ul>
          {canAdd && (
            <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); submit() }}>
              <Input
                value={v}
                maxLength={k.maxLen}
                aria-label={`Add ${k.label}`}
                aria-invalid={!!message || undefined}
                onChange={(e) => { setV(e.target.value); if (err) setErr('') }}
                placeholder={full ? `The list is full (${k.max})` : k.placeholder}
                disabled={full}
              />
              <Button type="submit" variant="secondary" loading={add.isPending} disabled={!text || dup || full}>
                <Plus className="h-4 w-4" /> Add
              </Button>
            </form>
          )}
          {canAdd && message && <p role="alert" className="mt-1 text-xs font-semibold text-bad">{message}</p>}
        </>
      )}
    </Panel>
  )
}
