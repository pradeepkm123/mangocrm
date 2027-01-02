import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FolderOpen, Undo2 } from 'lucide-react'
import { api, post, qs } from '@/lib/api'
import { fmtBytes } from '@/lib/files'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { useConfirm } from '@/components/ui/dialog'
import { Empty, ErrorState, Pagination, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { Callout, FileIcon, StatusBadge, WRAP } from './ui'
import { useFocusTarget } from './hooks'
import { extOf, groupOf, plural, useKey, useOldMeta, useSingle, when } from './util'
import type { Listed, OwnUpload, StatusKey } from './types'

/**
 * The person's own uploads: what they sent, where each stands, and why one was returned. Nothing of what Finance made of it is shown, and the
 * files cannot be opened again from here. An upload can be taken back while it is only "received".
 */
const LIMIT = 20

export function MineTab({ onSend }: { onSend: () => void }) {
  const qc = useQueryClient()
  const key = useKey()
  const confirm = useConfirm()
  const meta = useOldMeta().data
  const [status, setStatus] = useState<StatusKey | 'all'>('all')
  const [page, setPage] = useState(1)
  const heading = useFocusTarget<HTMLHeadingElement>()

  const list = useQuery({
    queryKey: key('mine', status, page),
    queryFn: () => api<Listed<OwnUpload>>(`/old-data/mine${qs({ status: status === 'all' ? undefined : status, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })

  const withdraw = useMutation({
    mutationFn: (id: string) => post<{ id: string; withdrawn: boolean }>(`/old-data/${id}/withdraw`),
    onSuccess: () => {
      toast.success('Upload taken back')
      qc.invalidateQueries({ queryKey: ['olddata'] })
      // The card that was pressed is gone: focus goes to the heading of the list.
      heading.focus()
    },
    onError: (e) => {
      errMsg(e)
      // Finance may have started on it meanwhile: show how it stands now.
      qc.invalidateQueries({ queryKey: ['olddata'] })
    },
  })
  const withdrawOnce = useSingle(withdraw.mutateAsync)

  const ask = async (u: OwnUpload) => {
    const r = await confirm({
      title: 'Take this upload back?',
      body: `Its ${plural(u.files.length, 'file')} will be removed and Finance will not see it. You can send them again later.`,
      confirm: 'Take it back',
      danger: true,
    })
    if (r.ok) withdrawOnce(u.id)
  }

  const rows = list.data?.data
  const total = list.data?.meta.total ?? 0
  const filters: { value: StatusKey | 'all'; label: string }[] = [{ value: 'all', label: 'All' }, ...(meta?.statuses.map((s) => ({ value: s.key, label: s.label })) || [])]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 ref={heading.ref} tabIndex={-1} className="text-[17px] font-extrabold tracking-tight outline-none">
          My uploads
        </h2>
        <Segmented<StatusKey | 'all'>
          label="Show uploads"
          value={status}
          onChange={(s) => {
            setStatus(s)
            setPage(1)
          }}
          options={filters}
        />
      </div>

      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !rows ? (
        <SkeletonRows rows={3} />
      ) : !rows.length ? (
        <Empty
          icon={<FolderOpen className="h-6 w-6" />}
          title={status === 'all' ? 'You have not sent anything yet' : 'No uploads in this state'}
          action={status === 'all' ? <Button onClick={onSend}>Send old data</Button> : <Button variant="secondary" onClick={() => setStatus('all')}>Show all my uploads</Button>}
        >
          {status === 'all' ? 'Send in old payment receipts, invoices, customer and vendor details or ledgers. They show here, with where each one stands.' : 'Change the filter to see the others.'}
        </Empty>
      ) : (
        <>
          <ul className="space-y-3" aria-label="My uploads" aria-busy={list.isFetching}>
            {rows.map((u) => (
              <li key={u.id} className="rounded-panel border border-card-line bg-surface p-4 shadow-panel md:p-5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className={cn('min-w-0 flex-1 text-[15px] font-extrabold', WRAP)}>
                    {u.kindLabel}
                    {u.partyName ? ` · ${u.partyName}` : ''}
                  </h3>
                  <StatusBadge status={u.status} label={u.statusLabel} />
                </div>
                <p className="mt-0.5 text-xs text-dim">
                  Sent {when(u.createdAt)}
                  {u.period ? ` · ${u.period}` : ''} · {plural(u.files.length, 'file')}
                </p>
                {u.note && <p className={cn('mt-2 text-[13px] text-dim', WRAP)}>{u.note}</p>}
                {u.status === 'returned' && (
                  <Callout tone="bad" className="mt-3" title="Returned to you">
                    {u.returnReason || 'Finance returned this upload.'} Send it again with what was asked for.
                  </Callout>
                )}
                <ul className="mt-3 space-y-1.5" aria-label="Files of this upload">
                  {u.files.map((f, i) => (
                    <li key={`${f.name}-${i}`} className="flex items-start gap-2 text-[13px]">
                      <FileIcon meta={meta} name={f.name} className="mt-0.5 h-4 w-4" />
                      <span className={cn('min-w-0 flex-1 font-semibold', WRAP)}>{f.name}</span>
                      <span className="shrink-0 text-xs text-dim">
                        {groupOf(meta, f.ext || extOf(f.name)) || 'File'} · {fmtBytes(f.size)}
                      </span>
                    </li>
                  ))}
                </ul>
                {u.canWithdraw && (
                  <div className="mt-3">
                    <Button variant="secondary" size="sm" onClick={() => ask(u)} aria-label={`Take it back: ${u.kindLabel}, sent ${when(u.createdAt)}`}>
                      <Undo2 className="h-4 w-4" aria-hidden /> Take it back
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <Pagination page={list.data!.meta.page} pages={list.data!.meta.pages} total={total} onPage={setPage} />
        </>
      )}
    </div>
  )
}
