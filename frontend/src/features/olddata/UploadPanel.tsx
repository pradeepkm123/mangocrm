import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ExternalLink, FileSpreadsheet, Loader2, Pencil, Trash2, Undo2 } from 'lucide-react'
import { ApiError, api, del, get, post } from '@/lib/api'
import { fmtBytes } from '@/lib/files'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Sheet, useConfirm } from '@/components/ui/dialog'
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { BlockedLink, Callout, Fact, FileIcon, StatusBadge, WRAP } from './ui'
import { pageHeading, useFocusTarget, useReturnFocus } from './hooks'
import { FileDialog } from './FileDialog'
import { ImportDialog } from './ImportDialog'
import { ReturnDialog } from './ReturnDialog'
import { FILE_STATE, extOf, fmtDay, groupOf, isStale, plural, refreshOld, rupeesText, useKey, useOldMeta, useOpenFile, useSingle, when } from './util'
import type { HandledFile, HandledUpload, ImportMark } from './types'

/**
 * One upload, for Finance and the Super Admin: who sent it and what it says, each of its files (open it through the audited opener, file it
 * with typed details, read a spreadsheet into the system, undo a register import), and what can be done with the whole (start on it, return it
 * with a reason, delete it). Every request here is answered by the server with the upload as it now stands, and that is what is shown.
 */

const TARGET_WORDS = { register: 'the register of old records', customers: 'Customers', vendors: 'Vendors' } as const
const countsText = (c: ImportMark['counts']) => `${c.created ?? 0} added, ${c.updated ?? 0} updated, ${c.skipped ?? 0} skipped, ${c.invalid ?? 0} not read`

