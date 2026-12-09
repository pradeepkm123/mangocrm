import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { MapPin, Pencil, Phone, UserPlus, X } from 'lucide-react'
import { api, get, qs } from '@/lib/api'
import type { Customer, DocType, Page } from '@/lib/types'
import { fmtDate, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Avatar, Panel } from '@/components/ui/misc'
import { CustomerForm } from '../../customers/CustomerForm'
import { CustomerPicker, errMsg } from '../../shared'
import { money } from '../kit'
import type { BDoc } from '../types'

/** "Bill to": pick a customer, see their phone and address, edit their details or add a new one. */
export function CustomerCard({
  customer,
  onChange,
  onUpdated,
  type,
  editing,
  invalid,
  againstId,
  onAgainst,
  againstDoc,
  lockedAgainst,
}: {
  customer: Customer | null
  /** A different customer (or none) was chosen. */
  onChange: (c: Customer | null) => void
  /** The same customer's details were edited. */
  onUpdated: (c: Customer) => void
  type: DocType
  editing: boolean
  invalid: boolean
  againstId: string
  onAgainst: (d: BDoc | null) => void
  /** The invoice a credit note is raised against (when already known). */
  againstDoc?: BDoc | null
  /** Credit note opened from an invoice: the invoice cannot be changed here. */
  lockedAgainst?: { number: string } | null
}) {
  const can = useCan()
  const qc = useQueryClient()
  const [form, setForm] = useState<{ open: boolean; customer?: Customer }>({ open: false })
  const [loading, setLoading] = useState(false)
  const invoices = useQuery({
    queryKey: ['billing', 'docs', 'against', customer?.id],
    queryFn: () => api<Page<BDoc>>(`/billing/docs${qs({ type: 'invoice', customerId: customer!.id, limit: 50 })}`),
    enabled: type === 'credit_note' && !!customer?.id && !editing && !lockedAgainst,
  })
  const openDetails = async () => {
    if (!customer) return
    setLoading(true)
    try {
      // The full record, so saving the form does not blank fields the document does not carry.
      const full = await qc.fetchQuery({ queryKey: ['customer-lite', customer.id], queryFn: () => get<Customer>(`/customers/${customer.id}`) })
      setForm({ open: true, customer: full })
    } catch (e) {
      errMsg(e)
    } finally {
      setLoading(false)
    }
  }
  const place = customer ? [customer.address, customer.city, customer.state].filter(Boolean).join(', ') : ''
  const pickable = (invoices.data?.data || []).filter((d) => d.status !== 'Cancelled' && d.status !== 'Draft')
  const shown = againstDoc || pickable.find((d) => d.id === againstId)

  return (
    <Panel
      title="Bill to"
      actions={
        !customer && can('customers.create') ? (
          <Button size="sm" variant="soft" onClick={() => setForm({ open: true })}>
            <UserPlus className="h-4 w-4" /> New customer
          </Button>
        ) : undefined
      }
    >
      {customer ? (
        <div className="rounded-2xl border border-line bg-s2 p-3">
          <div className="flex items-start gap-3">
            <Avatar name={customer.name} />
            <div className="min-w-0 flex-1">
              <b className="block truncate text-[14px]">{customer.name}</b>
              {customer.company && <span className="block truncate text-xs text-dim">{customer.company}</span>}
            </div>
            {!lockedAgainst && (
              <button type="button" onClick={() => onChange(null)} className="rounded-lg p-1.5 text-faint hover:bg-hover hover:text-fg" aria-label="Remove customer">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="mt-2 space-y-1 text-[13px] text-dim">
            {customer.phone && (
              <p className="flex items-center gap-2">
                <Phone className="h-3.5 w-3.5 shrink-0 text-faint" /> <span className="truncate">{customer.phone}</span>
              </p>
            )}
            {place && (
              <p className="flex items-start gap-2">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" /> <span className="min-w-0 break-words">Ship to: {place}</span>
              </p>
            )}
            {customer.gstin ? <p className="text-xs font-bold text-fg">GSTIN {customer.gstin}</p> : type === 'invoice' ? <p className="text-xs text-warn">No GSTIN on this customer — this will be a B2C invoice.</p> : null}
          </div>
          {can('customers.edit') && (
            <Button size="sm" variant="ghost" className="-ml-2 mt-1" loading={loading} onClick={openDetails}>
              <Pencil className="h-3.5 w-3.5" /> Details
            </Button>
          )}
        </div>
      ) : (
        <>
          <CustomerPicker value={null} onChange={onChange} invalid={invalid} placeholder="Select customer — search by name, phone or company" />
          {invalid && <p className="mt-1 text-xs font-semibold text-bad">Select a customer</p>}
        </>
      )}

      {type === 'credit_note' && customer && (
        <Field label="Against invoice" className="mt-4" hint={shown ? `Invoice total ${money(shown.totals.grandTotal)} · balance ${money(shown.balance)}` : 'Optional. Linking reduces that invoice’s balance.'}>
          {editing || lockedAgainst ? (
            <Input readOnly value={lockedAgainst?.number || 'Not linked'} />
          ) : (
            <Select value={againstId} onChange={(e) => onAgainst(pickable.find((d) => d.id === e.target.value) || null)}>
              <option value="">Not linked to an invoice</option>
              {pickable.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.number} · {fmtDate(d.date)} · {inr(d.totals.grandTotal)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}

      <CustomerForm
        open={form.open}
        onOpenChange={(o) => setForm((f) => ({ ...f, open: o }))}
        customer={form.customer}
        onSaved={(c) => (form.customer ? onUpdated(c) : onChange(c))}
      />
    </Panel>
  )
}
