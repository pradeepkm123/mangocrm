import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Download, Pencil, Printer } from 'lucide-react'
import { get } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { Button, buttonClass } from '@/components/ui/button'
import { Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '@/features/shared'
import { openPdf } from '@/features/billing/kit'
import { SupplierInvoice } from '@/features/billing/supplier/SupplierInvoice'
import type { InvoiceSheet } from '@/features/billing/supplier/types'
import { usePortalCan } from '../ui'
import type { Shipment } from '../dispatch'
import { invoicePage, savePdf, usePartnerInvoice, useVendorInvoice, vendorInvoiceKey, vendorPdfPath, type VendorInvoiceView } from './api'
import { VendorInvoiceEditor } from './VendorInvoiceEditor'

/**
 * The tax invoice on screen, in the supplier format, for the three places it is opened from:
 *   vendor    /portal/orders/:orderId/dispatches/:shipmentId/invoice   the vendor's own invoice of a dispatch: the paper, Print, Download PDF, and Edit
 *                                                                      (or the form to make it) while the company has not billed it
 *   transfer  /portal/invoice/transfer/:id                             the company's invoice of a sale to a distributor or dealer, as that partner sees it
 *   bill      /portal/invoice/bill/:id                                 the same for a bill (or credit note) of the company to this partner
 * The paper is the server's sheet drawn as it is (nothing is worked out here). Print opens the server's PDF, so the printed pages are the
 * PDF's own; Download PDF saves it.
 */

const TITLE: Record<InvoiceSheet['title'], string> = { 'TAX INVOICE': 'Tax invoice', 'BILL OF SUPPLY': 'Bill of supply', 'CREDIT NOTE': 'Credit note', 'DELIVERY CHALLAN': 'Delivery challan' }

/** Print (opens the PDF) and Download PDF for one server PDF. */
function PdfButtons({ pdf, label }: { pdf: string; label: string }) {
  const [saving, setSaving] = useState(false)
  return (
    <>
      <Button variant="secondary" className="h-11 sm:h-10" onClick={() => void openPdf(pdf)} title="Opens the PDF to print, so the printed pages are the PDF’s pages" aria-label={`Print ${label}`}>
        <Printer className="h-4 w-4" aria-hidden /> Print
      </Button>
      <Button
        variant="secondary"
        className="h-11 sm:h-10"
        loading={saving}
        aria-label={`Download PDF of ${label}`}
        onClick={async () => {
          setSaving(true)
          try {
            await savePdf(pdf, 'Invoice.pdf')
          } catch (e) {
            errMsg(e)
          } finally {
            setSaving(false)
          }
        }}
      >
        {!saving && <Download className="h-4 w-4" aria-hidden />} Download PDF
      </Button>
    </>
  )
}

const BACK = 'mb-3 mt-2 inline-flex min-h-9 items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent'

/** A link back to the order: tall enough to touch (the shared Back link of the portal is a line of text). */
function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className={BACK}>
      <ArrowLeft className="h-4 w-4" aria-hidden /> {children}
    </Link>
  )
}

/** A Back that returns to where the person came from, else to `fallback`. */
function BackTo({ fallback, children }: { fallback: string; children: ReactNode }) {
  const navigate = useNavigate()
  const canGoBack = (window.history.state as { idx?: number } | null)?.idx ? true : false
  return (
    <button type="button" onClick={() => (canGoBack ? navigate(-1) : navigate(fallback))} className={BACK}>
      <ArrowLeft className="h-4 w-4" aria-hidden /> {children}
    </button>
  )
}

/** The copy of the company's invoice that a distributor or a dealer opens (a sale, or a bill). */
function PartnerInvoicePage({ kind, id }: { kind: 'transfer' | 'bill'; id: string }) {
  const q = usePartnerInvoice(kind, id)
  const back = kind === 'transfer' ? '/portal/buying' : '/portal/money'
  if (q.error) return <div className="page-in"><BackTo fallback={back}>Back</BackTo><ErrorState error={q.error} onRetry={q.refetch} /></div>
  if (!q.data) return <SkeletonRows rows={8} />
  const { sheet, pdf } = q.data
  const name = `${TITLE[sheet.title] ?? 'Invoice'} ${sheet.meta.number}`.trim()
  return (
    <div className="page-in">
      <BackTo fallback={back}>Back</BackTo>
      <PageHeader kicker="Tax invoice" title={name} subtitle={`From ${sheet.seller.name}`} actions={<PdfButtons pdf={pdf} label={name} />} />
      <SupplierInvoice sheet={sheet} />
    </div>
  )
}

type OrderLite = { id: string; number: string; shipments: Shipment[] }

