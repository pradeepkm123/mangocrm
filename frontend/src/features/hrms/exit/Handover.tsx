import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRightLeft, CheckCheck } from 'lucide-react'
import { ApiError, api, post, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Segmented } from '@/components/ui/form'
import { Badge, ErrorState, Pagination, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { PersonPicker, type PickedPerson } from './pickers'
import type { CaseDetail, Handover, HandoverKind, HandoverRow, Listed, Reassigned } from './types'
import { Callout, SEG_TOUCH } from './ui'
import { caseKey, fmtDay, isStale, plural, refreshLists, useAsk, useSingle } from './util'

const PAGE = 25
const KIND_WORD: Record<HandoverKind, { one: string; many: string; label: string }> = {
  leads: { one: 'open lead', many: 'open leads', label: 'Leads' },
  customers: { one: 'customer', many: 'customers', label: 'Customers' },
  tasks: { one: 'open to-do', many: 'open to-dos', label: 'To-dos' },
}

/**
 * Hand over what the leaving person still holds: their open leads, their customers and their open to-dos. Nothing is read until the panel is
 * opened (every reading is recorded by the server), a page of up to 25 at a time. Giving them to a colleague is one step: the ones ticked, or
 * all of one kind, to one active colleague. The server opens this once the Super Admin has approved the resignation; the new holder is told
 * once, in the app, and nothing is emailed or texted.
 */
export function HandoverPanel({ c, start, onStale }: { c: CaseDetail; start: HandoverKind; onStale: (m: string) => void }) {
  const qc = useQueryClient()
  const ask = useAsk()
  const [kind, setKind] = useState<HandoverKind>(start)
  const [page, setPage] = useState(1)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [mode, setMode] = useState<'ticked' | 'all'>('ticked')
  const [to, setTo] = useState<PickedPerson | null>(null)
  const [error, setError] = useState('')
  const [said, setSaid] = useState<{ tone: 'ok' | 'info'; text: string } | null>(null)

  // Read for the open panel only, and again when asked: the key is outside `hrms` so the live refresh does not read it (each reading is recorded).
  const key = ['exit-handover', c.id, kind, page] as const
  const list = useQuery({
    queryKey: key,
    queryFn: () => api<Listed<Handover>>(`/hrms/exits/${c.id}/handover${qs({ kind, page, limit: PAGE })}`),
    placeholderData: keepPreviousData,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const d = list.data?.data
  const meta = list.data?.meta
  const counts = d?.counts ?? { leads: c.handover.leads, customers: c.handover.customers, tasks: c.handover.tasks, total: c.handover.leads + c.handover.customers + c.handover.tasks }
  const total = counts[kind]
  const rows: HandoverRow[] = d && d.kind === kind ? d.rows : []
  const onPage = rows.filter((r) => ticked.has(r.id))

  const run = useMutation({
    mutationFn: () => post<Reassigned>(`/hrms/exits/${c.id}/handover/reassign`, { kind, toUserId: to?.id, ...(mode === 'all' ? { all: true } : { ids: [...ticked] }) }),
    onSuccess: (r) => {
      const word = KIND_WORD[r.kind]
      setSaid(r.moved > 0
        ? { tone: 'ok', text: `${plural(r.moved, word.one, word.many)} given to ${to?.name || 'the colleague'}, who is told once in the app. Nothing is emailed or texted.` }
        : { tone: 'info', text: `Nothing was moved: what was chosen is not held by ${c.employee?.name || 'this person'} any more (perhaps it was given to someone already). This is not an error; the list was read again.` })
      setTicked(new Set())
      setMode('ticked')
      setError('')
      refreshLists(qc)
      void qc.invalidateQueries({ queryKey: ['exit-handover', c.id] })
      void qc.invalidateQueries({ queryKey: caseKey(c.id) })
    },
    onError: (e) => {
      if (isStale(e)) return onStale(e.message)
      if (e instanceof ApiError && e.status === 422) setError(Object.values(e.fieldErrors())[0] || e.message)
      else errMsg(e)
    },
  })
  const send = useSingle(run.mutateAsync)

  const go = async () => {
    setSaid(null)
    if (!to) return setError('Choose the colleague who takes them over')
    if (mode === 'ticked' && !ticked.size) return setError(`Tick the ${KIND_WORD[kind].many} to give, or choose all of them`)
    setError('')
    const n = mode === 'all' ? total : ticked.size
    const word = KIND_WORD[kind]
    const { ok } = await ask({
      title: `Give ${plural(n, word.one, word.many)} to ${to.name}?`,
      body: <p>They are taken from {c.employee?.name || 'the leaving person'} and given to <b className="wrap-anywhere">{to.name}</b>, who is told once in the app.{mode === 'all' ? ` This is every ${word.one} they hold.` : ''}</p>,
      confirm: 'Yes, give them',
    })
    if (ok) send(undefined)
  }

  const toggle = (id: string) => setTicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const canReassign = d?.canReassign ?? false
  const empty = d && d.kind === kind && !rows.length

  return (
    <div className="space-y-3 rounded-2xl border border-line bg-s2/50 p-3.5" role="group" aria-label="Hand over what this person holds">
      <Segmented
        className={SEG_TOUCH}
        label="What to hand over"
        value={kind}
        onChange={(k) => { setKind(k); setPage(1); setTicked(new Set()); setMode('ticked'); setSaid(null); setError('') }}
        options={(Object.keys(KIND_WORD) as HandoverKind[]).map((k) => ({ value: k, label: `${KIND_WORD[k].label} (${counts[k]})` }))}
      />
      {said && <Callout tone={said.tone === 'ok' ? 'ok' : 'info'} role="status">{said.text}</Callout>}
      {list.error && !d ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : !d ? (
        <SkeletonRows rows={3} />
      ) : (
        <>
          {!canReassign && <Callout tone="warn">Giving these to a colleague opens once the Super Admin has approved the resignation. You can look at what is held now.</Callout>}
          {empty ? (
            <p className="text-[13px] text-dim">{total === 0 ? `${c.employee?.name || 'This person'} holds no ${KIND_WORD[kind].many} now.` : 'Nothing is shown on this page.'}</p>
          ) : (
            <>
              <p className="text-xs text-dim">
                {d.visible < total ? `Showing the first ${plural(d.visible, KIND_WORD[kind].one, KIND_WORD[kind].many)} of ${total}: the list is capped, but choosing all gives every one. ` : ''}
                Page {meta?.page ?? 1} of {meta?.pages ?? 1}.
              </p>
              {mode === 'all' && canReassign && (
                <p className="flex items-center gap-1.5 text-[13px] font-bold" role="status">
                  <CheckCheck className="h-4 w-4 shrink-0 text-accent" aria-hidden /> All selected: all {plural(total, KIND_WORD[kind].one, KIND_WORD[kind].many)}, also any that are not on this page.
                </p>
              )}
              <ul className="space-y-1" aria-label={KIND_WORD[kind].label}>
                {rows.map((r) => (
                  <li key={r.id} className="flex items-start gap-2 rounded-xl border border-line bg-surface px-3 py-1.5">
                    {/* Giving all of them chooses for every row: a tick box that cannot be changed would look like a choice, so a marker takes its place. */}
                    {mode === 'all' && canReassign ? (
                      <span className="flex min-h-9 w-9 shrink-0 items-center justify-center self-center text-accent" data-all-selected>
                        <CheckCheck className="h-4 w-4" aria-hidden />
                        <span className="sr-only">{`All selected: ${r.name}`}</span>
                      </span>
                    ) : (
                      <Checkbox
                        className="min-h-9 shrink-0 self-center"
                        checked={ticked.has(r.id)}
                        onChange={() => toggle(r.id)}
                        label={<span className="sr-only">{`Choose ${r.name}`}</span>}
                      />
                    )}
                    <span className="min-w-0 flex-1">
                      <b className="block wrap-anywhere text-[13px]">{r.name}</b>
                      <small className="block wrap-anywhere text-xs text-dim">{[r.detail, r.status, r.dueDate ? `due ${fmtDay(r.dueDate)}` : ''].filter(Boolean).join(' · ')}</small>
                    </span>
                  </li>
                ))}
              </ul>
              {meta && <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={(p) => { setPage(p); setTicked(new Set()) }} />}
            </>
          )}
          {total > 0 && canReassign && (
            <div className="space-y-3 border-t border-line pt-3">
              <Segmented
                className={SEG_TOUCH}
                label="Which ones to give"
                value={mode}
                onChange={(m) => { setMode(m); setError('') }}
                options={[
                  { value: 'ticked', label: `The ones I tick${ticked.size ? ` (${ticked.size})` : ''}` },
                  { value: 'all', label: `All ${total}` },
                ]}
              />
              {mode === 'ticked' && onPage.length < ticked.size && <Badge tone="warn">Only what is ticked on this page is given</Badge>}
              <Field label="Give them to" error={error}>
                <PersonPicker label="Colleague who takes over" value={to} onChange={(p) => { setTo(p); setError('') }} except={c.employee?.id} invalid={Boolean(error)} />
              </Field>
              <Button size="sm" className="min-h-9" onClick={() => void go()} loading={run.isPending}><ArrowRightLeft className="h-4 w-4" aria-hidden /> Give {mode === 'all' ? `all ${total}` : ticked.size ? `the ${ticked.size} ticked` : 'the ones ticked'}{to ? ` to ${to.name}` : ''}</Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
