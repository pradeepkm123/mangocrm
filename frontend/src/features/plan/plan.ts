import type { PlanState } from '@/lib/types'

export type Sellable = { key: string; label: string; detail: string }
export type Pricing = { set: boolean; perModule: number; attendance: number; wholeCrm: number; gstRate: number; months: number[]; freeUsers: number }
export type Quote = { perUser: number; monthly: number; subtotal: number; gstRate: number; gst: number; total: number }
export type Bill = { name?: string; gstin?: string; address?: string }
export type Payment = {
  id: string
  status: 'requested' | 'created' | 'paid' | 'failed' | 'cancelled' | 'rejected'
  method: 'razorpay' | 'manual'
  all: boolean
  modules: string[]
  label: string
  seats: number
  months: number
  quote?: Quote
  bill?: Bill
  invoiceNo?: string
  paidAt?: string
  periodFrom?: string
  paidUntil?: string
  note?: string
  createdAt: string
}
export type Entitlement = PlanState & { modules: string[] }
export type PlanOverview = {
  entitlement: Entitlement
  planName?: string
  users: number
  pricing: Pricing
  modules: Sellable[]
  online: boolean
  contact: { name: string | null; email: string | null; phone: string | null }
  bill: Bill
  current: string[]
  payments: Payment[]
  request: Payment | null
}
export type Invoice = Payment & {
  seller: { name: string; gstin: string; address: string; state: string; email: string; phone: string }
  buyer: { name: string; gstin: string; address: string }
  tax: { cgst: number; sgst: number; igst: number }
}

export const monthsLabel = (m: number) => (m === 12 ? '1 year' : `${m} month${m > 1 ? 's' : ''}`)

export const KIND_LABEL: Record<PlanState['kind'], string> = { trial: 'Free trial', paid: 'Paid plan', free: 'Free plan', none: 'Plan', unlimited: 'No plan limits' }

/**
 * Same arithmetic as the server's quote (backend/src/modules/subscription/pricing.js), for showing
 * the total while choosing. The server recalculates the price before any payment.
 */
export function estimate(p: Pricing, sellable: Sellable[], picked: Set<string>, seats: number, months: number) {
  const chosen = sellable.filter((s) => picked.has(s.key))
  const priceOf = (k: string) => (k === 'attendance' && p.attendance ? p.attendance : p.perModule)
  let all = picked.has('all') || chosen.length === sellable.length
  const sum = chosen.reduce((n, s) => n + priceOf(s.key), 0)
  if (!all && p.wholeCrm && sum >= p.wholeCrm) all = true
  const perUser = all ? p.wholeCrm || sellable.reduce((n, s) => n + priceOf(s.key), 0) : sum
  const subtotal = perUser * Math.max(1, seats) * months
  const gst = Math.round((subtotal * p.gstRate) / 100)
  return { all, perUser, subtotal, gst, total: subtotal + gst, label: all ? 'Whole CRM' : chosen.map((s) => s.label).join(', ') }
}

/** A plan day (YYYY-MM-DD) with the year: plan periods often cross into the next year. */
export const fmtDay = (s?: string | null) =>
  s ? new Date(`${s}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—'
