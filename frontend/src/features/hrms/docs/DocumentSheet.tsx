import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Ban, CheckCircle2, FilePlus2, Pencil, RefreshCw, Send } from 'lucide-react'
import { ApiError, api, get, patch, post, qs } from '@/lib/api'
import { fmtBytes } from '@/lib/files'
import { addDays, fmtDateTime, ymd } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented } from '@/components/ui/form'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Badge, ErrorState, Pagination, Skeleton, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { Detail } from '../ui'
import { useReturnFocus, usePage } from '../util'
import { GenerateDialog } from './GenerateDialog'
import { UploadDialog } from './UploadDialog'
import { BlockedLink, Callout, ExpiryBadge, OpenButton, StatusBadge } from './ui'
import type { AccessLog, EmpDoc, Listed, Released } from './types'
import { ACCESS_TEXT, DOC_STATUS, accessTone, emailText, fmtDay, personText, refreshOnConflict, sourceText, useAsk, useOnce, useOpenDocument } from './util'

type Tab = 'details' | 'versions' | 'log'

/**
 * One employee document, for HR: its details, every version (each opens in a new tab through the audited opener), who touched it,
 * and what can be done to it next: preview, approve, release, make it again, add a newer scan, revoke. The access log is read only
 * when its tab is opened, because reading it is itself recorded.
 */
