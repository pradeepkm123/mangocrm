import { useRef } from 'react'
import { keepPreviousData, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'

/**
 * A read the server writes to the audit history (a settlement report, a policy, the settings overview, who holds the HR rights): every look
 * is an entry the person answers for, so it is made when they open the page or press a button, and at no other time.
 *
 * The options switch off what TanStack Query does by itself: no refetch when the window gets focus or the network comes back, no retry of a
 * failure (the server may have recorded the look already), no cache kept after the page is left. What they cannot switch off is a call to
 * `invalidateQueries()` that reaches every query (the assistant after an action, a branch switch, deleting old data): it refetches each query on
 * screen whatever its `staleTime`. So a read that has been answered is answered again from what the page already holds, with no request, unless
 * the person asked: use the `refetch` this returns (Try again, Read it again, Run it again), not the query's own. A new key (another page of a
 * report, another policy) reads at once.
 *
 * Keep the key out of the `hrms` family: a change made by someone else refreshes those (lib/socket.ts), and each refresh would be a look.
 */
export function useAuditedRead<T>({ queryKey, queryFn, enabled = true, keepPrevious = false }: {
  queryKey: QueryKey
  queryFn: () => Promise<T>
  enabled?: boolean
  /** Keep the rows of the earlier key on screen while the next one is read (paging a report). */
  keepPrevious?: boolean
}) {
  const qc = useQueryClient()
  const id = JSON.stringify(queryKey)
  // The next read is the person's (the page just opened, or a button was pressed), not something the app did on its own.
  const asked = useRef(true)
  // The key that was read last, and the refusal if it was refused.
  const last = useRef<{ id: string; error?: unknown } | null>(null)
  const q = useQuery({
    queryKey,
    queryFn: async () => {
      if (!asked.current && last.current?.id === id) {
        const have = qc.getQueryData<T>(queryKey)
        if (have !== undefined) return have
        if (last.current.error !== undefined) throw last.current.error
      }
      asked.current = false
      try {
        const data = await queryFn()
        last.current = { id }
        return data
      } catch (error) {
        last.current = { id, error }
        throw error
      }
    },
    enabled,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: 'always',
    placeholderData: keepPrevious ? keepPreviousData : undefined,
  })
  const refetch = () => {
    asked.current = true
    return q.refetch()
  }
  return { ...q, refetch }
}
