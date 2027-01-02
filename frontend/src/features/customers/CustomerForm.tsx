import { useEffect, useState } from 'react'
import { BranchField, branchBody } from '../settings/Branches'
import { useForm, type UseFormReturn } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Search } from 'lucide-react'
import { get, patch, post, put } from '@/lib/api'
import { CREDIT_DAYS_HINT, creditDaysText } from '@/lib/credit'
import type { Customer } from '@/lib/types'
import { useCan } from '@/store/auth'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form'
import { applyServerErrors, clean, errMsg } from '../shared'
import { GST_STATES, gstinProblem, INDIAN_STATES, type GstinLookup } from '../services/ops'

const phone = z.string().trim().regex(/^(\+?[0-9\s-]{6,20})?$/, 'Enter a valid phone number')
export const customerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(140),
  company: z.string().trim().max(140),
  phone,
  whatsapp: phone,
  email: z.union([z.literal(''), z.string().trim().email('Enter a valid email')]),
  gstin: z.union([z.literal(''), z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/i, 'Enter a valid 15-character GSTIN')]),
  address: z.string().trim().max(500),
  shippingAddress: z.string().trim().max(500),
  city: z.string().trim().max(80),
  pincode: z.union([z.literal(''), z.string().trim().regex(/^[0-9]{6}$/, 'Pincode must be 6 digits')]),
  state: z.string().trim().max(80),
  tags: z.string(),
})
export type CustomerFormValues = z.infer<typeof customerSchema>
export const emptyCustomer: CustomerFormValues = { name: '', company: '', phone: '', whatsapp: '', email: '', gstin: '', address: '', shippingAddress: '', city: '', pincode: '', state: '', tags: '' }
const toForm = (c?: Partial<Customer>): CustomerFormValues => ({
  name: c?.name || '',
  company: c?.company || '',
  phone: c?.phone || '',
  whatsapp: c?.whatsapp || '',
  email: c?.email || '',
  gstin: c?.gstin || '',
  address: c?.address || '',
  shippingAddress: c?.shippingAddress || '',
  city: c?.city || '',
  pincode: c?.pincode || '',
  state: c?.state || '',
  tags: (c?.tags || []).join(', '),
})
export const customerBody = (v: CustomerFormValues, editing: boolean) => {
  const { tags, ...rest } = v
  return { ...(editing ? rest : clean(rest)), tags: tags.split(',').map((t) => t.trim()).filter(Boolean) }
}

/** Titles written before a customer's name ("M/s. Maharaja Bakery", "Dr. Revathi Balaji"). */
export const TITLES = ['Mr.', 'Mrs.', 'Ms.', 'Dr.', 'M/s.'] as const
const TITLE_RX = /^(mr|mrs|ms|dr|m\/s)\.?\s+/i
/** "Dr. Revathi Balaji" → { title: 'Dr.', rest: 'Revathi Balaji' }; no title → ''. */
export function splitTitle(name: string) {
  const m = name.match(TITLE_RX)
  if (!m) return { title: '', rest: name }
  const title = TITLES.find((t) => t.toLowerCase().replace('.', '') === m[1].toLowerCase()) || ''
  return { title, rest: name.slice(m[0].length) }
}
const joinTitle = (title: string, rest: string) => (title ? `${title} ${rest.replace(/^\s+/, '')}` : rest)

const NO_TERMS = { creditDays: '', creditLimit: '', openingBalance: '' }
/** Digits and one dot (and a leading minus when signed), for rupee inputs. */
const decimalOnly = (v: string, signed = false) => {
  const s = v.replace(signed ? /[^0-9.-]/g : /[^0-9.]/g, '').replace(/(?!^)-/g, '')
  const dot = s.indexOf('.')
  return dot < 0 ? s : s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '')
}

/**
 * Add or edit a customer. `withTerms` (Billing Desk): a new customer can also be given a credit
 * period, a credit limit and an opening balance, when the person may set billing terms.
 */
