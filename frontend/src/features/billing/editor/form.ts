import { DOC_LABEL, DOC_TYPES, type Customer, type DocType } from '@/lib/types'
import { toRupees, ymd } from '@/lib/utils'
import { isoOf, ymdOf } from '../kit'
import type { BDoc, BProduct, TaxMode } from '../types'
import { DISPATCH_TYPES, blankDispatch, dispatchBody, dispatchFromDoc, type DispatchForm } from './dispatch'

/** One editable line of the document. Numbers stay strings while typing. */
/** description: printed under the item name (serial numbers, warranty…). */
export type Row = { key: number; productId?: string; name: string; description: string; hsn: string; qty: string; unit: string; unitPrice: string; discountPct: string; gstRate: string }

/** Everything the editor can change. Compared with the loaded copy to know whether there are unsaved changes. */
export type EditorForm = {
  type: DocType
  taxMode: TaxMode
  customer: Customer | null
  leadId: string
  rows: Row[]
  date: string
  due: string
  reference: string
  chargeLabel: string
  chargeAmount: string
  extra: string
  roundOff: boolean
  /** A bank account id, 'none', or '' = leave as it is (older documents print the bank of the billing settings). */
  bankId: string
  showSeal: boolean
  notes: string
  terms: string
  interOverride: boolean | null
  moveStock: boolean
  againstId: string
  /** "Dispatch and reference details" (invoices, challans, credit notes): the boxes of the tax invoice's grid. */
  dispatch: DispatchForm
}

/** Documents that move stock when issued (the editor offers a switch to skip it). */
export const STOCK_TYPES: DocType[] = ['invoice', 'challan', 'credit_note']

let k = 0
export const newRow = (p: Partial<Row> = {}): Row => ({ key: ++k, name: '', description: '', hsn: '', qty: '1', unit: 'Nos', unitPrice: '', discountPct: '', gstRate: '18', ...p })

export const rowFromProduct = (p: BProduct, qty: string): Row =>
  newRow({ productId: p.id, name: p.name, hsn: p.hsn || '', unit: p.unit || 'Nos', qty, unitPrice: toRupees(p.price), gstRate: String(p.gstRate) })

export const rowsFromDoc = (d: BDoc): Row[] =>
  d.items.map((i) => newRow({ productId: i.productId || undefined, name: i.name, description: i.description || '', hsn: i.hsn || '', qty: String(i.qty), unit: i.unit || 'Nos', unitPrice: toRupees(i.unitPrice), discountPct: i.discountPct ? String(i.discountPct) : '', gstRate: String(i.gstRate) }))

export const docTypeOf = (v: string | null): DocType => (DOC_TYPES as readonly string[]).includes(v || '') ? (v as DocType) : 'quotation'

export const blankForm = (type: DocType): EditorForm => ({
  type,
  taxMode: 'gst',
  customer: null,
  leadId: '',
  rows: [],
  date: ymd(),
  due: '',
  reference: '',
  chargeLabel: '',
  chargeAmount: '',
  extra: '',
  roundOff: true,
  bankId: '',
  showSeal: true,
  notes: '',
  terms: '',
  interOverride: null,
  moveStock: true,
  againstId: '',
  dispatch: blankDispatch(),
})

export const formFromDoc = (d: BDoc): EditorForm => ({
  type: d.type,
  taxMode: d.taxMode || 'gst',
  customer: { id: d.customerId, ...d.customerSnapshot } as Customer,
  leadId: d.leadId || '',
  rows: rowsFromDoc(d),
  date: ymdOf(d.date),
  due: ymdOf(d.dueDate || d.validUntil),
  reference: d.reference || '',
  chargeLabel: d.otherCharges?.amount ? d.otherCharges.label : '',
  chargeAmount: d.otherCharges?.amount ? toRupees(d.otherCharges.amount) : '',
  extra: d.extraDiscount ? toRupees(d.extraDiscount) : '',
  roundOff: d.roundOff !== false,
  bankId: d.bankAccountId === undefined ? '' : d.bankAccountId === null ? 'none' : d.bankAccountId,
  showSeal: d.showSeal !== false,
  notes: d.notes || '',
  terms: d.terms || '',
  interOverride: d.interState,
  moveStock: d.stockMode !== 'none',
  againstId: d.againstDocId || '',
  dispatch: dispatchFromDoc(d),
})

