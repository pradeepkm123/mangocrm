import { Field, Input, Textarea } from '@/components/ui/form'
import type { Address } from './types'

/** Where a gift goes: who receives it, a phone for the courier, the address and PIN code. */
export const addressReady = (a: Address) => (a.name || '').trim().length >= 2 && (a.phone || '').trim().length >= 6 && (a.address || '').trim().length >= 5 && (!a.pincode || /^\d{6}$/.test(a.pincode.trim()))

export const addressBody = (a: Address) => ({
  name: (a.name || '').trim(), phone: (a.phone || '').trim(), address: (a.address || '').trim(),
  city: (a.city || '').trim(), state: (a.state || '').trim(), pincode: (a.pincode || '').trim(),
})

export function AddressFields({ value, onChange }: { value: Address; onChange: (a: Address) => void }) {
  const set = (p: Partial<Address>) => onChange({ ...value, ...p })
  const pinBad = !!value.pincode && !/^\d{6}$/.test(value.pincode.trim())
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      <Field label="Receiver"><Input value={value.name || ''} onChange={(e) => set({ name: e.target.value })} maxLength={120} autoComplete="name" /></Field>
      <Field label="Phone"><Input value={value.phone || ''} onChange={(e) => set({ phone: e.target.value })} maxLength={20} inputMode="tel" autoComplete="tel" /></Field>
      <Field label="Address" className="sm:col-span-2"><Textarea value={value.address || ''} onChange={(e) => set({ address: e.target.value })} maxLength={500} rows={2} autoComplete="street-address" /></Field>
      <Field label="City"><Input value={value.city || ''} onChange={(e) => set({ city: e.target.value })} maxLength={80} /></Field>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="State"><Input value={value.state || ''} onChange={(e) => set({ state: e.target.value })} maxLength={80} /></Field>
        <Field label="PIN code" error={pinBad ? '6 digits' : undefined}><Input value={value.pincode || ''} onChange={(e) => set({ pincode: e.target.value })} maxLength={6} inputMode="numeric" autoComplete="postal-code" /></Field>
      </div>
    </div>
  )
}

export const addressLine = (a: Address) => [a.name, a.phone, a.address, [a.city, a.state].filter(Boolean).join(', '), a.pincode].filter(Boolean).join(' · ')
