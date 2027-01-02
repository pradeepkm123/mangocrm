import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form'
import { useServerErrors } from '../../hr/ui'
import { useReturnFocus } from '../util'
import type { Asset, Assignment, Repair } from './types'
import { AssetPicker } from './pickers'
import { Callout } from './ui'
import { fmtDay, useAssetMeta, who } from './util'
import { ymd } from '@/lib/utils'

/** Today in India time: the server's day when the meta has loaded, else this browser's day in India time. */
const useToday = () => useAssetMeta().data?.today || ymd()

/** Start a requested repair: the service provider takes it, and whether it is a warranty service. */
export function StartRepairDialog({ repair, onClose, onDone }: { repair: Repair; onClose: () => void; onDone: (r: Repair) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const now = useToday()
  const { errors, onError, clear } = useServerErrors()
  const [f, setF] = useState({ provider: repair.provider || '', warrantyService: repair.warrantyService, expectedBack: repair.expectedBack && repair.expectedBack >= now ? repair.expectedBack : '', note: '' })
  const [local, setLocal] = useState<Record<string, string>>({})
  const save = useMutation({
    mutationFn: () => post<Repair>(`/hrms/assets/repairs/${repair.id}/start`, {
      provider: f.provider.trim(),
      warrantyService: f.warrantyService,
      ...(f.expectedBack ? { expectedBack: f.expectedBack } : {}),
      ...(f.note.trim() ? { note: f.note.trim() } : {}),
    }),
    onSuccess: (r) => {
      toast.success(`${r.asset.tag} went to ${r.provider} for repair${r.warrantyService ? ' (warranty service)' : ''}`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(r)
    },
    onError,
  })
  const submit = () => {
    clear()
    const bad: Record<string, string> = {}
    if (!f.provider.trim()) bad.provider = 'Write the service provider'
    if (f.expectedBack && f.expectedBack < now) bad.expectedBack = 'The day it is expected back cannot be in the past'
    setLocal(bad)
    if (!Object.keys(bad).length) save.mutate()
  }
  const err = (k: string) => local[k] || errors[k]
  return (
    <Dialog
      open
      className="wrap-anywhere"
      onOpenChange={(o) => !o && onClose()}
      title={`Start the repair of ${repair.asset.tag}`}
      description={repair.issue}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="start-form" type="submit" loading={save.isPending}>Start the repair</Button>
        </>
      }
    >
      <form id="start-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Field label="Service provider" error={err('provider')}>
          <Input value={f.provider} maxLength={100} onChange={(e) => { setF({ ...f, provider: e.target.value }); setLocal({}) }} placeholder="e.g. Authorised service centre" autoFocus />
        </Field>
        <Switch
          label="A warranty service"
          hint={repair.underWarranty ? 'The warranty was running when the repair was raised.' : 'The warranty was not running when the repair was raised, or no warranty date is recorded.'}
          checked={f.warrantyService}
          onChange={(v) => setF({ ...f, warrantyService: v })}
        />
        <Field label="Expected back (optional)" error={err('expectedBack')}>
          <Input type="date" value={f.expectedBack} min={now} onChange={(e) => { setF({ ...f, expectedBack: e.target.value }); setLocal({}) }} className="sm:max-w-48" />
        </Field>
        <Field label="Note (optional)" error={err('note')}>
          <Textarea rows={2} value={f.note} maxLength={500} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
      </form>
    </Dialog>
  )
}

/**
 * Give a temporary replacement while an asset is repaired: another available asset goes to the person who held the repaired one. One per
 * repair. The replacement is an ordinary assignment with its own handover form, and its return is recorded when it comes back.
 */
export function ReplacementDialog({ repair, onClose, onDone }: { repair: Repair; onClose: () => void; onDone: (a: Assignment) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const now = useToday()
  const { errors, onError, clear } = useServerErrors()
  const [asset, setAsset] = useState<Asset | null>(null)
  const [expectedReturn, setExpectedReturn] = useState('')
  const [local, setLocal] = useState<Record<string, string>>({})
  const save = useMutation({
    mutationFn: () => post<Assignment>(`/hrms/assets/repairs/${repair.id}/replacement`, { assetId: asset!.id, ...(expectedReturn ? { expectedReturn } : {}) }),
    onSuccess: (a) => {
      toast.success(`${a.asset.tag} was given to ${a.employee?.name} as a temporary replacement. Its handover form is ready.`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(a)
    },
    onError,
  })
  const submit = () => {
    clear()
    const bad: Record<string, string> = {}
    if (!asset) bad.assetId = 'Choose the asset to give as the replacement'
    if (expectedReturn && expectedReturn < now) bad.expectedReturn = 'The expected return cannot be in the past'
    setLocal(bad)
    if (!Object.keys(bad).length) save.mutate()
  }
  const err = (k: string) => local[k] || errors[k]
  return (
    <Dialog
      open
      className="wrap-anywhere"
      onOpenChange={(o) => !o && onClose()}
      title={`Temporary replacement for ${repair.asset.tag}`}
      description={`It goes to ${who(repair.heldBy, 'the person who held it')}, who is without the asset while it is repaired.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="replacement-form" type="submit" loading={save.isPending}>Give the replacement</Button>
        </>
      }
    >
      <form id="replacement-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Field label="Replacement (only available assets are listed)" error={err('assetId')}>
          <AssetPicker label="Search for an available asset to give" value={asset} onChange={(a) => { setAsset(a); setLocal({}) }} except={repair.asset.id} invalid={Boolean(err('assetId'))} autoFocus />
        </Field>
        <Field label="Expected return (optional)" error={err('expectedReturn')} hint="When the repaired asset is due back, the replacement goes back too. Its return is recorded like any other.">
          <Input type="date" value={expectedReturn} min={now} onChange={(e) => { setExpectedReturn(e.target.value); setLocal({}) }} className="sm:max-w-48" />
        </Field>
      </form>
    </Dialog>
  )
}

/** Record the end of a repair: the condition afterwards and what it cost (rupees, optional: an empty box is “not recorded”, never zero). */
export function CompleteRepairDialog({ repair, onClose, onDone }: { repair: Repair; onClose: () => void; onDone: (r: Repair) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const options = useAssetMeta().data?.options
  const { errors, onError, clear } = useServerErrors()
  const [f, setF] = useState({ conditionAfter: '', cost: '', note: '' })
  const [local, setLocal] = useState<Record<string, string>>({})
  const save = useMutation({
    mutationFn: () => post<Repair>(`/hrms/assets/repairs/${repair.id}/complete`, {
      conditionAfter: f.conditionAfter,
      cost: f.cost.trim() === '' ? null : Number(f.cost),
      ...(f.note.trim() ? { note: f.note.trim() } : {}),
    }),
    onSuccess: (r) => {
      toast.success(`The repair of ${r.asset.tag} is complete. It is ${r.returnedTo ? `back with ${r.returnedTo.name}` : 'available again'}.`)
      if (r.temporaryReplacementStillOut) toast.warning(`${r.temporaryReplacementStillOut.tag}: ${r.temporaryReplacementStillOut.note}`, { duration: 12000 })
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(r)
    },
    onError,
  })
  const submit = () => {
    clear()
    const bad: Record<string, string> = {}
    if (!f.conditionAfter) bad.conditionAfter = 'Say what condition it is in after the repair'
    if (f.cost.trim() !== '' && !(Number(f.cost) >= 0)) bad.cost = 'Enter the cost in rupees, for example 4200'
    setLocal(bad)
    if (!Object.keys(bad).length) save.mutate()
  }
  const err = (k: string) => local[k] || errors[k]
  return (
    <Dialog
      open
      className="wrap-anywhere"
      onOpenChange={(o) => !o && onClose()}
      title={`Complete the repair of ${repair.asset.tag}`}
      description={repair.issue}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="complete-form" type="submit" loading={save.isPending} disabled={!options}>Record the completion</Button>
        </>
      }
    >
      <form id="complete-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Callout>
          {repair.previousStatus === 'assigned' && repair.heldBy ? `The asset goes back to ${repair.heldBy.name}, who held it.` : 'The asset becomes available again.'}
          {repair.temporaryAssignmentId ? ' A temporary replacement was given: it is not returned by this step. Record its return separately.' : ''}
        </Callout>
        <Field label="Condition after the repair" error={err('conditionAfter')}>
          <Select value={f.conditionAfter} onChange={(e) => { setF({ ...f, conditionAfter: e.target.value }); setLocal({}) }} autoFocus>
            <option value="">Choose the condition…</option>
            {(options?.conditions || []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </Select>
        </Field>
        <Field label="Cost of the repair (₹, optional)" error={err('cost')} hint="Leave it empty if it is not known: it is then recorded as “not recorded”, not as zero. A warranty repair may cost nothing: enter 0 for that.">
          <Input inputMode="decimal" value={f.cost} onChange={(e) => { setF({ ...f, cost: e.target.value }); setLocal({}) }} placeholder="e.g. 4200" className="sm:max-w-48" />
        </Field>
        <Field label="Note (optional)" error={err('note')}>
          <Textarea rows={2} value={f.note} maxLength={500} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
      </form>
    </Dialog>
  )
}

/** Cancel an open repair: the asset goes back exactly as it was. */
export function CancelRepairDialog({ repair, onClose, onDone }: { repair: Repair; onClose: () => void; onDone: (r: Repair) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const { errors, onError, clear } = useServerErrors()
  const [reason, setReason] = useState('')
  const [local, setLocal] = useState('')
  const save = useMutation({
    mutationFn: () => post<Repair>(`/hrms/assets/repairs/${repair.id}/cancel`, { reason: reason.trim() }),
    onSuccess: (r) => {
      toast.success(`The repair of ${r.asset.tag} was cancelled. The asset is ${r.asset.status ? String(r.asset.status).replace('_', ' ') : 'back as it was'} again.`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(r)
    },
    onError,
  })
  const submit = () => {
    clear()
    if (reason.trim().length < 3) return setLocal('Say why the repair is cancelled')
    setLocal('')
    save.mutate()
  }
  return (
    <Dialog
      open
      className="wrap-anywhere"
      onOpenChange={(o) => !o && onClose()}
      title={`Cancel the repair of ${repair.asset.tag}`}
      description={repair.issue}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Keep the repair</Button>
          <Button form="cancel-repair-form" type="submit" variant="danger" loading={save.isPending}>Cancel the repair</Button>
        </>
      }
    >
      <form id="cancel-repair-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Callout tone="warn">The asset goes back exactly as it was before the repair was raised{repair.previousStatus === 'assigned' && repair.heldBy ? `: with ${repair.heldBy.name}` : ` (${repair.previousStatusLabel.toLowerCase()})`}. The repair stays on record as cancelled, with your reason{repair.startedAt ? ` (it had been started ${fmtDay(repair.startedAt.slice(0, 10))})` : ''}.</Callout>
        <Field label="Why is it cancelled?" error={local || errors.reason} hint={`${reason.length}/300`}>
          <Textarea rows={3} value={reason} maxLength={300} onChange={(e) => { setReason(e.target.value); setLocal('') }} autoFocus />
        </Field>
      </form>
    </Dialog>
  )
}
