import { useEffect, useState } from 'react'
import { BranchField, branchBody } from '../settings/Branches'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { get, post } from '@/lib/api'
import type { Customer, Service } from '@/lib/types'
import { useCan } from '@/store/auth'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea, Segmented } from '@/components/ui/form'
import { applyServerErrors, CustomerPicker, useOrgSettings } from '../shared'
import { customerSchema, customerBody, CustomerFields, type CustomerFormValues } from '../customers/CustomerForm'
import { VISIT_MODE, type VisitMode } from './ops'

const schema = z.object({
  issueType: z.string(),
  description: z.string().max(4000),
  priority: z.enum(['Low', 'Normal', 'High', 'Urgent']),
  visitMode: z.enum(['onsite', 'carry_in', 'remote']),
  technicianId: z.string(),
  scheduledAt: z.string(),
  charges: z.string().regex(/^(\d+(\.\d{1,2})?)?$/, 'Enter an amount in rupees'),
  address: z.string().max(500),
})
type F = z.infer<typeof schema>
type Tech = { id: string; name: string; role: string; openJobs: number }

/**
 * New service / job. `customer` preselects a customer; without one, `draft` (e.g. a WhatsApp chat's
 * name and number) starts the "new customer" form filled in.
 */
export function ServiceForm({ open, onOpenChange, kind: initialKind = 'Service', customer: initialCustomer, draft }: { open: boolean; onOpenChange: (o: boolean) => void; kind?: 'Service' | 'Job'; customer?: Customer | null; draft?: { name?: string; phone?: string } }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const settings = useOrgSettings()
  const [kind, setKind] = useState<'Service' | 'Job'>(initialKind)
  const [mode, setMode] = useState<'pick' | 'new'>('pick')
  const [customer, setCustomer] = useState<Customer | null>(initialCustomer || null)
  const [custErr, setCustErr] = useState('')
  const { data: techs } = useQuery({ queryKey: ['technicians'], queryFn: () => get<Tech[]>('/services/technicians'), enabled: open && can('services.assign') })
  const { data: config } = useQuery({ queryKey: ['service-config'], queryFn: () => get<{ jobTypes: string[] }>('/service-config'), enabled: open, staleTime: 5 * 60_000 })
  const types = kind === 'Job' && config?.jobTypes.length ? config.jobTypes : settings?.issueTypes || []
  const [branch, setBranch] = useState('')
  const form = useForm<F>({ resolver: zodResolver(schema), defaultValues: { issueType: '', description: '', priority: 'Normal', visitMode: 'onsite', technicianId: '', scheduledAt: '', charges: '', address: '' } })
  const cform = useForm<CustomerFormValues>({ resolver: zodResolver(customerSchema), defaultValues: { name: '', company: '', phone: '', whatsapp: '', email: '', gstin: '', address: '', city: '', state: '', tags: '' } })
  useEffect(() => {
    if (open) {
      form.reset()
      const fromDraft = !initialCustomer && !!draft
      cform.reset(fromDraft ? { ...cform.formState.defaultValues, name: draft.name || '', phone: draft.phone || '', whatsapp: draft.phone || '' } : undefined)
      setBranch('')
      setCustomer(initialCustomer || null)
      setMode(fromDraft ? 'new' : 'pick')
      setKind(initialKind)
      setCustErr('')
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const m = useMutation({
    mutationFn: async (v: F & { customer?: CustomerFormValues }) =>
      post<Service>('/services', {
        kind,
        customerId: mode === 'pick' ? customer?.id : undefined,
        customer: mode === 'new' && v.customer ? customerBody(v.customer, false) : undefined,
        issueType: v.issueType || undefined,
        description: v.description || undefined,
        priority: v.priority,
        visitMode: v.visitMode,
        technicianId: v.technicianId || undefined,
        scheduledAt: v.scheduledAt ? new Date(v.scheduledAt).toISOString() : undefined,
        charges: v.charges ? Number(v.charges) : undefined,
        address: v.address || customer?.address || undefined,
        ...branchBody(branch || (mode === 'pick' ? customer?.branchId || '' : '')),
      }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['services'] })
      toast.success(`${kind} #${s.ticketNo} created`)
      onOpenChange(false)
      navigate(`/services/${s.id}`)
    },
    onError: (e) => applyServerErrors(e, form.setError),
  })

  const submit = async () => {
    setCustErr('')
    if (mode === 'pick' && !customer) return setCustErr('Choose a customer, or add a new one')
    let c: CustomerFormValues | undefined
    if (mode === 'new') {
      const ok = await cform.trigger()
      if (!ok) return
      c = cform.getValues()
    }
    await form.handleSubmit((v) => m.mutate({ ...v, customer: c }))()
  }
  const errors = form.formState.errors

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={kind === 'Job' ? 'New job' : 'New service'}
      description="Log the customer’s request and assign a technician."
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={m.isPending} onClick={submit}>
            Create {kind.toLowerCase()}
          </Button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented value={kind} onChange={setKind} options={[{ value: 'Service', label: '🛠 Service' }, { value: 'Job', label: '📋 Job' }]} />
        <span className="text-xs text-dim">{kind === 'Job' ? 'Installation or project work' : 'Complaint, repair or maintenance visit'}</span>
      </div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-bold text-dim">Customer</span>
        <button type="button" className="text-xs font-bold text-accent" onClick={() => setMode(mode === 'pick' ? 'new' : 'pick')}>
          {mode === 'pick' ? '+ New customer' : 'Pick existing customer'}
        </button>
      </div>
      {mode === 'pick' ? (
        <>
          <CustomerPicker value={customer} onChange={setCustomer} invalid={!!custErr} />
          {custErr && <p className="mt-1 text-xs font-semibold text-bad">{custErr}</p>}
        </>
      ) : (
        <div className="grid grid-cols-1 gap-4 rounded-2xl border border-line bg-s2 p-4 sm:grid-cols-2">
          <CustomerFields register={cform.register} errors={cform.formState.errors as never} />
        </div>
      )}
      <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={kind === 'Job' ? 'Job type' : 'Issue type'}>
          <Select {...form.register('issueType')}>
            <option value="">—</option>
            {types.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </Field>
        <Field label="Priority">
          <Select {...form.register('priority')}>
            {['Low', 'Normal', 'High', 'Urgent'].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </Select>
        </Field>
        <Field label="Visit mode">
          <Select {...form.register('visitMode')}>
            {(Object.keys(VISIT_MODE) as VisitMode[]).map((k) => (
              <option key={k} value={k}>{VISIT_MODE[k]}</option>
            ))}
          </Select>
        </Field>
        <BranchField value={branch} onChange={setBranch} />
        <Field label="Description" className="sm:col-span-2" error={errors.description?.message}>
          <Textarea {...form.register('description')} placeholder="What does the customer need?" />
        </Field>
        {can('services.assign') && (
          <Field label="Technician" hint="Sorted by current open jobs">
            <Select {...form.register('technicianId')}>
              <option value="">Assign later</option>
              {techs?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} — {t.openJobs} open
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Visit date & time">
          <Input {...form.register('scheduledAt')} type="datetime-local" />
        </Field>
        <Field label="Estimated charges (₹)" error={errors.charges?.message}>
          <Input {...form.register('charges')} inputMode="decimal" />
        </Field>
        <Field label="Site address" hint="Defaults to the customer’s address">
          <Input {...form.register('address')} />
        </Field>
      </div>
    </Dialog>
  )
}
