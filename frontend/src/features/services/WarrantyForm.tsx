import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { get, patch, post } from '@/lib/api'
import type { Customer, FileRef } from '@/lib/types'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { PhotoPicker } from '@/components/media'
import { applyServerErrors, clean, CustomerPicker, usePeople } from '../shared'

export type Partner = {
  id: string
  name: string
  company?: string
  phone?: string
  email?: string
  address?: string
  handles?: string
  turnaroundDays?: number
  notes?: string
  active: boolean
  cases?: number
  holding?: number
  charges?: number
  paid?: number
  balance?: number
}

export const usePartners = (enabled = true) => useQuery({ queryKey: ['warranty', 'partners'], queryFn: () => get<Partner[]>('/warranty/partners'), enabled })

const money = z.string().regex(/^(\d+(\.\d{1,2})?)?$/, 'Enter an amount in rupees')
const caseSchema = z.object({
  kind: z.enum(['Warranty', 'Repair']),
  item: z.string().trim().min(1, 'What product is it?').max(160),
  brand: z.string().max(80),
  model: z.string().max(80),
  serial: z.string().max(80),
  qty: z.string().regex(/^\d{1,4}$/, 'Whole number'),
  problem: z.string().max(2000),
  accessories: z.string().max(300),
  purchaseDate: z.string(),
  handling: z.enum(['undecided', 'onsite', 'offsite']),
  engineerId: z.string(),
  partnerId: z.string(),
  docketNo: z.string().max(80),
  chargeType: z.enum(['free', 'paid']),
  customerCharge: money,
})
type CaseValues = z.infer<typeof caseSchema>

/** New warranty / repair case (optionally from a service ticket). */
export function CaseForm({ open, onOpenChange, customer: initial, serviceId }: { open: boolean; onOpenChange: (o: boolean) => void; customer?: { id: string; name: string; phone?: string } | null; serviceId?: string }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const people = usePeople()
  const partners = usePartners(open)
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [custErr, setCustErr] = useState('')
  const [photos, setPhotos] = useState<FileRef[]>([])
  const form = useForm<CaseValues>({ resolver: zodResolver(caseSchema), defaultValues: { kind: 'Warranty', item: '', brand: '', model: '', serial: '', qty: '1', problem: '', accessories: '', purchaseDate: '', handling: 'undecided', engineerId: '', partnerId: '', docketNo: '', chargeType: 'free', customerCharge: '' } })
  useEffect(() => {
    if (open) {
      form.reset()
      setPhotos([])
      setCustErr('')
      setCustomer(initial ? ({ ...initial, createdAt: '' } as Customer) : null)
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const v = form.watch()
  const m = useMutation({
    mutationFn: (x: CaseValues) =>
      post<{ id: string; caseNo: number }>('/warranty/cases', {
        ...clean({ kind: x.kind, item: x.item, brand: x.brand, model: x.model, serial: x.serial, problem: x.problem, accessories: x.accessories, purchaseDate: x.purchaseDate, docketNo: x.handling === 'offsite' ? x.docketNo : '' }),
        customerId: customer!.id,
        serviceId: serviceId || undefined,
        qty: Number(x.qty),
        handling: x.handling,
        engineerId: x.handling === 'onsite' && x.engineerId ? x.engineerId : undefined,
        partnerId: x.handling === 'offsite' && x.partnerId ? x.partnerId : undefined,
        chargeType: x.chargeType,
        customerCharge: x.chargeType === 'paid' && x.customerCharge ? Number(x.customerCharge) : undefined,
        photoIds: photos.map((p) => p.id),
      }),
    onSuccess: (c) => {
      toast.success(`Case W&S #${c.caseNo} opened`)
      qc.invalidateQueries({ queryKey: ['warranty'] })
      qc.invalidateQueries({ queryKey: ['service'] })
      onOpenChange(false)
      navigate(`/warranty/${c.id}`)
    },
    onError: (e) => applyServerErrors(e, form.setError),
  })
  const submit = () => {
    setCustErr('')
    if (!customer) return setCustErr('Choose the customer')
    if (v.handling === 'offsite' && !v.partnerId) return form.setError('partnerId', { message: 'Choose the service partner' })
    form.handleSubmit((x) => m.mutate(x))()
  }
  const e = form.formState.errors
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New warranty / service case" description="Track a customer’s product sent for warranty or repair." className="max-w-2xl" footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} onClick={submit}>Open case</Button></>}>
      <div className="space-y-4">
        <Field label="Customer" error={custErr}>
          {initial ? <div className="rounded-xl border border-line bg-s2 px-3 py-2 text-[13.5px] font-bold">{initial.name}</div> : <CustomerPicker value={customer} onChange={setCustomer} invalid={!!custErr} />}
        </Field>
        <Field label="Type"><Segmented value={v.kind} onChange={(k) => form.setValue('kind', k)} options={[{ value: 'Warranty', label: 'Warranty' }, { value: 'Repair', label: 'Paid repair' }]} /></Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Product" error={e.item?.message}><Input {...form.register('item')} placeholder="e.g. NVR 8 channel" /></Field>
          <Field label="Brand"><Input {...form.register('brand')} /></Field>
          <Field label="Model"><Input {...form.register('model')} /></Field>
          <Field label="Serial number"><Input {...form.register('serial')} /></Field>
          <Field label="Quantity" error={e.qty?.message}><Input {...form.register('qty')} inputMode="numeric" /></Field>
          <Field label="Purchase date"><Input {...form.register('purchaseDate')} type="date" /></Field>
          <Field label="Problem" className="sm:col-span-2"><Textarea {...form.register('problem')} className="min-h-16" /></Field>
          <Field label="Accessories received" className="sm:col-span-2"><Input {...form.register('accessories')} placeholder="Adaptor, remote, box…" /></Field>
        </div>
        <Field label="Photos"><PhotoPicker value={photos} onChange={setPhotos} purpose="warranty.photo" max={8} /></Field>
        <Field label="Who handles it?">
          <Segmented value={v.handling} onChange={(h) => form.setValue('handling', h)} options={[{ value: 'undecided', label: 'Decide later' }, { value: 'onsite', label: 'Our engineer' }, { value: 'offsite', label: 'Service partner' }]} />
        </Field>
        {v.handling === 'onsite' && (
          <Field label="Engineer">
            <Select {...form.register('engineerId')}>
              <option value="">Choose later</option>
              {people.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        )}
        {v.handling === 'offsite' && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Service partner" error={e.partnerId?.message} hint={!partners.data?.length ? 'Add partners from the Partners tab first' : undefined}>
              <Select {...form.register('partnerId')}>
                <option value="">Choose…</option>
                {partners.data?.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}{p.company ? ` — ${p.company}` : ''}</option>)}
              </Select>
            </Field>
            <Field label="Docket / RMA no."><Input {...form.register('docketNo')} /></Field>
          </div>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Customer pays?"><Segmented value={v.chargeType} onChange={(c) => form.setValue('chargeType', c)} options={[{ value: 'free', label: 'Free' }, { value: 'paid', label: 'Chargeable' }]} /></Field>
          {v.chargeType === 'paid' && <Field label="Charge to customer (₹)" error={e.customerCharge?.message}><Input {...form.register('customerCharge')} inputMode="decimal" /></Field>}
        </div>
      </div>
    </Dialog>
  )
}

const partnerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(140),
  company: z.string().max(140),
  phone: z.string().regex(/^(\+?[0-9\s-]{6,20})?$/, 'Enter a valid phone number'),
  email: z.union([z.literal(''), z.string().email('Enter a valid email')]),
  address: z.string().max(500),
  handles: z.string().max(300),
  turnaroundDays: z.string().regex(/^(\d{1,3})?$/, 'Days'),
  notes: z.string().max(2000),
})
type PartnerValues = z.infer<typeof partnerSchema>

