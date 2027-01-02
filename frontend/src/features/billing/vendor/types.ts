import { useQuery } from '@tanstack/react-query'
import { api, qs } from '@/lib/api'
import type { FileRef, Page } from '@/lib/types'
import type { Tone } from '@/components/ui/misc'
import type { Vendor } from '../types'

/**
 * A vendor's profile as the backend sends it (billing-plus/parties.js vendorView): its standing, PAN,
 * brands, the bank account with the number masked, and how its documents stand. Every field is
 * optional so a plain Vendor (an older screen's) fits too.
 */
export type VendorStatus = 'active' | 'on_hold' | 'blocked'
export type VendorBank = { holder: string; accountMasked: string; last4: string; ifsc: string; bankName: string; branch: string; upiId: string; changedAt: string | null; changedByName: string }
export type VendorProfile = Vendor & {
  pan?: string | null
  brands?: string[]
  status?: VendorStatus
  statusReason?: string
  statusAt?: string | null
  statusByName?: string
  bank?: VendorBank | null
  docs?: { count: number; expired: number; expiring: number }
  /** Has portal logins. */
  portal?: boolean
}

export type DocKind = 'gst' | 'pan' | 'cheque' | 'agreement' | 'msme' | 'other'
export type DocState = 'no_expiry' | 'valid' | 'expiring' | 'expired'
/** `guarded`: a cancelled cheque (it shows the whole account number): its file is never in the list; staff who edit vendors open it one look at a time (audited). */
export type VendorDoc = { id: string; kind: DocKind; label: string; number: string; expiresOn: string | null; note: string; state: DocState; daysLeft: number | null; file: FileRef | null; guarded?: boolean; addedAt: string; addedByName: string }

export const DOC_KINDS: { value: DocKind; label: string }[] = [
  { value: 'gst', label: 'GST certificate' },
  { value: 'pan', label: 'PAN card' },
  { value: 'cheque', label: 'Cancelled cheque' },
  { value: 'agreement', label: 'Agreement' },
  { value: 'msme', label: 'MSME / Udyam certificate' },
  { value: 'other', label: 'Other' },
]
export const DOC_STATE: Record<DocState, [string, Tone]> = { no_expiry: ['No expiry', 'neutral'], valid: ['Valid', 'ok'], expiring: ['Expiring soon', 'warn'], expired: ['Expired', 'bad'] }

export const STATUS_LABEL: Record<VendorStatus, string> = { active: 'Active', on_hold: 'On hold', blocked: 'Blocked' }
export const STATUS_TONE: Record<VendorStatus, Tone> = { active: 'ok', on_hold: 'warn', blocked: 'bad' }
/** A vendor's standing, also for one sent before statuses (inactive: blocked). */
export const statusOf = (v: Pick<VendorProfile, 'status' | 'active'>): VendorStatus => v.status || (v.active === false ? 'blocked' : 'active')
/** On hold or blocked: no new request for quotation or purchase order goes to it (backend procure/service.js vendorOf). */
export const isHeld = (v?: Pick<VendorProfile, 'status' | 'active'> | null) => Boolean(v) && statusOf(v!) !== 'active'
export const heldNote = (v?: VendorProfile | null) => {
  if (!v || !isHeld(v)) return ''
  const st = statusOf(v)
  return `${v.name} is ${st === 'on_hold' ? 'on hold' : 'blocked'}${v.statusReason ? `: ${v.statusReason}` : ''}. No new requests for quotation or purchase orders go to it until it is active again.`
}
/** A picker's label: the contact and its company (two vendors can share a contact's name), its state, and its standing when not active. */
export const pickLabel = (v: VendorProfile) => `${v.name}${v.company && v.company !== v.name ? ` · ${v.company}` : ''}${v.state ? ` · ${v.state}` : ''}${isHeld(v) ? ` (${STATUS_LABEL[statusOf(v)].toLowerCase()})` : ''}`

/**
 * The vendors a picker offers: in use (active or on hold; blocked ones left out), and `include`, the
 * vendor already chosen, whatever its standing.
 */
export function usePickVendors(enabled: boolean, include?: string | null) {
  return useQuery({
    queryKey: ['billing', 'vendors', 'pick', include || ''],
    queryFn: () => api<Page<VendorProfile>>(`/billing/vendors${qs({ status: 'active', limit: 200, include: include || undefined })}`),
    enabled,
  })
}
