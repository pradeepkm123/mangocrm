import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { BranchField, branchBody } from '../settings/Branches'
import { z } from 'zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { ApiError, patch, post } from '@/lib/api'
import type { Customer } from '@/lib/types'
import { toRupees } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { applyServerErrors, CustomerPicker } from '../shared'
import { PROJECT_STATUSES, projectKeys, type Project } from './api'

const phone = z.string().trim().regex(/^(\+?[0-9\s-]{6,20})?$/, 'Enter a valid phone number')
const ymd = z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date')])
const schema = z
  .object({
    name: z.string().trim().min(2, 'Give the project a name').max(140),
    status: z.enum(PROJECT_STATUSES),
    contactName: z.string().trim().max(140),
    contactPhone: phone,
    contactEmail: z.union([z.literal(''), z.string().trim().email('Enter a valid email')]),
    contactCompany: z.string().trim().max(140),
    siteAddress: z.string().trim().max(500),
    mapUrl: z.union([z.literal(''), z.string().trim().max(500).regex(/^https:\/\/\S+$/i, 'Paste a link that starts with https://')]),
    scopeNotes: z.string().max(5000),
    value: z.string().regex(/^(\d+(\.\d{1,2})?)?$/, 'Enter an amount in rupees'),
    startDate: ymd,
    endDate: ymd,
    ownerId: z.string(),
  })
  .refine((v) => !v.startDate || !v.endDate || v.endDate >= v.startDate, { path: ['endDate'], message: 'The end date cannot be before the start date' })
type F = z.infer<typeof schema>

const toForm = (p?: Project): F => ({
  name: p?.name || '',
  status: p?.status || 'Planning',
  contactName: p?.contact.name || '',
  contactPhone: p?.contact.phone || '',
  contactEmail: p?.contact.email || '',
  contactCompany: p?.contact.company || '',
  siteAddress: p?.siteAddress || '',
  mapUrl: p?.mapUrl || '',
  scopeNotes: p?.scopeNotes || '',
  value: p?.value ? toRupees(p.value) : '',
  startDate: p?.startDate || '',
  endDate: p?.endDate || '',
  ownerId: p?.owner?.id || '',
})

