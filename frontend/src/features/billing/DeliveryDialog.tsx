import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { PhotoPicker } from '@/components/media'
import { errMsg } from '../shared'
import { isoOf, refreshBilling, ymdOf } from './kit'
import type { BDoc } from './types'

/** Vehicle, driver, receiver, delivery photos and the receiver's signature for a challan or invoice. */
export function DeliveryDialog({ doc, open, onOpenChange }: { doc: BDoc; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [v, setV] = useState({ vehicle: '', driver: '', driverPhone: '', deliveredTo: '', deliveredAt: '', note: '' })
  const [photos, setPhotos] = useState<FileRef[]>([])
  const [sign, setSign] = useState<FileRef[]>([])
  useEffect(() => {
    if (!open) return
    const d = doc.delivery || {}
    setV({ vehicle: d.vehicle || '', driver: d.driver || '', driverPhone: d.driverPhone || '', deliveredTo: d.deliveredTo || '', deliveredAt: ymdOf(d.deliveredAt), note: d.note || '' })
    setPhotos(d.photos || [])
    setSign(d.signature ? [d.signature] : [])
  }, [open, doc])
  const m = useMutation({
    mutationFn: () =>
      post(`/billing/docs/${doc.id}/delivery`, {
        vehicle: v.vehicle || undefined,
        driver: v.driver || undefined,
        driverPhone: v.driverPhone || undefined,
        deliveredTo: v.deliveredTo || undefined,
        deliveredAt: v.deliveredAt ? isoOf(v.deliveredAt) : null,
        note: v.note || undefined,
        photoIds: photos.map((f) => f.id),
        signatureId: sign[0]?.id || null,
      }),
    onSuccess: () => {
      toast.success('Delivery details saved')
      refreshBilling(qc)
      onOpenChange(false)
    },
    onError: errMsg,
  })
  const s = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delivery · ${doc.number}`}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={m.isPending} onClick={() => m.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Vehicle number">
          <Input value={v.vehicle} maxLength={40} onChange={(e) => setV({ ...v, vehicle: e.target.value.toUpperCase() })} />
        </Field>
        <Field label="Delivered on">
          <Input type="date" value={v.deliveredAt} onChange={s('deliveredAt')} />
        </Field>
        <Field label="Driver / delivery person">
          <Input value={v.driver} maxLength={80} onChange={s('driver')} />
        </Field>
        <Field label="Driver phone">
          <Input type="tel" inputMode="tel" value={v.driverPhone} onChange={s('driverPhone')} />
        </Field>
        <Field label="Received by" className="sm:col-span-2">
          <Input value={v.deliveredTo} maxLength={120} onChange={s('deliveredTo')} />
        </Field>
        <Field label="Note" className="sm:col-span-2">
          <Textarea value={v.note} maxLength={500} onChange={s('note')} />
        </Field>
        <Field label="Delivery photos" className="sm:col-span-2">
          <PhotoPicker value={photos} onChange={setPhotos} purpose="billing.delivery" max={6} label="Add photo" />
        </Field>
        <Field label="Receiver's signature" hint="Photo of the signed copy or signature" className="sm:col-span-2">
          <PhotoPicker value={sign} onChange={setSign} purpose="billing.delivery" max={1} label="Add signature" />
        </Field>
      </div>
    </Dialog>
  )
}
