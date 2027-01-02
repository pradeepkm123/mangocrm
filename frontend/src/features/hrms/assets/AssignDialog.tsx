import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { useServerErrors } from '../../hr/ui'
import { FilePicker } from '../FilePicker'
import { useReturnFocus } from '../util'
import type { Asset, Assignment, PickedPerson } from './types'
import { AssetPicker, PersonPicker } from './pickers'
import { Callout, NameList } from './ui'
import { useAssetMeta, ASSET_PHOTOS } from './util'

/**
 * Give an available asset to an active employee (HR and the Super Admin). The handover form (a PDF) is made when it is saved: HR prints it, the
 * employee signs it, and HR records that on the assignment. Nothing is sent to the employee, who has no asset page.
 */
export function AssignDialog({ asset: given, onClose, onDone }: { asset?: Asset | null; onClose: () => void; onDone: (a: Assignment) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const meta = useAssetMeta().data
  const { errors, onError, clear } = useServerErrors()
  const [asset, setAsset] = useState<Asset | null>(given || null)
  const [person, setPerson] = useState<PickedPerson | null>(null)
  const [condition, setCondition] = useState<string | null>(null)
  const [accessories, setAccessories] = useState<string[]>([])
  const [expectedReturn, setExpectedReturn] = useState('')
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [local, setLocal] = useState<Record<string, string>>({})
  const today = meta?.today
  const options = meta?.options
  const cond = condition ?? asset?.condition ?? 'good'
  const drop = (k: string) => setLocal((l) => (l[k] ? { ...l, [k]: '' } : l))

  const save = useMutation({
    mutationFn: () => post<Assignment>(`/hrms/assets/${asset!.id}/assign`, {
      userId: person!.id,
      conditionOut: cond,
      accessories,
      ...(photos.length ? { photos: photos.map((p) => p.id) } : {}),
      ...(expectedReturn ? { expectedReturn } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    }),
    onSuccess: (a) => {
      const form = a.handoverForm
      if (form?.stored) toast.success(`Assigned ${a.asset.tag} to ${a.employee?.name}. The handover form is ready: open it, print it and get it signed.`)
      else toast.warning(`Assigned ${a.asset.tag} to ${a.employee?.name}, but the handover form was not made${form?.reason ? `: ${form.reason}` : ''}. Make it again from the assignment.`, { duration: 9000 })
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(a)
    },
    onError,
  })

  const submit = () => {
    clear()
    const bad: Record<string, string> = {}
    if (!asset) bad.asset = 'Choose the asset to give'
    if (!person) bad.userId = 'Choose the employee'
    if (expectedReturn && today && expectedReturn < today) bad.expectedReturn = 'The expected return cannot be in the past'
    setLocal(bad)
    if (!Object.keys(bad).length) save.mutate()
  }
  const err = (k: string) => local[k] || errors[k]

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="wrap-anywhere max-w-2xl"
      title="Assign an asset"
      description="Give an available asset to an employee. The handover form is made for you to print and have signed."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="assign-form" type="submit" loading={save.isPending} disabled={uploading || !options}>{uploading ? 'Uploading photographs…' : 'Assign the asset'}</Button>
        </>
      }
    >
      <form id="assign-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Field label="Asset (only available assets are listed)" error={err('asset')}>
          <AssetPicker label="Search for an available asset" value={asset} onChange={(a) => { setAsset(a); setCondition(null); drop('asset') }} invalid={Boolean(err('asset'))} autoFocus={!given} />
        </Field>
        <Field label="Employee (only active employees are listed)" error={err('userId')}>
          <PersonPicker label="Search for the employee who receives it" value={person} onChange={(p) => { setPerson(p); drop('userId') }} invalid={Boolean(err('userId'))} autoFocus={Boolean(given)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Condition at handover" error={err('conditionOut')} hint={asset ? `Recorded in the register: ${asset.conditionLabel}. What you choose is compared with the condition it comes back in.` : undefined}>
            <Select value={cond} onChange={(e) => setCondition(e.target.value)} disabled={!options}>
              {(options?.conditions || []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Expected return (optional)" error={err('expectedReturn')} hint="Leave it empty for an asset the person keeps while they work here.">
            <Input type="date" value={expectedReturn} min={today} onChange={(e) => { setExpectedReturn(e.target.value); drop('expectedReturn') }} />
          </Field>
        </div>
        <Field label="Accessories handed over" error={err('accessories')} hint="For example the charger or the bag. They are ticked off when the asset comes back.">
          <NameList label="Accessory" value={accessories} onChange={setAccessories} max={options?.limits.accessories ?? 20} maxLength={60} placeholder="e.g. Charger, then press Enter" noun="accessories" />
        </Field>
        <Field label="Photographs at handover (optional)" error={err('photos')}>
          <FilePicker label="Attach photographs of the asset at handover" purpose={options?.filePurpose || 'hr.asset'} value={photos} onChange={setPhotos} kinds={ASSET_PHOTOS} max={options?.limits.photos ?? 10} onBusy={setUploading} />
        </Field>
        <Field label="Note (optional)" error={err('note')} hint={`${note.length}/300`}>
          <Textarea rows={2} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Callout>
          The employee has no asset page and is not told anything. HR prints the handover form, gets it signed and records it on the assignment. The wording of the form is generic: the company’s adviser should review it (Asset Dashboard, Settings).
        </Callout>
      </form>
    </Dialog>
  )
}