/** Create or edit a project. Picking a customer fills the contact and site details that are still empty. */
export function ProjectForm({ open, onOpenChange, project }: { open: boolean; onOpenChange: (o: boolean) => void; project?: Project }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [branch, setBranch] = useState('')
  const { register, handleSubmit, reset, setError, getValues, setValue, formState: { errors } } = useForm<F>({ resolver: zodResolver(schema), defaultValues: toForm(project) })
  useEffect(() => {
    if (!open) return
    reset(toForm(project))
    setBranch(project?.branchId || '')
    setCustomer(project?.customer ? ({ ...project.customer, createdAt: '' } as Customer) : null)
  }, [open, project, reset])

  const pick = (c: Customer | null) => {
    setCustomer(c)
    if (!c) return
    const fill = (k: keyof F, v?: string) => v && !getValues(k) && setValue(k, v, { shouldDirty: true })
    fill('contactName', c.name)
    fill('contactPhone', c.phone)
    fill('contactEmail', c.email)
    fill('contactCompany', c.company)
    fill('siteAddress', [c.address, c.city].filter(Boolean).join(', '))
  }

  const m = useMutation({
    mutationFn: (v: F) => {
      const body = {
        name: v.name,
        status: v.status,
        customerId: customer?.id || '',
        contact: { name: v.contactName, phone: v.contactPhone, email: v.contactEmail, company: v.contactCompany },
        siteAddress: v.siteAddress,
        mapUrl: v.mapUrl,
        scopeNotes: v.scopeNotes,
        value: v.value ? Number(v.value) : 0,
        startDate: v.startDate,
        endDate: v.endDate,
        ...(project && v.ownerId ? { ownerId: v.ownerId } : {}),
        ...branchBody(branch),
      }
      return project ? patch<Project>(`/projects/${project.id}`, body) : post<Project>('/projects', body)
    },
    onSuccess: (p) => {
      qc.setQueryData(projectKeys.detail(p.id), p)
      qc.invalidateQueries({ queryKey: projectKeys.all })
      toast.success(project ? 'Project updated' : `Project #${p.projectNo} created`)
      onOpenChange(false)
      if (!project) navigate(`/projects/${p.id}`)
    },
    onError: (e) => {
      // Nested contact errors come back as "contact.phone" etc.; map them onto the flat form fields.
      for (const [k, v] of Object.entries(e instanceof ApiError ? e.fieldErrors() : {})) {
        const flat = k.startsWith('contact.') ? `contact${k[8].toUpperCase()}${k.slice(9)}` : k
        if (flat in toForm()) setError(flat as keyof F, { message: v })
      }
      applyServerErrors(e)
    },
  })
  const submit = handleSubmit((v) => m.mutate(v))

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={project ? `Edit project #${project.projectNo}` : 'New project'}
      description={project ? undefined : 'You become the project manager. Add the team and tasks after creating it.'}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={m.isPending} onClick={submit}>{project ? 'Save changes' : 'Create project'}</Button>
        </>
      }
    >
      <form className="grid grid-cols-1 gap-4 sm:grid-cols-2" onSubmit={submit}>
        <Field label="Project name" error={errors.name?.message} className="sm:col-span-2">
          <Input {...register('name')} autoFocus placeholder="e.g. Office CCTV installation" aria-invalid={!!errors.name} />
        </Field>
        {can('customers.view') && (
          <Field label="Customer" hint="Optional. Linking a customer lets you attach their tickets and bills." className="sm:col-span-2">
            <CustomerPicker value={customer} onChange={pick} />
          </Field>
        )}
        <Field label="Contact person" error={errors.contactName?.message}>
          <Input {...register('contactName')} />
        </Field>
        <Field label="Contact phone" error={errors.contactPhone?.message}>
          <Input {...register('contactPhone')} inputMode="tel" aria-invalid={!!errors.contactPhone} />
        </Field>
        <Field label="Contact email" error={errors.contactEmail?.message}>
          <Input {...register('contactEmail')} type="email" aria-invalid={!!errors.contactEmail} />
        </Field>
        <Field label="Company" error={errors.contactCompany?.message}>
          <Input {...register('contactCompany')} />
        </Field>
        <Field label="Site address" error={errors.siteAddress?.message} className="sm:col-span-2">
          <Textarea {...register('siteAddress')} rows={2} className="min-h-0" />
        </Field>
        <Field label="Google Maps link" error={errors.mapUrl?.message} hint="Optional. Without it, the address is searched on the map." className="sm:col-span-2">
          <Input {...register('mapUrl')} inputMode="url" placeholder="https://maps.app.goo.gl/…" aria-invalid={!!errors.mapUrl} />
        </Field>
        <Field label="Status">
          <Select {...register('status')}>
            {PROJECT_STATUSES.map((s) => <option key={s}>{s}</option>)}
          </Select>
        </Field>
        <BranchField value={branch} onChange={setBranch} />
        <Field label="Project value (₹)" error={errors.value?.message}>
          <Input {...register('value')} inputMode="decimal" aria-invalid={!!errors.value} />
        </Field>
        <Field label="Start date" error={errors.startDate?.message}>
          <Input {...register('startDate')} type="date" />
        </Field>
        <Field label="Target end date" error={errors.endDate?.message}>
          <Input {...register('endDate')} type="date" aria-invalid={!!errors.endDate} />
        </Field>
        {project && (
          <Field label="Project manager" hint="Pick from the project team." className="sm:col-span-2">
            <Select {...register('ownerId')}>
              {project.members.filter((m) => m.active || m.id === project.owner?.id).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Scope of work" error={errors.scopeNotes?.message} className="sm:col-span-2">
          <Textarea {...register('scopeNotes')} rows={4} placeholder="What will be delivered: equipment, areas covered, special requirements…" />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