/**
 * Comparable copy of the form, to tell whether anything worth saving changed. Row keys, the customer's display
 * fields and the document type / tax mode switches on their own (nothing to lose) do not count.
 */
export const snapshot = ({ type: _t, taxMode: _m, ...f }: EditorForm) => JSON.stringify({ ...f, customer: f.customer?.id || null, rows: f.rows.map(({ key: _key, ...r }) => r) })

/** Lines that will be saved: the ones with a name. */
export const filledRows = (rows: Row[]) => rows.filter((r) => r.name.trim())

export const rowInvalid = (r: Row) => !(Number(r.qty) > 0) || r.unitPrice === '' || !(Number(r.unitPrice) >= 0)

/** What is missing before the document can be saved, or null. */
export function missing(f: EditorForm): string | null {
  if (!f.customer) return 'Select a customer'
  const items = filledRows(f.rows)
  if (!items.length) return 'Add at least one product or line'
  if (items.some(rowInvalid)) return 'Every line needs a quantity above zero and a rate'
  if (Number(f.chargeAmount) > 0 && f.chargeLabel.trim().length > 60) return 'Keep the other charges label under 60 characters'
  return null
}

/** Lower-case document name for titles and buttons, e.g. "quotation", "delivery challan". */
export const docName = (t: DocType) => DOC_LABEL[t].toLowerCase()

/** API body for create / update. saveAs: 'draft' keeps a draft, 'final' gives the type's saved status. */
export function docBody(f: EditorForm, o: { editing: boolean; saveAs: 'draft' | 'final'; interState: boolean; serviceId?: string | null }) {
  const bos = f.taxMode === 'bos'
  const body = {
    customerId: f.customer!.id,
    date: isoOf(f.date),
    ...(f.type === 'quotation' ? { validUntil: f.due ? isoOf(f.due) : null } : { dueDate: f.due ? isoOf(f.due) : null }),
    items: filledRows(f.rows).map((r) => ({
      productId: r.productId,
      name: r.name.trim(),
      description: r.description.trim() || undefined,
      hsn: r.hsn || undefined,
      qty: Number(r.qty),
      unit: r.unit || undefined,
      unitPrice: Number(r.unitPrice || 0),
      discountPct: Number(r.discountPct) || 0,
      gstRate: bos ? 0 : Number(r.gstRate),
    })),
    extraDiscount: Number(f.extra || 0),
    otherCharges: Number(f.chargeAmount) > 0 ? { label: f.chargeLabel.trim() || 'Other charges', amount: Number(f.chargeAmount) } : null,
    roundOff: f.roundOff,
    reference: f.reference.trim(),
    notes: f.notes,
    terms: f.terms || undefined,
    interState: o.interState,
    showSeal: f.showSeal,
    ...(f.bankId === '' ? {} : { bankAccountId: f.bankId === 'none' ? null : f.bankId }),
    ...(STOCK_TYPES.includes(f.type) ? { stockMode: f.moveStock ? 'auto' : 'none' } : {}),
    ...(DISPATCH_TYPES.includes(f.type) ? { dispatch: dispatchBody(f.dispatch) } : {}),
    saveAs: o.saveAs,
  }
  if (o.editing) return body
  return {
    ...body,
    type: f.type,
    taxMode: f.taxMode,
    serviceId: o.serviceId || undefined,
    ...(f.leadId ? { leadId: f.leadId } : {}),
    ...(f.type === 'credit_note' && f.againstId ? { againstDocId: f.againstId } : {}),
  }
}
