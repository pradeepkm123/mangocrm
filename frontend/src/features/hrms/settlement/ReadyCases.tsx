import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { ApiError, api, post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { ErrorState, Panel, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { asId } from '../util'
import type { CaseList, Listed, Settlement, SettlementList } from './types'
import { Callout } from './ui'
import { fmtDay, plural, refreshLists, useSingle, who } from './util'

/** Settlements are read a hundred at a time (the server's largest page) until every page is in, so an approved resignation is matched with its settlement whichever page that settlement is on. */
const PAGE = 100
const MOST_PAGES = 20

type Started = { id: string; settlementNo: string; status: string }

/**
 * The approved resignations that have no settlement yet (or whose settlement was cancelled): the way to start one. The server has no "ready" list, so
 * this matches the approved cases with the settlements by their resignation. Only the page that shows it reads them, and they are read again when a
 * settlement is started, cancelled or restarted. A case the server says already has a settlement (someone started it a moment ago) opens that settlement.
 */
export function ReadyCases({ onOpen }: { onOpen: (id: string) => void }) {
  const qc = useQueryClient()
  const cases = useQuery({
    queryKey: ['hrms', 'settlement', 'ready', 'cases'],
    queryFn: () => api<Listed<CaseList>>(`/hrms/exits?status=approved&limit=${PAGE}`),
  })
  const made = useQuery({
    queryKey: ['hrms', 'settlement', 'ready', 'made'],
    queryFn: async () => {
      const out = new Map<string, Started>()
      for (let page = 1; page <= MOST_PAGES; page++) {
        const r = await api<Listed<SettlementList>>(`/hrms/settlements?limit=${PAGE}&page=${page}`)
        for (const s of r.data.items) out.set(s.resignationId, { id: s.id, settlementNo: s.settlementNo, status: s.status })
        if (page >= r.meta.pages) break
      }
      return out
    },
  })
  const start = useMutation({
    mutationFn: (caseId: string) => post<Settlement>(`/hrms/exits/${caseId}/settlement`),
    onSuccess: (s) => {
      toast.success(`Started ${s.settlementNo}. Check every line against its source.`)
      refreshLists(qc)
      onOpen(s.id)
    },
    onError: (e) => {
      // Someone started it a moment ago: open that one rather than show a refusal.
      const there = e instanceof ApiError && e.status === 409 ? asId(String((e.details as { settlementId?: string } | undefined)?.settlementId ?? '')) : null
      refreshLists(qc)
      if (there) { toast.info(e instanceof Error ? e.message : 'This case already has a settlement.'); onOpen(there) } else errMsg(e)
    },
  })
  const send = useSingle(start.mutateAsync)

  const error = cases.error || made.error
  const loading = !cases.data || !made.data
  const all = cases.data?.data.items ?? []
  const ready = all.filter((c) => {
    const s = made.data?.get(c.id)
    return !s || s.status === 'cancelled'
  })
  const total = cases.data?.meta.total ?? 0
  return (
    <Panel title="Resignations ready for a settlement">
      {error && loading ? (
        <ErrorState error={error} onRetry={() => { void cases.refetch(); void made.refetch() }} />
      ) : loading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading the resignations"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
      ) : (
        <div className="space-y-3">
          <p className="text-[13px] text-dim">
            A settlement is started for a resignation the Super Admin has approved. Whoever starts it prepares the figures, and cannot give the HR approval of them (another HR person or the Super Admin does).
          </p>
          {!ready.length ? (
            <p className="text-[13px] text-dim" role="status">
              No approved resignation is waiting for a settlement.{' '}
              <Link to="/hrms/exits" className="font-bold text-accent hover:underline max-md:inline-flex max-md:min-h-9 max-md:items-center">Open Resignations</Link> to record, review or approve one.
            </p>
          ) : (
            <ul className="space-y-2" aria-label="Approved resignations without a settlement">
              {ready.map((c) => {
                const before = made.data?.get(c.id)
                return (
                  <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <b className="block wrap-anywhere text-[13.5px]">{who(c.employee, 'A former employee')}</b>
                      <span className="block wrap-anywhere text-xs text-dim">
                        <Link to={`/hrms/exits?exit=${c.id}`} className="font-bold text-accent hover:underline max-md:inline-flex max-md:min-h-9 max-md:items-center">{c.caseNo}</Link> · last working day {fmtDay(c.lastWorkingDay)}
                        {before ? ` · ${before.settlementNo} was cancelled` : ''}
                        {c.sample ? ' · sample data' : ''}
                      </span>
                    </div>
                    <Button size="sm" className="min-h-9" onClick={() => send(c.id)} loading={start.isPending && start.variables === c.id} disabled={start.isPending && start.variables !== c.id} aria-label={before ? `Start it again: ${c.caseNo}` : `Start the settlement of ${c.caseNo}`}>
                      {before ? 'Start it again' : 'Start the settlement'}
                    </Button>
                  </li>
                )
              })}
            </ul>
          )}
          {total > all.length && <Callout>Showing the first {plural(all.length, 'approved resignation')} of {total}.</Callout>}
          {error && <ErrorState error={error} onRetry={() => { void cases.refetch(); void made.refetch() }} />}
        </div>
      )}
    </Panel>
  )
}
