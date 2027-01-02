import { useEffect, useRef, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { ArrowLeft, CheckCheck, Loader2, Lock, Search } from 'lucide-react'
import { api, put, qs } from '@/lib/api'
import { cn, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Panel, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { Figure } from '../ui'
import { plural, useDebounced, usePage } from '../util'
import { CloseAuditDialog, MarkDialog } from './AuditDialogs'
import type { AuditLine, AuditResult, AuditRun, Listed } from './types'
import { Callout, SEG_TOUCH } from './ui'
import { AUDIT_RESULT, STATUS_TONE, useSingle, who } from './util'

type Filter = 'all' | AuditResult

/** What closing did, in words, with the assets that could not be changed and why. Shown on a closed run. */
function Outcome({ run }: { run: AuditRun }) {
  const a = run.applied
  if (!a) return null
  const none = !a.missing.length && !a.found.length && !a.skipped.length
  return (
    <Panel title="What closing changed">
      <div className="space-y-3 text-[13.5px]" aria-live="polite">
        {none && <p className="text-dim">No asset was changed. The audit was closed and recorded, and neither “Mark the missing ones as missing” nor “Bring back the found ones” was applied.</p>}
        {a.missing.length > 0 && <p><b>Marked missing ({a.missing.length}):</b> <span className="wrap-anywhere text-dim">{a.missing.join(', ')}</span></p>}
        {a.found.length > 0 && <p><b>Brought back as available ({a.found.length}):</b> <span className="wrap-anywhere text-dim">{a.found.join(', ')}</span></p>}
        {a.skipped.length > 0 && (
          <div>
            <b className="text-warn">Left alone ({a.skipped.length}), with the reason:</b>
            <ul className="mt-1 space-y-1" aria-label="Assets that could not be changed">
              {a.skipped.map((s) => <li key={s.tag} className="rounded-lg bg-warn-d px-3 py-1.5 text-[13px]"><b>{s.tag}</b>: {s.reason}</li>)}
            </ul>
          </div>
        )}
      </div>
    </Panel>
  )
}

/**
 * One audit run: the progress, the lines (filter, search, page), marking in batches and the close with its two explicit choices. A closed run is
 * final and shows what closing changed, and what it left alone.
 */
export function AuditRunView({ id, onBack, onOpenAsset }: { id: string; onBack: () => void; onOpenAsset?: (id: string) => void }) {
  const qc = useQueryClient()
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [mark, setMark] = useState<{ id: string; tag: string }[] | null>(null)
  const [closing, setClosing] = useState(false)
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([filter, q]))
  const run = useQuery({
    queryKey: ['hrms', 'assets', 'audit', id, { filter, q, page }],
    queryFn: () => api<Listed<AuditRun>>(`/hrms/assets/audits/${id}${qs({ result: filter === 'all' ? '' : filter, q, page, limit: 50 })}`),
    placeholderData: keepPreviousData,
    retry: false,
  })
  const r = run.data?.data
  const pages = run.data?.meta
  const open = r?.status === 'open'
  const bar = useRef<HTMLDivElement>(null)
  const markFromBar = useRef(false)
  const [refocus, setRefocus] = useState(0)
  useEffect(() => {
    if (refocus) bar.current?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus()
  }, [refocus])
  const marks = useMutation({
    mutationFn: (v: { marks: { assetId: string; result: AuditResult }[]; bar: boolean }) => put<AuditRun>(`/hrms/assets/audits/${id}/lines`, { marks: v.marks }),
    onSuccess: (_d, v) => {
      toast.success(`Marked ${plural(v.marks.length, 'asset')} ${AUDIT_RESULT[v.marks[0].result].label.toLowerCase()}`)
      setPicked(new Set())
      // The toolbar's buttons are off once nothing is chosen: the keyboard goes back to its first control, not to the top of the page.
      if (v.bar) setRefocus((n) => n + 1)
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: errMsg,
  })
  const send = useSingle(marks.mutateAsync)

  if (run.error && !r) {
    return (
      <div className="space-y-3">
        <Button variant="secondary" onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden /> All audits</Button>
        <ErrorState error={run.error} onRetry={run.refetch} />
      </div>
    )
  }
  if (!r) return <div className="space-y-3" aria-busy="true" aria-label="Loading the audit"><Skeleton className="h-28" /><Skeleton className="h-64" /></div>

  const c = r.counts
  const lines = r.lines
  const allOn = lines.length > 0 && lines.every((l) => picked.has(l.assetId))
  const toggle = (aid: string, on: boolean) => setPicked((p) => { const n = new Set(p); if (on) n.add(aid); else n.delete(aid); return n })
  const chosen = lines.filter((l) => picked.has(l.assetId)).map((l) => ({ id: l.assetId, tag: l.tag }))
  const markThese = (result: AuditResult, list: { id: string }[], fromBar = false) => send({ marks: list.map((l) => ({ assetId: l.id, result })), bar: fromBar })
  const scope = r.scope === 'all' ? 'All assets' : r.scope === 'branch' ? `Branch ${r.branch?.name || ''}` : r.categoryLabel

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden /> All audits</Button>
        {open && <Button className="ml-auto" onClick={() => setClosing(true)}><Lock className="h-4 w-4" aria-hidden /> Close the audit</Button>}
      </div>
      <Panel>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 flex-1 wrap-anywhere text-[17px] font-extrabold tracking-tight">{r.title}</h2>
          <Badge tone={open ? 'info' : 'neutral'}>{open ? 'Open' : 'Closed'}</Badge>
        </div>
        <p className="mt-1 text-xs text-dim">{scope} · started {fmtDateTime(r.startedAt)}{r.startedBy ? ` by ${r.startedBy.name}` : ''}{r.closedAt ? ` · closed ${fmtDateTime(r.closedAt)}${r.closedBy ? ` by ${r.closedBy.name}` : ''}` : ''}</p>
        <div className="mt-3" role="progressbar" aria-label="Audit progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={r.progress.percent}>
          <div className="h-2 overflow-hidden rounded-full bg-s2"><div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${r.progress.percent}%` }} /></div>
        </div>
        <p className="mt-1 text-xs font-semibold text-dim">{r.progress.checked} of {r.progress.total} checked ({r.progress.percent}%)</p>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5" role="group" aria-label="Audit results">
          <Figure label="Found" value={c.found} tone="ok" />
          <Figure label="Not found" value={c.missing} tone={c.missing ? 'bad' : undefined} />
          <Figure label="In the wrong place" value={c.wrongPlace} tone={c.wrongPlace ? 'warn' : undefined} />
          <Figure label="Damaged" value={c.damaged} tone={c.damaged ? 'warn' : undefined} />
          <Figure label="Not checked" value={c.notChecked} />
        </div>
      </Panel>
      {!open && <Outcome run={r} />}
      {open && <Callout>Mark each asset as you find it. <b>Nothing about an asset changes</b> until you close the audit and choose to apply the result. Other people can mark at the same time: each keeps their marks.</Callout>}

      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          className={SEG_TOUCH}
          label="Result"
          value={filter}
          onChange={(f) => { setFilter(f); setPicked(new Set()) }}
          options={[
            { value: 'all', label: `All (${c.total})` },
            { value: 'not_checked', label: `Not checked (${c.notChecked})` },
            { value: 'found', label: `Found (${c.found})` },
            { value: 'missing', label: `Not found (${c.missing})` },
            { value: 'wrong_place', label: `Wrong place (${c.wrongPlace})` },
            { value: 'damaged', label: `Damaged (${c.damaged})` },
          ]}
        />
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setPicked(new Set()) }} placeholder="Asset number or name" aria-label="Search the audit lines" className="pl-9" />
        </div>
      </div>

      {open && lines.length > 0 && (
        <div ref={bar} className="sticky top-[4.75rem] z-10 flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-surface px-3 py-2 shadow-panel md:top-2" role="group" aria-label="Mark the chosen assets">
          <Checkbox className="min-h-9" checked={allOn} onChange={(on) => setPicked(on ? new Set(lines.map((l) => l.assetId)) : new Set())} label={<span className="font-semibold">Choose all {lines.length} on this page</span>} />
          <span className="text-xs font-semibold text-dim" role="status">{picked.size ? `${picked.size} chosen` : 'None chosen'}</span>
          <div className="ml-auto flex flex-wrap gap-1.5">
            {/* Busy is shown, not "disabled": a button that turns off under the keyboard drops the focus to the top of the page. */}
            <Button size="sm" className={cn('min-h-9', marks.isPending && 'opacity-60')} disabled={!picked.size} aria-busy={marks.isPending} onClick={() => markThese('found', chosen, true)}>{marks.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCheck className="h-4 w-4" aria-hidden />} Found</Button>
            <Button size="sm" variant="secondary" className={cn('min-h-9', marks.isPending && 'opacity-60')} disabled={!picked.size} aria-busy={marks.isPending} onClick={() => markThese('missing', chosen, true)}>Not found</Button>
            <Button size="sm" variant="secondary" className="min-h-9" disabled={!picked.size} onClick={() => { markFromBar.current = true; setMark(chosen) }}>Other marks…</Button>
          </div>
        </div>
      )}

      {!lines.length ? (
        <Panel><Empty title={q || filter !== 'all' ? 'No lines match' : 'No assets in this audit'} icon={<Search className="h-6 w-6" />}>{q || filter !== 'all' ? 'Try another group or other words.' : 'This audit has no assets.'}</Empty></Panel>
      ) : (
        <Panel pad={false}>
          <ul className="divide-y divide-line" aria-label="Audit lines">
            {lines.map((l) => <LineRow key={l.assetId} l={l} open={Boolean(open)} picked={picked.has(l.assetId)} onPick={(on) => toggle(l.assetId, on)} onMark={(res) => markThese(res, [{ id: l.assetId }])} onOther={() => { markFromBar.current = false; setMark([{ id: l.assetId, tag: l.tag }]) }} busy={marks.isPending} onOpenAsset={onOpenAsset} />)}
          </ul>
        </Panel>
      )}
      {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={(p) => { setPage(p); setPicked(new Set()) }} />}
      {mark && <MarkDialog auditId={id} assets={mark} onClose={() => setMark(null)} onDone={() => { setMark(null); setPicked(new Set()); if (markFromBar.current) setRefocus((n) => n + 1) }} />}
      {closing && <CloseAuditDialog run={r} onClose={() => setClosing(false)} onDone={() => setClosing(false)} />}
    </div>
  )
}

function LineRow({ l, open, picked, onPick, onMark, onOther, busy, onOpenAsset }: {
  l: AuditLine
  open: boolean
  picked: boolean
  onPick: (on: boolean) => void
  onMark: (r: AuditResult) => void
  onOther: () => void
  busy: boolean
  onOpenAsset?: (id: string) => void
}) {
  const res = AUDIT_RESULT[l.result]
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
      {open && <Checkbox className="min-h-9" checked={picked} onChange={onPick} label={<span className="sr-only">Choose {l.tag}</span>} />}
      <span className="min-w-0 flex-1 basis-56">
        <span className="flex flex-wrap items-center gap-1.5">
          {onOpenAsset ? <button type="button" className="inline-flex min-h-9 items-center font-bold text-accent hover:underline" onClick={() => onOpenAsset(l.assetId)}>{l.tag}</button> : <Link className="inline-flex min-h-9 items-center font-bold text-accent hover:underline" to={`/hrms/assets/inventory?asset=${l.assetId}`}>{l.tag}</Link>}
          <Badge tone={res.tone}>{res.label}</Badge>
        </span>
        <span className="block wrap-anywhere text-[13px] font-semibold">{l.name}</span>
        <span className="block text-xs text-dim">
          The system expects it <Badge tone={STATUS_TONE[l.expectedStatus]}>{l.expectedStatusLabel}</Badge>{l.expectedAssignee ? ` with ${who(l.expectedAssignee)}` : ''}
        </span>
        {l.note && <span className="block wrap-anywhere text-xs text-dim">Note: {l.note}</span>}
        {l.checkedAt && <span className="block text-xs text-faint">Marked {fmtDateTime(l.checkedAt)}{l.checkedBy ? ` by ${l.checkedBy.name}` : ''}</span>}
      </span>
      {open && (
        <span className="flex flex-wrap gap-1.5" role="group" aria-label={`Mark ${l.tag}`}>
          <Button size="sm" variant={l.result === 'found' ? 'primary' : 'secondary'} className={cn('min-h-9', busy && 'opacity-60')} aria-busy={busy} onClick={() => onMark('found')} aria-label={`Mark ${l.tag} found`}>Found</Button>
          <Button size="sm" variant={l.result === 'missing' ? 'danger' : 'secondary'} className={cn('min-h-9', busy && 'opacity-60')} aria-busy={busy} onClick={() => onMark('missing')} aria-label={`Mark ${l.tag} not found`}>Not found</Button>
          <Button size="sm" variant="ghost" className="min-h-9" onClick={onOther} aria-label={`Other marks for ${l.tag}`}>Other…</Button>
        </span>
      )}
    </li>
  )
}
