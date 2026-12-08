import { useEffect, useState } from 'react'
import { BranchField, branchBody } from '../settings/Branches'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { patch, post } from '@/lib/api'
import type { Customer } from '@/lib/types'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { applyServerErrors, clean } from '../shared'

const phone = z.string().trim().regex(/^(\+?[0-9\s-]{6,20})?$/, 'Enter a valid phone number')
export const customerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(140),
  company: z.string().trim().max(140),
  phone,
  whatsapp: phone,
  email: z.union([z.literal(''), z.string().trim().email('Enter a valid email')]),
  gstin: z.union([z.literal(''), z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/i, 'Enter a valid 15-character GSTIN')]),
  address: z.string().trim().max(500),
  city: z.string().trim().max(80),
  state: z.string().trim().max(80),
  tags: z.string(),
})
export type CustomerFormValues = z.infer<typeof customerSchema>
const toForm = (c?: Partial<Customer>): CustomerFormValues => ({
  name: c?.name || '',
  company: c?.company || '',
  phone: c?.phone || '',
  whatsapp: c?.whatsapp || '',
  email: c?.email || '',
  gstin: c?.gstin || '',
  address: c?.address || '',
  city: c?.city || '',
  state: c?.state || '',
  tags: (c?.tags || []).join(', '),
})
export const customerBody = (v: CustomerFormValues, editing: boolean) => {
  const { tags, ...rest } = v
  return { ...(editing ? rest : clean(rest)), tags: tags.split(',').map((t) => t.trim()).filter(Boolean) }
}

export function CustomerForm({ open, onOpenChange, customer, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; customer?: Customer; onSaved?: (c: Customer) => void }) {
  const qc = useQueryClient()
  const { register, handleSubmit, reset, setError, formState: { errors } } = useForm<CustomerFormValues>({ resolver: zodResolver(customerSchema), defaultValues: toForm(customer) })
  const [branch, setBranch] = useState('')
  useEffect(() => {
    if (open) { reset(toForm(customer)); setBranch(customer?.branchId || '') }
  }, [open, customer, reset])
  const m = useMutation({
    mutationFn: (v: CustomerFormValues) => (customer ? patch<Customer>(`/customers/${customer.id}`, { ...customerBody(v, true), ...branchBody(branch) }) : post<Customer>('/customers', { ...customerBody(v, false), ...branchBody(branch) })),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ['customers'] })
      qc.invalidateQueries({ queryKey: ['customer', c.id] })
      toast.success(customer ? 'Customer updated' : 'Customer added')
      onSaved?.(c)
      onOpenChange(false)
    },
    onError: (e) => applyServerErrors(e, setError),
  })
  const submit = handleSubmit((v) => m.mutate(v))
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={customer ? 'Edit customer' : 'New customer'}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={m.isPending} onClick={submit}>
            {customer ? 'Save changes' : 'Add customer'}
          </Button>
        </>
      }
    >
      <form className="grid grid-cols-1 gap-4 sm:grid-cols-2" onSubmit={submit}>
        <CustomerFields register={register} errors={errors} />
        <BranchField value={branch} onChange={setBranch} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

/** Field set shared by the customer dialog and inline "new customer" in service tickets. */
export function CustomerFields({ register, errors, prefix = '' }: { register: ReturnType<typeof useForm<CustomerFormValues>>['register'] | ((n: never) => object); errors: Record<string, { message?: string } | undefined>; prefix?: string }) {
  const r = register as (n: string) => object
  const e = (k: string) => errors?.[k]?.message
  const n = (k: string) => (prefix ? `${prefix}.${k}` : k)
  return (
    <>
      <Field label="Name" error={e('name')}>
        <Input {...r(n('name'))} placeholder="Mr. Suresh Kumar" aria-invalid={!!e('name')} autoFocus />
      </Field>
      <Field label="Company" error={e('company')}>
        <Input {...r(n('company'))} />
      </Field>
      <Field label="Phone" error={e('phone')}>
        <Input {...r(n('phone'))} inputMode="tel" aria-invalid={!!e('phone')} />
      </Field>
      <Field label="Email" error={e('email')}>
        <Input {...r(n('email'))} type="email" aria-invalid={!!e('email')} />
      </Field>
      <Field label="WhatsApp" error={e('whatsapp')}>
        <Input {...r(n('whatsapp'))} inputMode="tel" />
      </Field>
      <Field label="GSTIN" error={e('gstin')} hint="Needed for B2B tax invoices">
        <Input {...r(n('gstin'))} className="uppercase" maxLength={15} aria-invalid={!!e('gstin')} />
      </Field>
      <Field label="Address" error={e('address')} className="sm:col-span-2">
        <Textarea {...r(n('address'))} className="min-h-16" />
      </Field>
      <Field label="City">
        <Input {...r(n('city'))} />
      </Field>
      <Field label="State" hint="Decides CGST+SGST vs IGST on invoices">
        <Input {...r(n('state'))} placeholder="Tamil Nadu" />
      </Field>
      <Field label="Tags" hint="Comma separated" className="sm:col-span-2">
        <Input {...r(n('tags'))} placeholder="AMC, VIP" />
      </Field>
    </>
  )
}
