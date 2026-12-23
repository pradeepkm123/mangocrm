import { addDays, ymd } from '@/lib/utils'
import type { PeriodKey } from './match'

/** How a period reads in Mango's answers ("No store sales this month"). */
export const PERIOD_TEXT: Record<PeriodKey, string> = {
  today: 'today',
  yesterday: 'yesterday',
  week: 'the last 7 days',
  month: 'this month',
  lastmonth: 'last month',
  days30: 'the last 30 days',
  year: 'this year',
  all: 'all time',
}

/** The days a period covers, in India time (YYYY-MM-DD, both included); none for all time. */
export function periodRange(p: PeriodKey, today = ymd()): { from?: string; to?: string } {
  const monthStart = `${today.slice(0, 8)}01`
  switch (p) {
    case 'today':
      return { from: today, to: today }
    case 'yesterday':
      return { from: addDays(today, -1), to: addDays(today, -1) }
    case 'week':
      return { from: addDays(today, -6), to: today }
    case 'month':
      return { from: monthStart, to: today }
    case 'lastmonth': {
      const end = addDays(monthStart, -1)
      return { from: `${end.slice(0, 8)}01`, to: end }
    }
    case 'days30':
      return { from: addDays(today, -29), to: today }
    case 'year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today }
    case 'all':
      return {}
  }
}
