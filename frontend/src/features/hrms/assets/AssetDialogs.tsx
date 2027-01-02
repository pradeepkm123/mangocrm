import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Switch, Textarea } from '@/components/ui/form'
import { useServerErrors } from '../../hr/ui'
import { useReturnFocus } from '../util'
import type { AssetDetail, Repair } from './types'
import { Callout } from './ui'
import { fmtDay, moveLabel, warrantyText } from './util'

const CONSEQUENCE: Record<string, string> = {
  available: 'The asset goes back into available stock and can be assigned again.',
  quarantine: 'The asset is kept apart. It cannot be assigned until it is released from quarantine.',
  retired: 'A retired asset can never be used again, and its record can no longer be changed. Its history is kept.',
  missing: 'The asset is recorded as missing. It can be marked found later.',
}

/**
 * A manual move of an asset's status (quarantine, found, retired, missing) with the few words that say why. Only the moves the server allows
 * are offered. Moving an assigned asset to missing closes the loan as lost: the holder stays on record, and the loan cannot be reopened.
 */
export function MoveDialog({ asset, to, onClose, onDone }: { asset: AssetDetail; to: string; onClose: () => void; onDone: (a: AssetDetail) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const { errors, onError, clear } = useServerErrors()
  const [note, setNote] = useState('')
  const [local, setLocal] = useState('')
  const title = moveLabel(asset.status, to)
  const save = useMutation({
    mutationFn: () => post<AssetDetail>(`/hrms/assets/${asset.id}/status`, { to, note: note.trim() }),
    onSuccess: (a) => {
      toast.success(`${a.tag} is now ${a.statusLabel.toLowerCase()}`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(a)
    },
    onError,
  })
  const submit = () => {
    clear()
    if (note.trim().length < 3) return setLocal('Say why, in a few words')
    setLocal('')
    save.mutate()
  }
  return (
    <Dialog
      open
      className="wrap-anywhere"
      onOpenChange={(o) => !o && onClose()}
      title={`${title}: ${asset.tag}`}
      description={asset.name}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="move-form" type="submit" variant={to === 'retired' || to === 'missing' ? 'danger' : 'primary'} loading={save.isPending}>{title}</Button>
        </>
      }
    >
      <form id="move-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Callout tone={to === 'retired' || to === 'missing' ? 'warn' : 'info'}>
          {CONSEQUENCE[to]}
          {asset.status === 'assigned' && to === 'missing' && (
            <span className="mt-1 block">It is with {asset.assignedTo?.name || 'an employee'}: their loan is closed as lost, they stay on record as the last holder, and the loan cannot be reopened. If it turns up, mark the asset found.</span>
          )}
        </Callout>
        <Field label="Why?" error={local || errors.note} hint={`${note.length}/300. This goes into the asset’s history and the audit history.`}>
          <Textarea rows={3} value={note} maxLength={300} onChange={(e) => { setNote(e.target.value); setLocal('') }} autoFocus />
        </Field>
      </form>
    </Dialog>
  )
}

/** Raise a repair request for an asset: what is wrong, who will repair it, whether it is a warranty service and when it should be back. */
export function RaiseRepairDialog({ asset, today, onClose, onDone }: { asset: AssetDetail; today: string; onClose: () => void; onDone: (r: Repair) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const { errors, onError, clear } = useServerErrors()
  const [f, setF] = useState({ issue: '', provider: '', warrantyService: asset.warranty.state === 'valid' || asset.warranty.state === 'expiring', expectedBack: '' })
  const [local, setLocal] = useState<Record<string, string>>({})
  const save = useMutation({
    mutationFn: () => post<Repair>(`/hrms/assets/${asset.id}/repairs`, {
      issue: f.issue.trim(),
      ...(f.provider.trim() ? { provider: f.provider.trim() } : {}),
      warrantyService: f.warrantyService,
      ...(f.expectedBack ? { expectedBack: f.expectedBack } : {}),
    }),
    onSuccess: (r) => {
      toast.success(`Repair requested for ${r.asset.tag}. It is now under repair.`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(r)
    },
    onError,
  })
  const submit = () => {
    clear()
    const bad: Record<string, string> = {}
    if (f.issue.trim().length < 3) bad.issue = 'Say what is wrong'
    if (f.expectedBack && f.expectedBack < today) bad.expectedBack = 'The day it is expected back cannot be in the past'
    setLocal(bad)
    if (!Object.keys(bad).length) save.mutate()
  }
  const err = (k: string) => local[k] || errors[k] || errors.expectedBack
  return (
    <Dialog
      open
      className="wrap-anywhere"
      onOpenChange={(o) => !o && onClose()}
      title={`Raise a repair: ${asset.tag}`}
      description={asset.name}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="repair-form" type="submit" loading={save.isPending}>Raise the repair</Button>
        </>
      }
    >
      <form id="repair-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Callout>
          The asset goes under repair at once.{asset.status === 'assigned' ? ` It stays on ${asset.assignedTo?.name || 'the employee'}’s assignment while it is away, so it is still theirs to give back.` : ''} You can start the repair with the service provider, and give a temporary replacement, from Repair &amp; Maintenance.
        </Callout>
        <Field label="What is wrong?" error={err('issue')} hint={`${f.issue.length}/500`}>
          <Textarea rows={3} value={f.issue} maxLength={500} onChange={(e) => { setF({ ...f, issue: e.target.value }); setLocal((l) => ({ ...l, issue: '' })) }} autoFocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Service provider (optional)" error={errors.provider} hint="It can be filled in when the repair starts.">
            <Input value={f.provider} maxLength={100} onChange={(e) => setF({ ...f, provider: e.target.value })} placeholder="e.g. Authorised service centre" />
          </Field>
          <Field label="Expected back (optional)" error={err('expectedBack')}>
            <Input type="date" value={f.expectedBack} min={today} onChange={(e) => { setF({ ...f, expectedBack: e.target.value }); setLocal((l) => ({ ...l, expectedBack: '' })) }} />
          </Field>
        </div>
        <Switch
          label="A warranty service"
          hint={asset.warrantyExpiry ? `Warranty: ${fmtDay(asset.warrantyExpiry)}. ${warrantyText(asset.warranty)}.` : 'No warranty date is recorded for this asset.'}
          checked={f.warrantyService}
          onChange={(v) => setF({ ...f, warrantyService: v })}
        />
      </form>
    </Dialog>
  )
}
