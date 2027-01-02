import { useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { ymd } from '@/lib/utils'
import type { LedgerSheet, LedgerStyle } from './types'

/**
 * Which days a ledger covers. It is sent the way the ledger routes take it (design B.9): `fy` (the year the financial year starts in,
 * 1 April to 31 March), `month` ('2026-12'), `from` and `to`, or `all=1`. The server decides what the days are; the browser only names them.
 */
export type LedgerPeriod = { mode: 'fy'; fy: number } | { mode: 'month'; month: string } | { mode: 'range'; from: string; to: string } | { mode: 'all' }

const DAY = /^\d{4}-\d{2}-\d{2}$/
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

/** The year (as its first year) of the financial year a day falls in: 1 April 2026 to 31 March 2027 is 2026. */
export const fyOf = (day: string) => {
  const [y, m] = day.split('-').map(Number)
  return m >= 4 ? y : y - 1
}
export const currentFy = () => fyOf(ymd())
/** '2026-27'. */
export const fyLabel = (fy: number) => `${fy}-${String((fy + 1) % 100).padStart(2, '0')}`
/** What the server itself shows when no period is sent: this financial year. */
export const defaultPeriod = (): LedgerPeriod => ({ mode: 'fy', fy: currentFy() })

/** False while a From / To is half typed or the wrong way round: nothing is asked of the server then. */
export const periodReady = (p: LedgerPeriod) => (p.mode === 'range' ? DAY.test(p.from) && DAY.test(p.to) && p.from <= p.to : p.mode === 'month' ? MONTH.test(p.month) : true)

/** The query the ledger routes take for a period. */
export function periodQuery(p: LedgerPeriod): Record<string, string> {
  if (p.mode === 'fy') return { fy: String(p.fy) }
  if (p.mode === 'month') return { month: p.month }
  if (p.mode === 'range') return { from: p.from, to: p.to }
  return { all: '1' }
}

/** The days a period covers, for the cache key only ('all' has none). */
export function periodDays(p: LedgerPeriod): { from: string; to: string } {
  if (p.mode === 'fy') return { from: `${p.fy}-04-01`, to: `${p.fy + 1}-03-31` }
  if (p.mode === 'month') {
    const [y, m] = p.month.split('-').map(Number)
    return { from: `${p.month}-01`, to: `${p.month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}` }
  }
  if (p.mode === 'range') return { from: p.from, to: p.to }
  return { from: 'all', to: 'all' }
}

export interface LedgerRoute {
  /** The route prefix WITHOUT the id and without `/sheet` or `/pdf`: '/portal/vendor/statement', '/portal/trade/ledger', '/billing/ledger/customer', '/billing/ledger/vendor'. */
  base: string
  /** The customer's or vendor's id, for the staff routes only (a partner's own account has no id in the path). */
  id?: string
  /** Staff only: a portal route has its own fixed style and ignores this. */
  style?: LedgerStyle
  period?: LedgerPeriod
  /** Anything else the route takes: `with` on the trade ledger, and so on. An empty value is left out. */
  extra?: Record<string, string | undefined>
}

const root = ({ base, id }: Pick<LedgerRoute, 'base' | 'id'>) => [base.replace(/\/+$/, ''), id ? encodeURIComponent(id) : ''].filter(Boolean).join('/')
const query = (r: LedgerRoute) => ({ style: r.style, ...periodQuery(r.period ?? defaultPeriod()), ...r.extra })

/** `GET <base>[/<id>]/sheet?...` */
export const ledgerSheetPath = (r: LedgerRoute) => `${root(r)}/sheet${qs(query(r))}`
/** `GET <base>[/<id>]/pdf?...`: what Print (and with `download`, Download) opens. The PDF routes are added by the ledger PDF unit. */
export const ledgerPdfPath = (r: LedgerRoute, download = false) => `${root(r)}/pdf${qs({ ...query(r), download: download ? 1 : undefined })}`

/** The ledger of one account, as the server made it (design B.3). One hook serves partners, vendors and staff: `route.base` says which. */
export function useLedgerSheet(route: LedgerRoute & { enabled?: boolean }) {
  const period = route.period ?? defaultPeriod()
  const { from, to } = periodDays(period)
  const extra = JSON.stringify(Object.entries(route.extra ?? {}).filter(([, v]) => v).sort(([a], [b]) => (a < b ? -1 : 1)))
  return useQuery({
    queryKey: ['ledger', 'sheet', route.base, route.id ?? '', route.style ?? '', from, to, extra],
    queryFn: ({ signal }) => get<LedgerSheet>(ledgerSheetPath({ ...route, period }), signal),
    enabled: route.enabled !== false && periodReady(period),
    staleTime: 15_000,
    // Changing the style or the days keeps the page on screen (dimmed) until the new one arrives; another account never shows under the old one.
    placeholderData: (prev, prevQuery) => (prevQuery && prevQuery.queryKey[2] === route.base && prevQuery.queryKey[3] === (route.id ?? '') && prevQuery.queryKey[7] === extra ? prev : undefined),
  })
}
