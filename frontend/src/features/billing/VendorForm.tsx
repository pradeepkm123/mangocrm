import { useEffect, useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { X } from 'lucide-react'
import { ApiError, get, patch, post } from '@/lib/api'
import { toRupees } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea, Checkbox } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { refreshBilling, rupeeInput, signedInput } from './kit'
import type { Vendor } from './types'
import type { VendorProfile } from './vendor/types'

const blank = {
  name: '', company: '', contactPerson: '', phone: '', email: '', gstin: '', pan: '', address: '', city: '', state: '', openingBalance: '', creditDays: '', creditLimit: '', warrantyMonths: '', notes: '',
  holder: '', accountNo: '', ifsc: '', bankName: '', branch: '', upiId: '',
}
type Form = typeof blank
const BANK_KEYS = ['holder', 'accountNo', 'ifsc', 'bankName', 'branch', 'upiId'] as const

/**
 * Create / edit a vendor (supplier): contact, GSTIN and PAN (characters 3 to 12 of the GSTIN), credit,
 * the brands it supplies (spelt as the products' brands) and its bank account. The account number is
 * never sent back whole: left blank on an edit, the saved one stays. Its standing (active, on hold,
 * blocked) is set on the vendor's page.
 */
export function VendorForm({ vendor, open, onOpenChange, onSaved }: { vendor: VendorProfile | null; open: boolean; onOpenChange: (o: boolean) => void; onSaved?: (v: Vendor) => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const listId = useId()
  const [v, setV] = useState<Form>(blank)
  const [brands, setBrands] = useState<string[]>([])
  const [brand, setBrand] = useState('')
  const [bankTouched, setBankTouched] = useState(false)
  const [removeBank, setRemoveBank] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  // Every message about the bank details (the server groups them under one key), shown together.
  const [bankErrors, setBankErrors] = useState<string[]>([])
  const bankErrId = useId()
  // A vendor with portal access decides its own credit limit (backend procure/credit.js).
  const credit = useQuery({
    queryKey: ['billing', 'vendor-credit', vendor?.id],
    queryFn: () => get<{ portal: boolean }>(`/procure/vendors/${vendor!.id}/credit`),
    enabled: open && !!vendor,
  })
  // The brands the products carry, offered as the vendor's brands are typed.
  const known = useQuery({ queryKey: ['billing', 'vendors', 'brands'], queryFn: () => get<string[]>('/billing/vendors/brands'), enabled: open && can('vendors.view'), staleTime: 60_000 })
  const locked = !!vendor && !!credit.data?.portal
  const saved = vendor?.bank || null
  useEffect(() => {
    if (!open) return
    setErrors({})
    setBankErrors([])
    setBrand('')
    setBankTouched(false)
    setRemoveBank(false)
    setBrands(vendor?.brands || [])
    setV(
      vendor
        ? {
            name: vendor.name,
            company: vendor.company || '',
            contactPerson: vendor.contactPerson || '',
            phone: vendor.phone || '',
            email: vendor.email || '',
            gstin: vendor.gstin || '',
            pan: vendor.pan || '',
            address: vendor.address || '',
            city: vendor.city || '',
            state: vendor.state || '',
            openingBalance: vendor.openingBalance ? toRupees(vendor.openingBalance) : '',
            creditDays: vendor.creditDays ? String(vendor.creditDays) : '',
            creditLimit: vendor.creditLimit ? toRupees(vendor.creditLimit) : '',
            warrantyMonths: vendor.warrantyMonths != null ? String(vendor.warrantyMonths) : '',
            notes: vendor.notes || '',
            holder: vendor.bank?.holder || '',
            accountNo: '',
            ifsc: vendor.bank?.ifsc || '',
            bankName: vendor.bank?.bankName || '',
            branch: vendor.bank?.branch || '',
            upiId: vendor.bank?.upiId || '',
          }
        : blank,
    )
  }, [open, vendor])
  const addBrand = (raw: string) => {
    const b = raw.trim()
    if (!b) return
    const match = (known.data || []).find((k) => k.toLowerCase() === b.toLowerCase()) || b
    if (!brands.some((x) => x.toLowerCase() === match.toLowerCase())) setBrands([...brands, match])
    setBrand('')
  }
  /** The bank details to send: only when changed (null removes them; a blank number keeps the saved one). */
  const bankBody = () => {
    if (removeBank) return null
    if (!bankTouched) return undefined
    if (!saved && BANK_KEYS.every((k) => !v[k].trim())) return undefined
    return { holder: v.holder.trim(), accountNo: v.accountNo.trim() || undefined, ifsc: v.ifsc.trim(), bankName: v.bankName.trim(), branch: v.branch.trim(), upiId: v.upiId.trim() }
  }
  const m = useMutation({
    mutationFn: () => {
      const { holder: _h, accountNo: _a, ifsc: _i, bankName: _b, branch: _br, upiId: _u, pan, ...rest } = v
      const nextBrands = brand.trim() ? [...brands, brand.trim()] : brands
      // A vendor read without these fields (an older screen's) keeps what it has unless they are typed here.
      const keeps = (field: 'pan' | 'brands', empty: boolean) => Boolean(vendor) && vendor![field] === undefined && empty
      const body = {
        ...rest,
        pan: keeps('pan', !pan) ? undefined : pan,
        openingBalance: v.openingBalance === '' ? 0 : Number(v.openingBalance),
        creditDays: Number(v.creditDays || 0),
        creditLimit: Number(v.creditLimit || 0),
        warrantyMonths: v.warrantyMonths === '' ? null : Number(v.warrantyMonths),
        brands: keeps('brands', !nextBrands.length) ? undefined : nextBrands,
        bank: bankBody(),
      }
      return vendor ? patch<Vendor>(`/billing/vendors/${vendor.id}`, body) : post<Vendor>('/billing/vendors', body)
    },
    onSuccess: (s) => {
      toast.success(`Vendor ${s.name} saved`)
      refreshBilling(qc)
      onSaved?.(s)
      onOpenChange(false)
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        setErrors(e.fieldErrors())
        const bank = e.details?.fieldErrors?.bank
        const list = bank === undefined ? [] : Array.isArray(bank) ? bank : [String(bank)]
        setBankErrors(list)
        // Only the bank section is wrong: it has no highlighted box, so say where to look instead.
        if (list.length && Object.keys(e.fieldErrors()).every((k) => k === 'bank')) {
          toast.error('Please check the bank details')
          return
        }
      }
      errMsg(e)
    },
  })
  const s = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value })
  const b = (k: (typeof BANK_KEYS)[number], up = false) => (e: React.ChangeEvent<HTMLInputElement>) => { setBankTouched(true); setV({ ...v, [k]: up ? e.target.value.toUpperCase() : e.target.value }) }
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
        <Field label="PAN" error={errors.pan} hint={v.gstin.length === 15 ? `With this GSTIN: ${v.gstin.slice(2, 12)}` : 'Like ABCDE1234F; characters 3 to 12 of the GSTIN'}>
          <Input value={v.pan} onChange={(e) => setV({ ...v, pan: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} maxLength={10} />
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
        <Field label="Brands it supplies" error={errors.brands} hint="Spelt as your products' brands; vendors with a request's brands are listed first when asking for quotes" className="sm:col-span-2">
          <div className="grid gap-2">
            {brands.length > 0 && (
              <span className="flex flex-wrap gap-1.5">
                {brands.map((x) => (
                  <span key={x} className="inline-flex items-center gap-1 rounded-lg bg-tint px-2 py-0.5 text-[12.5px] font-bold text-accent">
                    {x}
                    <button type="button" aria-label={`Remove ${x}`} className="rounded hover:bg-hover" onClick={() => setBrands(brands.filter((y) => y !== x))}><X className="h-3.5 w-3.5" /></button>
                  </span>
                ))}
              </span>
            )}
            <span className="flex gap-2">
              <Input
                list={listId}
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addBrand(brand) } }}
                placeholder="Type a brand and press Enter"
                maxLength={80}
                aria-label="Add a brand"
              />
              <Button variant="secondary" disabled={!brand.trim()} onClick={() => addBrand(brand)}>Add</Button>
            </span>
            <datalist id={listId}>{(known.data || []).filter((k) => !brands.includes(k)).map((k) => <option key={k} value={k} />)}</datalist>
          </div>
        </Field>
        <fieldset className="grid gap-3 rounded-xl border border-line p-3 sm:col-span-2 sm:grid-cols-2" aria-describedby={`${listId}-bank`}>
          <legend className="px-1 text-[13px] font-extrabold">Bank account</legend>
          <p id={`${listId}-bank`} className="text-xs text-dim sm:col-span-2">
            The account number is kept encrypted and shown as its last four digits. A change is told to the Super Admins and the staff who pay vendors.
          </p>
          {removeBank ? (
            <p className="text-[13px] sm:col-span-2">The bank details are removed when you save.</p>
          ) : (
            <>
              <Field label="Account holder">
                <Input value={v.holder} onChange={b('holder')} maxLength={120} autoComplete="off" />
              </Field>
              <Field label="Account number" hint={saved ? `${saved.accountMasked} saved: leave blank to keep it` : '9 to 18 digits'}>
                <Input inputMode="numeric" aria-describedby={bankErrors.length ? bankErrId : undefined} value={v.accountNo} onChange={(e) => { setBankTouched(true); setV({ ...v, accountNo: e.target.value.replace(/[^0-9 ]/g, '').slice(0, 22) }) }} autoComplete="off" />
              </Field>
              <Field label="IFSC" hint="Like HDFC0001234">
                <Input aria-describedby={bankErrors.length ? bankErrId : undefined} value={v.ifsc} onChange={b('ifsc', true)} maxLength={11} autoComplete="off" />
              </Field>
              <Field label="Bank">
                <Input value={v.bankName} onChange={b('bankName')} maxLength={80} />
              </Field>
              <Field label="Branch">
                <Input value={v.branch} onChange={b('branch')} maxLength={120} />
              </Field>
              <Field label="UPI ID (optional)">
                <Input aria-describedby={bankErrors.length ? bankErrId : undefined} value={v.upiId} onChange={b('upiId')} maxLength={120} placeholder="name@bank" autoComplete="off" />
              </Field>
            </>
          )}
          {bankErrors.length > 0 && (
            <div id={bankErrId} role="alert" className="grid gap-0.5 text-[12.5px] font-semibold text-bad sm:col-span-2">
              {bankErrors.map((m) => <p key={m}>{m}</p>)}
            </div>
          )}
          {saved && <Checkbox className="sm:col-span-2" checked={removeBank} onChange={setRemoveBank} label="Remove the bank details" />}
        </fieldset>
      </div>
    </Dialog>
  )
}
