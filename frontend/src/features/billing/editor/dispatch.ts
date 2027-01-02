import type { DocType } from '@/lib/types'
import { ymdOf } from '../kit'
import type { BDoc, Dispatch } from '../types'

/**
 * "Dispatch and reference details": the boxes of the tax invoice's details grid that a document has no other field for. They are on
 * invoices, delivery challans and credit notes; the editor shows them in the order the grid prints them (two to a row).
 */
export const DISPATCH_TYPES: DocType[] = ['invoice', 'challan', 'credit_note']

export type DispatchKey = keyof Required<Dispatch>
/** The form's copy: every box is a string (a date is yyyy-mm-dd, '' = nothing typed). */
export type DispatchForm = Record<DispatchKey, string>

export type DispatchField = {
  key: DispatchKey
  /** As the grid prints it. */
  label: string
  kind: 'text' | 'date' | 'area'
  max?: number
}

/** The printed grid, left box then right box of each row: the label is the one on paper. */
export const DISPATCH_FIELDS: DispatchField[] = [
  { key: 'deliveryNote', label: 'Delivery Note', kind: 'text', max: 120 },
  { key: 'paymentTerms', label: 'Mode/Terms of Payment', kind: 'text', max: 120 },
  { key: 'referenceDate', label: 'Reference Date', kind: 'date' },
  { key: 'otherReferences', label: 'Other References', kind: 'text', max: 120 },
  { key: 'buyerOrderNo', label: "Buyer's Order No.", kind: 'text', max: 120 },
  { key: 'buyerOrderDate', label: "Buyer's Order Date", kind: 'date' },
  { key: 'dispatchDocNo', label: 'Dispatch Doc No.', kind: 'text', max: 120 },
  { key: 'deliveryNoteDate', label: 'Delivery Note Date', kind: 'date' },
  { key: 'dispatchedThrough', label: 'Dispatched through', kind: 'text', max: 120 },
  { key: 'destination', label: 'Destination', kind: 'text', max: 120 },
  { key: 'termsOfDelivery', label: 'Terms of Delivery', kind: 'area', max: 500 },
]

export const DISPATCH_KEYS = DISPATCH_FIELDS.map((f) => f.key)

export const blankDispatch = (): DispatchForm => Object.fromEntries(DISPATCH_KEYS.map((k) => [k, ''])) as DispatchForm

/** A day as the form's date box wants it (yyyy-mm-dd): a plain day as it is, a date with a time as its day in India. */
const dayOf = (v?: string | null) => (!v ? '' : /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : Number.isNaN(Date.parse(v)) ? '' : ymdOf(v))

export const dispatchFromDoc = (d: Pick<BDoc, 'dispatch'>): DispatchForm => {
  const out = blankDispatch()
  for (const f of DISPATCH_FIELDS) {
    const v = d.dispatch?.[f.key]
    out[f.key] = f.kind === 'date' ? dayOf(v) : v || ''
  }
  return out
}

/** Whether anything is typed in any box. */
export const hasDispatch = (f: DispatchForm) => DISPATCH_KEYS.some((k) => f[k].trim() !== '')

/** What the server is sent: every box (an emptied one clears what was saved), texts trimmed, a date as typed. */
export const dispatchBody = (f: DispatchForm): Dispatch => Object.fromEntries(DISPATCH_KEYS.map((k) => [k, f[k].trim()]))
