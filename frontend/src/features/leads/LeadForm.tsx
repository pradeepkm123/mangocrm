import { useEffect, useState } from 'react'
import { useForm, Controller } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useNavigate } from 'react-router-dom'
import { ApiError, patch, post } from '@/lib/api'
import { LEAD_STAGES, type Lead } from '@/lib/types'
import { toRupees } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea, Segmented } from '@/components/ui/form'
import { applyServerErrors, clean, useOrgSettings, usePeople } from '../shared'
import { BranchField, branchBody } from '../settings/Branches'

const phone = z.string().trim().regex(/^(\+?[0-9\s-]{6,20})?$/, 'Enter a valid phone number')
const schema = z.object({
  title: z.string(),
  firstName: z.string().trim().min(1, 'First name is required').max(80),
  lastName: z.string().trim().max(80),
  company: z.string().trim().max(140),
  phone,
  whatsapp: phone,
  email: z.union([z.literal(''), z.string().trim().email('Enter a valid email')]),
  location: z.string().trim().max(200),
  source: z.string(),
  interest: z.string().trim().max(140),
  value: z.string().regex(/^(\d+(\.\d{1,2})?)?$/, 'Enter an amount in rupees'),
  priority: z.enum(['Hot', 'Warm', 'Cold']),
  stage: z.enum(LEAD_STAGES),
  followUp: z.string(),
  assigneeId: z.string(),
  note: z.string().max(5000),
})
type F = z.infer<typeof schema>

const toForm = (l?: Partial<Lead>): F => ({
  title: l?.title || '',
  firstName: l?.firstName || '',
  lastName: l?.lastName || '',
  company: l?.company || '',
  phone: l?.phone || '',
  whatsapp: l?.whatsapp || '',
  email: l?.email || '',
  location: l?.location || '',
  source: l?.source || '',
  interest: l?.interest || '',
  value: l?.value ? toRupees(l.value) : '',
  priority: l?.priority || 'Warm',
  stage: l?.stage || 'New Enquiry',
  followUp: l?.followUp || '',
  assigneeId: (l?.assigneeId && typeof l.assigneeId === 'object' ? l.assigneeId.id : '') || '',
  note: '',
})

