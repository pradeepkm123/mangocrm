import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, FilePlus2, FolderOpen, Upload } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge, Empty, ErrorState, Panel, Skeleton } from '@/components/ui/misc'
import { DocumentSheet } from './DocumentSheet'
import type { Picked } from './EmployeePicker'
import { GenerateDialog } from './GenerateDialog'
import { UploadDialog } from './UploadDialog'
import { Callout, ExpiryBadge, StatusBadge } from './ui'
import type { EmpDoc, Vault } from './types'
import { fmtDay } from './util'

type Make = { kind: 'generate' | 'upload'; type?: string }

/**
 * One person's document vault: the papers the company requires of everyone, each shown as held or as a prompt to make or file it
 * (the two buttons start the dialogs with this person and that paper already chosen), and everything filed, by type.
 */
export function VaultView({ id, who }: { id: string; who: Picked }) {
  const [make, setMake] = useState<Make | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['hrms', 'vault', id], queryFn: () => get<Vault>(`/hrms/employees/${id}/documents`) })
  const v = q.data
  const how = new Map((v?.types || []).map((t) => [t.key, t.how]))
  const counts = (v?.documents || []).filter((d) => d.status !== 'revoked')
  // Documents by type, in the order the server gave them (newest change first); a type appears where its latest document is.
  const groups = new Map<string, { label: string; docs: EmpDoc[] }>()
  for (const d of v?.documents || []) {
    const g = groups.get(d.type) || { label: d.typeLabel, docs: [] }
    g.docs.push(d)
    groups.set(d.type, g)
  }
  return (
    <Panel
      title="Document vault"
      actions={
        <>
          <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setMake({ kind: 'upload' })} disabled={!v}><Upload className="h-4 w-4" aria-hidden /> Upload a scanned paper</Button>
          <Button size="sm" className="min-h-9" onClick={() => setMake({ kind: 'generate' })} disabled={!v}><FilePlus2 className="h-4 w-4" aria-hidden /> Generate a letter</Button>
        </>
      }
    >
      {q.error && !v ? <ErrorState error={q.error} onRetry={q.refetch} /> : !v ? (
        <div className="space-y-2" aria-busy="true"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
      ) : (
        <div className="space-y-5">
          <p className="text-xs text-dim">
            {counts.length} {counts.length === 1 ? 'document' : 'documents'} held{v.missing.length ? `, ${v.missing.length} of the ${v.required.length} required missing` : v.required.length ? `. All ${v.required.length} required documents are held` : ''}.
            Only HR and the Super Admin can see this vault; the employee is not shown anything until HR hands it over.
          </p>
          {v.expired.length > 0 && (
            <Callout tone="bad" role="status" title={`${v.expired.length === 1 ? 'A paper has' : `${v.expired.length} papers have`} expired`}>
              <ul className="mt-1 space-y-1">
                {v.expired.map((x) => (
                  <li key={x.id}><button type="button" onClick={() => setOpen(x.id)} className="min-h-9 text-left font-semibold text-accent underline [overflow-wrap:anywhere]">{x.title}</button> ran out on {fmtDay(x.validUntil)}.</li>
                ))}
              </ul>
            </Callout>
          )}

          {v.required.length > 0 && (
            <section aria-label="Required documents">
              <h4 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-faint">Required documents</h4>
              <ul className="space-y-1.5">
                {v.required.map((r) => {
                  const held = v.documents.find((d) => d.type === r.type && (d.status === 'approved' || d.status === 'released'))
                  const draft = v.documents.find((d) => d.type === r.type && d.status === 'draft')
                  const template = how.get(r.type) === 'template'
                  return (
                    <li key={r.type} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl bg-s2 px-3 py-2">
                      <span className="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-semibold sm:basis-56">
                        {held ? <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" aria-hidden /> : <span className="h-2 w-2 shrink-0 rounded-full bg-warn" aria-hidden />}
                        <span className="min-w-0 break-words">{r.label}</span>
                        <Badge tone={held ? 'ok' : 'warn'}>{held ? 'Held' : 'Missing'}</Badge>
                        {!held && draft && <Badge tone="info">Draft waiting for approval</Badge>}
                      </span>
                      {held ? (
                        <Button size="sm" variant="ghost" className="min-h-9" onClick={() => setOpen(held.id)} aria-label={`Open the ${r.label.toLowerCase()}`}>Open</Button>
                      ) : (
                        <span className="flex flex-wrap gap-1.5">
                          {draft ? (
                            <Button size="sm" className="min-h-9" onClick={() => setOpen(draft.id)} aria-label={`Open the draft ${r.label.toLowerCase()}`}>Open the draft</Button>
                          ) : (
                            template && <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setMake({ kind: 'generate', type: r.type })} aria-label={`Generate the ${r.label.toLowerCase()}`}><FilePlus2 className="h-3.5 w-3.5" aria-hidden /> Generate</Button>
                          )}
                          <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setMake({ kind: 'upload', type: r.type })} aria-label={`Upload the ${r.label.toLowerCase()}`}><Upload className="h-3.5 w-3.5" aria-hidden /> Upload</Button>
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          <section aria-label="Everything filed">
            <h4 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-faint">Everything filed, by type</h4>
            {!groups.size ? (
              <Empty title="Nothing is filed for this person yet" icon={<FolderOpen className="h-6 w-6" />}>Generate a letter or upload a scanned paper to start their vault.</Empty>
            ) : (
              <div className="space-y-3">
                {[...groups.entries()].map(([type, g]) => (
                  <div key={type}>
                    <h5 className="mb-1 text-[13px] font-extrabold">{g.label} <span className="font-semibold text-faint">({g.docs.length})</span></h5>
                    <ul className="divide-y divide-line rounded-2xl border border-line bg-surface" aria-label={g.label}>
                      {g.docs.map((d) => (
                        <li key={d.id}>
                          <button type="button" onClick={() => setOpen(d.id)} aria-label={`${d.title}: open, ${d.status}`} className="flex min-h-11 w-full flex-wrap items-center gap-x-2 gap-y-1 px-3.5 py-2.5 text-left hover:bg-hover">
                            <span className="min-w-0 basis-full break-words text-[13px] font-semibold sm:flex-1 sm:basis-0">{d.title}{d.referenceNo ? <span className="font-normal text-faint"> · {d.referenceNo}</span> : null}</span>
                            <StatusBadge status={d.status} />
                            <ExpiryBadge expiry={d.expiry} />
                            {d.currentVersion > 1 && <Badge>Version {d.currentVersion}</Badge>}
                            <span className="text-xs text-faint">{fmtDate(d.updatedAt)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
      {open && <DocumentSheet id={open} onClose={() => setOpen(null)} />}
      {make?.kind === 'generate' && <GenerateDialog employee={who} type={make.type} onClose={() => setMake(null)} onDone={(d) => { setMake(null); setOpen(d.id) }} />}
      {make?.kind === 'upload' && <UploadDialog employee={who} type={make.type} onClose={() => setMake(null)} onDone={(d) => { setMake(null); setOpen(d.id) }} />}
    </Panel>
  )
}
