import { useEffect, useRef, useState } from 'react'
import { BranchField, branchBody } from '../settings/Branches'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Plus, Search, ShieldCheck, X } from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import type { Customer, FileRef } from '@/lib/types'
import { cn, fmtDate, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { FileList, PhotoPicker, VoiceRecorder } from '@/components/media'
import { applyServerErrors, clean, errMsg } from '../shared'
import { EngineerSelect } from './EngineerPick'
import { GST_STATES, gstinProblem, INDIAN_STATES, type GstinLookup } from './ops'
import { WARRANTY_STATE, monthsText, useInventoryConnection, type WarrantyCheck } from '../warehouse/types'

/** A W&S vendor (brand service centre or repair vendor); `ServicePartner` in the API. */
export type Partner = {
  id: string
  name: string
  company?: string
  phone?: string
  email?: string
  address?: string
  city?: string
  state?: string
  pincode?: string
  gstin?: string
  legalName?: string
  openingBalance?: number
  handles?: string
  turnaroundDays?: number
  notes?: string
  active: boolean
  cases?: number
  holding?: number
  items?: number
  charges?: number
  paid?: number
  opening?: number
  balance?: number
}

export const usePartners = (enabled = true) => useQuery({ queryKey: ['warranty', 'partners'], queryFn: () => get<Partner[]>('/warranty/partners'), enabled })

/** Case type: "Repair" in the API is shown as Service. */
export const KIND_OPTIONS = [{ value: 'Warranty' as const, label: 'Warranty' }, { value: 'Repair' as const, label: 'Service' }]

const money = z.string().regex(/^(\d+(\.\d{1,2})?)?$/, 'Enter an amount in rupees')
const caseSchema = z.object({
  kind: z.enum(['Warranty', 'Repair']),
  item: z.string().trim().min(1, 'What product is it?').max(160),
  brand: z.string().max(80),
  model: z.string().max(80),
  serial: z.string().max(80),
  qty: z.string().regex(/^\d{1,4}$/, 'Whole number'),
  problem: z.string().max(2000),
  customerNote: z.string().max(500),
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

/** New warranty / service case (optionally from a service ticket). */
export function CaseForm({ open, onOpenChange, customer: initial, serviceId }: { open: boolean; onOpenChange: (o: boolean) => void; customer?: { id: string; name: string; phone?: string } | null; serviceId?: string }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [custErr, setCustErr] = useState('')
  const [photos, setPhotos] = useState<FileRef[]>([])
  const [voices, setVoices] = useState<FileRef[]>([])
  const [giveNow, setGiveNow] = useState(false)
  const [sentOn, setSentOn] = useState(ymd())
  const [branch, setBranch] = useState('')
  const inventory = useInventoryConnection()
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState<{ text: string; tone: 'ok' | 'bad' | 'dim' } | null>(null)
  const form = useForm<CaseValues>({ resolver: zodResolver(caseSchema), defaultValues: { kind: 'Warranty', item: '', brand: '', model: '', serial: '', qty: '1', problem: '', customerNote: '', accessories: '', purchaseDate: '', handling: 'undecided', engineerId: '', partnerId: '', docketNo: '', chargeType: 'free', customerCharge: '' } })
  useEffect(() => {
    if (open) {
      form.reset()
      setChecked(null)
      setPhotos([])
      setVoices([])
      setGiveNow(false)
      setSentOn(ymd())
      setCustErr('')
      setBranch('')
      setCustomer(initial ? ({ ...initial, createdAt: '' } as Customer) : null)
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const v = form.watch()
  const handover = v.handling === 'offsite' && !!v.partnerId && giveNow
  const m = useMutation({
    mutationFn: (x: CaseValues) =>
      post<{ id: string; caseNo: number }>('/warranty/cases', {
        ...clean({ kind: x.kind, item: x.item, brand: x.brand, model: x.model, serial: x.serial, problem: x.problem, customerNote: x.customerNote, accessories: x.accessories, purchaseDate: x.purchaseDate, docketNo: x.handling === 'offsite' ? x.docketNo : '' }),
        customerId: customer!.id,
        serviceId: serviceId || undefined,
        qty: Number(x.qty),
        handling: x.handling,
        engineerId: x.handling === 'onsite' && x.engineerId ? x.engineerId : undefined,
        partnerId: x.handling === 'offsite' && x.partnerId ? x.partnerId : undefined,
        giveNow: handover || undefined,
        sentOn: handover ? sentOn : undefined,
        chargeType: x.chargeType,
        customerCharge: x.chargeType === 'paid' && x.customerCharge ? Number(x.customerCharge) : undefined,
        photoIds: photos.map((p) => p.id),
        voiceIds: voices.map((p) => p.id),
        ...branchBody(branch || customer?.branchId || ''),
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
    if (v.handling === 'offsite' && !v.partnerId) return form.setError('partnerId', { message: 'Choose the W&S vendor' })
    form.handleSubmit((x) => m.mutate(x))()
  }
  /** Looks the serial number up in the inventory software and fills the empty product fields. */
  const checkWarranty = async () => {
    const serial = form.getValues('serial').trim()
    setChecked(null)
    if (serial.length < 3) return form.setError('serial', { message: 'Type at least 3 characters of the serial number' })
    form.clearErrors('serial')
    setChecking(true)
    try {
      const r = await get<WarrantyCheck>(`/warehouse/warranty${qs({ code: serial })}`)
      // A scanned QR code's text ("serial,model,…") becomes just the serial number.
      if (r.code && r.code !== serial) form.setValue('serial', r.code.slice(0, 80))
      if (!r.found) return setChecked({ text: 'Not found in the inventory software', tone: 'dim' })
      const fill = (k: 'item' | 'brand' | 'model' | 'purchaseDate', val?: string | null) => val && !form.getValues(k).trim() && form.setValue(k, val, { shouldValidate: k === 'item' })
      const p = r.product
      fill('brand', p.brand?.slice(0, 80))
      fill('model', p.model?.slice(0, 80))
      fill('item', (p.description && p.description.length <= 160 ? p.description : [p.subCategory, p.category].filter(Boolean).join(' ') || p.model)?.slice(0, 160))
      if (r.warranty.start) fill('purchaseDate', ymd(new Date(r.warranty.start)))
      const w = r.warranty
      if (w.state === 'active') form.setValue('kind', 'Warranty')
      if (w.state === 'expired') form.setValue('kind', 'Repair')
      setChecked({
        tone: w.state === 'active' ? 'ok' : w.state === 'expired' ? 'bad' : 'dim',
        text: [WARRANTY_STATE[w.state].label, monthsText(w.months), w.end && `${w.state === 'expired' ? 'ended' : 'ends'} ${fmtDate(w.end)}`, r.customer && `sold to ${r.customer.name}`].filter(Boolean).join(' · '),
      })
    } catch (err) {
      errMsg(err)
    } finally {
      setChecking(false)
    }
  }
  const e = form.formState.errors
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New warranty / service case" description="Pick the customer who gave the product, note what they gave, and (if it goes out now) the W&S vendor it is sent to." className="max-w-2xl" footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} onClick={submit}>Create case</Button></>}>
      <div className="space-y-4">
        <h3 className="text-[12px] font-extrabold uppercase tracking-wider text-accent">1 · Customer</h3>
        <Field label="Customer" error={custErr}>
          {initial ? <div className="rounded-xl border border-line bg-s2 px-3 py-2 text-[13.5px] font-bold">{initial.name}</div> : <CaseCustomerPicker value={customer} onChange={setCustomer} invalid={!!custErr} />}
        </Field>
        <div className="border-t border-line pt-4"><h3 className="text-[12px] font-extrabold uppercase tracking-wider text-accent">2 · Product received</h3></div>
        <Field label="Type"><Segmented label="Type" value={v.kind} onChange={(k) => form.setValue('kind', k)} options={KIND_OPTIONS} /></Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Item" error={e.item?.message}><Input {...form.register('item')} placeholder="e.g. DVR 8 channel, CCTV camera, UPS" /></Field>
          <Field label="Brand"><Input {...form.register('brand')} placeholder="e.g. Hikvision" /></Field>
          <Field label="Model"><Input {...form.register('model')} /></Field>
          {inventory.data?.connected ? (
            <Field label="Serial number" error={e.serial?.message} hint={checked ? <span className={cn(checked.tone === 'ok' && 'text-ok', checked.tone === 'bad' && 'text-bad')}>{checked.text}</span> : 'Check fills the product and purchase date from the inventory software.'}>
              <div className="flex gap-2">
                <Input {...form.register('serial')} />
                <Button variant="secondary" loading={checking} onClick={checkWarranty}><ShieldCheck className="h-4 w-4" /> Check</Button>
              </div>
            </Field>
          ) : (
            <Field label="Serial number"><Input {...form.register('serial')} /></Field>
          )}
          <Field label="Quantity" error={e.qty?.message}><Input {...form.register('qty')} inputMode="numeric" /></Field>
          <Field label="Purchase date"><Input {...form.register('purchaseDate')} type="date" /></Field>
          <BranchField value={branch} onChange={setBranch} />
          <Field label="Problem / note" className="sm:col-span-2"><Textarea {...form.register('problem')} className="min-h-16" placeholder="What is the problem? Accessories given (adapter, cable, box)…" /></Field>
          <Field label="Accessories received" className="sm:col-span-2"><Input {...form.register('accessories')} placeholder="Adaptor, remote, box…" /></Field>
          <Field label="Note for the customer" hint="Shown on the case, e.g. “Brand will replace the board in 7 days”" className="sm:col-span-2"><Input {...form.register('customerNote')} maxLength={500} /></Field>
        </div>
        <Field label="Photos"><PhotoPicker value={photos} onChange={setPhotos} purpose="warranty.photo" max={8} /></Field>
        <Field label="Voice notes">
          <div className="flex flex-wrap items-center gap-2">
            <FileList files={voices} />
            {voices.length > 0 && <Button size="sm" variant="ghost" onClick={() => setVoices([])}>Clear</Button>}
            {voices.length < 5 && <VoiceRecorder purpose="warranty.voice" label="Add voice" onRecorded={(f) => setVoices((x) => [...x, f])} />}
          </div>
        </Field>
        <div className="border-t border-line pt-4"><h3 className="text-[12px] font-extrabold uppercase tracking-wider text-accent">3 · Who takes care of it</h3></div>
        <Field label="Handling" hint={v.handling === 'undecided' ? 'You can choose our engineer or the W&S vendor later from the case.' : undefined}>
          <Segmented label="Handling" value={v.handling} onChange={(h) => form.setValue('handling', h)} options={[{ value: 'undecided', label: 'Keep with us for now' }, { value: 'onsite', label: 'Our engineer (on site)' }, { value: 'offsite', label: 'W&S vendor (off site)' }]} />
        </Field>
        {v.handling === 'onsite' && <EngineerSelect value={v.engineerId} onChange={(id) => form.setValue('engineerId', id)} empty="Choose later" />}
        {v.handling === 'offsite' && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="W&S vendor" error={e.partnerId?.message} className="sm:col-span-2">
              <VendorPicker value={v.partnerId} onChange={(id) => { form.setValue('partnerId', id); form.clearErrors('partnerId') }} invalid={!!e.partnerId} />
            </Field>
            <Field label="Docket / RMA no."><Input {...form.register('docketNo')} /></Field>
            <div className="flex flex-col justify-end">
              <Checkbox checked={giveNow} onChange={setGiveNow} label="Give to vendor now" className="h-10" />
            </div>
            {giveNow && <Field label="Given to vendor on" hint="The case starts as “With vendor”; the return date follows the vendor’s turnaround." className="sm:col-span-2"><Input type="date" value={sentOn} max={ymd()} onChange={(x) => setSentOn(x.target.value)} /></Field>}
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

/** Close a dropdown when clicking outside it. */
function useOutside(open: boolean, setOpen: (o: boolean) => void) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const h = (ev: MouseEvent) => !box.current?.contains(ev.target as Node) && setOpen(false)
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open, setOpen])
  return box
}

const area = (c: { address?: string; city?: string }) => [c.address, c.city].filter(Boolean).join(', ')
const looksLikePhone = (s: string) => /\d{6,}/.test(s.replace(/\s/g, ''))

/** Customer search (name, phone, company or area / address) with an inline "+ New customer". */
function CaseCustomerPicker({ value, onChange, invalid }: { value: Customer | null; onChange: (c: Customer | null) => void; invalid?: boolean }) {
  const can = useCan()
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ name: '', phone: '', address: '', city: '' })
  const box = useOutside(open, setOpen)
  useEffect(() => {
    const t = setTimeout(() => setDq(q), 200)
    return () => clearTimeout(t)
  }, [q])
  const { data, isFetching } = useQuery({ queryKey: ['customers', 'pick', dq], queryFn: () => get<Customer[]>(`/customers/pick${qs({ q: dq })}`), enabled: open })
  const create = useMutation({
    mutationFn: () => post<Customer>('/customers', clean({ name: draft.name.trim(), phone: draft.phone.trim(), address: draft.address.trim(), city: draft.city.trim() })),
    onSuccess: (c) => { toast.success(`${c.name} added`); onChange(c); setAdding(false); setDraft({ name: '', phone: '', address: '', city: '' }) },
    onError: errMsg,
  })
  const set = (k: keyof typeof draft) => (ev: { target: { value: string } }) => setDraft((d) => ({ ...d, [k]: ev.target.value }))
  if (value)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[13.5px]">{value.name}</b>
          <span className="block truncate text-xs text-dim">{[value.phone, area(value)].filter(Boolean).join(' · ') || value.company}</span>
        </div>
        <button type="button" onClick={() => onChange(null)} className="rounded-lg p-1 text-faint hover:bg-hover" aria-label="Change customer"><X className="h-4 w-4" /></button>
      </div>
    )
  if (adding)
    return (
      <div className="rounded-xl border border-line p-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Name"><Input value={draft.name} onChange={set('name')} maxLength={140} autoFocus /></Field>
          <Field label="Phone"><Input value={draft.phone} onChange={set('phone')} inputMode="tel" maxLength={20} /></Field>
          <Field label="Area / address"><Input value={draft.address} onChange={set('address')} maxLength={500} /></Field>
          <Field label="City"><Input value={draft.city} onChange={set('city')} maxLength={80} /></Field>
        </div>
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={() => setAdding(false)}>Back to search</Button>
          <Button size="sm" disabled={!draft.name.trim()} loading={create.isPending} onClick={() => create.mutate()}>Add customer</Button>
        </div>
      </div>
    )
  return (
    <div className="relative" ref={box}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
      <Input value={q} onChange={(ev) => setQ(ev.target.value)} onFocus={() => setOpen(true)} placeholder="Search by name, phone, company or area…" className="pl-9" aria-invalid={invalid} aria-label="Search customer" />
      {open && (
        <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pop">
          {isFetching && !data && <p className="px-3 py-2 text-xs text-faint">Searching…</p>}
          {data?.length === 0 && <p className="px-3 py-2 text-xs text-faint">No customers found</p>}
          {data?.map((c) => (
            <button type="button" key={c.id} onClick={() => { onChange(c); setOpen(false); setQ('') }} className="block w-full rounded-lg px-3 py-2 text-left hover:bg-hover">
              <b className="block truncate text-[13px]">{c.name}</b>
              <span className="block truncate text-xs text-dim">{[c.company, c.phone, area(c)].filter(Boolean).join(' · ')}</span>
            </button>
          ))}
          {can('customers.create') && (
            <button type="button" onClick={() => { setAdding(true); setOpen(false); setDraft((d) => ({ ...d, name: looksLikePhone(q) ? '' : q.trim(), phone: looksLikePhone(q) ? q.trim() : '' })) }} className="flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-left text-[13px] font-bold text-accent hover:bg-hover">
              <Plus className="h-4 w-4" /> New customer
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** Searchable list of active W&S vendors with an inline "+ New vendor". */
export function VendorPicker({ value, onChange, invalid }: { value: string; onChange: (id: string) => void; invalid?: boolean }) {
  const can = useCan()
  const qc = useQueryClient()
  const partners = usePartners()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ name: '', phone: '', handles: '' })
  const box = useOutside(open, setOpen)
  const create = useMutation({
    mutationFn: () => post<Partner>('/warranty/partners', clean({ name: draft.name.trim(), phone: draft.phone.trim(), handles: draft.handles.trim() })),
    onSuccess: async (p) => {
      toast.success(`${p.name} added`)
      await qc.invalidateQueries({ queryKey: ['warranty', 'partners'] })
      onChange(p.id)
      setAdding(false)
      setDraft({ name: '', phone: '', handles: '' })
    },
    onError: errMsg,
  })
  const set = (k: keyof typeof draft) => (ev: { target: { value: string } }) => setDraft((d) => ({ ...d, [k]: ev.target.value }))
  const chosen = partners.data?.find((p) => p.id === value)
  const needle = q.trim().toLowerCase()
  const list = (partners.data || []).filter((p) => p.active && (!needle || [p.name, p.company, p.handles, p.city, p.phone].some((s) => s?.toLowerCase().includes(needle))))
  if (chosen)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[13.5px]">{chosen.name}</b>
          <span className="block truncate text-xs text-dim">{[chosen.phone, chosen.city, chosen.handles && `Handles: ${chosen.handles}`, chosen.turnaroundDays && `${chosen.turnaroundDays}-day turnaround`].filter(Boolean).join(' · ') || chosen.company}</span>
        </div>
        <button type="button" onClick={() => onChange('')} className="rounded-lg p-1 text-faint hover:bg-hover" aria-label="Change W&S vendor"><X className="h-4 w-4" /></button>
      </div>
    )
  if (adding)
    return (
      <div className="rounded-xl border border-line p-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Vendor name"><Input value={draft.name} onChange={set('name')} maxLength={140} autoFocus /></Field>
          <Field label="Phone"><Input value={draft.phone} onChange={set('phone')} inputMode="tel" maxLength={20} /></Field>
          <Field label="Brands / products they repair" className="sm:col-span-2"><Input value={draft.handles} onChange={set('handles')} maxLength={300} /></Field>
        </div>
        <p className="mt-2 text-xs text-faint">GSTIN, address and opening balance can be added later from the W&amp;S vendors list.</p>
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={() => setAdding(false)}>Back to list</Button>
          <Button size="sm" disabled={!draft.name.trim()} loading={create.isPending} onClick={() => create.mutate()}>Add vendor</Button>
        </div>
      </div>
    )
  return (
    <div className="relative" ref={box}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
      <Input value={q} onChange={(ev) => { setQ(ev.target.value); setOpen(true) }} onFocus={() => setOpen(true)} placeholder="Search W&S vendor by name, brand or city…" className="pl-9" aria-invalid={invalid} aria-label="Search W&S vendor" />
      {open && (
        <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pop">
          {partners.isLoading && <p className="px-3 py-2 text-xs text-faint">Loading…</p>}
          {partners.data && !list.length && <p className="px-3 py-2 text-xs text-faint">{partners.data.length ? 'No vendor matches' : 'No W&S vendors yet'}</p>}
          {list.map((p) => (
            <button type="button" key={p.id} onClick={() => { onChange(p.id); setOpen(false); setQ('') }} className="block w-full rounded-lg px-3 py-2 text-left hover:bg-hover">
              <b className="block truncate text-[13px]">{p.name}{p.company ? <span className="font-normal text-dim"> · {p.company}</span> : null}</b>
              <span className="block truncate text-xs text-dim">{[p.handles, p.city, p.holding ? `${p.holding} with them now` : ''].filter(Boolean).join(' · ') || p.phone || '—'}</span>
            </button>
          ))}
          {can('warranty.create') && (
            <button type="button" onClick={() => { setAdding(true); setOpen(false); setDraft((d) => ({ ...d, name: q.trim() })) }} className="flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-left text-[13px] font-bold text-accent hover:bg-hover">
              <Plus className="h-4 w-4" /> New vendor
            </button>
          )}
        </div>
      )}
    </div>
  )
}

const partnerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(140),
  company: z.string().max(140),
  phone: z.string().regex(/^(\+?[0-9\s-]{6,20})?$/, 'Enter a valid phone number'),
  email: z.union([z.literal(''), z.string().email('Enter a valid email')]),
  gstin: z.string().trim().max(15).superRefine((g, c) => {
    const p = g ? gstinProblem(g) : null
    if (p) c.addIssue({ code: 'custom', message: p })
  }),
  legalName: z.string().max(160),
  address: z.string().max(500),
  city: z.string().max(80),
  state: z.string(),
  pincode: z.string().regex(/^([1-9][0-9]{5})?$/, 'Enter a 6-digit pincode'),
  openingBalance: money,
  handles: z.string().max(300),
  turnaroundDays: z.string().regex(/^(\d{1,3})?$/, 'Days'),
  notes: z.string().max(2000),
})
type PartnerValues = z.infer<typeof partnerSchema>

/** Add or edit a W&S vendor. The GSTIN is checked here; the name is looked up only if the server has a GST data provider. */
export function PartnerForm({ open, onOpenChange, partner }: { open: boolean; onOpenChange: (o: boolean) => void; partner?: Partner | null }) {
  const qc = useQueryClient()
  const [active, setActive] = useState(true)
  const [gstNote, setGstNote] = useState('')
  const [fetching, setFetching] = useState(false)
  const form = useForm<PartnerValues>({ resolver: zodResolver(partnerSchema) })
  useEffect(() => {
    if (open) {
      form.reset({
        name: partner?.name || '', company: partner?.company || '', phone: partner?.phone || '', email: partner?.email || '', gstin: partner?.gstin || '', legalName: partner?.legalName || '',
        address: partner?.address || '', city: partner?.city || '', state: partner?.state || '', pincode: partner?.pincode || '',
        openingBalance: partner?.openingBalance ? String(partner.openingBalance / 100) : '', handles: partner?.handles || '', turnaroundDays: partner?.turnaroundDays ? String(partner.turnaroundDays) : '', notes: partner?.notes || '',
      })
      setActive(partner?.active ?? true)
      setGstNote('')
    }
  }, [open, partner]) // eslint-disable-line react-hooks/exhaustive-deps
  const m = useMutation({
    mutationFn: (x: PartnerValues) => {
      const body = { ...x, gstin: x.gstin.toUpperCase(), turnaroundDays: x.turnaroundDays ? Number(x.turnaroundDays) : undefined, openingBalance: Number(x.openingBalance || 0) }
      return partner ? patch<Partner>(`/warranty/partners/${partner.id}`, { ...body, active }) : post<Partner>('/warranty/partners', clean(body))
    },
    onSuccess: () => {
      toast.success(partner ? 'W&S vendor updated' : 'W&S vendor added')
      qc.invalidateQueries({ queryKey: ['warranty'] })
      onOpenChange(false)
    },
    onError: (e) => applyServerErrors(e, form.setError),
  })
  const fetchGst = async () => {
    const g = form.getValues('gstin').trim().toUpperCase()
    setGstNote('')
    const problem = gstinProblem(g)
    if (problem) return form.setError('gstin', { message: problem })
    form.clearErrors('gstin')
    form.setValue('gstin', g)
    if (GST_STATES[g.slice(0, 2)]) form.setValue('state', GST_STATES[g.slice(0, 2)])
    setFetching(true)
    try {
      const r = await get<GstinLookup>(`/warranty/gstin/${g}`)
      if (!r.provider) return setGstNote(`GSTIN is valid (${r.state}). Name lookup needs a GST data provider — fill the rest by hand.`)
      const fill = (k: keyof PartnerValues, val?: string) => val && !form.getValues(k) && form.setValue(k, val)
      form.setValue('legalName', r.legalName || '')
      fill('name', r.tradeName || r.legalName)
      fill('company', r.legalName)
      fill('address', r.address)
      fill('city', r.city)
      fill('pincode', r.pincode)
      setGstNote(`Found: ${r.legalName}${r.status ? ` (${r.status})` : ''}`)
    } catch (err) {
      errMsg(err)
    } finally {
      setFetching(false)
    }
  }
  const e = form.formState.errors
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={partner ? `Edit ${partner.name}` : 'New W&S vendor'} description="Brand service centre or repair vendor." className="max-w-2xl" footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} onClick={form.handleSubmit((x) => m.mutate(x))}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="GSTIN" error={e.gstin?.message} hint={gstNote || 'Fetch checks it and fills the state from its first two digits.'} className="sm:col-span-2">
          <div className="flex gap-2">
            <Input {...form.register('gstin')} maxLength={15} className="uppercase" placeholder="15-character GSTIN" />
            <Button variant="secondary" loading={fetching} onClick={fetchGst}>Fetch</Button>
          </div>
        </Field>
        <Field label="Name" error={e.name?.message}><Input {...form.register('name')} /></Field>
        <Field label="Company"><Input {...form.register('company')} /></Field>
        {!!form.watch('legalName') && <Field label="Legal name (GST)" className="sm:col-span-2"><Input {...form.register('legalName')} readOnly /></Field>}
        <Field label="Phone" error={e.phone?.message}><Input {...form.register('phone')} inputMode="tel" /></Field>
        <Field label="Email" error={e.email?.message}><Input {...form.register('email')} type="email" /></Field>
        <Field label="Brands / products they repair" className="sm:col-span-2"><Input {...form.register('handles')} /></Field>
        <Field label="Address" className="sm:col-span-2"><Input {...form.register('address')} /></Field>
        <Field label="City"><Input {...form.register('city')} /></Field>
        <Field label="State">
          <Select {...form.register('state')}>
            <option value="">Choose…</option>
            {INDIAN_STATES.map((s) => <option key={s}>{s}</option>)}
          </Select>
        </Field>
        <Field label="Pincode" error={e.pincode?.message}><Input {...form.register('pincode')} inputMode="numeric" maxLength={6} /></Field>
        <Field label="Opening balance (we owe, ₹)" hint="Counts in the balance to pay" error={e.openingBalance?.message}><Input {...form.register('openingBalance')} inputMode="decimal" /></Field>
        <Field label="Usual turnaround (days)" hint="Cases with them longer than this are flagged overdue" error={e.turnaroundDays?.message}><Input {...form.register('turnaroundDays')} inputMode="numeric" /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea {...form.register('notes')} className="min-h-14" /></Field>
        {partner && <Checkbox checked={active} onChange={setActive} label="Active (offered for new cases)" />}
      </div>
    </Dialog>
  )
}
