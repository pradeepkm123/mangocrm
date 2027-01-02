import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Camera, ExternalLink, HandCoins, Pencil, Trash2, Wrench } from 'lucide-react'
import { api, del, get, post, qs } from '@/lib/api'
import { fmtBytes } from '@/lib/files'
import { fmtDateTime, ymd } from '@/lib/utils'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Select, Segmented } from '@/components/ui/form'
import { Sheet, useConfirm } from '@/components/ui/dialog'
import { useSheetDirty } from '@/components/ui/sheet-state'
import { Badge, ErrorState, Pagination, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { FilePicker } from '../FilePicker'
import { Detail } from '../ui'
import { useReturnFocus, usePage } from '../util'
import { AssignDialog } from './AssignDialog'
import { MoveDialog, RaiseRepairDialog } from './AssetDialogs'
import { RegisterDialog } from './RegisterDialog'
import type { Asset, AssetDetail, HistoryPage, Listed } from './types'
import { AssignmentBadge, BlockedLink, ConditionBadge, Facts, OpenButton, RecoveryNote, RepairBadge, SEG_TOUCH, SheetProblem, StatusBadge, WarrantyBadge } from './ui'
import { ASSET_PHOTOS, EVENT_LABEL, MANUAL_MOVES, eventTone, filePath, fmtDay, moveLabel, rupees, useOpenLink, warrantyText, who } from './util'
import { plural } from '../util'

type Tab = 'details' | 'loans' | 'history'
type Dlg = { kind: 'edit' | 'assign' | 'repair' } | { kind: 'move'; to: string } | null

/**
 * One asset, for HR: its details, who holds it, its loans and repairs, its movement history and its photographs (each opens in a new tab
 * through the audited opener: the link is asked for only when the button is pressed and is never kept). From here HR edits the details, moves
 * the status by hand (quarantine, found, retired, missing), assigns it or raises a repair.
 */
export function AssetSheet({ id, onClose, onOpenAsset }: { id: string; onClose: () => void; onOpenAsset: (id: string) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const [tab, setTab] = useState<Tab>('details')
  const [dialog, setDialog] = useState<Dlg>(null)
  const q = useQuery({ queryKey: ['hrms', 'assets', 'detail', id], queryFn: () => get<AssetDetail>(`/hrms/assets/${id}`), retry: false })
  const a = q.data
  const today = ymd()
  const done = () => qc.invalidateQueries({ queryKey: ['hrms'] })
  const moves = a ? MANUAL_MOVES[a.status] : []
  // A repair cannot be raised while the holder's return is waiting for approval (the server refuses it): the return is settled first.
  const returnWaiting = a?.currentAssignment?.status === 'return_pending'
  const repairable = a ? ['available', 'assigned', 'quarantine'].includes(a.status) && !returnWaiting : false

  return (
    <>
      <Sheet
        open
        className="wrap-anywhere"
        onOpenChange={(o) => !o && !dialog && onClose()}
        title={a ? `${a.tag}: ${a.name}` : 'Asset'}
        description={a ? [a.categoryLabel, a.branch?.name, a.location].filter(Boolean).join(' · ') : q.error ? undefined : 'Loading the asset'}
      >
        {q.error ? (
          <SheetProblem error={q.error} what="that asset" onRetry={q.refetch} />
        ) : !a ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the asset"><Skeleton className="h-8" /><Skeleton className="h-40" /><Skeleton className="h-32" /></div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge status={a.status} label={a.statusLabel} />
              <ConditionBadge condition={a.condition} label={a.conditionLabel} />
              <WarrantyBadge warranty={a.warranty} />
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label={`Actions for ${a.tag}`}>
              {a.status === 'available' && <Button size="sm" className="min-h-9" onClick={() => setDialog({ kind: 'assign' })}><HandCoins className="h-4 w-4" aria-hidden /> Assign</Button>}
              {repairable && <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setDialog({ kind: 'repair' })}><Wrench className="h-4 w-4" aria-hidden /> Raise a repair</Button>}
              {a.status !== 'retired' && <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setDialog({ kind: 'edit' })}><Pencil className="h-4 w-4" aria-hidden /> Edit details</Button>}
              {moves.map((to) => <Button key={to} size="sm" variant="ghost" className="min-h-9" onClick={() => setDialog({ kind: 'move', to })}>{moveLabel(a.status, to)}</Button>)}
            </div>
            {a.status === 'under_repair' && <p className="text-xs text-dim">An asset under repair is moved by its repair: complete or cancel the repair from <Link className="font-bold text-accent underline" to="/hrms/assets/repairs">Repair &amp; Maintenance</Link>.</p>}
            {returnWaiting && <p className="text-xs text-dim">A return of this asset is waiting for approval: approve it or send it back in <Link className="font-bold text-accent underline" to="/hrms/assets/returns?tab=waiting">Asset Returns</Link> first. Then a repair can be raised.</p>}
            {a.status === 'assigned' && <p className="text-xs text-dim">An assigned asset leaves its holder by recording its return (Asset Returns), by a repair, or by being marked missing.</p>}
            <Segmented
              className={SEG_TOUCH}
              tabs
              label="Asset sections"
              value={tab}
              onChange={setTab}
              options={[{ value: 'details', label: 'Details' }, { value: 'loans', label: `Loans and repairs (${a.assignments.length + a.repairs.length})` }, { value: 'history', label: `History (${a.historyTotal})` }]}
            />
            {tab === 'details' && <DetailsTab a={a} />}
            {tab === 'loans' && <LoansTab a={a} />}
            {tab === 'history' && <HistoryTab id={a.id} />}
          </div>
        )}
      </Sheet>
      {a && dialog?.kind === 'edit' && <RegisterDialog asset={a} options={a.options} today={today} onClose={() => setDialog(null)} onSaved={() => setDialog(null)} onOpenAsset={onOpenAsset} />}
      {a && dialog?.kind === 'assign' && <AssignDialog asset={a as Asset} onClose={() => setDialog(null)} onDone={() => { setDialog(null); done() }} />}
      {a && dialog?.kind === 'repair' && <RaiseRepairDialog asset={a} today={today} onClose={() => setDialog(null)} onDone={() => { setDialog(null); done() }} />}
      {a && dialog?.kind === 'move' && <MoveDialog asset={a} to={dialog.to} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
    </>
  )
}