export function DocumentSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useAsk()
  const profile = useAuth((s) => s.profile)
  useReturnFocus()
  const opener = useOpenDocument()
  const [tab, setTab] = useState<Tab>('details')
  const [refused, setRefused] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [released, setReleased] = useState<Released | null>(null)
  const [dialog, setDialog] = useState<'release' | 'again' | 'scan' | 'edit' | null>(null)
  const q = useQuery({ queryKey: ['hrms', 'doc', id], queryFn: () => get<EmpDoc>(`/hrms/documents/${id}`), retry: false })
  const d = q.data
  const done = () => qc.invalidateQueries({ queryKey: ['hrms'] })

  const cur = d?.versions.find((v) => v.n === d.currentVersion)
  const isSuper = profile?.role.key === 'tenant_admin'
  // The server refuses the person who made the current version (unless Super Admin): the button is not offered to them.
  const maker = Boolean(cur?.createdBy && cur.createdBy.id === profile?.user.id && !isSuper)
  // A letter is one made from a template: the server makes only those again. A form the system made (an asset handover) has no template.
  const letter = d?.source === 'generated' && d.template !== null
  const scanned = d?.source === 'uploaded'
  const live = d ? d.status !== 'revoked' : false

  const approve = useMutation({
    mutationFn: () => post<EmpDoc>(`/hrms/documents/${id}/approve`),
    onSuccess: (r) => {
      setRefused(null)
      setFailed(null)
      toast.success(`Approved ${r.referenceNo || r.title}, version ${r.currentVersion}. The clean PDF without the DRAFT watermark is made.`)
      done()
    },
    onError: (e) => {
      refreshOnConflict(qc, e)
      // A refusal for who may approve is shown as the server words it, and the button goes away; anything else is a failure of this try.
      if (e instanceof ApiError && e.status === 403) setRefused(e.message)
      else setFailed((e as Error).message)
    },
  })
  const revoke = useMutation({
    mutationFn: (reason: string) => post<EmpDoc>(`/hrms/documents/${id}/revoke`, { reason }),
    onSuccess: (r) => {
      toast.success(`Revoked “${r.title}”. The record and every version are kept.`)
      setReleased(null)
      done()
    },
    onError: (e) => {
      refreshOnConflict(qc, e)
      errMsg(e)
    },
  })

  const askApprove = async () => {
    if (!d) return
    const ok = (await confirm({
      title: `Approve “${d.title}”?`,
      body: `Version ${d.currentVersion} is approved as it was previewed, and its PDF is made again without the DRAFT watermark. You can still revoke it.`,
      confirm: 'Approve',
    })).ok
    if (ok) approve.mutate()
  }
  const askRevoke = async () => {
    if (!d) return
    const r = await confirm({
      title: `Revoke “${d.title}”?`,
      body: 'It stops counting as a document the employee has, and cannot be changed again. The record, every version and the access log are kept. HR still has to take back any copy already handed over.',
      confirm: 'Revoke',
      danger: true,
      reason: { label: 'Why is it revoked?', required: true },
    })
    if (r.ok && r.reason) revoke.mutate(r.reason)
  }

  const busy = approve.isPending || revoke.isPending
  const preview = letter && d?.status === 'draft'

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={d?.title || 'Document'}
      description={d ? <span className="[overflow-wrap:anywhere]">{d.typeLabel}{d.employee ? ` · ${personText(d.employee)}` : ''}</span> : undefined}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !d ? (
        <div className="space-y-2"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-32" /></div>
      ) : (
        <div className="space-y-4">
          <Segmented
            tabs
            label="Document"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'details', label: 'Details' },
              { value: 'versions', label: `Versions (${d.versions.length})` },
              { value: 'log', label: 'Access log' },
            ]}
          />
          {opener.blocked && <BlockedLink link={opener.blocked} onClose={opener.clearBlocked} />}

          {tab === 'details' && (
            <div className="space-y-4 text-[13.5px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge status={d.status} />
                <ExpiryBadge expiry={d.expiry} />
                <Badge>Version {d.currentVersion}</Badge>
                {d.referenceNo && <Badge tone="accent" className="max-w-full whitespace-normal [overflow-wrap:anywhere]">{d.referenceNo}</Badge>}
              </div>
              <p className="text-xs text-dim">{DOC_STATUS[d.status].hint}</p>

              {released && (
                <Callout tone={released.email.requested && !released.email.delivered ? 'warn' : 'ok'} role="status" title="Released">
                  <p>{released.notified ? 'The employee was told in the app that a document is ready with HR.' : 'The employee could not be told in the app.'} {emailText(released.email)}</p>
                  <p className="mt-1 font-semibold text-fg">Releasing does not show the document to the employee. HR hands it over: print it or send it.</p>
                </Callout>
              )}
              {refused && <Callout tone="bad" role="alert" title="You cannot approve this document">{refused}</Callout>}
              {failed && <Callout tone="bad" role="alert" title="It was not approved">{failed}</Callout>}
              {d.status === 'draft' && maker && !refused && (
                <Callout tone="info" title="Another person approves this">You made this version, so another HR person or the Super Admin approves it. The Super Admin may approve a letter they made themselves.</Callout>
              )}

              <div className="flex flex-wrap gap-2" role="group" aria-label="What you can do">
                <OpenButton busy={opener.busy === `${d.id}:`} onClick={() => opener.open(d.id)} variant={d.status === 'draft' ? 'primary' : 'secondary'}>
                  {preview ? 'Preview (watermarked draft)' : scanned ? 'Open the file' : 'Open the PDF'}
                </OpenButton>
                {d.status === 'draft' && !maker && !refused && (
                  <Button size="sm" className="min-h-9" onClick={askApprove} loading={approve.isPending} disabled={busy}><CheckCircle2 className="h-4 w-4" aria-hidden /> Approve</Button>
                )}
                {d.status === 'approved' && <Button size="sm" className="min-h-9" onClick={() => setDialog('release')} disabled={busy}><Send className="h-4 w-4" aria-hidden /> Release</Button>}
                {live && letter && <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setDialog('again')} disabled={busy}><RefreshCw className="h-4 w-4" aria-hidden /> Make it again</Button>}
                {live && scanned && <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setDialog('scan')} disabled={busy}><FilePlus2 className="h-4 w-4" aria-hidden /> Add a newer scan</Button>}
                {live && d.source !== 'payslip' && <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setDialog('edit')} disabled={busy}><Pencil className="h-4 w-4" aria-hidden /> Edit details</Button>}
                {live && <Button size="sm" variant="ghost" className="min-h-9 text-bad" onClick={askRevoke} loading={revoke.isPending} disabled={busy}><Ban className="h-4 w-4" aria-hidden /> Revoke</Button>}
              </div>
              {letter && d.status === 'draft' && <p className="text-xs text-faint">The preview carries a DRAFT watermark and is the only copy until the letter is approved.</p>}
              {live && letter && d.status !== 'draft' && <p className="text-xs text-faint">Making it again adds a new version and puts the letter back to draft; the version you have now stays in the history.</p>}

              <dl className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
                <Detail label="Employee">{d.employee ? <Link to={`/hrms/employees/${d.userId}`} className="text-accent underline">{personText(d.employee)}</Link> : 'A former employee'}</Detail>
                <Detail label="Type">{d.typeLabel}</Detail>
                <Detail label="Where it came from">{sourceText(d)}</Detail>
                {d.period && <Detail label="Payroll month">{d.period}</Detail>}
                {scanned && <Detail label="Valid until">{d.validUntil ? fmtDay(d.validUntil) : 'No last day'}</Detail>}
                <Detail label="Made">{fmtDateTime(d.createdAt)}{d.createdBy ? ` by ${d.createdBy.name}` : ''}</Detail>
                {d.approvedAt && <Detail label="Approved">{fmtDateTime(d.approvedAt)}{d.approvedBy ? ` by ${d.approvedBy.name}` : ''}</Detail>}
                {d.releasedAt && <Detail label="Released">{fmtDateTime(d.releasedAt)}{d.releasedBy ? ` by ${d.releasedBy.name}` : ''}</Detail>}
                {d.revokedAt && <Detail label="Revoked">{fmtDateTime(d.revokedAt)}{d.revokedBy ? ` by ${d.revokedBy.name}` : ''}</Detail>}
                {d.revokedReason && <Detail label="Reason it was revoked">{d.revokedReason}</Detail>}
              </dl>
            </div>
          )}

          {tab === 'versions' && (
            <div className="space-y-3">
              <p className="text-xs text-dim">Every version stays. Each opens in a new tab through a link that works for five minutes; every look is recorded in the access log.</p>
              <ul className="space-y-2" aria-label="Versions">
                {[...d.versions].sort((a, b) => b.n - a.n).map((v) => (
                  <li key={v.n} className="rounded-2xl border border-line bg-surface p-3.5 text-[13px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <b>Version {v.n}</b>
                      {v.current && <Badge tone="accent">Current</Badge>}
                      {letter && !v.final && <Badge tone="warn">Draft preview</Badge>}
                      {v.releasedAt ? <Badge tone="ok">Released</Badge> : v.approvedAt ? <Badge tone="info">Approved</Badge> : null}
                      <span className="ml-auto text-xs text-faint">{v.size ? fmtBytes(v.size) : ''}</span>
                    </div>
                    <p className="mt-1 text-xs text-dim">Made {fmtDateTime(v.createdAt)}{v.createdBy ? ` by ${v.createdBy.name}` : ''}{v.letterDate ? ` · letter dated ${fmtDay(v.letterDate)}` : ''}{v.templateVersion ? ` · template version ${v.templateVersion}` : ''}</p>
                    {v.approvedAt && <p className="text-xs text-dim">Approved {fmtDateTime(v.approvedAt)}{v.approvedBy ? ` by ${v.approvedBy.name}` : ''}</p>}
                    {v.releasedAt && <p className="text-xs text-dim">Released {fmtDateTime(v.releasedAt)}{v.releasedBy ? ` by ${v.releasedBy.name}` : ''}</p>}
                    {v.note && <p className="mt-1 break-words text-xs">{v.note}</p>}
                    <div className="mt-2">
                      <OpenButton busy={opener.busy === `${d.id}:${v.n}`} onClick={() => opener.open(d.id, v.n)} label={`${letter && !v.final ? 'Preview' : 'Open'} version ${v.n} in a new tab`}>
                        {letter && !v.final ? 'Preview' : 'Open'}
                      </OpenButton>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {tab === 'log' && <AccessLogView id={d.id} />}
        </div>
      )}

      {dialog === 'release' && d && <ReleaseDialog doc={d} onClose={() => setDialog(null)} onReleased={(r) => { setDialog(null); setReleased(r); setTab('details'); done() }} />}
      {dialog === 'again' && d && <GenerateDialog document={d} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setReleased(null); setRefused(null); setTab('details') }} />}
      {dialog === 'scan' && d && <UploadDialog document={d} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setTab('versions') }} />}
      {dialog === 'edit' && d && <EditDialog doc={d} onClose={() => setDialog(null)} />}
    </Sheet>
  )
}