export function PartnerForm({ open, onOpenChange, partner }: { open: boolean; onOpenChange: (o: boolean) => void; partner?: Partner | null }) {
  const qc = useQueryClient()
  const [active, setActive] = useState(true)
  const form = useForm<PartnerValues>({ resolver: zodResolver(partnerSchema) })
  useEffect(() => {
    if (open) {
      form.reset({ name: partner?.name || '', company: partner?.company || '', phone: partner?.phone || '', email: partner?.email || '', address: partner?.address || '', handles: partner?.handles || '', turnaroundDays: partner?.turnaroundDays ? String(partner.turnaroundDays) : '', notes: partner?.notes || '' })
      setActive(partner?.active ?? true)
    }
  }, [open, partner]) // eslint-disable-line react-hooks/exhaustive-deps
  const m = useMutation({
    mutationFn: (x: PartnerValues) => {
      const body = { ...x, turnaroundDays: x.turnaroundDays ? Number(x.turnaroundDays) : undefined }
      return partner ? patch(`/warranty/partners/${partner.id}`, { ...body, active }) : post('/warranty/partners', clean(body))
    },
    onSuccess: () => {
      toast.success(partner ? 'Partner updated' : 'Partner added')
      qc.invalidateQueries({ queryKey: ['warranty'] })
      onOpenChange(false)
    },
    onError: (e) => applyServerErrors(e, form.setError),
  })
  const e = form.formState.errors
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={partner ? `Edit ${partner.name}` : 'New service partner'} description="Brand service centre or repair vendor." footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} onClick={form.handleSubmit((x) => m.mutate(x))}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Name" error={e.name?.message}><Input {...form.register('name')} /></Field>
        <Field label="Company"><Input {...form.register('company')} /></Field>
        <Field label="Phone" error={e.phone?.message}><Input {...form.register('phone')} inputMode="tel" /></Field>
        <Field label="Email" error={e.email?.message}><Input {...form.register('email')} type="email" /></Field>
        <Field label="Brands / products they repair" className="sm:col-span-2"><Input {...form.register('handles')} /></Field>
        <Field label="Usual turnaround (days)" hint="Cases with them longer than this are flagged overdue" error={e.turnaroundDays?.message}><Input {...form.register('turnaroundDays')} inputMode="numeric" /></Field>
        <Field label="Address"><Input {...form.register('address')} /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea {...form.register('notes')} className="min-h-14" /></Field>
        {partner && <Checkbox checked={active} onChange={setActive} label="Active (offered for new cases)" />}
      </div>
    </Dialog>
  )
}

