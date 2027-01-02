import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Inbox, Search, X } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Segmented, Select } from '@/components/ui/form'
import { Empty, ErrorState, Pagination, SkeletonRows } from '@/components/ui/misc'
import { usePeople } from '../shared'
import { FilterField, StatusBadge, WRAP } from './ui'
import { UploadPanel } from './UploadPanel'
import { plural, useKey, useOldMeta, when } from './util'
import type { HandledUpload, KindKey, Listed, StatusKey } from './types'

/**
 * The inbox of Finance and the Super Admin: every upload of the company, newest first, with the counts by status the server worked out.
 * A row opens the upload in a panel, where its files are opened, filed or read into the system.
 */
const LIMIT = 20

type Filters = { status: StatusKey | 'all'; kind: KindKey | ''; uploaderId: string; from: string; to: string; q: string }
const NONE: Filters = { status: 'all', kind: '', uploaderId: '', from: '', to: '', q: '' }

export function InboxTab({ onSeeRecords }: { onSeeRecords: (batchId: string) => void }) {
  const key = useKey()
  const meta = useOldMeta().data
  const people = usePeople()
  const [f, setF] = useState<Filters>(NONE)
  const [dq, setDq] = useState('')
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState<string | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setDq(f.q.trim()), 300)
    return () => clearTimeout(t)
  }, [f.q])
  const set = (p: Partial<Filters>) => {
    setF((x) => ({ ...x, ...p }))
    setPage(1)
  }
  const filtered = f.status !== 'all' || f.kind || f.uploaderId || f.from || f.to || f.q

  const list = useQuery({
    queryKey: key('inbox', f.status, f.kind, f.uploaderId, f.from, f.to, dq, page),
    queryFn: () =>
      api<Listed<HandledUpload, { counts: Record<StatusKey, number> }>>(
        `/old-data${qs({ status: f.status === 'all' ? undefined : f.status, kind: f.kind, uploaderId: f.uploaderId, from: f.from, to: f.to, q: dq, page, limit: LIMIT })}`,
      ),
    placeholderData: keepPreviousData,
  })
  const rows = list.data?.data
  const counts = list.data?.meta.counts

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="od-inbox-heading" tabIndex={-1} className="text-[17px] font-extrabold tracking-tight outline-none">
          Inbox
        </h2>
        <Segmented<StatusKey | 'all'>
          label="Show uploads"
          value={f.status}
          onChange={(s) => set({ status: s })}
          options={[{ value: 'all', label: 'All' }, ...(meta?.statuses.map((s) => ({ value: s.key, label: counts ? `${s.label} (${counts[s.key] ?? 0})` : s.label })) || [])]}
        />
      </div>

      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <FilterField label="Search" className="sm:col-span-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dim" aria-hidden />
            <Input aria-label="Search the uploads" className="pl-9" value={f.q} maxLength={100} onChange={(e) => set({ q: e.target.value })} placeholder="Party, period, note or sender…" />
          </div>
        </FilterField>
        <FilterField label="Kind">
          <Select aria-label="Kind" value={f.kind} onChange={(e) => set({ kind: e.target.value as KindKey | '' })}>
            <option value="">Every kind</option>
            {meta?.kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
          </Select>
        </FilterField>
        <FilterField label="Sent by">
          <Select aria-label="Sent by" value={f.uploaderId} onChange={(e) => set({ uploaderId: e.target.value })}>
            <option value="">Anyone</option>
            {people.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </FilterField>
        <FilterField label="Sent from">
          <Input type="date" aria-label="Sent from" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} />
        </FilterField>
        <FilterField label="Sent up to">
          <Input type="date" aria-label="Sent up to" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} />
        </FilterField>
      </div>
      {filtered && (
        <Button variant="ghost" size="sm" onClick={() => { setF(NONE); setPage(1) }}>
          <X className="h-4 w-4" aria-hidden /> Clear the filters
        </Button>
      )}

      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !rows ? (
        <SkeletonRows rows={4} />
      ) : !rows.length ? (
        <Empty icon={<Inbox className="h-6 w-6" />} title={filtered ? 'Nothing matches these filters' : 'Nothing has been sent in yet'}>
          {filtered ? 'Change or clear the filters to see the others.' : 'When someone in the company sends old papers or spreadsheets, they arrive here.'}
        </Empty>
      ) : (
        <>
          <ul className="space-y-2" aria-label="Uploads" aria-busy={list.isFetching}>
            {rows.map((u) => (
              <li key={u.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(u.id)}
                  className="grid min-h-16 w-full gap-x-4 gap-y-1 rounded-2xl border border-card-line bg-surface px-4 py-3 text-left shadow-panel outline-none transition hover:border-accent/50 focus-visible:ring-4 focus-visible:ring-[var(--ring)] md:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)_auto] md:items-center"
                >
                  <span className="min-w-0">
                    <b className={cn('block text-[14px]', WRAP)}>
                      {u.kindLabel}
                      {u.partyName ? ` · ${u.partyName}` : ''}
                    </b>
                    <span className={cn('block text-xs text-dim', WRAP)}>{u.period || 'No period given'}</span>
                  </span>
                  <span className={cn('text-[13px]', WRAP)}>
                    <span className="text-dim">Sent by </span>
                    {u.uploader.name}
                    <span className="block text-xs text-dim">{when(u.createdAt)}</span>
                  </span>
                  <span className="text-[13px]">
                    {plural(u.summary.files, 'file')}
                    <span className="block text-xs text-dim">
                      {u.summary.pending} waiting · {u.summary.filed} filed · {u.summary.imported} read in
                    </span>
                  </span>
                  <span className="justify-self-start md:justify-self-end">
                    <StatusBadge status={u.status} label={u.statusLabel} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <Pagination page={list.data!.meta.page} pages={list.data!.meta.pages} total={list.data!.meta.total} onPage={setPage} />
        </>
      )}

      {openId && <UploadPanel id={openId} onClose={() => setOpenId(null)} onSeeRecords={onSeeRecords} />}
    </div>
  )
}
