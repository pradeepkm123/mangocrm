import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { DocType } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Field, Input, Textarea } from '@/components/ui/form'
import { DISPATCH_FIELDS, DISPATCH_KEYS, hasDispatch, type DispatchForm, type DispatchKey } from './dispatch'

/**
 * On a phone with the keyboard up the editor's bar (Total, Save) and the bottom menu cover the lower part of what is left of the screen: a box
 * that takes focus is scrolled clear of them (about 11 rem from the bottom edge) and not left hidden under them.
 */
const KEEP_CLEAR = 'scroll-mb-44'

/** Plain-words help under each box: what to type, and what is printed when it is left empty. */
function hintFor(key: DispatchKey, type: DocType, hasDefault: boolean): string | undefined {
  const invoice = type === 'invoice'
  switch (key) {
    case 'deliveryNote':
      return invoice ? 'Usually the challan number. Empty = the challan this invoice was made from, if there is one.' : 'Usually the challan number.'
    case 'paymentTerms':
      return invoice ? 'Empty = the days to pay worked out from the due date, like “30 Days” (“Immediate” when it is due the same day).' : undefined
    case 'referenceDate':
      return 'The date of the Reference typed above, for example the date of a purchase order.'
    case 'otherReferences':
      return type === 'credit_note' ? 'Any other reference. Empty = “Against” the invoice this credit note is for.' : 'Any other number or note to print, for example a quotation number.'
    case 'buyerOrderNo':
      return 'The customer’s purchase order number.'
    case 'buyerOrderDate':
      return 'The date on the customer’s order.'
    case 'dispatchDocNo':
      return 'The lorry receipt, docket or courier number.'
    case 'deliveryNoteDate':
      return invoice ? 'Empty = the date of that challan.' : undefined
    case 'dispatchedThrough':
      return type === 'credit_note' ? 'The transporter or courier.' : 'The transporter or courier. Empty = the vehicle number from Delivery.'
    case 'destination':
      return 'The place the goods are going to.'
    case 'termsOfDelivery':
      return invoice && hasDefault ? 'Starts from the default in Billing → Settings; change it for this invoice only.' : 'Printed in the large box under the details. You can set a default for new invoices in Billing → Settings.'
    default:
      return undefined
  }
}

/**
 * "Dispatch and reference details": the boxes of the tax invoice's grid that a document has no other field for (Delivery Note, Buyer's
 * Order No., Dispatch Doc No., Destination, Terms of Delivery ...), in the order and with the words the grid prints. Closed unless a box
 * has a value (it opens by itself when a saved document's values arrive); a box left empty prints empty or what the document already knows.
 */
export function DispatchPanel({ value, onChange, type, hasDefault, className }: { value: DispatchForm; onChange: (p: Partial<DispatchForm>) => void; type: DocType; hasDefault: boolean; className?: string }) {
  const bodyId = useId()
  const filled = hasDispatch(value)
  const [open, setOpen] = useState(filled)
  // A saved document arrives after the first paint: open for its values (the first time there are any), and never close under someone who is typing.
  const [seen, setSeen] = useState(filled)
  if (filled && !seen) {
    setSeen(true)
    setOpen(true)
  }
  const count = DISPATCH_KEYS.filter((k) => value[k].trim()).length
  return (
    <section aria-label="Dispatch and reference details" className={cn('rounded-panel border border-card-line bg-surface shadow-panel', className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-14 w-full items-center gap-3 rounded-panel px-5 py-3 text-left outline-none transition hover:bg-hover focus-visible:ring-4 focus-visible:ring-[var(--ring)] md:px-6"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-[17px] font-extrabold tracking-tight">Dispatch and reference details</span>
          <span className="block text-[12.5px] text-dim">Buyer’s order, dispatch document, destination and terms of delivery: printed in the boxes at the top of the tax invoice. Optional.</span>
        </span>
        {count > 0 && <span className="shrink-0 rounded-lg bg-tint px-2.5 py-0.5 text-[11.5px] font-bold text-accent">{count} filled</span>}
        <ChevronDown className={cn('h-5 w-5 shrink-0 text-faint transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div id={bodyId} className="grid gap-3 border-t border-line px-5 pb-5 pt-4 sm:grid-cols-2 md:px-6 md:pb-6">
          {DISPATCH_FIELDS.map((f) => (
            <Field key={f.key} label={f.label} hint={hintFor(f.key, type, hasDefault)} className={f.kind === 'area' ? 'sm:col-span-2' : undefined}>
              {f.kind === 'area' ? (
                <Textarea className={cn('min-h-16', KEEP_CLEAR)} rows={2} maxLength={f.max} value={value[f.key]} onChange={(e) => onChange({ [f.key]: e.target.value })} />
              ) : (
                <Input className={KEEP_CLEAR} type={f.kind === 'date' ? 'date' : 'text'} maxLength={f.max} value={value[f.key]} onChange={(e) => onChange({ [f.key]: e.target.value })} />
              )}
            </Field>
          ))}
        </div>
      )}
    </section>
  )
}
