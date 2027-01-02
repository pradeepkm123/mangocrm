import { Field, Input, Segmented } from '@/components/ui/form'
import { CREDIT_DAYS_HINT, creditDaysText } from '@/lib/credit'

export type Terms = 'credit' | 'advance' | 'on_delivery'

/**
 * How the company pays for one order, chosen on every order: on credit (later, within some days of the vendor's bill,
 * against the credit limit the vendor gives) or in full (before the vendor dispatches, or when the goods arrive; never
 * against the limit). What is left of the limit, and what to do when an order does not fit it, is the Credit card under it
 * (../vendor/CreditRoom.tsx); the server decides in the end.
 */
export function PaymentChoice({ terms, onTerms, days, onDays, vendorName, vendorDays }: {
  terms: Terms
  onTerms: (t: Terms) => void
  days: string
  onDays: (d: string) => void
  vendorName: string
  /** The credit days the vendor itself gives: the placeholder of the days box. */
  vendorDays?: number
}) {
  const onCredit = terms === 'credit'
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="How will you pay for this order?" className="sm:col-span-2">
        <div className="grid gap-2">
          <Segmented
            label="Payment"
            value={onCredit ? 'credit' : 'full'}
            onChange={(v) => onTerms(v === 'credit' ? 'credit' : onCredit ? 'advance' : terms)}
            options={[{ value: 'credit', label: 'On credit' }, { value: 'full', label: 'Full payment' }]}
          />
          <p className="text-[12.5px] text-dim">
            {onCredit
              ? `Pay later: within the days below of the vendor's bill. It counts against the credit limit ${vendorName || 'the vendor'} gives you.`
              : 'Pay the whole amount, never against the credit limit: either before the vendor dispatches, or when the goods arrive.'}
          </p>
        </div>
      </Field>
      {onCredit ? (
        <Field label="Days to pay after the bill" hint={CREDIT_DAYS_HINT}><Input inputMode="numeric" value={days} onChange={(e) => onDays(creditDaysText(e.target.value))} placeholder={creditDaysText(vendorDays || 0)} /></Field>
      ) : (
        <Field label="When is it paid?" hint={terms === 'advance' ? 'In full before the vendor dispatches: use Pay on the order.' : 'In full when the goods arrive.'}>
          <Segmented label="When it is paid" value={terms} onChange={onTerms} options={[{ value: 'advance', label: 'Advance' }, { value: 'on_delivery', label: 'On delivery' }]} />
        </Field>
      )}
    </div>
  )
}
