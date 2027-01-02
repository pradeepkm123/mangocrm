import { useQuery } from '@tanstack/react-query'
import { api, get } from '@/lib/api'
import { downloadBlob } from '@/lib/utils'
import type { InvoiceSheet } from '@/features/billing/supplier/types'
import type { VendorInvoiceDetails } from '@/features/billing/vendor/identity-types'

/**
 * What the screens of the tax invoices ask of the server (backend modules/vendor-invoices and modules/partner-invoices).
 *
 * MONEY: a request carries rupees with at most two decimals (the vendor types them); every answer carries integer PAISE. The form
 * (form.ts) keeps the rupees as the vendor typed them and turns the draft's paise into rupees once, when it opens.
 */

/** The three places an invoice is shown from: the vendor's own, and the two copies of the company's invoice a distributor or dealer opens. */
export type InvoiceSource = { kind: 'vendor'; orderId: string; shipmentId: string } | { kind: 'transfer'; id: string } | { kind: 'bill'; id: string }

/** The routes of the screens. */
export const invoicePage = {
  vendor: (orderId: string, shipmentId: string) => `/portal/orders/${orderId}/dispatches/${shipmentId}/invoice`,
  transfer: (id: string) => `/portal/invoice/transfer/${id}`,
  bill: (id: string) => `/portal/invoice/bill/${id}`,
}
/** The server's PDF of the vendor's own invoice (the partner's copies send their own path with the sheet). */
export const vendorPdfPath = (orderId: string, shipmentId: string) => `/portal/vendor/orders/${orderId}/shipments/${shipmentId}/invoice/pdf`
const vendorPath = (orderId: string, shipmentId: string) => `/portal/vendor/orders/${orderId}/shipments/${shipmentId}/invoice`

/** A party on the invoice (the company as "Billed to" and "Shipped to", the vendor as the issuer). */
export type Party = { name: string; addressLines: string[]; stateName: string; stateCode: string; gstin: string; phones?: string[]; email?: string }
export type Issuer = Party & { pan?: string; cin?: string; udyam?: string; bankLine: string; terms: string; jurisdiction: string }

/** One line of the dispatch in the form (paise, as the server sends it). */
export type DraftLine = {
  lineId: string; name: string; unit: string; qty: number; hsn: string; box: string
  unitPrice: number; gstRate: number; orderPrice: number; orderGstRate: number; why: string
}
export type Draft = {
  number: string; date: string; time: string; reverseCharge: 'Y' | 'N'; orderNo: string; orderDate: string
  transport: { name: string; vehicleNo: string; station: string; grRrNo: string; grRrDate: string; ewayBillNo: string }
  eInvoice: { irn: string; ackNo: string; ackDate: string; qrFileId: string }
  roundOff: boolean
  lines: DraftLine[]
  issuerOverride: { bankLine: string; terms: string; jurisdiction: string }
}

/** GET (and the answer of PUT) for one dispatch. */
export type VendorInvoiceView = {
  state: 'none' | 'file' | 'made'
  issuer: Issuer
  billedTo: Party
  shippedTo: Party
  /** Why the invoice cannot be made or changed now, in plain words (the most important first). */
  blockers: string[]
  invoice?: { id: string; number: string; date: string | null; amount: number | null; rev: number; editable: boolean; madeAt: string | null }
  issuerStale?: boolean
  draft: Draft
  /** The paper, when the invoice was made in the portal. The pictures on it are data URLs. */
  sheet?: InvoiceSheet
}

/** The PUT body (rupees). */
export type InvoiceBody = {
  rev?: number
  number: string; date: string; time: string; reverseCharge: 'Y' | 'N'; orderNo: string; orderDate: string
  transport: Draft['transport']
  eInvoice: { irn: string; ackNo: string; ackDate: string; qrFileId: string }
  roundOff: boolean
  lines: { lineId: string; hsn: string; box: string; unitPrice: number; gstRate: number; why: string }[]
  issuerOverride: Draft['issuerOverride']
  refreshIssuer?: boolean
}

export const vendorInvoiceKey = (orderId: string, shipmentId: string) => ['portal', 'invoice', orderId, shipmentId] as const

export const getVendorInvoice = (orderId: string, shipmentId: string) => get<VendorInvoiceView>(vendorPath(orderId, shipmentId))
export async function putVendorInvoice(orderId: string, shipmentId: string, body: InvoiceBody) {
  return (await api<{ data: VendorInvoiceView }>(vendorPath(orderId, shipmentId), { method: 'PUT', body })).data
}

export const useVendorInvoice = (orderId: string, shipmentId: string) =>
  useQuery({ queryKey: vendorInvoiceKey(orderId, shipmentId), queryFn: () => getVendorInvoice(orderId, shipmentId) })

/** The copy of the company's invoice that a distributor or a dealer opens: the sheet, and the path of its PDF. */
export type PartnerInvoice = { sheet: InvoiceSheet; pdf: string }
export const partnerInvoicePath = (kind: 'transfer' | 'bill', id: string) => (kind === 'transfer' ? `/portal/trade/transfers/${id}/invoice` : `/portal/trade/bills/${id}/invoice`)
export const usePartnerInvoice = (kind: 'transfer' | 'bill', id: string) =>
  useQuery({ queryKey: ['portal', 'invoice', kind, id], queryFn: () => get<PartnerInvoice>(partnerInvoicePath(kind, id)) })

/** The vendor's details (who may change them, what the company keeps): GET /portal/vendor/invoice-details. */
export const invoiceDetailsKey = ['portal', 'invoice-details'] as const

/**
 * Does this vendor have a GSTIN on the company's record? A tax invoice needs it. The details are read once and shared by every card of
 * the page (and by the dispatch form); `null` while they load or when this login cannot read them (the invoice page then says why).
 */
export function useHasGstin() {
  const q = useQuery({ queryKey: invoiceDetailsKey, queryFn: () => get<VendorInvoiceDetails>('/portal/vendor/invoice-details'), staleTime: 60_000, retry: false })
  return q.data ? Boolean(q.data.gstin) : null
}

/** Saves a server PDF under the name the server gives it (`?download=1` makes it an attachment). */
export async function savePdf(path: string, fallback: string) {
  const res = await api<Response>(`${path}${path.includes('?') ? '&' : '?'}download=1`, { raw: true })
  const name = /filename="?([^";]+)/.exec(res.headers.get('content-disposition') || '')?.[1] || fallback
  downloadBlob(await res.blob(), name)
}

/** The picture of an e-invoice QR code is sent to the same upload as the invoice files; the server checks its bytes again when the invoice is saved. */
export async function uploadQr(file: File) {
  const fd = new FormData()
  fd.append('file', file)
  const r = await api<{ data: { id: string; name: string } }>('/portal/vendor/files', { form: fd })
  return r.data
}
/** What the server accepts as the QR picture (backend vendor-invoices/qr.js), so the screen can say so before the upload. */
export const QR_MAX_BYTES = 1024 * 1024
export const QR_TYPES = ['image/png', 'image/jpeg']