export function CustomerForm({ open, onOpenChange, customer, onSaved, withTerms }: { open: boolean; onOpenChange: (o: boolean) => void; customer?: Customer; onSaved?: (c: Customer) => void; withTerms?: boolean }) {
  const qc = useQueryClient()
  const can = useCan()
  const showTerms = !!withTerms && !customer && can('customers.edit') && can('billing.approve')
  const [terms, setTerms] = useState(NO_TERMS)
  const form = useForm<CustomerFormValues>({ resolver: zodResolver(customerSchema), defaultValues: toForm(customer) })
  const { handleSubmit, reset, setError } = form
  const [branch, setBranch] = useState('')
  useEffect(() => {
    if (open) { reset(toForm(customer)); setBranch(customer?.branchId || ''); setTerms(NO_TERMS) }
  }, [open, customer, reset])
  const m = useMutation({
    mutationFn: (v: CustomerFormValues) => (customer ? patch<Customer>(`/customers/${customer.id}`, { ...customerBody(v, true), ...branchBody(branch) }) : post<Customer>('/customers', { ...customerBody(v, false), ...branchBody(branch) })),
    onSuccess: async (c) => {
      const t = { creditDays: Number(terms.creditDays || 0), creditLimit: Number(terms.creditLimit || 0), openingBalance: Number(terms.openingBalance || 0) }
      if (showTerms && (t.creditDays || t.creditLimit || t.openingBalance)) {
        try {
          await put(`/billing/customers/${c.id}/profile`, t)
        } catch (err) {
          errMsg(err) // the customer is saved; the terms can be set again with Terms
        }
        qc.invalidateQueries({ queryKey: ['billing'] })
      }
      qc.invalidateQueries({ queryKey: ['customers'] })
      qc.invalidateQueries({ queryKey: ['customer', c.id] })
      qc.invalidateQueries({ queryKey: ['service'] })
      qc.invalidateQueries({ queryKey: ['services'] })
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
            {customer ? 'Save' : 'Add customer'}
          </Button>
        </>
      }
    >
      <form className="grid grid-cols-1 gap-4 sm:grid-cols-2" onSubmit={submit}>
        <CustomerFields form={form} />
        <BranchField value={branch} onChange={setBranch} />
        {showTerms && (
          <>
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-faint sm:col-span-2">Billing terms</p>
            <Field label="Credit period (days)" hint={`${CREDIT_DAYS_HINT}. Sets the due date on their invoices`}>
              <Input inputMode="numeric" value={terms.creditDays} placeholder="15" onChange={(ev) => setTerms({ ...terms, creditDays: creditDaysText(ev.target.value) })} />
            </Field>
            <Field label="Credit limit (₹)" hint="0 = no limit">
              <Input inputMode="decimal" value={terms.creditLimit} onChange={(ev) => setTerms({ ...terms, creditLimit: decimalOnly(ev.target.value) })} />
            </Field>
            <Field label="Opening balance (₹)" hint="Owed before you started billing here (negative = advance)" className="sm:col-span-2">
              <Input inputMode="decimal" value={terms.openingBalance} onChange={(ev) => setTerms({ ...terms, openingBalance: decimalOnly(ev.target.value, true) })} />
            </Field>
          </>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

/**
 * Field set shared by the customer dialog and inline "new customer" in service tickets: a title
 * before the name, and GSTIN "Fetch" that checks the number, fills the state from its first two
 * digits and, only when a GST data provider is configured, the name and address.
 */
export function CustomerFields({ form }: { form: UseFormReturn<CustomerFormValues> }) {
  const can = useCan()
  const { register: r, formState: { errors }, setValue, getValues, watch } = form
  const e = (k: keyof CustomerFormValues) => errors?.[k]?.message
  const [fetching, setFetching] = useState(false)
  const [gstNote, setGstNote] = useState('')
  const name = watch('name') || ''
  const { title, rest } = splitTitle(name)
  const setName = (v: string) => setValue('name', v, { shouldDirty: true, shouldValidate: !!errors.name })
  const state = watch('state') || ''
  const ship = watch('shippingAddress') || ''
  const [sameShip, setSameShip] = useState(() => !getValues('shippingAddress'))
  useEffect(() => {
    if (ship) setSameShip(false) // filled in when an existing customer is loaded
  }, [ship])
  const states = state && !INDIAN_STATES.includes(state) ? [state, ...INDIAN_STATES] : INDIAN_STATES

  const fetchGst = async () => {
    const g = getValues('gstin').trim().toUpperCase()
    setGstNote('')
    const problem = gstinProblem(g)
    if (problem) return form.setError('gstin', { message: problem })
    form.clearErrors('gstin')
    setValue('gstin', g, { shouldDirty: true })
    if (GST_STATES[g.slice(0, 2)]) setValue('state', GST_STATES[g.slice(0, 2)], { shouldDirty: true })
    setFetching(true)
    try {
      const res = await get<GstinLookup>(`/customers/gstin/${g}`)
      if (!res.provider) return setGstNote(`Valid GSTIN · ${res.state}. Name and address need a GST data provider, so fill them by hand.`)
      const fill = (k: keyof CustomerFormValues, val?: string) => { if (val && !getValues(k)) setValue(k, val, { shouldDirty: true }) }
      fill('company', res.legalName)
      fill('name', res.tradeName || res.legalName)
      fill('address', res.address)
      fill('city', res.city)
      fill('pincode', res.pincode)
      setGstNote(`Found: ${res.legalName}${res.status ? ` (${res.status})` : ''}`)
    } catch (err) {
      errMsg(err)
    } finally {
      setFetching(false)
    }
  }

  return (
    <>
      <Field label="Name" error={e('name')} className="sm:col-span-2">
        <div className="flex gap-2">
          <Select aria-label="Title" value={title} onChange={(ev) => setName(joinTitle(ev.target.value, rest))} className="w-24 shrink-0">
            <option value="">—</option>
            {TITLES.map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
          <Input
            aria-label="Name"
            value={rest}
            onChange={(ev) => setName(joinTitle(title, ev.target.value))}
            placeholder="Suresh Kumar"
            maxLength={130}
            aria-invalid={!!e('name')}
            autoFocus
          />
        </div>
      </Field>
      <Field label="Company" error={e('company')} className="sm:col-span-2">
        <Input {...r('company')} />
      </Field>
      <Field label="Phone" error={e('phone')}>
        <Input {...r('phone')} inputMode="tel" aria-invalid={!!e('phone')} />
      </Field>
      <Field label="Email" error={e('email')}>
        <Input {...r('email')} type="email" aria-invalid={!!e('email')} />
      </Field>
      <Field label="WhatsApp" error={e('whatsapp')} hint="Leave empty when it is the phone number">
        <Input {...r('whatsapp')} inputMode="tel" />
      </Field>
      <Field label="GSTIN" error={e('gstin')} hint={gstNote || 'Needed for B2B tax invoices. Fetch checks it and fills the state.'} className="sm:col-span-2">
        <div className="flex gap-2">
          <Input {...r('gstin')} className="uppercase" maxLength={15} placeholder="33ABCDE1234F1Z5" aria-invalid={!!e('gstin')} />
          {(can('customers.create') || can('customers.edit')) && (
            <Button variant="secondary" loading={fetching} onClick={fetchGst}><Search className="h-4 w-4" /> Fetch</Button>
          )}
        </div>
      </Field>
      <Field label="Address" error={e('address')} className="sm:col-span-2">
        <Textarea {...r('address')} className="min-h-16" />
      </Field>
      <div className="sm:col-span-2">
        <Checkbox
          checked={sameShip}
          onChange={(v) => {
            setSameShip(v)
            if (v) setValue('shippingAddress', '', { shouldDirty: true })
          }}
          label="Shipping address is the same as the billing address"
        />
      </div>
      {!sameShip && (
        <Field label="Shipping address" error={e('shippingAddress')} hint="Printed as Ship to on their invoices and challans" className="sm:col-span-2">
          <Textarea {...r('shippingAddress')} className="min-h-16" />
        </Field>
      )}
      <Field label="City">
        <Input {...r('city')} />
      </Field>
      <Field label="Pincode" error={e('pincode')}>
        <Input {...r('pincode')} inputMode="numeric" maxLength={6} placeholder="600001" aria-invalid={!!e('pincode')} />
      </Field>
      <Field label="State" hint="Decides CGST+SGST vs IGST on invoices">
        <Select {...r('state')}>
          <option value="">—</option>
          {states.map((st) => <option key={st} value={st}>{st}</option>)}
        </Select>
      </Field>
      <Field label="Tags" hint="Comma separated">
        <Input {...r('tags')} placeholder="AMC, VIP" />
      </Field>
    </>
  )
}
