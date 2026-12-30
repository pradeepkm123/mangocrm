import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, get, patch, post } from '@/lib/api'
import { toRupees } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea, Checkbox } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { refreshBilling, rupeeInput, signedInput } from './kit'
import type { Vendor } from './types'

const blank = { name: '', company: '', contactPerson: '', phone: '', email: '', gstin: '', address: '', city: '', state: '', openingBalance: '', creditDays: '', creditLimit: '', warrantyMonths: '', notes: '', active: true }

/** Create / edit a vendor (supplier). */
export function VendorForm({ vendor, open, onOpenChange, onSaved }: { vendor: Vendor | null; open: boolean; onOpenChange: (o: boolean) => void; onSaved?: (v: Vendor) => void }) {
  const qc = useQueryClient()
  const [v, setV] = useState(blank)
  const [errors, setErrors] = useState<Record<string, string>>({})
  // A vendor with portal access decides its own credit limit (backend procure/credit.js).
  const credit = useQuery({
    queryKey: ['billing', 'vendor-credit', vendor?.id],
    queryFn: () => get<{ portal: boolean }>(`/procure/vendors/${vendor!.id}/credit`),
    enabled: open && !!vendor,
  })
  const locked = !!vendor && !!credit.data?.portal
  useEffect(() => {
    if (!open) return
    setErrors({})
    setV(
      vendor
        ? {
            name: vendor.name,
            company: vendor.company || '',
            contactPerson: vendor.contactPerson || '',
            phone: vendor.phone || '',
            email: vendor.email || '',
            gstin: vendor.gstin || '',
            address: vendor.address || '',
            city: vendor.city || '',
            state: vendor.state || '',
            openingBalance: vendor.openingBalance ? toRupees(vendor.openingBalance) : '',
            creditDays: vendor.creditDays ? String(vendor.creditDays) : '',
            creditLimit: vendor.creditLimit ? toRupees(vendor.creditLimit) : '',
            warrantyMonths: vendor.warrantyMonths != null ? String(vendor.warrantyMonths) : '',
            notes: vendor.notes || '',
            active: vendor.active,
          }
        : blank,
    )
  }, [open, vendor])
  const m = useMutation({
    mutationFn: () => {
      const body = { ...v, openingBalance: v.openingBalance === '' ? 0 : Number(v.openingBalance), creditDays: Number(v.creditDays || 0), creditLimit: Number(v.creditLimit || 0), warrantyMonths: v.warrantyMonths === '' ? null : Number(v.warrantyMonths) }
      return vendor ? patch<Vendor>(`/billing/vendors/${vendor.id}`, body) : post<Vendor>('/billing/vendors', body)
    },
    onSuccess: (saved) => {
      toast.success(`Vendor ${saved.name} saved`)
      refreshBilling(qc)
      onSaved?.(saved)
      onOpenChange(false)
    },
    onError: (e) => {
      if (e instanceof ApiError) setErrors(e.fieldErrors())
      errMsg(e)
    },
  })
  const s = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={vendor ? `Edit ${vendor.name}` : 'New vendor'}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!v.name.trim()} loading={m.isPending} onClick={() => m.mutate()}>
            Save vendor
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" error={errors.name}>
          <Input value={v.name} onChange={s('name')} autoFocus maxLength={140} />
        </Field>
        <Field label="Company" error={errors.company}>
          <Input value={v.company} onChange={s('company')} maxLength={140} />
        </Field>
        <Field label="Contact person" error={errors.contactPerson}>
          <Input value={v.contactPerson} onChange={s('contactPerson')} maxLength={100} />
        </Field>
        <Field label="Phone" error={errors.phone}>
          <Input type="tel" inputMode="tel" value={v.phone} onChange={s('phone')} />
        </Field>
        <Field label="Email" error={errors.email}>
          <Input type="email" value={v.email} onChange={s('email')} />
        </Field>
        <Field label="GSTIN" error={errors.gstin} hint="15 characters; decides IGST vs CGST + SGST with the state">
          <Input value={v.gstin} onChange={(e) => setV({ ...v, gstin: e.target.value.toUpperCase() })} maxLength={15} />
        </Field>
        <Field label="Address" error={errors.address} className="sm:col-span-2">
          <Textarea value={v.address} onChange={s('address')} maxLength={500} />
        </Field>
        <Field label="City" error={errors.city}>
          <Input value={v.city} onChange={s('city')} />
        </Field>
        <Field label="State" error={errors.state} hint="A different state from yours means IGST on purchases">
          <Input value={v.state} onChange={s('state')} />
        </Field>
        <Field label="Opening balance (₹)" error={errors.openingBalance} hint="What you owed this vendor before using this app (negative = advance paid)">
          <Input inputMode="decimal" value={v.openingBalance} onChange={(e) => setV({ ...v, openingBalance: signedInput(e.target.value) })} />
        </Field>
        <Field label="Notes" error={errors.notes}>
          <Input value={v.notes} onChange={s('notes')} maxLength={2000} />
        </Field>
        <Field label="Credit days" error={errors.creditDays} hint="Days this vendor gives you to pay; fills a new bill's due date (0 = none)">
          <Input inputMode="numeric" value={v.creditDays} onChange={(e) => setV({ ...v, creditDays: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) })} />
        </Field>
        <Field
          label="Credit limit (₹)"
          error={errors.creditLimit}
          hint={locked ? `Set by ${vendor?.name}: ask for more on its page (Ask for more credit) and they approve it` : 'How much this vendor lets you owe; shown in their portal (0 = not set)'}
        >
          <Input inputMode="decimal" value={v.creditLimit} disabled={locked} onChange={(e) => setV({ ...v, creditLimit: rupeeInput(e.target.value) })} />
        </Field>
        <Field label="Warranty (months)" error={errors.warrantyMonths} hint="The vendor's warranty to you on what it supplies, from the day goods arrive; a quote or order line can set its own (blank = none)">
          <Input inputMode="numeric" value={v.warrantyMonths} onChange={(e) => setV({ ...v, warrantyMonths: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) })} />
        </Field>
        {vendor && (
          <Field className="sm:col-span-2">
            <Checkbox checked={v.active} onChange={(a) => setV({ ...v, active: a })} label="Active (shown when recording purchases)" />
          </Field>
        )}
      </div>
    </Dialog>
  )
}