export function LeadForm({ open, onOpenChange, lead }: { open: boolean; onOpenChange: (o: boolean) => void; lead?: Lead }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const settings = useOrgSettings()
  const { data: people } = usePeople()
  const { register, handleSubmit, control, reset, setError, formState: { errors } } = useForm<F>({ resolver: zodResolver(schema), defaultValues: toForm(lead) })
  const [branch, setBranch] = useState('')
  useEffect(() => {
    if (open) { reset(toForm(lead)); setBranch(lead?.branchId || '') }
  }, [open, lead, reset])

  const m = useMutation({
    mutationFn: async ({ data, allowDuplicate }: { data: F; allowDuplicate?: boolean }) => {
      const { note, value, followUp, ...rest } = data
      // On edit, send blanks so cleared fields are cleared server-side; on create, omit them.
      const body = { ...(lead ? rest : clean(rest)), ...branchBody(branch), value: value ? Number(value) : 0, followUp: followUp || null, ...(lead ? {} : { note: note || undefined, allowDuplicate }) }
      if (!lead && !can('leads.assign')) delete (body as Record<string, unknown>).assigneeId
      return lead ? patch<Lead>(`/leads/${lead.id}`, body) : post<Lead>('/leads', body)
    },
    onSuccess: (l) => {
      qc.invalidateQueries({ queryKey: ['leads'] })
      qc.invalidateQueries({ queryKey: ['lead', l.id] })
      toast.success(lead ? 'Lead updated' : `Lead #${l.leadNo} created`)
      onOpenChange(false)
      if (!lead) navigate(`/leads/${l.id}`)
    },
    onError: (e, vars) => {
      if (e instanceof ApiError && e.status === 409 && e.details?.duplicates) {
        const d = e.details.duplicates as { leadNo: number; firstName: string; lastName?: string; stage: string }[]
        toast.warning('Possible duplicate', {
          description: d.map((x) => `#${x.leadNo} ${x.firstName} ${x.lastName || ''} (${x.stage})`).join(', '),
          action: { label: 'Create anyway', onClick: () => m.mutate({ data: vars.data, allowDuplicate: true }) },
          duration: 10000,
        })
        return
      }
      applyServerErrors(e, setError)
    },
  })

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={lead ? `Edit lead #${lead.leadNo}` : 'New lead'}
      description={lead ? undefined : 'Capture the enquiry. Duplicates are checked by phone and email.'}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={m.isPending} onClick={handleSubmit((data) => m.mutate({ data }))}>
            {lead ? 'Save changes' : 'Create lead'}
          </Button>
        </>
      }
    >
      <form className="grid grid-cols-1 gap-4 sm:grid-cols-2" onSubmit={handleSubmit((data) => m.mutate({ data }))}>
        <Field label="Name" error={errors.firstName?.message} className="sm:col-span-2">
          <div className="flex gap-2">
            <Select {...register('title')} className="w-24 shrink-0" aria-label="Title">
              <option value="">—</option>
              {['Mr.', 'Ms.', 'Mrs.', 'Miss', 'Dr.', 'M/s.'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </Select>
            <Input {...register('firstName')} placeholder="First name" autoFocus aria-invalid={!!errors.firstName} />
            <Input {...register('lastName')} placeholder="Last name" />
          </div>
        </Field>
        <Field label="Company" error={errors.company?.message}>
          <Input {...register('company')} />
        </Field>
        <Field label="Location" error={errors.location?.message}>
          <Input {...register('location')} placeholder="Area / city" />
        </Field>
        <BranchField value={branch} onChange={setBranch} />
        <Field label="Phone" error={errors.phone?.message}>
          <Input {...register('phone')} inputMode="tel" aria-invalid={!!errors.phone} />
        </Field>
        <Field label="WhatsApp" error={errors.whatsapp?.message}>
          <Input {...register('whatsapp')} inputMode="tel" placeholder="If different from phone" />
        </Field>
        <Field label="Email" error={errors.email?.message} className="sm:col-span-2">
          <Input {...register('email')} type="email" aria-invalid={!!errors.email} />
        </Field>
        <Field label="Source">
          <Select {...register('source')}>
            <option value="">—</option>
            {(settings?.leadSources || []).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </Field>
        <Field label="Interested in" error={errors.interest?.message}>
          {/* Settings → Lead sources, interests & call reasons. With no list, staff type it. */}
          {settings?.interests?.length ? (
            <Select {...register('interest')}>
              <option value="">—</option>
              {lead?.interest && !settings.interests.includes(lead.interest) && <option>{lead.interest}</option>}
              {settings.interests.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </Select>
          ) : (
            <Input {...register('interest')} placeholder="Product or service" />
          )}
        </Field>
        <Field label="Expected value (₹)" error={errors.value?.message}>
          <Input {...register('value')} inputMode="decimal" aria-invalid={!!errors.value} />
        </Field>
        <Field label="Follow-up date">
          <Input {...register('followUp')} type="date" />
        </Field>
        <Field label="Priority">
          <Controller
            control={control}
            name="priority"
            render={({ field }) => <Segmented value={field.value} onChange={field.onChange} options={[{ value: 'Hot', label: '🔥 Hot' }, { value: 'Warm', label: 'Warm' }, { value: 'Cold', label: 'Cold' }]} />}
          />
        </Field>
        <Field label="Stage">
          <Select {...register('stage')}>
            {LEAD_STAGES.filter((s) => s !== 'Closed Lost' || lead).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </Field>
        {can('leads.assign') && (
          <Field label="Assigned to" hint={lead ? undefined : 'Leave empty to auto-assign (or assign to yourself)'} className="sm:col-span-2">
            <Select {...register('assigneeId')}>
              <option value="">{lead ? '—' : 'Auto / me'}</option>
              {people?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {!lead && (
          <Field label="Note" className="sm:col-span-2">
            <Textarea {...register('note')} placeholder="What did the customer ask for?" />
          </Field>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
