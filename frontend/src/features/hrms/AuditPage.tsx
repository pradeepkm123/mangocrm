import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { History, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { fmtDateTime, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import type { AuditList, AuditRow, Listed } from './types'
import { Detail } from './ui'
import { actionLabel, actionTone, usePage, useDebounced, useReturnFocus } from './util'


/** One side of a change in words: empty, the text, or a list or object as it is written. */
const shown = (v: unknown) => (v === null || v === undefined || v === '' ? '(empty)' : typeof v === 'object' ? JSON.stringify(v) : String(v))

/** A change as one line: "title: Old → New". */
const changeText = (k: string, c: { from: unknown; to: unknown }) => `${k}: ${shown(c.from)} → ${shown(c.to)}`

/** HR audit history: every audited action of the HR area, newest first, for HR and the Super Admin. */
export default function AuditPage() {
  const [f, setF] = useState({ action: '', userId: '', from: '', to: '', q: '' })
  const [row, setRow] = useState<AuditRow | null>(null)
  const q = useDebounced(f.q.trim())
  const [page, setPage] = usePage(JSON.stringify([f.action, f.userId, f.from, f.to, q]))
  const set = (k: keyof typeof f, v: string) => {
    setF((x) => ({ ...x, [k]: v }))
  }
  const backwards = !!f.from && !!f.to && f.from > f.to
  const list = useQuery({
    queryKey: ['hrms', 'audit', { ...f, q, page }],
    queryFn: () => api<Listed<AuditList>>(`/hrms/audit${qs({ action: f.action, userId: f.userId, from: f.from, to: f.to, q, page })}`),
    placeholderData: keepPreviousData,
    enabled: !backwards,
  })
  const d = list.data?.data
  const meta = list.data?.meta
  const kinds = [...new Set((d?.actions || []).map((a) => a.split('.').slice(0, 2).join('.')))]
  const filtered = Object.values({ ...f, q }).some(Boolean)
  return (
    <div className="page-in">
      <PageHeader kicker="HR" title="HR audit history" subtitle="Every action taken in the HR area: who did it, when, and what changed. Only HR and the Super Admin can read it." />
      <Panel>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <Field label="Kind of action">
            <Select value={f.action} onChange={(e) => set('action', e.target.value)}>
              <option value="">All actions</option>
              {kinds.length > 0 && <optgroup label="Everything of one kind">{kinds.map((k) => <option key={k} value={k}>{actionLabel(k)} (all)</option>)}</optgroup>}
              {(d?.actions || []).length > 0 && <optgroup label="One action">{(d?.actions || []).map((a) => <option key={a} value={a}>{actionLabel(a)}</option>)}</optgroup>}
            </Select>
          </Field>
          <Field label="Done by">
            <Select value={f.userId} onChange={(e) => set('userId', e.target.value)}>
              <option value="">Anyone</option>
              {(d?.people || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="From (day)">
            <Input type="date" value={f.from} max={f.to || ymd()} onChange={(e) => set('from', e.target.value)} />
          </Field>
          <Field label="To (day)" error={backwards ? 'The first day must not be after the last day' : undefined}>
            <Input type="date" value={f.to} min={f.from || undefined} max={ymd()} onChange={(e) => set('to', e.target.value)} />
          </Field>
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input value={f.q} onChange={(e) => setF((x) => ({ ...x, q: e.target.value }))} placeholder="Search the summaries" aria-label="Search the history" className="pl-9" />
            </div>
          </Field>
        </div>
        {filtered && (
          <div className="mb-3">
            <Button size="sm" variant="ghost" onClick={() => { setF({ action: '', userId: '', from: '', to: '', q: '' })  }}>Clear the filters</Button>
          </div>
        )}
        {backwards ? null : list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows /> : !d.items.length ? (
          <Empty title={filtered ? 'Nothing matches these filters' : 'Nothing has been recorded yet'} icon={<History className="h-6 w-6" />}>
            {filtered ? 'Try fewer filters, or another day.' : 'When someone posts an announcement or sets up an event, it is recorded here.'}
          </Empty>
        ) : (
          <>
            <ul className="divide-y divide-line" aria-label="HR actions">
              {d.items.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => setRow(r)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-1 py-2.5 text-left text-[13px] hover:bg-hover">
                    <span className="w-36 shrink-0 text-xs text-faint">{fmtDateTime(r.createdAt)}</span>
                    <Badge tone={actionTone(r.action)}>{actionLabel(r.action)}</Badge>
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{r.summary}</span>
                    <span className="text-xs font-semibold text-dim">{r.userName || 'The system'}</span>
                  </button>
                </li>
              ))}
            </ul>
            {meta && <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />}
          </>
        )}
      </Panel>
      {row && <AuditDetail row={row} onClose={() => setRow(null)} />}
    </div>
  )
}

/** One audited action in full: who, what, on which record, and each change as old → new. */
function AuditDetail({ row, onClose }: { row: AuditRow; onClose: () => void }) {
  useReturnFocus()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={actionLabel(row.action)} description={fmtDateTime(row.createdAt)} footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      <div className="space-y-4 text-[13.5px]">
        <p className="break-words font-semibold">{row.summary}</p>
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          <Detail label="Done by">{row.userName || 'The system'}</Detail>
          <Detail label="Action">{row.action}</Detail>
          {row.entity && <Detail label="On">{row.entity}</Detail>}
          {row.ip && <Detail label="From the address">{row.ip}</Detail>}
        </dl>
        {row.changes && Object.keys(row.changes).length > 0 && (
          <div>
            <b className="mb-1 block text-xs font-bold uppercase tracking-wider text-faint">What changed</b>
            <ul className="space-y-1" aria-label="Changes">
              {Object.entries(row.changes).map(([k, c]) => (
                <li key={k} className="break-words rounded-lg bg-s2 px-3 py-1.5">{c && typeof c === 'object' && 'from' in c ? changeText(k, c) : `${k}: ${JSON.stringify(c)}`}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Dialog>
  )
}
