import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Download, FilePlus2, FileText, Pencil, Printer } from 'lucide-react'
import { Button, buttonClass } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/misc'
import { errMsg } from '@/features/shared'
import { openPdf } from '@/features/billing/kit'
import { usePortalCan } from '../ui'
import type { Shipment } from '../dispatch'
import { invoicePage, savePdf, useHasGstin, vendorPdfPath } from './api'

// 44 px high on a phone (a thumb), 36 px from 640 px up: the shared small button is 32 px there, and a tablet is touched.
const small = cn(buttonClass({ variant: 'secondary', size: 'sm' }), 'h-11 sm:h-9')

/**
 * The "Invoice" line of a dispatch card (vendor side): what can be done with the tax invoice of this dispatch.
 *  - none yet: Make the invoice;
 *  - a file uploaded with the dispatch (today's way): the file stays, and Make it in the tax-invoice format while the company has not billed it;
 *  - made here: View, Print, Download PDF, and Edit while the company has not billed it.
 * The number, date and amount are already printed by the card's own invoice line (ShipmentDocs). Every button goes to a route that exists.
 */
export function InvoiceBlock({ orderId, s }: { orderId: string; s: Shipment }) {
  const can = usePortalCan()
  const hasGstin = useHasGstin()
  const [saving, setSaving] = useState(false)
  const inv = s.invoice
  const page = invoicePage.vendor(orderId, s.id)
  const canManage = can('orders.manage')
  const hasLines = s.lines.length > 0
  const made = Boolean(inv?.made)
  const fileOnly = Boolean(inv) && !made

  if (made && inv) {
    const no = inv.number
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label={`Tax invoice ${no}`}>
        <Badge tone="accent"><FileText className="h-3.5 w-3.5" aria-hidden /> Tax invoice</Badge>
        <Link to={page} className={small} aria-label={`View invoice ${no}`}>View</Link>
        <Button size="sm" variant="secondary" className="h-11 sm:h-9" onClick={() => void openPdf(vendorPdfPath(orderId, s.id))} aria-label={`Print invoice ${no}`}>
          <Printer className="h-4 w-4" aria-hidden /> Print
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="h-11 sm:h-9"
          loading={saving}
          aria-label={`Download PDF of invoice ${no}`}
          onClick={async () => {
            setSaving(true)
            try {
              await savePdf(vendorPdfPath(orderId, s.id), 'Invoice.pdf')
            } catch (e) {
              errMsg(e)
            } finally {
              setSaving(false)
            }
          }}
        >
          {!saving && <Download className="h-4 w-4" aria-hidden />} Download PDF
        </Button>
        {inv.editable && canManage && (
          <Link to={`${page}?edit=1`} className={small} aria-label={`Edit invoice ${no}`}>
            <Pencil className="h-4 w-4" aria-hidden /> Edit
          </Link>
        )}
      </div>
    )
  }

  // Nothing to offer: the login may not make invoices, or the company already billed the file, or nothing was listed in the dispatch.
  if (!canManage || (fileOnly && !inv?.editable)) return null
  if (!hasLines) return <p className="mt-2 text-xs text-dim">No tax invoice can be made for this dispatch here: it does not list its items.</p>
  if (hasGstin === false) return <p className="mt-2 text-xs text-dim">To make a tax invoice here, ask the company to save your GSTIN.</p>
  return (
    <div className="mt-2">
      <Link to={page} className={small} aria-label={fileOnly ? 'Make it in the tax-invoice format' : `Make the invoice for the dispatch by ${s.carrier}`}>
        <FilePlus2 className="h-4 w-4" aria-hidden /> {fileOnly ? 'Make it in the tax-invoice format' : 'Make the invoice'}
      </Link>
    </div>
  )
}
