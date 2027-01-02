import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { ClipboardCheck, Plus, UserSearch } from 'lucide-react'
import { api, get, qs } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { asId, usePage } from '../util'
import { AssetSheet } from './AssetSheet'
import { StartAuditDialog } from './AuditDialogs'
import { AuditRunView } from './AuditRunView'
import { PersonPicker } from './pickers'
import type { AuditList, AuditRow, Listed, PickedPerson, Reconciliation } from './types'
import { Callout, SEG_TOUCH, TableOrCards } from './ui'
import { fmtDay, useAssetMeta, useSingle, who } from './util'

type Tab = 'runs' | 'reconcile'
type Show = 'all' | 'open' | 'closed'

function scopeText(a: Pick<AuditRow, 'scope' | 'branch' | 'categoryLabel'>) {
  return a.scope === 'all' ? 'All assets' : a.scope === 'branch' ? `Branch: ${a.branch?.name || 'removed'}` : `Category: ${a.categoryLabel || ''}`
}

/** The progress bar of a run, with its words next to it. */
function Progress({ a }: { a: AuditRow }) {
  return (
    <span className="block min-w-28">
      <span className="block h-1.5 overflow-hidden rounded-full bg-s2" role="progressbar" aria-label={`${a.title}: ${a.progress.percent}% checked`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={a.progress.percent}>
        <span className="block h-full rounded-full bg-accent" style={{ width: `${a.progress.percent}%` }} />
      </span>
      <small className="text-xs text-dim">{a.progress.checked} of {a.progress.total} checked</small>
    </span>
  )
}

function Result({ a }: { a: AuditRow }) {
  const s = a.summary
  if (!s) return <span className="text-faint">—</span>
  return <span className="text-xs text-dim">{s.found} found, {s.missing} not found{s.wrongPlace ? `, ${s.wrongPlace} wrong place` : ''}{s.damaged ? `, ${s.damaged} damaged` : ''}</span>
}

const columns = [
  { key: 'title', header: 'Audit', fixed: true, cell: (a: AuditRow) => <b className="block wrap-anywhere font-semibold">{a.title}</b> },
  { key: 'scope', header: 'What is checked', cell: (a: AuditRow) => scopeText(a) },
  { key: 'status', header: 'State', cell: (a: AuditRow) => <Badge tone={a.status === 'open' ? 'info' : 'neutral'}>{a.status === 'open' ? 'Open' : 'Closed'}</Badge> },
  { key: 'progress', header: 'Progress', cell: (a: AuditRow) => <Progress a={a} /> },
  { key: 'result', header: 'Result', cell: (a: AuditRow) => (a.status === 'closed' ? <Result a={a} /> : <span className="text-faint">When closed</span>) },
  { key: 'started', header: 'Started', cell: (a: AuditRow) => <span className="text-xs">{fmtDateTime(a.startedAt)}{a.startedBy ? <small className="block text-faint">by {a.startedBy.name}</small> : null}</span> },
]

function Runs({ onOpen }: { onOpen: (id: string) => void }) {
  const [show, setShow] = useState<Show>('all')
  const [starting, setStarting] = useState(false)
  const meta = useAssetMeta()
  const [page, setPage] = usePage(show)
  const list = useQuery({
    queryKey: ['hrms', 'assets', 'audits', { show, page }],
    queryFn: () => api<Listed<AuditList>>(`/hrms/assets/audits${qs({ status: show === 'all' ? '' : show, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const startButton = <Button onClick={() => setStarting(true)} disabled={!meta.data}><Plus className="h-4 w-4" aria-hidden /> Start an audit</Button>
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          className={SEG_TOUCH}
          label="Audits to show"
          value={show}
          onChange={setShow}
          options={[{ value: 'all', label: 'All' }, { value: 'open', label: `Open${d ? ` (${d.open})` : ''}` }, { value: 'closed', label: 'Closed' }]}
        />
        <div className="ml-auto">{startButton}</div>
      </div>
      <Callout>
        An audit is a physical check: someone looks at each asset and marks it found, not found, in the wrong place or damaged. Nothing about an asset changes until the audit is closed and you choose to apply the result.
      </Callout>
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
        <Panel>
          <Empty title={show === 'all' ? 'No audit has been done yet' : `No ${show} audits`} icon={<ClipboardCheck className="h-6 w-6" />} action={show === 'all' ? startButton : undefined}>
            {show === 'all' ? 'Start one for all assets, one branch or one category.' : 'Nothing to show in this group.'}
          </Empty>
        </Panel>
      ) : (
        <>
          <TableOrCards
            id="hrms-asset-audits"
            label="Audits"
            rows={d.items}
            columns={columns}
            onOpen={(r) => onOpen(r.id)}
            openLabel={(r) => `${r.title}, ${r.status}: open`}
            card={(r) => (
              <>
                <span className="flex flex-wrap items-center gap-1.5"><b className="wrap-anywhere text-[14px]">{r.title}</b><Badge tone={r.status === 'open' ? 'info' : 'neutral'}>{r.status === 'open' ? 'Open' : 'Closed'}</Badge></span>
                <span className="text-xs text-dim">{scopeText(r)}</span>
                <Progress a={r} />
                {r.status === 'closed' && <Result a={r} />}
                <span className="text-xs text-faint">Started {fmtDateTime(r.startedAt)}{r.startedBy ? ` by ${r.startedBy.name}` : ''}</span>
              </>
            )}
          />
          {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
        </>
      )}
      {starting && meta.data && <StartAuditDialog options={meta.data.options} onClose={() => setStarting(false)} onStarted={(r) => { setStarting(false); onOpen(r.id) }} />}
    </div>
  )
}

/**
 * What one employee holds and what is reported missing against them, to compare with what they have in hand (for example when they leave).
 * Each look is recorded, so it is fetched only when asked for.
 */
function Reconcile({ onOpenAsset }: { onOpenAsset: (id: string) => void }) {
  const [person, setPerson] = useState<PickedPerson | null>(null)
  const look = useMutation({ mutationFn: (id: string) => get<Reconciliation>(`/hrms/assets/reconcile${qs({ userId: id })}`), onError: errMsg })
  const lookOnce = useSingle(look.mutateAsync)
  const r = look.data
  return (
    <div className="space-y-4">
      <Callout>
        Choose an employee to list the assets the register says they hold, with their serial numbers and accessories, and any asset reported missing that they held last. <b>Each look is recorded</b> in the register, so the list is made only when you press the button.
      </Callout>
      <Panel>
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); if (person) lookOnce(person.id) }}>
          <div className="min-w-0 flex-1 basis-64">
            <Field label="Employee">
              <PersonPicker label="Search for the employee" value={person} onChange={(p) => { setPerson(p); look.reset() }} onlyActive={false} />
            </Field>
          </div>
          <Button type="submit" disabled={!person} loading={look.isPending}><UserSearch className="h-4 w-4" aria-hidden /> List what they hold</Button>
        </form>
      </Panel>
      <div aria-live="polite">
        {r && (
          <Panel title={<>{who(r.employee)}{r.employee.status !== 'active' && <Badge tone="neutral" className="ml-2 align-middle">{r.employee.status}</Badge>}</>}>
            <div className="space-y-4">
              <p className="text-[13.5px] text-dim">{r.note}</p>
              <section aria-label="Assets held">
                <h4 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Holding ({r.holds.length})</h4>
                {!r.holds.length ? <p className="text-[13.5px]">The register shows no asset with this employee.</p> : (
                  <ul className="divide-y divide-line rounded-2xl border border-line">
                    {r.holds.map((h) => (
                      <li key={h.assignmentId} className="space-y-0.5 px-3.5 py-2.5 text-[13.5px] wrap-anywhere">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button type="button" className="inline-flex min-h-9 items-center font-bold text-accent hover:underline" onClick={() => onOpenAsset(h.asset.id)}>{h.asset.tag}</button>
                          <b className="wrap-anywhere">{h.asset.name}</b>
                          {h.assignmentStatus === 'return_pending' && <Badge tone="warn">Return waiting for approval</Badge>}
                          {h.overdue && <Badge tone="bad">Overdue</Badge>}
                        </div>
                        <p className="text-xs text-dim">
                          {h.asset.serial ? `Serial number ${h.asset.serial}` : 'No serial number'} · since {fmtDay(h.since)}
                          {h.expectedReturn ? ` · expected back ${fmtDay(h.expectedReturn)}` : ''}
                        </p>
                        {h.accessories.length > 0 && <p className="wrap-anywhere text-xs text-dim">With: {h.accessories.join(', ')}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              {r.missing.length > 0 && (
                <section aria-label="Assets reported missing">
                  <h4 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Reported missing, last held by them ({r.missing.length})</h4>
                  <ul className="divide-y divide-line rounded-2xl border border-line">
                    {r.missing.map((m) => (
                      <li key={m.id} className="flex flex-wrap items-center gap-1.5 px-3.5 py-2.5 text-[13.5px] wrap-anywhere">
                        <button type="button" className="inline-flex min-h-9 items-center font-bold text-accent hover:underline" onClick={() => onOpenAsset(m.id)}>{m.tag}</button>
                        <b className="wrap-anywhere">{m.name}</b>
                        <span className="text-xs text-dim">{m.serial ? `Serial number ${m.serial} · ` : ''}reported missing {fmtDay(m.missingAt)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <p className="text-xs text-faint">This look has been recorded. The purchase value of an asset is not an amount to recover from anyone.</p>
            </div>
          </Panel>
        )}
      </div>
    </div>
  )
}

/** Asset Audit (HR and the Super Admin): physical verification runs, and the employee reconciliation. ?run=<id> opens a run. */
export default function AuditsPage() {
  const [params, setParams] = useSearchParams()
  const [tab, setTab] = useState<Tab>(params.get('tab') === 'reconcile' ? 'reconcile' : 'runs')
  const [asset, setAsset] = useState<string | null>(null)
  const run = asId(params.get('run'))
  const openRun = (id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('run', id); else n.delete('run'); return n })
  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Asset Audit"
        subtitle={run ? 'Mark each asset as it is checked, then close the audit.' : 'Check that the assets are where the register says they are, and compare what an employee holds with what they have.'}
      />
      {run ? <AuditRunView id={run} onBack={() => openRun(null)} onOpenAsset={setAsset} /> : (
        <div className="space-y-4">
          <Segmented className={SEG_TOUCH} tabs label="Audit views" value={tab} onChange={setTab} options={[{ value: 'runs', label: 'Audit runs' }, { value: 'reconcile', label: 'Employee reconciliation' }]} />
          {tab === 'runs' ? <Runs onOpen={openRun} /> : <Reconcile onOpenAsset={setAsset} />}
        </div>
      )}
      {asset && <AssetSheet id={asset} onClose={() => setAsset(null)} onOpenAsset={setAsset} />}
    </div>
  )
}