/** The people and times behind a document. Read only when this tab is opened: the read is recorded, so it is not refetched by every change in the company. */
function AccessLogView({ id }: { id: string }) {
  const [page, setPage] = usePage(id)
  // Not under the "hrms" key on purpose: every change in the company refreshes those, and each read of this log is an audited action.
  const log = useQuery({ queryKey: ['doc-access-log', id, page], queryFn: () => api<Listed<AccessLog>>(`/hrms/documents/${id}/access-log${qs({ page, limit: 20 })}`), gcTime: 0, refetchOnWindowFocus: false, retry: false })
  const rows = log.data?.data.items
  const meta = log.data?.meta
  return (
    <div className="space-y-3">
      <p className="text-xs text-dim">Who looked at, changed, approved, released or revoked this document, newest first. Reading this log is recorded too.</p>
      {log.error && !rows ? <ErrorState error={log.error} onRetry={log.refetch} /> : !rows ? <SkeletonRows rows={4} /> : !rows.length ? (
        <p className="rounded-xl bg-s2 px-4 py-6 text-center text-[13px] text-dim">Nothing has been recorded yet.</p>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-2xl border border-line bg-surface" aria-label="Access log">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5 text-[13px]">
                <span className="w-32 shrink-0 text-xs text-faint">{fmtDateTime(r.at)}</span>
                <Badge tone={accessTone(r.action)}>{ACCESS_TEXT[r.action]}</Badge>
                <span className="min-w-0 flex-1 break-words">
                  <b>{r.userName || 'The system'}</b>
                  {r.versionN ? ` · version ${r.versionN}` : ''}
                  {r.note ? ` · ${r.note}` : ''}
                </span>
                {r.ip && <span className="text-xs text-faint">{r.ip}</span>}
              </li>
            ))}
          </ul>
          {meta && <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />}
        </>
      )}
    </div>
  )
}