function DetailsTab({ a }: { a: AssetDetail }) {
  const bv = a.bookValue
  const cur = a.currentAssignment
  return (
    <div className="space-y-5">
      <section aria-label="Who holds it">
        <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Holder</h3>
        {a.assignedTo && cur ? (
          <div className="rounded-2xl border border-line p-3.5">
            <b className="block text-[14px]">{who(a.assignedTo)}</b>
            <span className="block text-xs text-dim">{a.assignedTo.title || 'Employee'} · since {fmtDay(cur.assignedOn)}</span>
            <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <AssignmentBadge a={cur} />
              {cur.overdue && <Badge tone="bad">Overdue for return</Badge>}
              {cur.acknowledgement.acknowledged ? <Badge tone="ok">Handover acknowledged</Badge> : <Badge tone="warn">Handover not yet acknowledged</Badge>}
            </span>
            {cur.expectedReturn && <span className="mt-1 block text-xs text-dim">Expected back {fmtDay(cur.expectedReturn)}</span>}
            <Link to={`/hrms/assets/assignments?assignment=${cur.id}`} className="mt-2 inline-flex min-h-9 items-center gap-1 text-[13px] font-bold text-accent hover:underline">Open the assignment <ExternalLink className="h-3.5 w-3.5" aria-hidden /></Link>
          </div>
        ) : (
          <p className="text-[13px] text-dim">
            {a.status === 'missing' && a.lastAssignedTo ? `Not held by anyone. Last held by ${who(a.lastAssignedTo)}.` : a.lastAssignedTo ? `Nobody holds it now. Last held by ${who(a.lastAssignedTo)}.` : 'Nobody holds it.'}
          </p>
        )}
      </section>

      <section aria-label="Details">
        <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Details</h3>
        <Facts>
          <Detail label="Category">{a.categoryLabel}</Detail>
          <Detail label="Brand and model">{[a.brand, a.model].filter(Boolean).join(' ') || '—'}</Detail>
          <Detail label="Serial number or service tag"><span className="[overflow-wrap:anywhere]">{a.serial || '—'}</span></Detail>
          <Detail label="Condition">{a.conditionLabel}</Detail>
          <Detail label="Purchase date">{fmtDay(a.purchaseDate)}</Detail>
          <Detail label="Purchase value">{rupees(a.purchaseValuePaise)}</Detail>
          <Detail label="Warranty">{a.warrantyExpiry ? `${fmtDay(a.warrantyExpiry)}: ${warrantyText(a.warranty).toLowerCase()}` : 'No warranty date'}</Detail>
          <Detail label="Location">{a.location || '—'}</Detail>
          <Detail label="Branch">{a.branch?.name || '—'}</Detail>
          <Detail label="Registered">{fmtDateTime(a.createdAt)}</Detail>
        </Facts>
        {a.purchaseValuePaise !== null && <RecoveryNote className="mt-2" />}
        {a.notes && <p className="mt-3 whitespace-pre-line wrap-anywhere rounded-xl bg-s2 px-3 py-2 text-[13px]">{a.notes}</p>}
        {a.status === 'retired' && <p className="mt-3 text-[13px] text-dim">Retired {fmtDay(a.retiredAt?.slice(0, 10))}{a.retiredReason ? `: ${a.retiredReason}` : ''}. A retired asset cannot be changed or used again.</p>}
        {a.status === 'missing' && a.missingAt && <p className="mt-3 text-[13px] text-dim">Marked missing on {fmtDateTime(a.missingAt)}.</p>}
      </section>

      <section aria-label="Book value">
        <h3 className="mb-1.5 flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-faint">Book value <Badge tone="warn">Estimate</Badge></h3>
        {bv.valuePaise === null ? (
          <p className="text-[13px] text-dim">No estimate: {bv.reason?.toLowerCase() || 'not enough is recorded'}.</p>
        ) : (
          <div className="rounded-2xl border border-line p-3.5">
            <b className="block text-[18px] font-extrabold">{rupees(bv.valuePaise)} <small className="text-xs font-bold text-dim">estimated</small></b>
            <span className="block text-xs text-dim">
              Straight line from {rupees(bv.purchaseValuePaise)} to a salvage of {bv.salvagePercent}% over {bv.usefulLifeYears} {bv.usefulLifeYears === 1 ? 'year' : 'years'}, as of {fmtDay(bv.asOf)}.{bv.fullyDepreciated ? ' Its useful life has ended.' : ''}
            </span>
          </div>
        )}
        <p className="mt-1.5 text-xs text-faint">An estimate for planning. It is not posted to any account and is not accounting depreciation.</p>
      </section>

      <PhotosBlock a={a} />
    </div>
  )
}

