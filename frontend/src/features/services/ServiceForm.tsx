import { useEffect, useState } from 'react'
import { BranchField, branchBody } from '../settings/Branches'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Check, Search } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import type { Customer, Service } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea, Segmented } from '@/components/ui/form'
import { Avatar, Badge } from '@/components/ui/misc'
import { applyServerErrors, useOrgSettings } from '../shared'
import { customerSchema, customerBody, CustomerFields, emptyCustomer, type CustomerFormValues } from '../customers/CustomerForm'
import { VISIT_MODE, type VisitMode } from './ops'

/** Google Maps links only (the server checks the same): google.<tld>/maps, maps.google.<tld>, maps.app.goo.gl, goo.gl/maps. */
const MAPS_LINK = /^https:\/\/((www\.)?google\.[a-z.]{2,8}\/maps|maps\.google\.[a-z.]{2,8}(\/|$)|maps\.app\.goo\.gl\/|goo\.gl\/maps)/i

const schema = z.object({
  description: z.string().max(4000),
  priority: z.enum(['Low', 'Normal', 'High', 'Urgent']),
  visitMode: z.enum(['onsite', 'carry_in', 'remote']),
  technicianId: z.string(),
  scheduledAt: z.string(),
  charges: z.string().regex(/^(\d+(\.\d{1,2})?)?$/, 'Enter an amount in rupees'),
  address: z.string().max(500),
  mapUrl: z.string().trim().max(500).refine((v) => !v || MAPS_LINK.test(v), 'Paste a Google Maps link (https://maps.google.com/… or https://maps.app.goo.gl/…)'),
})
type F = z.infer<typeof schema>
type Tech = { id: string; name: string; role: string; openJobs: number }
/** GET /customers/pick: the customer with their ticket count and how many are open. */
type PickCustomer = Customer & { openTickets?: number }

