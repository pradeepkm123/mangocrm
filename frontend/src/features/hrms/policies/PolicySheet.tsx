import { useRef, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { FilePlus2, Megaphone, Pencil } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
import { fmtBytes } from '@/lib/files'
import { fmtDateTime } from '@/lib/utils'
import { Button, buttonClass } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { BlockedLink, Callout, OpenButton, SEG_TOUCH } from '../assets/ui'
import { useOpenLink } from '../assets/util'
import { Detail } from '../ui'
import { useAuditedRead } from '../audited'
import { plural, useReturnFocus } from '../util'
import { useAsk } from '../docs/util'
import { AddVersionDialog, EditPolicyDialog } from './PolicyDialogs'
import type { History, Listed, PolicyDetail, PolicyList, Status } from './types'
import { ACTION_TEXT, STATUS, fmtDay, isConflict, paperKind, useRefocus, usePolicyMeta } from './util'

type Tab = 'policy' | 'history'

/** The moves a status makes (the server's table); what is offered is what the server lists as possible now. */
const MOVES: Record<Status, Status[]> = { draft: ['current', 'retired'], current: ['draft', 'retired'], retired: ['draft'] }
const MOVE_TEXT: Record<Status, { button: string; done: string }> = {
  current: { button: 'Make current', done: 'The policy is now current' },
  draft: { button: 'Move back to draft', done: 'The policy is back to draft' },
  retired: { button: 'Retire…', done: 'The policy was retired' },
}

/** What a history row says about the change itself, from the fields the server keeps (ids and words, never a title or a reason). */
function changeText(a: { action: string; changes: Record<string, unknown> | null }) {
  const c = a.changes || {}
  if (a.action === 'hrms.policy.status') {
    const s = c.status as { from?: Status; to?: Status } | undefined
    if (s?.from && s?.to) return `${STATUS[s.from]?.label || s.from} → ${STATUS[s.to]?.label || s.to}`
  }
  if (a.action === 'hrms.policy.version' && typeof c.version === 'number') return `Version ${c.version}`
  return ''
}

function HistoryTab({ id }: { id: string }) {
  const [page, setPage] = useState(1)
  const q = useQuery({
    queryKey: ['hrms', 'policies', 'history', id, page],
    queryFn: () => api<Listed<History>>(`/hrms/policies/${id}/history${qs({ page, limit: 10 })}`),
    placeholderData: keepPreviousData,
    retry: false,
  })
  const d = q.data?.data
  const meta = q.data?.meta
  if (q.error && !d) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />
  if (!d || !meta) return <div className="space-y-2" aria-busy="true" aria-label="Loading the history"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
  if (!d.items.length) return <Empty title="Nothing is recorded yet">What is done to this policy is listed here, with who did it and when.</Empty>
  return (
    <div>
      <p className="mb-2 text-xs text-dim">What was done to this policy, read from the audit history: the action, who did it and when. The words of the policy are not kept there.</p>
      <ol className="divide-y divide-line rounded-2xl border border-line" aria-label="History of the policy">
        {d.items.map((h) => {
          const a = ACTION_TEXT[h.action] || { label: h.action.replace(/^hrms\./, ''), tone: 'neutral' as const }
          const what = changeText(h)
          return (
            <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5 text-[13px] [overflow-wrap:anywhere]">
              <span className="w-36 shrink-0 text-xs text-faint">{fmtDateTime(h.at)}</span>
              <Badge tone={a.tone}>{a.label}</Badge>
              {what && <b>{what}</b>}
              <span className="min-w-0 flex-1 text-dim">{h.summary}</span>
              <span className="text-xs font-semibold text-dim">{h.userName || 'The system'}</span>
            </li>
          )
        })}
      </ol>
      <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />
    </div>
  )
}

/**
 * One policy, for HR: its details, status and versions. Opening it is recorded in the audit history, which is why it is read once on
 * opening and again only when the server says it changed (a 409): nothing refreshes it in the background. A version's paper opens in a new
 * tab through the audited opener: the link is asked for only when Open is pressed and never kept. What can be done next is what the
 * server says it allows (`can`), and the server still decides. Every change carries the revision the page read.
 */
export function PolicySheet({ id, fallback, onClose }: { id: string; /** What the list behind the panel already read (the limits and the categories), for when the small request for them has failed. */ fallback?: PolicyList; onClose: () => void }) {
  const qc = useQueryClient()
  const ask = useAsk()
  useReturnFocus()
  const meta = usePolicyMeta().data ?? fallback
  // Not under "hrms": a change somewhere would refresh every "hrms" query, and a refresh of this one is another recorded look.
  const key = ['hr-policy', id]
  // Opening it is a recorded look: read on opening, and again only when the person asks or the server says it changed (useAuditedRead).
  const q = useAuditedRead({ queryKey: key, queryFn: () => get<PolicyDetail>(`/hrms/policies/${id}`) })
  const p = q.data
  const files = useOpenLink()
  const [tab, setTab] = useState<Tab>('policy')
  const [dialog, setDialog] = useState<'edit' | 'version' | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const statusBox = useRef<HTMLDivElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)

  /** The panel shows what the server answered, and the list behind it is read again (it is not a recorded look). */
  const settle = (updated: PolicyDetail) => {
    qc.setQueryData(key, updated)
    void qc.invalidateQueries({ queryKey: ['hrms', 'policies'] })
    setConflict(null)
  }
  /** Someone else changed the policy first: read it again, and say so in the server's words. */
  const conflicted = (message: string) => {
    setConflict(message)
    setDialog(null)
    void q.refetch()
    void qc.invalidateQueries({ queryKey: ['hrms', 'policies'] })
  }
  // A control that started a move is gone or switched off when it ends: focus goes to the status line, which is always there.
  useRefocus(busy, statusBox)

  const move = async (to: Status) => {
    if (running.current || !p) return
    running.current = true
    try {
      const retiring = to === 'retired'
      const answer = await ask({
        title: to === 'current' ? 'Make this policy current?' : to === 'draft' ? 'Move this policy back to draft?' : 'Retire this policy?',
        body:
          to === 'current'
            ? 'It becomes the policy in force, and its latest version is the paper. Nobody is told by this: employees read a policy only when you write a Company News announcement about it.'
            : to === 'draft'
              ? 'It is no longer marked as in force. Nothing is deleted and nobody is told.'
              : 'A retired policy is kept with every version, but it is no longer in force. The reason is kept with the policy.',
        confirm: to === 'current' ? 'Make it current' : to === 'draft' ? 'Move it to draft' : 'Retire the policy',
        danger: retiring,
        ...(retiring ? { reason: { label: 'Why is it retired?', required: true } } : {}),
      })
      if (!answer.ok) return
      setBusy(true)
      try {
        const updated = await post<PolicyDetail>(`/hrms/policies/${id}/status`, { to, rev: p.rev, ...(retiring ? { reason: answer.reason } : {}) })
        settle(updated)
        toast.success(MOVE_TEXT[to].done)
      } catch (e) {
        if (isConflict(e)) conflicted((e as Error).message)
        else errMsg(e)
      } finally {
        setBusy(false)
      }
    } finally {
      running.current = false
    }
  }

  const reasonNoVersion = p && p.versionCount === 0 ? 'Add a version first: a policy is made current only when it has a paper.' : ''
  const reasonAdd = p && !p.can.addVersion ? (p.status === 'retired' ? 'A retired policy takes no new version. Move it back to draft first.' : `A policy holds up to ${meta?.limits.versions ?? 'its limit of'} versions.`) : ''

  return (
    <>
      <Sheet
        open
        className="max-w-3xl"
        onOpenChange={(o) => !o && !dialog && onClose()}
        title={<span className="block whitespace-normal [overflow-wrap:anywhere]">{p ? p.title : 'Policy'}</span>}
        description={p ? `${p.categoryLabel} · ${p.statusLabel}` : q.error ? 'The policy could not be opened' : 'Loading the policy'}
        footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
      >
        {q.error && !p ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !p ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the policy"><Skeleton className="h-8" /><Skeleton className="h-28" /><Skeleton className="h-32" /></div>
        ) : (
          <div className="space-y-4 [overflow-wrap:anywhere]">
            {conflict && (
              <Callout tone="bad" role="alert" title="Your change was not made">
                <p>{conflict}</p>
                <p className="mt-1">What you see now is the policy as the server has it.</p>
                <Button size="sm" variant="ghost" className="mt-1 min-h-9" onClick={() => setConflict(null)}>Dismiss</Button>
              </Callout>
            )}
            <div ref={statusBox} tabIndex={-1} className="rounded-2xl outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]">
              <div className="flex flex-wrap items-center gap-1.5" role="status" aria-label={`${p.title}: ${p.statusLabel}, ${plural(p.versionCount, 'version')}`}>
                <Badge tone={STATUS[p.status].tone}>{p.statusLabel}</Badge>
                <Badge tone="neutral">{plural(p.versionCount, 'version')}</Badge>
                <Badge tone="accent">{p.categoryLabel}</Badge>
              </div>
            </div>

            <Callout tone="info" title="How employees learn of a policy">
              <p>{p.publishAsAnnouncement.how}</p>
              <Link to="/hrms/updates" className={`${buttonClass({ variant: 'secondary', size: 'sm' })} mt-2 min-h-9`}><Megaphone className="h-4 w-4" aria-hidden /> Write an announcement in Company News</Link>
            </Callout>

            <div className="flex flex-wrap gap-2" role="group" aria-label="Actions for this policy">
              <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setDialog('edit')} disabled={busy}><Pencil className="h-4 w-4" aria-hidden /> Edit details</Button>
              <Button ref={addButton} size="sm" className="min-h-9" onClick={() => setDialog('version')} disabled={busy || !p.can.addVersion} aria-describedby={reasonAdd ? 'policy-add-why' : undefined}><FilePlus2 className="h-4 w-4" aria-hidden /> Add a version</Button>
              {MOVES[p.status].map((to) => (
                <Button
                  key={to}
                  size="sm"
                  variant={to === 'retired' ? 'ghost' : 'secondary'}
                  className="min-h-9"
                  onClick={() => void move(to)}
                  disabled={busy || !p.can.moveTo.includes(to)}
                  aria-describedby={to === 'current' && reasonNoVersion ? 'policy-current-why' : undefined}
                >
                  {MOVE_TEXT[to].button}
                </Button>
              ))}
            </div>
            {reasonAdd && <p id="policy-add-why" className="text-xs text-dim">{reasonAdd}</p>}
            {reasonNoVersion && p.status === 'draft' && <p id="policy-current-why" className="text-xs text-dim">{reasonNoVersion}</p>}

            <Segmented className={SEG_TOUCH} tabs label="Policy sections" value={tab} onChange={setTab} options={[{ value: 'policy', label: `Versions (${p.versionCount})` }, { value: 'history', label: 'History' }]} />

            {tab === 'policy' && (
              <div className="space-y-4">
                <section aria-label="Details of the policy">
                  <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Details</h3>
                  {p.summary ? <p className="whitespace-pre-line rounded-xl bg-s2 px-3 py-2 text-[13px]">{p.summary}</p> : <p className="text-[13px] text-dim">No summary was written.</p>}
                  <dl className="mt-3 grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
                    <Detail label="Category">{p.categoryLabel}</Detail>
                    <Detail label="Status">{p.statusLabel}{p.statusAt ? ` since ${fmtDateTime(p.statusAt)}` : ''}{p.statusBy ? ` (${p.statusBy.name})` : ''}</Detail>
                    <Detail label="Written by">{p.createdBy ? p.createdBy.name : 'A former employee'}, {fmtDateTime(p.createdAt)}</Detail>
                    <Detail label="Last changed">{fmtDateTime(p.updatedAt)}</Detail>
                  </dl>
                  {p.status === 'retired' && p.retiredReason && <p className="mt-3 whitespace-pre-line rounded-xl bg-warn-d px-3 py-2 text-[13px]"><b>Why it was retired: </b>{p.retiredReason}</p>}
                </section>

                <section aria-label="Versions of the policy">
                  <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Versions</h3>
                  {!p.versions.length ? (
                    <Empty title="No version yet">A version is the paper itself, a PDF or a Word file. Add the first one to be able to make the policy current.</Empty>
                  ) : (
                    <ul className="space-y-2">
                      {p.versions.map((v, i) => (
                        <li key={v.n} className="rounded-2xl border border-line p-3.5" aria-label={`Version ${v.n}${i === 0 ? ', the latest' : ''}`}>
                          <div className="flex flex-wrap items-center gap-2">
                            <b className="text-[14px]">Version {v.n}</b>
                            {i === 0 && <Badge tone="accent">Latest</Badge>}
                            <span className="min-w-0 flex-1 text-[13px] text-dim">{v.fileName || 'The paper'} · {paperKind(v.mime)} · {fmtBytes(v.size)}</span>
                            <OpenButton busy={files.busy === `v${v.n}`} onClick={() => void files.open(`v${v.n}`, `/hrms/policies/${id}/versions/${v.n}/file`, v.fileName || `Version ${v.n}`)} label={`Open version ${v.n}`}>Open</OpenButton>
                          </div>
                          <p className="mt-1 text-xs text-dim">In force from {fmtDay(v.effectiveFrom)} · added {fmtDateTime(v.addedAt)} by {v.addedBy ? v.addedBy.name : 'a former employee'}</p>
                          {v.note && <p className="mt-1.5 whitespace-pre-line rounded-xl bg-s2 px-3 py-1.5 text-[13px]">{v.note}</p>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {files.blocked && <div className="mt-3"><BlockedLink link={files.blocked} onClose={files.clearBlocked} /></div>}
                  <p className="mt-2 text-xs text-faint">Each time a paper is opened it is recorded in the audit history, and the link the server gives works for a few minutes only.</p>
                </section>
              </div>
            )}
            {tab === 'history' && <HistoryTab id={id} />}
          </div>
        )}
      </Sheet>
      {p && dialog === 'edit' && <EditPolicyDialog policy={p} meta={meta} onClose={() => setDialog(null)} onDone={(u) => { setDialog(null); settle(u) }} onConflict={conflicted} />}
      {p && dialog === 'version' && <AddVersionDialog policy={p} meta={meta} onClose={() => setDialog(null)} onDone={(u) => { setDialog(null); settle(u); setTab('policy') }} onConflict={conflicted} />}
    </>
  )
}
