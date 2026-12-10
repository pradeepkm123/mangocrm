import { useSearchParams } from 'react-router-dom'
import { DEFAULT_PERIOD, isPeriod, periodRange, type PeriodKey } from './config'

/** The filter panel's fields (all strings, '' = not set). `party` is the customer or the vendor. */
export type PanelFilters = { amountMin: string; amountMax: string; status: string; number: string; party: string; from: string; to: string; delivery: string }
export type ListState = PanelFilters & { show: string; q: string; period: PeriodKey; sort: string; page: number }

export const PANEL_KEYS: (keyof PanelFilters)[] = ['amountMin', 'amountMax', 'status', 'number', 'party', 'from', 'to', 'delivery']
export const NO_FILTERS: PanelFilters = { amountMin: '', amountMax: '', status: '', number: '', party: '', from: '', to: '', delivery: '' }

/**
 * A list's status tab, search, period, filter panel, sort and page, kept in the address (so a
 * link or a reload shows the same list). Older links still work: overdue=true opens the Overdue
 * tab, and a link with a status (or overdue) and no period looks at all time.
 */
export function useListState() {
  const [sp, setSp] = useSearchParams()
  const legacyOverdue = sp.get('overdue') === 'true'
  const asked = sp.get('period')
  const period: PeriodKey = isPeriod(asked) ? asked : legacyOverdue || sp.get('status') ? 'all' : DEFAULT_PERIOD
  const s: ListState = {
    show: sp.get('show') || (legacyOverdue ? 'overdue' : 'all'),
    q: sp.get('q') || '',
    period,
    sort: sp.get('sort') || '',
    page: Math.max(1, Number(sp.get('page')) || 1),
    ...(Object.fromEntries(PANEL_KEYS.map((k) => [k, sp.get(k) || ''])) as PanelFilters),
  }

  const set = (patch: Partial<ListState>) => {
    const n = new URLSearchParams(sp)
    n.delete('overdue')
    if (legacyOverdue && !n.has('show') && !('show' in patch)) n.set('show', 'overdue')
    const { period: nextPeriod = period, ...rest } = patch
    for (const [k, v] of Object.entries(rest)) {
      const empty = v === '' || v == null || (k === 'show' && v === 'all') || (k === 'page' && v === 1)
      if (empty) n.delete(k)
      else n.set(k, String(v))
    }
    // The period goes in the address unless it is the one the address would give anyway.
    if (nextPeriod === (n.get('status') ? 'all' : DEFAULT_PERIOD)) n.delete('period')
    else n.set('period', nextPeriod)
    if (!('page' in patch)) n.delete('page')
    setSp(n, { replace: true })
  }

  /** Dates typed in the filter panel win over the period. */
  const custom = !!(s.from || s.to)
  const range = custom ? { from: s.from, to: s.to } : periodRange(s.period)
  const panelCount = PANEL_KEYS.filter((k) => s[k]).length - (s.from && s.to ? 1 : 0) - (s.amountMin && s.amountMax ? 1 : 0)
  return { s, set, range, custom, panelCount }
}
