import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, patch, post } from '@/lib/api'
import { toRupees } from '@/lib/utils'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { errMsg } from '../../shared'
import { useServerErrors } from '../../hr/ui'
import { useBranches } from '../../settings/Branches'
import { FilePicker } from '../FilePicker'
import { useReturnFocus } from '../util'
import type { AssetDetail, AssetOptions } from './types'
import { Callout, Fieldset } from './ui'
import { ASSET_PHOTOS } from './util'

type Dup = { message: string; assetId?: string; tag?: string }

/**
 * Register an asset, or change the details of one (HR and the Super Admin). The tag (AST-LAP-001) comes from the server when it is saved;
 * the category, status and holder are never edited here (the tag depends on the category; the status and holder change by assigning, returning
 * and repairing). A serial number already used is refused by the server and named beside the field, with a way to open the asset that has it.
 */
export function RegisterDialog({ asset, options, today, onClose, onSaved, onOpenAsset }: {
  asset: AssetDetail | null
  options: AssetOptions
  today: string
  onClose: () => void
  onSaved: (a: AssetDetail) => void
  onOpenAsset?: (id: string) => void
}) {
  const qc = useQueryClient()
  useReturnFocus()
  const branches = useBranches()
  const { errors, onError, clear } = useServerErrors()
  const edit = Boolean(asset)
  const [f, setF] = useState({
    category: asset?.category || '',
    name: asset?.customName || '',
    brand: asset?.brand || '',
    model: asset?.model || '',
    serial: asset?.serial || '',
    purchaseDate: asset?.purchaseDate || '',
    purchaseValue: toRupees(asset?.purchaseValuePaise),
    warrantyExpiry: asset?.warrantyExpiry || '',
    location: asset?.location || '',
    branchId: asset?.branch?.id || '',
    condition: asset?.condition || 'good',
    notes: asset?.notes || '',
    usefulLifeYears: asset?.usefulLifeYears ? String(asset.usefulLifeYears) : '',
    salvagePercent: asset?.salvagePercent !== null && asset?.salvagePercent !== undefined ? String(asset.salvagePercent) : '',
  })
  const [photos, setPhotos] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [local, setLocal] = useState<Record<string, string>>({})
  const [dup, setDup] = useState<Dup | null>(null)
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setF((x) => ({ ...x, [k]: v }))
    setLocal((l) => (l[k] ? { ...l, [k]: '' } : l))
    if (k === 'serial') setDup(null)
  }
  const category = options.categories.find((c) => c.key === f.category)
  const branchList = (branches.data || []).filter((b) => b.active || b.id === f.branchId)

  const body = () => {
    const opt = (v: string) => v.trim()
    const base = {
      name: opt(f.name), brand: opt(f.brand), model: opt(f.model), serial: opt(f.serial), purchaseDate: f.purchaseDate, warrantyExpiry: f.warrantyExpiry,
      location: opt(f.location), branchId: f.branchId, condition: f.condition, notes: opt(f.notes),
      purchaseValue: f.purchaseValue.trim() === '' ? '' : Number(f.purchaseValue),
      usefulLifeYears: f.usefulLifeYears.trim() === '' ? '' : Number(f.usefulLifeYears),
      salvagePercent: f.salvagePercent.trim() === '' ? '' : Number(f.salvagePercent),
    }
    if (asset) {
      // A change sends only what differs; an emptied box clears the field.
      const before: Record<string, unknown> = {
        name: asset.customName || '', brand: asset.brand || '', model: asset.model || '', serial: asset.serial || '', purchaseDate: asset.purchaseDate || '', warrantyExpiry: asset.warrantyExpiry || '',
        location: asset.location || '', branchId: asset.branch?.id || '', condition: asset.condition, notes: asset.notes || '',
        purchaseValue: asset.purchaseValuePaise === null ? '' : asset.purchaseValuePaise / 100,
        usefulLifeYears: asset.usefulLifeYears ?? '', salvagePercent: asset.salvagePercent ?? '',
      }
      return Object.fromEntries(Object.entries(base).filter(([k, v]) => v !== before[k])) as Record<string, unknown>
    }
    const given = Object.fromEntries(Object.entries(base).filter(([, v]) => v !== ''))
    return { category: f.category, ...given, ...(photos.length ? { photos: photos.map((p) => p.id) } : {}) } as Record<string, unknown>
  }

  const save = useMutation({
    mutationFn: () => (asset ? patch<AssetDetail>(`/hrms/assets/${asset.id}`, body()) : post<AssetDetail>('/hrms/assets', body())),
    onSuccess: (saved) => {
      toast.success(asset ? `Saved the details of ${saved.tag}` : `Registered ${saved.tag}: ${saved.name}`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onSaved(saved)
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && /serial/i.test(e.message)) {
        setDup({ message: e.message, assetId: typeof e.details?.assetId === 'string' ? e.details.assetId : undefined, tag: typeof e.details?.tag === 'string' ? e.details.tag : undefined })
        return
      }
      if (e instanceof ApiError && e.status === 409) {
        // Something else moved under the page (for example the asset was retired in the meantime).
        errMsg(e)
        return
      }
      onError(e)
    },
  })

  const submit = () => {
    const bad: Record<string, string> = {}
    if (!edit && !f.category) bad.category = 'Choose what kind of asset this is'
    if (!f.name.trim() && !f.brand.trim() && !f.model.trim()) bad.name = 'Give the asset a name, a brand or a model, so that it can be told apart'
    if (category?.needsSerial && !f.serial.trim()) bad.serial = `${category.label} needs a serial number or a service tag`
    if (f.purchaseValue.trim() !== '' && !(Number(f.purchaseValue) >= 0)) bad.purchaseValue = 'Enter the value in rupees, for example 68500'
    if (f.purchaseDate && f.purchaseDate > today) bad.purchaseDate = 'The purchase date cannot be in the future'
    if (f.purchaseDate && f.warrantyExpiry && f.warrantyExpiry < f.purchaseDate) bad.warrantyExpiry = 'The warranty cannot end before the purchase date'
    if (f.usefulLifeYears.trim() !== '' && !(Number.isInteger(Number(f.usefulLifeYears)) && Number(f.usefulLifeYears) >= 1 && Number(f.usefulLifeYears) <= 50)) bad.usefulLifeYears = 'Use whole years, from 1 to 50'
    if (f.salvagePercent.trim() !== '' && !(Number(f.salvagePercent) >= 0 && Number(f.salvagePercent) <= 100)) bad.salvagePercent = 'Use a percent from 0 to 100'
    clear()
    setDup(null)
    setLocal(bad)
    if (Object.keys(bad).length) return
    if (edit && !Object.keys(body()).length) {
      toast.info('Nothing was changed')
      return
    }
    save.mutate()
  }
  const err = (k: string) => local[k] || errors[k]
  const serialError = dup?.message || err('serial')

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="wrap-anywhere max-w-2xl"
      title={asset ? `Edit ${asset.tag}` : 'Register an asset'}
      description={asset ? 'The category, status and holder are not edited here. A change is recorded in the asset’s history with what it was.' : 'The asset number (for example AST-LAP-001) is made when you save.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="asset-form" type="submit" loading={save.isPending} disabled={uploading}>{uploading ? 'Uploading photographs…' : asset ? 'Save changes' : 'Register the asset'}</Button>
        </>
      }
    >
      <form id="asset-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Category" error={err('category')} hint={edit ? 'The category cannot be changed: the asset number depends on it.' : category ? `Asset numbers start AST-${category.code}-` : undefined}>
            <Select value={f.category} onChange={(e) => set('category', e.target.value)} disabled={edit} autoFocus={!edit}>
              {!f.category && <option value="">Choose a category…</option>}
              {options.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Condition" error={err('condition')}>
            <Select value={f.condition} onChange={(e) => set('condition', e.target.value)}>
              {options.conditions.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Name (optional)" error={err('name')} hint="For things with no brand, such as a key or a chair.">
            <Input value={f.name} maxLength={100} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Main door key" />
          </Field>
          <Field label="Brand" error={err('brand')}>
            <Input value={f.brand} maxLength={60} onChange={(e) => set('brand', e.target.value)} placeholder="e.g. Dell" />
          </Field>
          <Field label="Model" error={err('model')}>
            <Input value={f.model} maxLength={80} onChange={(e) => set('model', e.target.value)} placeholder="e.g. Latitude 5440" />
          </Field>
          <div>
            <Field label={category?.needsSerial ? 'Serial number or service tag (required)' : 'Serial number or service tag'} error={serialError}>
              <Input value={f.serial} maxLength={60} onChange={(e) => set('serial', e.target.value)} placeholder="As printed on the asset" />
            </Field>
            {dup?.assetId && onOpenAsset && (
              <Button type="button" size="sm" variant="secondary" className="mt-1 min-h-9" onClick={() => { const id = dup.assetId!; onClose(); onOpenAsset(id) }}>
                Open {dup.tag || 'that asset'}
              </Button>
            )}
          </div>
          <Field label="Purchase date" error={err('purchaseDate')}>
            <Input type="date" value={f.purchaseDate} max={today} onChange={(e) => set('purchaseDate', e.target.value)} />
          </Field>
          <Field label="Purchase value (₹)" error={err('purchaseValue')} hint="In rupees. Leave it empty if it is not known.">
            <Input inputMode="decimal" value={f.purchaseValue} onChange={(e) => set('purchaseValue', e.target.value)} placeholder="e.g. 68500" />
          </Field>
          <Field label="Warranty ends" error={err('warrantyExpiry')}>
            <Input type="date" value={f.warrantyExpiry} min={f.purchaseDate || undefined} onChange={(e) => set('warrantyExpiry', e.target.value)} />
          </Field>
          <Field label="Location" error={err('location')}>
            <Input value={f.location} maxLength={100} onChange={(e) => set('location', e.target.value)} placeholder="e.g. Head Office, store room" />
          </Field>
          <Field label="Branch" error={err('branchId')}>
            <Select value={f.branchId} onChange={(e) => set('branchId', e.target.value)}>
              <option value="">No branch</option>
              {branchList.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Notes" error={err('notes')} hint={`${f.notes.length}/1000`}>
          <Textarea rows={3} value={f.notes} maxLength={1000} onChange={(e) => set('notes', e.target.value)} />
        </Field>
        {!edit && (
          <Field label="Photographs" error={err('photos')}>
            <FilePicker label="Attach photographs of the asset" purpose={options.filePurpose} value={photos} onChange={setPhotos} kinds={ASSET_PHOTOS} max={options.limits.photos} onBusy={setUploading} />
            <p className="mt-1.5 text-xs text-faint">Photographs are confidential: they open only from the asset’s page, and each look is recorded.</p>
          </Field>
        )}
        <Fieldset legend="For the book value estimate (optional)">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Useful life (years)" error={err('usefulLifeYears')} hint="Leave it empty to use the company’s setting for this category.">
              <Input inputMode="numeric" value={f.usefulLifeYears} onChange={(e) => set('usefulLifeYears', e.target.value)} placeholder="Company setting" />
            </Field>
            <Field label="Salvage value (%)" error={err('salvagePercent')} hint="Leave it empty to use the company’s setting.">
              <Input inputMode="decimal" value={f.salvagePercent} onChange={(e) => set('salvagePercent', e.target.value)} placeholder="Company setting" />
            </Field>
          </div>
          <p className="mt-2 text-xs text-faint">The book value is an estimate for planning. It is not posted to any account.</p>
        </Fieldset>
        {asset?.status === 'assigned' && <Callout>This asset is with {asset.assignedTo?.name || 'an employee'}. Changing its details does not change who holds it.</Callout>}
      </form>
    </Dialog>
  )
}
