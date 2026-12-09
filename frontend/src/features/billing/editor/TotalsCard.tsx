import type { ChargesTotals } from '@/lib/money'
import type { LineItem, Totals } from '@/lib/types'
import { inr } from '@/lib/utils'
import { Panel } from '@/components/ui/misc'

/** Live totals, computed exactly as the server will (lib/money previewTotals). */
export function TotalsCard({
  lines,
  totals,
  charges,
  chargeLabel,
  bos,
  interState,
  roundOff,
  orgState,
  className,
}: {
  lines: LineItem[]
  totals: Totals
  charges: ChargesTotals
  chargeLabel: string
  bos: boolean
  interState: boolean
  roundOff: boolean
  orgState?: string
  className?: string
}) {
  const lineDiscount = lines.reduce((s, l) => s + ((l.amount || 0) - (l.taxable || 0)), 0)
  const extra = totals.discount - lineDiscount
  const linesTaxable = totals.taxable - charges.amount
  return (
    <Panel title="Totals" className={className}>
      <dl className="space-y-2 text-[13.5px]">
        {lineDiscount > 0 && (
          <>
            <Line k="Items before discount" v={totals.subTotal} />
            <Line k="Item discounts" v={-lineDiscount} />
          </>
        )}
        <Line k={bos ? 'Sub total' : 'Taxable amount'} v={linesTaxable} />
        {charges.amount > 0 && <Line k={chargeLabel.trim() || 'Other charges'} hint={!bos && charges.gstRate ? `GST ${charges.gstRate}%` : undefined} v={charges.amount} />}
        {!bos &&
          (interState ? (
            <Line k="IGST" v={totals.igst} />
          ) : (
            <>
              <Line k="CGST" v={totals.cgst} />
              <Line k="SGST" v={totals.sgst} />
            </>
          ))}
        {extra > 0 && <Line k="Discount on total" v={-extra} />}
        {(roundOff || totals.roundOff !== 0) && <Line k="Round off" v={totals.roundOff} />}
        <div className="flex items-baseline justify-between gap-3 border-t border-line pt-3">
          <dt className="text-base font-extrabold">Total</dt>
          <dd className="text-2xl font-extrabold tabular-nums tracking-tight">{inr(totals.grandTotal, { decimals: true })}</dd>
        </div>
      </dl>
      <p className="mt-3 rounded-xl bg-s2 px-3 py-2 text-xs font-semibold text-dim">
        {bos ? 'Bill of Supply · no GST' : interState ? 'Inter-state · IGST' : `Within ${orgState || 'the state'} · CGST + SGST`}
      </p>
    </Panel>
  )
}

function Line({ k, v, hint }: { k: string; v: number; hint?: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="min-w-0 truncate text-dim">
        {k}
        {hint && <span className="ml-1 text-xs text-faint">· {hint}</span>}
      </dt>
      <dd className="shrink-0 tabular-nums">{v < 0 ? `− ${inr(-v, { decimals: true })}` : inr(v, { decimals: true })}</dd>
    </div>
  )
}