/** Release an approved document: the employee is told in the app, and HR may ask for an email as well. The answer says what really happened. */
function ReleaseDialog({ doc, onClose, onReleased }: { doc: EmpDoc; onClose: () => void; onReleased: (r: Released) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const [email, setEmail] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const release = useMutation({
    mutationFn: () => post<Released>(`/hrms/documents/${doc.id}/release`, { emailEmployee: email }),
    onSuccess: (r) => {
      toast.success(`Released “${doc.title}”. ${emailText(r.email)}`)
      onReleased(r)
    },
    onError: (e) => {
      refreshOnConflict(qc, e)
      setProblem((e as Error).message)
    },
  })
  const go = useOnce((settled) => release.mutate(undefined, { onSettled: settled }))
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Release “${doc.title}”?`}
      description={`Version ${doc.currentVersion} is frozen as it is.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => { setProblem(null); go() }} loading={release.isPending}>Release</Button>
        </>
      }
    >
      <div className="space-y-4 text-[13.5px]">
        <p>The employee is told in the app that a document is ready with HR. <b>That does not show them the document.</b> HR hands it over: print it or send it.</p>
        <div className="rounded-2xl border border-line p-3.5">
          <Checkbox checked={email} onChange={setEmail} label={<span className="font-semibold">Also email the PDF to the employee</span>} />
          <p className="mt-1.5 text-xs text-faint">Only if mail is set up for the company. The PDF of this version goes to the employee’s registered address as an attachment. When mail is not set up, or the file cannot be emailed (only PDFs are), nothing is emailed and the answer says so.</p>
        </div>
        {problem && <Callout tone="bad" role="alert" title="It was not released">{problem}</Callout>}
      </div>
    </Dialog>
  )
}

/** Change a document's title, and a filed paper's last day. */
function EditDialog({ doc, onClose }: { doc: EmpDoc; onClose: () => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const [title, setTitle] = useState(doc.title)
  const [validUntil, setValidUntil] = useState(doc.validUntil || '')
  const [problem, setProblem] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')
  const today = ymd()
  const save = useMutation({
    mutationFn: () => patch<EmpDoc>(`/hrms/documents/${doc.id}`, { ...(title.trim() !== doc.title ? { title: title.trim() } : {}), ...(doc.source === 'uploaded' && validUntil !== (doc.validUntil || '') ? { validUntil: validUntil || null } : {}) }),
    onSuccess: () => {
      toast.success('Saved')
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onClose()
    },
    onError: (e) => {
      refreshOnConflict(qc, e)
      setProblem(e instanceof ApiError ? e.fieldErrors() : {})
      setMessage((e as Error).message)
    },
  })
  const unchanged = title.trim() === doc.title && validUntil === (doc.validUntil || '')
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Edit the details"
      description="The title and, for a filed paper, the last day it is valid. The change is recorded in the audit history."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="doc-edit" type="submit" loading={save.isPending} disabled={unchanged || title.trim().length < 2}>Save</Button>
        </>
      }
    >
      <form id="doc-edit" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); setMessage(''); setProblem({}); save.mutate() }}>
        <Field label="Title" error={problem.title || (title.trim().length < 2 ? 'Give the document a title' : undefined)}>
          <Input value={title} maxLength={150} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        {doc.source === 'uploaded' && (
          <Field label="Valid until" error={problem.validUntil} hint="Leave it empty for a paper with no last day.">
            <Input type="date" value={validUntil} max={addDays(today, 366 * 50)} onChange={(e) => setValidUntil(e.target.value)} className="sm:max-w-48" />
          </Field>
        )}
        {message && !Object.keys(problem).length && <Callout tone="bad" role="alert" title="It was not saved">{message}</Callout>}
      </form>
    </Dialog>
  )
}
