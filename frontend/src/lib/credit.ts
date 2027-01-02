import { addDays, isRealDay } from './utils'

/**
 * The most days of credit anywhere in the CRM: a vendor's terms, a customer's, a distributor's or a dealer's, the default
 * in the Billing settings, a purchase order, a vendor's quote. The server refuses more (backend utils/creditDays.js); the
 * screens do not let more than this be typed, so a person never meets that refusal after pressing Save.
 */
export const MAX_CREDIT_DAYS = 30

/** Said beside every box that takes a number of credit days. */
export const CREDIT_DAYS_HINT = `Up to ${MAX_CREDIT_DAYS} days`

/**
 * What a terms dialog says about the reminders (in-app notices before a bill falls due: backend partners/dues.js and the due-soon rules).
 * Only a distributor or a dealer is reminded, so a plain customer's dialog says nothing; a team is reminded about a supplier bill only while
 * the Mango AI rule "Supplier bill due" is on (it is off until someone switches it on).
 */
export const REMINDED_PARTNER = 'A distributor or a dealer is reminded before each bill falls due.'
export const REMINDED_TEAM = 'Your team is reminded before each supplier bill falls due, when the rule “Supplier bill due” in Mango AI is on.'

/**
 * Typed (or pasted, or stored) days as the text the box may hold: digits only, no leading zeros, 31 or more becomes 30 (so at most two
 * digits), and nothing typed stays empty. Every credit-days box runs what is typed through this.
 */
export function creditDaysText(raw: string | number | null | undefined): string {
  const digits = String(raw ?? '').replace(/\D/g, '')
  if (!digits) return ''
  return String(Math.min(MAX_CREDIT_DAYS, Number(digits)))
}

/** The days a box holds as a number for the API (an empty box is 0). */
export const creditDaysOf = (text: string | number | null | undefined) => Number(creditDaysText(text) || 0)

/** The due date a person types on a sales invoice (or on stock the company sends) is at most this many days after the document's date. */
export const DUE_DATE_HINT = `At most ${MAX_CREDIT_DAYS} days after the invoice date`

/** The latest due date (YYYY-MM-DD) for a document dated `date` (YYYY-MM-DD); nothing while there is no real date. */
export const latestDueDate = (date: string): string | undefined => (isRealDay(date) ? addDays(date, MAX_CREDIT_DAYS) : undefined)