/**
 * New service / job. `customer` preselects a customer; without one, `draft` (e.g. a WhatsApp chat's
 * name and number) starts the "new customer" form filled in. The issue (or job) type takes one or
 * more chips, saved as one ", "-joined text like the ticket's "Edit / add extra work".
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
  const [issues, setIssues] = useState<string[]>([])
  const { data: techs } = useQuery({ queryKey: ['technicians'], queryFn: () => get<Tech[]>('/services/technicians'), enabled: open && can('services.assign') })
  const { data: config } = useQuery({ queryKey: ['service-config'], queryFn: () => get<{ jobTypes: string[] }>('/service-config'), enabled: open, staleTime: 5 * 60_000 })
  const types = kind === 'Job' && config?.jobTypes.length ? config.jobTypes : settings?.issueTypes || []
  const issueType = issues.join(', ')
  const tooMany = issueType.length > 300
  const [branch, setBranch] = useState('')
  const form = useForm<F>({ resolver: zodResolver(schema), defaultValues: { description: '', priority: 'Normal', visitMode: 'onsite', technicianId: '', scheduledAt: '', charges: '', address: '', mapUrl: '' } })
  const cform = useForm<CustomerFormValues>({ resolver: zodResolver(customerSchema), defaultValues: emptyCustomer })
  useEffect(() => {
    if (open) {
      form.reset()
      const fromDraft = !initialCustomer && !!draft
      cform.reset(fromDraft ? { ...cform.formState.defaultValues, name: draft.name || '', phone: draft.phone || '', whatsapp: draft.phone || '' } : undefined)
      setBranch('')
      setCustomer(initialCustomer || null)
      setMode(fromDraft ? 'new' : 'pick')
      setKind(initialKind)
      setIssues([])
      setCustErr('')
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const m = useMutation({
    mutationFn: async (v: F & { customer?: CustomerFormValues }) =>
      post<Service>('/services', {
        kind,
        customerId: mode === 'pick' ? customer?.id : undefined,
        customer: mode === 'new' && v.customer ? customerBody(v.customer, false) : undefined,
        issueType: issueType || undefined,
        description: v.description || undefined,
        priority: v.priority,
        visitMode: v.visitMode,
        technicianId: v.technicianId || undefined,
        scheduledAt: v.scheduledAt ? new Date(v.scheduledAt).toISOString() : undefined,
        charges: v.charges ? Number(v.charges) : undefined,
        address: v.address || (mode === 'pick' ? customer?.address : undefined) || undefined,
        mapUrl: v.mapUrl || undefined,
        ...branchBody(branch || (mode === 'pick' ? customer?.branchId || '' : '')),
      }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['services'] })
      qc.invalidateQueries({ queryKey: ['customers'] })
      qc.invalidateQueries({ queryKey: ['customer'] })
      toast.success(`${kind} #${s.ticketNo} created`)
      onOpenChange(false)
      navigate(`/services/${s.id}`)
    },
    onError: (e) => applyServerErrors(e, form.setError),
  })

  const submit = async () => {
    setCustErr('')
    if (mode === 'pick' && !customer) return setCustErr('Choose a customer, or add a new one')
    if (tooMany) return
    let c: CustomerFormValues | undefined
    if (mode === 'new') {
      const ok = await cform.trigger()
      // The technician calls before the visit: a new customer needs a phone number.
      if (!cform.getValues('phone').trim()) cform.setError('phone', { message: 'Add a phone number, so the technician can call' })
      if (!ok || !cform.getValues('phone').trim()) return
      c = cform.getValues()
    }
    await form.handleSubmit((v) => m.mutate({ ...v, customer: c }))()
  }
  const errors = form.formState.errors
  const visitMode = useWatch({ control: form.control, name: 'visitMode' })
  const toggle = (t: string) => setIssues((l) => (l.includes(t) ? l.filter((x) => x !== t) : [...l, t]))
  const typeLabel = kind === 'Job' ? 'Job type' : 'Issue type'
  const kick = 'mb-2 block text-[11px] font-bold uppercase tracking-wider text-faint'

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
          <Button loading={m.isPending} disabled={tooMany} onClick={submit}>
            Create {kind.toLowerCase()}
          </Button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented
          label="Ticket kind"
          value={kind}
          onChange={(k) => {
            // Issue types and job types are separate lists.
            setKind(k)
            setIssues([])
          }}
          options={[{ value: 'Service', label: '🛠 Service' }, { value: 'Job', label: '📋 Job' }]}
        />
        <span className="text-xs text-dim">{kind === 'Job' ? 'Installation or project work' : 'Complaint, repair or maintenance visit'}</span>
      </div>

      <section aria-label="Customer">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className={cn(kick, 'mb-0')}>Customer</span>
          <Segmented
            label="Customer"
            value={mode}
            onChange={(v) => {
              setMode(v)
              setCustErr('')
            }}
            options={[{ value: 'pick', label: 'Existing customer' }, { value: 'new', label: 'New customer' }]}
          />
        </div>
        {mode === 'pick' ? (
          <>
            <CustomerChooser value={customer} onChange={(c) => { setCustomer(c); setCustErr('') }} invalid={!!custErr} />
            {custErr && <p className="mt-1 text-xs font-semibold text-bad">{custErr}</p>}
          </>
        ) : (
          <div className="grid grid-cols-1 gap-4 rounded-2xl border border-line bg-s2 p-4 sm:grid-cols-2">
            <CustomerFields form={cform} />
          </div>
        )}
      </section>

      <fieldset className="mt-5">
        <legend className={kick}>
          {typeLabel} <span className="normal-case tracking-normal text-faint">· tap one or more</span>
        </legend>
        <div className="flex flex-wrap gap-1.5">
          {types.map((t) => {
            const on = issues.includes(t)
            return (
              <button
                key={t}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(t)}
                className={on ? 'rounded-full bg-accent px-3 py-1.5 text-[12.5px] font-bold text-white shadow-sm' : 'rounded-full bg-s2 px-3 py-1.5 text-[12.5px] font-semibold text-fg hover:bg-hover'}
              >
                {t}
              </button>
            )
          })}
          {!types.length && <p className="text-[13px] text-faint">No {kind === 'Job' ? 'job' : 'issue'} types yet — add them in Settings.</p>}
        </div>
        {tooMany && <p className="mt-1.5 text-xs font-semibold text-bad">Too many {kind === 'Job' ? 'job' : 'issue'} types for one ticket — pick fewer.</p>}
      </fieldset>

      <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <span className={kick}>Visit</span>
          <Segmented
            label="Visit"
            value={visitMode}
            onChange={(v) => form.setValue('visitMode', v, { shouldDirty: true })}
            options={(Object.keys(VISIT_MODE) as VisitMode[]).map((k) => ({ value: k, label: VISIT_MODE[k] }))}
          />
        </div>
        <Field label={kind === 'Job' ? 'Job details' : 'Request details'} className="sm:col-span-2" error={errors.description?.message}>
          <Textarea {...form.register('description')} placeholder={kind === 'Job' ? 'What is to be installed or done?' : 'What does the customer need?'} />
        </Field>
        <Field label="Priority">
          <Select {...form.register('priority')}>
            {['Low', 'Normal', 'High', 'Urgent'].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </Select>
        </Field>
        <BranchField value={branch} onChange={setBranch} />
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
        <Field label="Visit address" hint={mode === 'pick' ? 'Defaults to the customer’s address' : 'Defaults to the address above'} error={errors.address?.message}>
          <Input {...form.register('address')} />
        </Field>
        <Field
          label="Google Maps link (optional)"
          className="sm:col-span-2"
          hint="A link with the map position pins the site on the ticket; a short share link is kept as the ticket’s map link."
          error={errors.mapUrl?.message}
        >
          <Input {...form.register('mapUrl')} inputMode="url" placeholder="https://maps.app.goo.gl/…" aria-invalid={!!errors.mapUrl} />
        </Field>
      </div>
    </Dialog>
  )
}

/**
 * Existing customers as a list to tap: the most recent first, or the search results (name, company,
 * phone, area), each with its ticket count. The chosen customer stays at the top while not searching.
 */
