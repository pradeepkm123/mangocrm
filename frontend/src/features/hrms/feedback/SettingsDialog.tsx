import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Info, TriangleAlert } from 'lucide-react'
import { put } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Select } from '@/components/ui/form'
import { ErrorState, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { useReturnFocus } from '../util'
import type { GrievanceSettings } from './types'
import { useGrievanceSettings } from './hooks'

/**
 * The settings of complaints: who is the escalation contact. HR and the Super Admin read them; only the Super Admin changes
 * them (the server says so with `canEdit`). The contact reads complaints about HR together with the Super Admin, and complaints
 * about the Super Admin together with HR; until one is named, a complaint about HR is read by the Super Admin alone and one
 * about the Super Admin by HR alone.
 */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  useReturnFocus()
  const qc = useQueryClient()
  const q = useGrievanceSettings()
  const s = q.data
  const [pick, setPick] = useState<string | null>(null)
  const chosen = pick ?? s?.escalationUserId ?? ''
  const save = useMutation({
    mutationFn: () => put<GrievanceSettings>('/hrms/grievances/settings', { escalationUserId: chosen || null }),
    onSuccess: (r) => {
      toast.success(r.escalationUser ? `${r.escalationUser.name} is now the escalation contact for complaints` : 'The escalation contact was cleared')
      qc.setQueryData(['hrms', 'grievances', 'settings'], r)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      setPick(null)
    },
    onError: errMsg,
  })
  const changed = s ? chosen !== (s.escalationUserId || '') : false
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Complaint settings"
      description="Who else reads a complaint about HR or about the Super Admin."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          {s?.canEdit && <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!changed}>Save</Button>}
        </>
      }
    >
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !s ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading the settings"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-16" /></div>
      ) : (
        <div className="space-y-4 text-[13.5px]">
          {!s.escalationUserId && (
            <div role="status" className="flex items-start gap-2.5 rounded-2xl border border-warn/30 bg-warn-d px-3.5 py-3 text-warn">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <p><b>No escalation contact is named.</b> A complaint about HR is read by the Super Admin alone, and a complaint about the Super Admin by HR alone, with nobody else to turn to.</p>
            </div>
          )}
          {s.needsAttention && (
            <div role="alert" className="flex items-start gap-2.5 rounded-2xl border border-bad/30 bg-bad-d px-3.5 py-3 text-bad">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <p><b>The named contact can no longer open complaints.</b> {s.escalationUser?.name || 'That person'} is no longer an active HR officer or Super Admin, so the setting does nothing until a new contact is chosen.</p>
            </div>
          )}
          <p className="flex items-start gap-2.5 rounded-2xl bg-tint px-3.5 py-3 text-dim"><Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden /> <span>{s.note}</span></p>
          {s.canEdit ? (
            <Field label="Escalation contact" hint="Only an active HR officer or the Super Admin can be named: they are the people who can open the complaints inbox.">
              <Select value={chosen} onChange={(e) => setPick(e.target.value)}>
                <option value="">Nobody</option>
                {(s.candidates || []).map((p) => <option key={p.id} value={p.id}>{p.name}{p.title ? ` · ${p.title}` : ''}</option>)}
              </Select>
            </Field>
          ) : (
            <dl>
              <dt className="text-xs text-faint">Escalation contact</dt>
              <dd className="font-semibold">{s.escalationUser ? `${s.escalationUser.name}${s.escalationUser.title ? `, ${s.escalationUser.title}` : ''}` : 'Nobody is named yet'}</dd>
              <dd className="mt-1 text-xs text-faint">Only the Super Admin can name or change the escalation contact.</dd>
            </dl>
          )}
        </div>
      )}
    </Dialog>
  )
}