/** The photographs: each opens through the audited opener when its button is pressed. HR can add and remove them (not on a retired asset). */
function PhotosBlock({ a }: { a: AssetDetail }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const opener = useOpenLink()
  const [adding, setAdding] = useState(false)
  const [fresh, setFresh] = useState<FileRef[]>([])
  // Photographs put up and not yet added to the asset: closing the sheet asks first.
  useSheetDirty(fresh.length > 0)
  const [uploading, setUploading] = useState(false)
  const limit = a.options.limits.photos
  const retired = a.status === 'retired'
  const add = useMutation({
    mutationFn: () => post<AssetDetail>(`/hrms/assets/${a.id}/photos`, { fileIds: fresh.map((f) => f.id) }),
    onSuccess: () => {
      toast.success(`Added ${plural(fresh.length, 'photograph')} to ${a.tag}`)
      setFresh([])
      setAdding(false)
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: errMsg,
  })
  const remove = async (f: { id: string; name: string }) => {
    const r = await confirm({ title: 'Remove this photograph?', body: `${f.name} is deleted from ${a.tag}. This is recorded in its history.`, confirm: 'Remove it', danger: true })
    if (!r.ok) return
    try {
      await del(`/hrms/assets/${a.id}/photos/${f.id}`)
      toast.success('The photograph was removed')
      qc.invalidateQueries({ queryKey: ['hrms'] })
    } catch (e) {
      errMsg(e)
    }
  }
  return (
    <section aria-label="Photographs">
      <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Photographs ({a.photos.length})</h3>
      {opener.blocked && <div className="mb-2"><BlockedLink link={opener.blocked} onClose={opener.clearBlocked} /></div>}
      {!a.photos.length ? (
        <p className="text-[13px] text-dim">No photographs yet.</p>
      ) : (
        <ul className="space-y-1.5" aria-label="Photographs of the asset">
          {a.photos.map((f) => (
            <li key={f.id} className="flex items-center gap-2 rounded-xl border border-line px-3 py-1.5">
              <Camera className="h-4 w-4 shrink-0 text-accent" aria-hidden />
              <span className="min-w-0 flex-1">
                <b className="block truncate text-[13px]">{f.name}</b>
                <small className="text-xs text-faint">{fmtBytes(f.size)}</small>
              </span>
              <OpenButton busy={opener.busy === f.id} onClick={() => void opener.open(f.id, filePath(a.id, f.id), f.name)} label={`Open the photograph ${f.name}`}>Open</OpenButton>
              {!retired && (
                <button type="button" onClick={() => void remove(f)} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-faint hover:bg-hover hover:text-bad" aria-label={`Remove the photograph ${f.name}`}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1.5 text-xs text-faint">Photographs are confidential. Each one opens in a new tab through a link that lasts a few minutes, and every look is recorded.</p>
      {!retired && a.photos.length < limit && (
        adding ? (
          <div className="mt-2 space-y-2 rounded-2xl border border-line p-3">
            <FilePicker label="Add photographs to the asset" purpose={a.options.filePurpose} value={fresh} onChange={setFresh} kinds={ASSET_PHOTOS} max={limit - a.photos.length} onBusy={setUploading} />
            <div className="flex flex-wrap gap-2">
              <Button size="sm" className="min-h-9" loading={add.isPending} disabled={!fresh.length || uploading} onClick={() => add.mutate()}>Add to the asset</Button>
              <Button size="sm" variant="ghost" className="min-h-9" onClick={() => { setAdding(false); setFresh([]) }}>Cancel</Button>
            </div>
          </div>
        ) : (
          <Button size="sm" variant="secondary" className="mt-2 min-h-9" onClick={() => setAdding(true)}><Camera className="h-4 w-4" aria-hidden /> Add photographs</Button>
        )
      )}
    </section>
  )
}

function LoansTab({ a }: { a: AssetDetail }) {
  return (
    <div className="space-y-5">
      <section aria-label="Assignments">
        <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Assignments ({a.assignments.length})</h3>
        {!a.assignments.length ? (
          <p className="text-[13px] text-dim">This asset has never been assigned.</p>
        ) : (
          <ul className="space-y-1.5" aria-label="Assignments of the asset">
            {a.assignments.map((x) => (
              <li key={x.id}>
                <Link to={`/hrms/assets/assignments?assignment=${x.id}`} className="flex min-h-11 flex-col gap-1 rounded-xl border border-line px-3 py-2 hover:bg-hover" aria-label={`Assignment to ${who(x.employee)} from ${fmtDay(x.assignedOn)}: open`}>
                  <span className="flex flex-wrap items-center gap-1.5"><AssignmentBadge a={x} />{x.overdue && <Badge tone="bad">Overdue</Badge>}</span>
                  <b className="text-[13.5px]">{who(x.employee)}</b>
                  <small className="text-xs text-dim">From {fmtDay(x.assignedOn)}{x.closedAt ? ` to ${fmtDay(x.closedAt.slice(0, 10))}` : ''} · handed over in {x.conditionOutLabel.toLowerCase()} condition{x.return?.conditionInLabel ? `, back ${x.return.conditionInLabel.toLowerCase()}` : ''}</small>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Repairs">
        <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Repairs ({a.repairs.length})</h3>
        {!a.repairs.length ? (
          <p className="text-[13px] text-dim">This asset has never been sent for repair.</p>
        ) : (
          <ul className="space-y-1.5" aria-label="Repairs of the asset">
            {a.repairs.map((r) => (
              <li key={r.id}>
                <Link to={`/hrms/assets/repairs?repair=${r.id}`} className="flex min-h-11 flex-col gap-1 rounded-xl border border-line px-3 py-2 hover:bg-hover" aria-label={`Repair raised ${fmtDateTime(r.raisedAt)}: open`}>
                  <span className="flex flex-wrap items-center gap-1.5"><RepairBadge r={r} />{r.warrantyService && <Badge tone="info">Warranty service</Badge>}</span>
                  <b className="wrap-anywhere text-[13.5px]">{r.issue}</b>
                  <small className="text-xs text-dim">Raised {fmtDateTime(r.raisedAt)}{r.provider ? ` · ${r.provider}` : ''}{r.costPaise !== null ? ` · cost ${rupees(r.costPaise)}` : ''}</small>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/** The movement history, newest first, with a filter for the kind of entry. */
function HistoryTab({ id }: { id: string }) {
  const [type, setType] = useState('')
  const [page, setPage] = usePage(type)
  const q = useQuery({
    queryKey: ['hrms', 'assets', 'history', id, { type, page }],
    queryFn: () => api<Listed<HistoryPage>>(`/hrms/assets/${id}/history${qs({ type, page, limit: 20 })}`),
    placeholderData: keepPreviousData,
  })
  const d = q.data?.data
  const pages = q.data?.meta
  return (
    <div className="space-y-3">
      <Select value={type} onChange={(e) => setType(e.target.value)} aria-label="Kind of entry" className="w-auto max-w-full">
        <option value="">Every kind of entry</option>
        {Object.entries(EVENT_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </Select>
      {q.error && !d ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <Skeleton className="h-40" /> : !d.items.length ? (
        <p className="text-[13px] text-dim">{type ? 'Nothing of that kind has happened to this asset.' : 'Nothing has been recorded yet.'}</p>
      ) : (
        <>
          <ol className="space-y-2" aria-label="Movement history">
            {d.items.map((e) => (
              <li key={e.id} className="rounded-xl border border-line px-3 py-2">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Badge tone={eventTone(e.type)}>{EVENT_LABEL[e.type] || e.type}</Badge>
                  <small className="text-xs text-faint">{fmtDateTime(e.at)}{e.by ? ` · ${e.by.name}` : ''}</small>
                </span>
                {e.summary && <p className="mt-1 wrap-anywhere text-[13px]">{e.summary}</p>}
              </li>
            ))}
          </ol>
          {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
        </>
      )}
    </div>
  )
}
