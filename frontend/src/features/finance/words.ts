/**
 * The days to pay, in the same words on every screen: "30 days to pay", and "No credit days set" for none (the words on a vendor's own
 * page). Days that come from the company's default (a partner whose billing terms have none of their own) say so.
 */
export const daysToPay = (days: number, fromDefault?: boolean) => (days > 0 ? `${days} day${days === 1 ? '' : 's'} to pay${fromDefault ? ' · the company default' : ''}` : 'No credit days set')