function CustomerChooser({ value, onChange, invalid }: { value: Customer | null; onChange: (c: Customer) => void; invalid?: boolean }) {
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 200)
    return () => clearTimeout(t)
  }, [q])
  const { data, isFetching, error } = useQuery({ queryKey: ['customers', 'pick', dq], queryFn: () => get<PickCustomer[]>(`/customers/pick${qs({ q: dq })}`) })
  const list: PickCustomer[] = value && !dq && data && !data.some((c) => c.id === value.id) ? [value, ...data] : data || []
  return (
    <div className={cn('overflow-hidden rounded-2xl border bg-surface', invalid ? 'border-bad' : 'border-line')}>
      <div className="relative border-b border-line p-2">
        <Search className="pointer-events-none absolute left-5 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company or phone…" className="pl-9" aria-label="Search customers" aria-invalid={invalid} />
      </div>
      <ul aria-label="Customers" aria-busy={isFetching} className="scrollbar-thin max-h-64 space-y-1 overflow-y-auto p-1.5">
        {error ? (
          <li className="px-3 py-2 text-xs font-semibold text-bad">Customers could not be loaded. Try again.</li>
        ) : !data ? (
          <li className="px-3 py-2 text-xs text-faint">Loading customers…</li>
        ) : !list.length ? (
          <li className="px-3 py-2 text-xs text-faint">{dq ? 'No customers match. Try another name or number, or add a new customer.' : 'No customers yet — add a new customer.'}</li>
        ) : (
          list.map((c) => {
            const on = value?.id === c.id
            const sub = [c.company, c.phone, c.city || c.address].filter(Boolean).join(' · ')
            return (
              <li key={c.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChange(c)}
                  className={cn('flex w-full items-center gap-3 rounded-xl border px-2.5 py-2 text-left transition-colors', on ? 'border-accent bg-accent/10' : 'border-transparent hover:bg-hover')}
                >
                  <Avatar name={c.name} size="sm" />
                  <span className="min-w-0 flex-1">
                    <b className="block truncate text-[13.5px]">{c.name}</b>
                    {sub && <span className="block truncate text-xs text-dim">{sub}</span>}
                  </span>
                  {c.tickets != null && (
                    <Badge tone={c.tickets ? 'info' : 'neutral'} className="shrink-0">
                      {c.tickets} ticket{c.tickets === 1 ? '' : 's'}
                      {c.openTickets ? ` · ${c.openTickets} open` : ''}
                    </Badge>
                  )}
                  {on && <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden />}
                </button>
              </li>
            )
          })
        )}
      </ul>
    </div>
  )
}
