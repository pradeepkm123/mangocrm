import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ChevronDown, ChevronRight, Pencil, UserRoundX } from 'lucide-react'
import { ApiError, put as putJson } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Field, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { FilePicker } from '../FilePicker'
import { fmtWhen, useReturnFocus } from '../util'
import { HandoverPanel } from './Handover'
import type { CaseDetail, ClearanceItem, HandoverKind, ItemStatus, Progress } from './types'
import { BlockedLink, Callout, ItemBadge, Papers, ProgressBar } from './ui'
import { EXIT_FILES, EXIT_PURPOSE, GROUP_ORDER, ITEM_STATUS, caseKey, fmtDay, holdingText, interviewWord, isStale, paperPath, plural, refreshLists, useCase, useFieldErrors, useOpenLink, useSingle, who } from './util'

const NOTES_MAX = 500
const EVIDENCE_MAX = 5

type ItemAnswer = { case: { id: string; caseNo: string }; item: ClearanceItem; progress: Progress; recoveryNotice: string; changed?: boolean }

/** The states HR may move an item to from here, in words: a computed item clears itself; an asset item is "not applicable" only when nothing of the kind was ever held, and "waived" only when something of the kind was lost. */
function choicesOf(i: ClearanceItem): ItemStatus[] {
  return i.allowed.filter((s) => {
    if (s === 'pending') return i.storedStatus !== 'pending'
    if (s === 'cleared') return i.how === 'manual'
    if (i.how === 'assets' && s === 'not_applicable') return Boolean(i.neverHeld) && !(i.outstanding?.length)
    if (i.how === 'assets' && s === 'waived') return Boolean(i.waivable)
    return true
  })
}

/** The ten clearance items of one case, and what can be done with each. The server works out what each item is now (from the asset register, the CRM and the interview) and the counted progress. */
export function ClearanceSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const q = useCase(id)
  const c = q.data
  const opener = useOpenLink()
  const [editing, setEditing] = useState<ClearanceItem | null>(null)
  const [told, setTold] = useState<string | null>(null)
  const toldAt = useRef<HTMLDivElement>(null)
  const notFound = q.error instanceof ApiError && q.error.status === 404
  const stale = (m: string) => {
    setEditing(null)
    setTold(m)
    refreshLists(qc)
    void q.refetch()
    // The refusal is at the top of the panel and the item that was being saved is often far below it: the panel goes back to the refusal, so that it is seen.
    setTimeout(() => toldAt.current?.scrollIntoView({ block: 'nearest' }), 50)
  }
  const groups = c ? GROUP_ORDER.map((g) => ({ g, items: c.clearance.items.filter((i) => i.group === g) })).filter((x) => x.items.length) : []
  const done = (r: ItemAnswer) => {
    qc.setQueryData<CaseDetail>(caseKey(id), (old) => old && { ...old, clearance: { ...old.clearance, items: old.clearance.items.map((i) => (i.key === r.item.key ? r.item : i)), progress: r.progress, recoveryNotice: r.recoveryNotice || old.clearance.recoveryNotice } })
    refreshLists(qc)
    setEditing(null)
    setTold(null)
  }
  return (
    <>
      <Sheet
        open
        className="wrap-anywhere"
        onOpenChange={(o) => !o && !editing && onClose()}
        title={c ? `Clearance: ${c.caseNo}` : 'Clearance'}
        description={c ? `${who(c.employee)} · ${c.statusLabel}` : notFound ? 'Not found' : 'Loading the clearance'}
      >
        {notFound ? (
          <Empty title="Case not found" icon={<UserRoundX className="h-6 w-6" />} action={<Button variant="secondary" onClick={onClose}>Close</Button>}>There is no such case. Check the link, or choose one from the list.</Empty>
        ) : q.error && !c ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !c ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the clearance"><Skeleton className="h-8" /><Skeleton className="h-40" /><Skeleton className="h-32" /></div>
        ) : (
          <div className="space-y-5">
            {told && <div ref={toldAt}><Callout tone="warn" role="alert" title="The case changed">{told} It was read again just now.</Callout></div>}
            {opener.blocked && <BlockedLink link={opener.blocked} onClose={opener.clearBlocked} />}
            <ProgressBar p={c.clearance.progress} />
            <Callout title="About what was not returned">{c.clearance.recoveryNotice}</Callout>
            {!c.open && <Callout tone="info">This case is {c.statusLabel.toLowerCase()}, so its clearance can no longer be changed.</Callout>}
            {groups.map(({ g, items }) => (
              <section key={g} aria-labelledby={`exit-group-${g}`}>
                <h3 id={`exit-group-${g}`} className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">{items[0].groupLabel}</h3>
                <ul className="space-y-2">
                  {items.map((i) => <ItemCard key={i.key} c={c} item={i} opener={opener} onEdit={() => setEditing(i)} onStale={stale} />)}
                </ul>
              </section>
            ))}
          </div>
        )}
      </Sheet>
      {c && editing && <ItemDialog c={c} item={editing} onClose={() => setEditing(null)} onDone={done} onStale={stale} />}
    </>
  )
}