export function UploadPanel({ id, onClose, onSeeRecords }: { id: string; onClose: () => void; onSeeRecords: (batchId: string) => void }) {
  const qc = useQueryClient()
  const key = useKey()
  const confirm = useConfirm()
  const meta = useOldMeta().data
  const opener = useOpenFile()
  const top = useFocusTarget<HTMLHeadingElement>()
  useReturnFocus(pageHeading)

  const detail = useQuery({ queryKey: key('detail', id), queryFn: () => get<HandledUpload>(`/old-data/${id}`) })
  const up = detail.data

  const [returning, setReturning] = useState(false)
  const [filing, setFiling] = useState<string | null>(null)
  const [importing, setImporting] = useState<string | null>(null)

  // What the server sent back for this upload is what the panel shows; the lists around it are read again.
  const accept = (u: HandledUpload) => {
    qc.setQueryData(key('detail', id), u)
    refreshOld(qc, 'detail')
  }

  // Another person may have returned, deleted or taken back the upload while this panel was open: what it offers must not outlive that.
  const failed = (e: unknown) => {
    errMsg(e)
    if (isStale(e)) refreshOld(qc)
    else detail.refetch()
  }
  const gone = detail.error instanceof ApiError && detail.error.status === 404
  useEffect(() => {
    // The upload itself is known to be gone: only the lists around it are read again (not the upload, which would only say so twice more).
    if (gone) refreshOld(qc, 'detail')
  }, [gone, qc])

  const review = useMutation({
    mutationFn: () => post<HandledUpload>(`/old-data/${id}/status`, { status: 'in_review' }),
    onSuccess: (u) => {
      accept(u)
      toast.success('Marked as in review')
      top.focus()
    },
    onError: failed,
  })
  const reviewOnce = useSingle(review.mutateAsync)

  const unfile = useMutation({
    mutationFn: async (fileId: string) => (await api<{ data: HandledUpload }>(`/old-data/${id}/files/${fileId}/file`, { method: 'DELETE' })).data,
    onSuccess: (u) => {
      accept(u)
      toast.success('The filing details were taken off')
      top.focus()
    },
    onError: failed,
  })
  const unfileOnce = useSingle(unfile.mutateAsync)

  const undo = useMutation({
    mutationFn: async (batchId: string) => (await api<{ data: { upload: HandledUpload } }>(`/old-data/${id}/import/${batchId}`, { method: 'DELETE' })).data.upload,
    onSuccess: (u) => {
      accept(u)
      qc.invalidateQueries({ queryKey: ['olddata'] })
      toast.success('The import was taken back out of the register')
      top.focus()
    },
    onError: failed,
  })
  const undoOnce = useSingle(undo.mutateAsync)

  const remove = useMutation({
    mutationFn: () => del(`/old-data/${id}`),
    onSuccess: () => {
      toast.success('The upload was deleted')
      refreshOld(qc)
      onClose()
    },
    onError: failed,
  })
  const removeOnce = useSingle(remove.mutateAsync)

  const askDelete = async () => {
    if (!up) return
    const r = await confirm({
      title: 'Delete this upload?',
      body: `Its ${plural(up.files.length, 'file')} are removed for good, with their filing details. Anything read into the register must be undone first.`,
      confirm: 'Delete it',
      danger: true,
    })
    if (r.ok) removeOnce(undefined)
  }
  const askUnfile = async (f: HandledFile) => {
    const r = await confirm({ title: 'Take the filing details off?', body: 'The paper leaves the archive and goes back to waiting. The file itself stays in the upload.', confirm: 'Take them off' })
    if (r.ok) unfileOnce(f.id)
  }
  const askUndo = async (im: ImportMark) => {
    const r = await confirm({
      title: 'Undo this import?',
      body: `The ${plural(im.counts.created ?? 0, 'record')} it added leave the register. The same spreadsheet can be read in again. Nothing in the live books changes either way.`,
      confirm: 'Undo the import',
      danger: true,
    })
    if (r.ok) undoOnce(im.batchId)
  }

  const filingFile = up?.files.find((f) => f.id === filing)
  const importingFile = up?.files.find((f) => f.id === importing)
  const ended = up?.status === 'returned'

  return (
    <>
      <Sheet
        open
        onOpenChange={(o) => !o && onClose()}
        title={up ? `${up.kindLabel} · ${plural(up.files.length, 'file')}` : 'Old data upload'}
        description={up ? `Sent by ${up.uploader.name} on ${when(up.createdAt)}` : undefined}
      >
        {gone ? (
          <Callout tone="warn" role="alert" title="This upload is no longer there">
            Its sender may have taken it back, or someone deleted it. The list has been read again.
          </Callout>
        ) : detail.isError ? (
          <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
        ) : !up ? (
          <div className="space-y-2" aria-busy="true" aria-label="Loading"><Skeleton className="h-16" /><Skeleton className="h-32" /></div>
        ) : up ? (
          <div className="space-y-5">
            <section aria-label="Where it stands" className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 ref={top.ref} tabIndex={-1} className="text-[15px] font-extrabold outline-none">Where it stands</h3>
                <StatusBadge status={up.status} label={up.statusLabel} />
                {up.handledBy && <span className={cn('text-xs text-dim', WRAP)}>Started by {up.handledBy.name}{up.handledAt ? `, ${when(up.handledAt)}` : ''}</span>}
              </div>
              <dl className="grid gap-3 sm:grid-cols-3">
                <Fact label="Party">{up.partyName}</Fact>
                <Fact label="Period">{up.period}</Fact>
                <Fact label="Sent by">{up.uploader.name}</Fact>
              </dl>
              {up.note && (
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-dim">Note from the sender</p>
                  <p className={cn('mt-0.5 whitespace-pre-line text-[13.5px]', WRAP)}>{up.note}</p>
                </div>
              )}
              {ended && <Callout tone="bad" title="Returned to the sender">{up.returnReason}</Callout>}
              {!ended && (
                <div className="flex flex-wrap gap-2">
                  {up.status === 'received' && (
                    <Button variant="secondary" size="sm" className={cn(review.isPending && 'opacity-80')} aria-busy={review.isPending} onClick={() => reviewOnce(undefined)}>
                      {review.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Mark as in review
                    </Button>
                  )}
                  {(up.status === 'received' || up.status === 'in_review') && (
                    <Button variant="secondary" size="sm" onClick={() => setReturning(true)}>
                      <Undo2 className="h-4 w-4" aria-hidden /> Return with a reason
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" onClick={askDelete}>
                    <Trash2 className="h-4 w-4" aria-hidden /> Delete the upload
                  </Button>
                </div>
              )}
              {ended && (
                <Button variant="ghost" size="sm" onClick={askDelete}>
                  <Trash2 className="h-4 w-4" aria-hidden /> Delete the upload
                </Button>
              )}
            </section>

            {opener.blocked && <BlockedLink link={opener.blocked} onClose={opener.clearBlocked} />}

            <section aria-label="Files">
              <h3 className="mb-2 text-[15px] font-extrabold">Files</h3>
              <ul className="space-y-3">
                {up.files.map((f) => {
                  const reading = meta?.kinds.find((k) => k.key === up.kind)?.reads ?? null
                  return (
                    <li key={f.id} className="rounded-2xl border border-line bg-s2 p-3">
                      <div className="flex items-start gap-2">
                        <FileIcon meta={meta} name={f.name} className="mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <b className={cn('block text-[13.5px]', WRAP)}>{f.name}</b>
                          <span className="text-xs text-dim">{groupOf(meta, f.ext || extOf(f.name)) || 'File'} · {fmtBytes(f.size)}</span>
                        </div>
                        <Badge tone={FILE_STATE[f.state].tone}>{FILE_STATE[f.state].label}</Badge>
                      </div>

                      {f.filed && (
                        <dl className="mt-3 grid gap-2 rounded-xl bg-surface p-3 sm:grid-cols-2" aria-label="Filing details">
                          <Fact label="Date on the paper">{f.filed.docDate ? fmtDay(f.filed.docDate) : null}</Fact>
                          <Fact label="Amount">{f.filed.amount === null ? null : rupeesText(f.filed.amount)}</Fact>
                          <Fact label="Party">{f.filed.partyName}</Fact>
                          <Fact label="Reference">{f.filed.reference}</Fact>
                          {f.filed.note && <Fact label="Note">{f.filed.note}</Fact>}
                          <Fact label="Filed">{when(f.filed.at)}</Fact>
                        </dl>
                      )}

                      {f.imports.length > 0 && (
                        <ul className="mt-3 space-y-1.5" aria-label="Reading into the system">
                          {f.imports.map((im) => (
                            <li key={im.batchId} className={cn('rounded-xl bg-surface px-3 py-2 text-[13px]', WRAP)}>
                              {im.undone ? (
                                <>Read into {TARGET_WORDS[im.target]} on {when(im.at)}, then <b>taken back out</b>.</>
                              ) : (
                                <>
                                  Read into {TARGET_WORDS[im.target]} on {when(im.at)}: {countsText(im.counts)}.
                                  {im.target !== 'register' && <span className="text-dim"> Customers and vendors are changed or removed on their own pages.</span>}
                                </>
                              )}
                              {im.target === 'register' && !im.undone && (
                                <span className="mt-1 flex flex-wrap gap-2">
                                  <Button variant="secondary" size="sm" onClick={() => onSeeRecords(im.batchId)}>See these records</Button>
                                  <Button variant="ghost" size="sm" onClick={() => askUndo(im)}>Undo this import</Button>
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}

                      {!f.readable && f.readError && <Callout tone="warn" className="mt-3" title="This spreadsheet is filed, not read">{f.readError}</Callout>}
                      {f.readable && !reading && <p className="mt-2 text-xs text-dim">A spreadsheet sent as “{up.kindLabel}” is filed as a document, not read into the system.</p>}

                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button variant="secondary" size="sm" aria-label={`Open ${f.name}`} onClick={() => opener.open(up.id, f.id)}>
                          {opener.busy === f.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ExternalLink className="h-4 w-4" aria-hidden />} Open
                        </Button>
                        {!ended && (
                          <Button variant="secondary" size="sm" aria-label={`${f.filed ? 'Change the details of' : 'File'} ${f.name}`} onClick={() => setFiling(f.id)}>
                            <Pencil className="h-4 w-4" aria-hidden /> {f.filed ? 'Change details' : 'File it'}
                          </Button>
                        )}
                        {!ended && f.readable && reading && (
                          <Button variant="secondary" size="sm" aria-label={`Read ${f.name} into the system`} onClick={() => setImporting(f.id)}>
                            <FileSpreadsheet className="h-4 w-4" aria-hidden /> Read into the system
                          </Button>
                        )}
                        {!ended && f.filed && (
                          <Button variant="ghost" size="sm" aria-label={`Take the filing details off ${f.name}`} onClick={() => askUnfile(f)}>
                            Take the details off
                          </Button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </section>
          </div>
        ) : null}
      </Sheet>

      {returning && up && (
        <ReturnDialog
          upload={up}
          onClose={() => setReturning(false)}
          onReturned={(u) => {
            accept(u)
            setReturning(false)
            top.focus()
          }}
        />
      )}
      {filing && up && filingFile && (
        <FileDialog
          upload={up}
          file={filingFile}
          onClose={() => setFiling(null)}
          onSaved={(u) => {
            accept(u)
            setFiling(null)
          }}
        />
      )}
      {importing && up && importingFile && (
        <ImportDialog
          upload={up}
          file={importingFile}
          onClose={() => setImporting(null)}
          onUpload={accept}
          onSeeRecords={onSeeRecords}
        />
      )}
    </>
  )
}