/** The vendor's own invoice of one dispatch: the paper, or the form to make or change it. */
function VendorInvoicePage({ orderId, shipmentId }: { orderId: string; shipmentId: string }) {
  const can = usePortalCan()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [sp] = useSearchParams()
  const [gen, setGen] = useState(0)
  const q = useVendorInvoice(orderId, shipmentId)
  // The order, for its number and the dispatch's courier; it is the same read the order page makes.
  const order = useQuery({ queryKey: ['portal', 'order', orderId], queryFn: () => get<OrderLite>(`/portal/vendor/orders/${orderId}`) })
  const back = `/portal/orders/${orderId}`
  if (q.error) return <div className="page-in"><BackLink to={back}>Order</BackLink><ErrorState error={q.error} onRetry={q.refetch} /></div>
  if (!q.data) return <SkeletonRows rows={8} />
  const view = q.data
  const shipment = order.data?.shipments.find((s) => s.id === shipmentId)
  const orderNo = order.data?.number
  const where = [orderNo && `For order ${orderNo}`, shipment && `dispatched by ${shipment.carrier}${shipment.dispatchedOn ? ` on ${fmtDate(shipment.dispatchedOn)}` : ''}`].filter(Boolean).join(', ')
  const canManage = can('orders.manage')
  const billed = shipment?.invoice?.billed ?? view.blockers.some((b) => /already billed/i.test(b))
  const editable = view.invoice?.editable ?? view.blockers.length === 0
  const wantsEdit = sp.get('edit') === '1'
  const viewPath = invoicePage.vendor(orderId, shipmentId)

  const done = (v: VendorInvoiceView) => {
    qc.setQueryData(vendorInvoiceKey(orderId, shipmentId), v)
    void qc.invalidateQueries({ queryKey: ['portal', 'order', orderId] })
    void qc.invalidateQueries({ queryKey: ['portal', 'orders'] })
    navigate(viewPath, { replace: true })
  }
  const reload = () => {
    setGen((g) => g + 1)
    void qc.invalidateQueries({ queryKey: ['portal', 'order', orderId] })
    void q.refetch()
  }
  const backLink = <BackLink to={back}>{orderNo ? `Order ${orderNo}` : 'Order'}</BackLink>

  // 1. The form: to make the invoice, or to change one that is made and not yet billed.
  const making = view.state !== 'made'
  if (canManage && editable && (making || wantsEdit)) {
    return (
      <div className="page-in">
        {backLink}
        <PageHeader kicker="Tax invoice" title={making ? 'Make the invoice' : `Change invoice ${view.invoice?.number ?? ''}`} subtitle={where} />
        <VendorInvoiceEditor
          key={`${view.state}-${view.invoice?.rev ?? 0}-${gen}`}
          orderId={orderId}
          shipmentId={shipmentId}
          view={view}
          onDone={done}
          onCancel={() => (making ? navigate(back) : navigate(viewPath))}
          onReload={reload}
        />
      </div>
    )
  }

  // 2. Not made, and not possible now: say why, in the server's words.
  if (making) {
    return (
      <div className="page-in">
        {backLink}
        <PageHeader kicker="Tax invoice" title="Make the invoice" subtitle={where} />
        {view.blockers.length ? (
          <Panel title="The invoice cannot be made yet">
            <ul className="list-disc space-y-1.5 pl-5 text-[13.5px]">
              {view.blockers.map((b) => <li key={b}>{b}</li>)}
            </ul>
          </Panel>
        ) : (
          <Empty title="No invoice has been made for this dispatch">Your role can see orders but not change them. Ask your business administrator to make the invoice.</Empty>
        )}
      </div>
    )
  }

  // 3. Made: the paper.
  const inv = view.invoice
  const sheet = view.sheet
  const name = `invoice ${inv?.number ?? ''}`.trim()
  return (
    <div className="page-in">
      {backLink}
      <PageHeader
        kicker="Tax invoice"
        title={`Invoice ${inv?.number ?? ''}`}
        subtitle={where}
        actions={
          <>
            <PdfButtons pdf={vendorPdfPath(orderId, shipmentId)} label={name} />
            {editable && canManage && (
              <Link to={`${viewPath}?edit=1`} className={cn(buttonClass({ variant: 'secondary' }), 'h-11 sm:h-10')} aria-label={`Edit ${name}`}>
                <Pencil className="h-4 w-4" aria-hidden /> Edit
              </Link>
            )}
          </>
        }
      />
      <p className="mb-4 rounded-xl border border-line bg-s2 px-4 py-3 text-[13.5px]" role="status">
        {billed
          ? 'The company has billed this invoice, so it can no longer be changed here. Ask the company if something in it is wrong.'
          : editable
            ? `The company has not billed this invoice yet.${canManage ? ' You can change it until it does.' : ''}`
            : `This invoice cannot be changed now: ${view.blockers.join('. ')}.`}
      </p>
      {sheet ? <SupplierInvoice sheet={sheet} /> : <Empty title="The invoice could not be drawn">Reload the page. If it still does not show, ask the company.</Empty>}
    </div>
  )
}

/** The route element of the three invoice pages. */
export function InvoiceScreen({ kind }: { kind: 'vendor' | 'transfer' | 'bill' }) {
  const p = useParams()
  if (kind === 'vendor') return <VendorInvoicePage key={`${p.orderId}-${p.shipmentId}`} orderId={p.orderId ?? ''} shipmentId={p.shipmentId ?? ''} />
  return <PartnerInvoicePage key={`${kind}-${p.id}`} kind={kind} id={p.id ?? ''} />
}