const START: Record<string, HandoverKind> = { work_handover: 'leads', customer_handover: 'customers' }

/** One clearance item: its state, who answers for it, when it was done, its notes and evidence, and (for asset and handover items) what is still held. */
function ItemCard({ c, item: i, opener, onEdit, onStale }: { c: CaseDetail; item: ClearanceItem; opener: ReturnType<typeof useOpenLink>; onEdit: () => void; onStale: (m: string) => void }) {
  const [handover, setHandover] = useState(false)
  const held = i.outstanding ?? []
  const lostIds = new Set((i.lost ?? []).map((a) => a.id))
  const others = (i.concerns ?? []).filter((a) => !lostIds.has(a.id))
  const counts = holdingText(i.counts)
  const hand = i.how === 'handover'
  return (
    <li className="space-y-2 rounded-2xl border border-line bg-surface p-3.5">
      <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <b className="min-w-0 flex-1 wrap-anywhere text-[14px]">{i.label}</b>
        <ItemBadge status={i.status} />
        {i.auto && <Badge tone="neutral">Cleared by itself</Badge>}
        {i.stale && <Badge tone="warn">Marked not applicable, but something is held</Badge>}
      </div>
      <p className="wrap-anywhere text-xs text-dim">{i.rule}</p>
      <dl className="grid gap-x-4 gap-y-1 text-[13px] sm:grid-cols-2">
        <div><dt className="inline text-faint">Responsible: </dt><dd className="inline font-semibold">{i.approver ? i.approver.name : 'No one is set'}</dd></div>
        <div><dt className="inline text-faint">Done: </dt><dd className="inline font-semibold">{i.completedAt ? `${fmtWhen(i.completedAt)}${i.completedBy ? ` by ${i.completedBy.name}` : ''}` : 'Not yet'}</dd></div>
      </dl>
      {i.reason && <p className="whitespace-pre-wrap wrap-anywhere text-[13px]"><span className="text-faint">Why: </span>{i.reason}</p>}
      {i.notes && <p className="whitespace-pre-wrap wrap-anywhere text-[13px]"><span className="text-faint">Notes: </span>{i.notes}</p>}
      {hand && <p className="text-[13px]"><span className="text-faint">Still held: </span><b>{counts || 'nothing'}</b></p>}
      {i.how === 'assets' && (
        <div className="space-y-1.5">
          {held.length > 0 && (
            <div className="rounded-xl border border-warn/35 bg-warn-d px-3 py-2 text-[13px]">
              <b className="text-warn">Still held ({held.length})</b>
              <ul className="mt-1 space-y-0.5" aria-label="Assets still held">
                {held.map((a) => (
                  <li key={a.id} className="wrap-anywhere">{a.tag}: {a.name}{a.categoryLabel ? ` (${a.categoryLabel})` : ''}, with them since {fmtDay(a.since)}{a.status === 'return_pending' ? ', return waiting for approval' : ''}</li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-dim">This item clears itself when the asset register shows them back. It cannot be cleared by hand while they are held.</p>
            </div>
          )}
          {(i.lost ?? []).length > 0 && (
            <div className="rounded-xl border border-warn/35 bg-warn-d px-3 py-2 text-[13px]">
              <b className="text-warn">Lost ({i.lost!.length})</b>
              <ul className="mt-1 space-y-0.5" aria-label="Assets lost">
                {i.lost!.map((a) => <li key={a.id} className="wrap-anywhere">{a.tag}: {a.name}{a.categoryLabel ? ` (${a.categoryLabel})` : ''}{a.note ? `. ${a.note}` : ''}</li>)}
              </ul>
              <p className="mt-1 text-xs text-dim">{i.status === 'waived' ? 'HR waived this item for what was lost.' : 'This item stays pending until HR waives it with a reason, or the asset is found. It is not an amount to recover.'}</p>
            </div>
          )}
          {others.length > 0 && (
            <div className="rounded-xl border border-line px-3 py-2 text-[13px]">
              <b>Not returned, missing or damaged</b>
              <ul className="mt-1 space-y-0.5" aria-label="Assets not returned, missing or damaged">
                {others.map((a) => <li key={a.id} className="wrap-anywhere">{a.tag}: {a.name}, {a.state === 'unreturned' ? 'not returned' : a.state === 'missing' ? 'missing' : 'damaged'}{a.note ? `. ${a.note}` : ''}</li>)}
              </ul>
              <p className="mt-1 text-xs text-dim">This is for information. It is not an amount to recover.</p>
            </div>
          )}
        </div>
      )}
      {i.how === 'interview' && <p className="text-[13px]"><span className="text-faint">Interview: </span><b>{interviewWord(c.interview)}</b></p>}
      {i.evidence.length > 0 && <Papers label={`Evidence for ${i.label}`} files={i.evidence} busy={opener.busy} onOpen={(f) => void opener.open(f.id, paperPath(c.id, f.id), f.name)} />}
      <div className="flex flex-wrap gap-2">
        {c.open && <Button size="sm" variant="secondary" className="min-h-9" onClick={onEdit} aria-label={`Update ${i.label}`}><Pencil className="h-4 w-4" aria-hidden /> Update</Button>}
        {hand && (
          <Button size="sm" variant="ghost" className="min-h-9" aria-expanded={handover} onClick={() => setHandover((v) => !v)}>
            {handover ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />} {handover ? 'Hide the handover' : 'Open the handover'}
          </Button>
        )}
      </div>
      {hand && handover && <HandoverPanel c={c} start={START[i.key] ?? 'leads'} onStale={onStale} />}
    </li>
  )
}

/**
 * Mark one item. A computed item clears itself, so the choices here are what the server allows by hand: cleared for an item confirmed by its
 * approver; waived or not applicable with a reason; an asset item is not applicable only when nothing of the kind was ever held, and while
 * something is held it cannot be changed at all. Notes and up to five files of evidence can be added to any item.
 */
function ItemDialog({ c, item: i, onClose, onDone, onStale }: { c: CaseDetail; item: ClearanceItem; onClose: () => void; onDone: (r: ItemAnswer) => void; onStale: (m: string) => void }) {
  useReturnFocus()
  const { errors, onError, clear } = useFieldErrors()
  const choices = choicesOf(i)
  const [status, setStatus] = useState<'' | ItemStatus>('')
  const [reason, setReason] = useState(i.reason || '')
  const [notes, setNotes] = useState(i.notes || '')
  const [files, setFiles] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [local, setLocal] = useState<Record<string, string>>({})
  const reasoned = status === 'waived' || status === 'not_applicable'
  const changed = status !== '' || notes.trim() !== (i.notes || '') || files.length > 0
  const room = EVIDENCE_MAX - i.evidenceCount
  const held = (i.outstanding ?? []).length > 0
  const save = useMutation({
    mutationFn: () => putJson<ItemAnswer>(`/hrms/exits/${c.id}/clearance/${i.key}`, {
      ...(status ? { status } : {}),
      ...(reasoned ? { reason: reason.trim() } : {}),
      ...(notes.trim() !== (i.notes || '') ? { notes: notes.trim() } : {}),
      ...(files.length ? { evidenceFileIds: files.map((f) => f.id) } : {}),
      // What this page read: a save over someone else's newer change is refused with a 409, which reads the case again and says so.
      version: i.version,
    }),
    onSuccess: (r) => {
      toast.success(`${i.label}: saved.`)
      onDone(r)
    },
    onError: (e) => (isStale(e) ? onStale(e.message) : onError(e)),
  })
  const send = useSingle(save.mutateAsync)
  const go = () => {
    clear()
    const bad: Record<string, string> = {}
    if (reasoned && reason.trim().length < 3) bad.reason = `Say why it is ${status === 'waived' ? 'waived' : 'not applicable'}`
    setLocal(bad)
    if (!Object.keys(bad).length) send(undefined)
  }
  const err = (k: string) => local[k] || errors[k]
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-lg wrap-anywhere"
      title={i.label}
      description={`${c.caseNo}: ${i.how === 'manual' ? 'confirmed by hand, on the word of the person responsible' : 'worked out by the system'}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="exit-item-form" type="submit" loading={save.isPending} disabled={!changed || uploading}>Save</Button>
        </>
      }
    >
      <form id="exit-item-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); go() }}>
        <p className="wrap-anywhere text-[13px] text-dim">{i.rule}</p>
        <p className="text-[13px]"><span className="text-faint">Now: </span><ItemBadge status={i.status} /> <span className="ml-1 text-dim">Responsible: {i.approver ? i.approver.name : 'no one is set'}</span></p>
        {held && <Callout tone="warn" title="Still held">{(i.outstanding ?? []).map((a) => `${a.tag}: ${a.name}`).join('; ')}. It cannot be cleared by hand while these are with {c.employee?.name || 'the person'}: it clears itself once the asset register shows them back.</Callout>}
        {choices.length > 0 ? (
          <Field label="Change the status" error={err('status')} hint={i.how === 'manual' ? 'Clear it only once the person responsible has confirmed it.' : undefined}>
            <Select value={status} onChange={(e) => { setStatus(e.target.value as '' | ItemStatus); setLocal({}) }}>
              <option value="">No change ({ITEM_STATUS[i.status].label})</option>
              {choices.map((s) => <option key={s} value={s}>{s === 'pending' ? 'Take it back to pending' : ITEM_STATUS[s].label}</option>)}
            </Select>
          </Field>
        ) : (
          !held && <p className="text-[13px] text-dim">This item clears itself, and nothing can be set by hand now. You can still add notes and evidence.</p>
        )}
        {i.how === 'assets' && !held && !i.neverHeld && !i.waivable && <p className="text-xs text-dim">The asset register shows this person held something of this kind, so it is never &ldquo;not applicable&rdquo;.</p>}
        {reasoned && (
          <Field label={status === 'waived' ? 'Why is it waived?' : 'Why is it not applicable?'} error={err('reason')} hint={`${reason.length}/300`}>
            <Textarea rows={2} value={reason} maxLength={300} onChange={(e) => { setReason(e.target.value); setLocal((l) => ({ ...l, reason: '' })) }} autoFocus />
          </Field>
        )}
        <Field label="Notes" error={err('notes')} hint={`${notes.length}/${NOTES_MAX}`}>
          <Textarea rows={3} value={notes} maxLength={NOTES_MAX} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        {room > 0 ? (
          <FilePicker label="Evidence (optional)" purpose={EXIT_PURPOSE} kinds={EXIT_FILES} max={room} value={files} onChange={setFiles} onBusy={setUploading} hint={`Up to ${plural(room, 'more file')}: ${EXIT_FILES.kinds}, 10 MB each. They open only from the case, and every opening is recorded.`} />
        ) : (
          <p className="text-xs text-faint">This item holds {EVIDENCE_MAX} files of evidence, the most it can hold.</p>
        )}
      </form>
    </Dialog>
  )
}
