import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post, put } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { errMsg } from '../../shared'
import { useServerErrors } from '../../hr/ui'
import { useBranches } from '../../settings/Branches'
import { plural, useReturnFocus } from '../util'
import type { AssetOptions, AuditResult, AuditRun, AuditSummary } from './types'
import { Callout, SEG_TOUCH } from './ui'
import { sentence, useSingle } from './util'

type Scope = 'all' | 'branch' | 'category'

/** Start a physical verification: every asset in scope (retired ones are not counted) becomes a line with what the system expects. */
export function StartAuditDialog({ options, onClose, onStarted }: { options: AssetOptions; onClose: () => void; onStarted: (r: AuditRun) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const branches = useBranches()
  const { errors, onError, clear } = useServerErrors()
  const [scope, setScope] = useState<Scope>('all')
  const [branchId, setBranchId] = useState('')
  const [category, setCategory] = useState('')
  const [title, setTitle] = useState('')
  const [local, setLocal] = useState<Record<string, string>>({})
  const save = useMutation({
    mutationFn: () => post<AuditRun>('/hrms/assets/audits', { scope, ...(scope === 'branch' ? { branchId } : {}), ...(scope === 'category' ? { category } : {}), ...(title.trim() ? { title: title.trim() } : {}) }),
    onSuccess: (r) => {
      toast.success(`Started “${r.title}”: ${plural(r.counts.total, 'asset')} to check`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onStarted(r)
    },
    onError,
  })
  const submit = () => {
    clear()
    const bad: Record<string, string> = {}
    if (scope === 'branch' && !branchId) bad.branchId = 'Choose the branch to audit'
    if (scope === 'category' && !category) bad.category = 'Choose the category to audit'
    if (title.trim() && title.trim().length < 3) bad.title = 'Give the audit a title of at least 3 letters, or leave it empty'
    setLocal(bad)
    if (!Object.keys(bad).length) save.mutate()
  }
  const err = (k: string) => local[k] || errors[k]
  return (
    <Dialog
      open
      className="wrap-anywhere"
      onOpenChange={(o) => !o && onClose()}
      title="Start an asset audit"
      description="A physical check of the assets: someone looks at each one and marks it found, not found, in the wrong place or damaged."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="audit-start-form" type="submit" loading={save.isPending}>Start the audit</Button>
        </>
      }
    >
      <form id="audit-start-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Field label="What to check" error={err('scope')}>
          <Segmented
            className={SEG_TOUCH}
            label="What to check"
            value={scope}
            onChange={(s) => { setScope(s); setLocal({}) }}
            options={[{ value: 'all', label: 'All assets' }, { value: 'branch', label: 'One branch' }, { value: 'category', label: 'One category' }]}
          />
        </Field>
        {scope === 'branch' && (
          <Field label="Branch" error={err('branchId')}>
            <Select value={branchId} onChange={(e) => { setBranchId(e.target.value); setLocal({}) }} autoFocus>
              <option value="">Choose the branch…</option>
              {(branches.data || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        )}
        {scope === 'category' && (
          <Field label="Category" error={err('category')}>
            <Select value={category} onChange={(e) => { setCategory(e.target.value); setLocal({}) }} autoFocus>
              <option value="">Choose the category…</option>
              {options.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Title (optional)" error={err('title')} hint="Left empty, the title says what is checked and the day.">
          <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Year-end check of the Head Office" />
        </Field>
        <Callout>
          Retired assets are not counted. A run holds up to {options.limits.auditLines.toLocaleString('en-IN')} assets: choose one branch or one category for more. <b>Nothing about any asset changes</b> until the audit is closed and you choose to apply the result.
        </Callout>
      </form>
    </Dialog>
  )
}

const MARKS: { value: Exclude<AuditResult, 'found' | 'missing'>; label: string }[] = [
  { value: 'wrong_place', label: 'In the wrong place' },
  { value: 'damaged', label: 'Damaged' },
  { value: 'not_checked', label: 'Clear the mark' },
]

/** Mark assets that need a few words (found in the wrong place, damaged), or clear a mark. The note goes to every asset chosen. */
export function MarkDialog({ auditId, assets, onClose, onDone }: { auditId: string; assets: { id: string; tag: string }[]; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const [result, setResult] = useState<Exclude<AuditResult, 'found' | 'missing'>>('damaged')
  const [note, setNote] = useState('')
  const [local, setLocal] = useState('')
  const needsNote = result !== 'not_checked'
  const save = useMutation({
    mutationFn: () => put<AuditRun>(`/hrms/assets/audits/${auditId}/lines`, { marks: assets.map((a) => ({ assetId: a.id, result, ...(needsNote ? { note: note.trim() } : {}) })) }),
    onSuccess: () => {
      toast.success(result === 'not_checked' ? `Cleared the mark of ${plural(assets.length, 'asset')}` : `Marked ${plural(assets.length, 'asset')} ${result === 'damaged' ? 'damaged' : 'in the wrong place'}`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone()
    },
    onError: errMsg,
  })
  const submit = () => {
    if (needsNote && note.trim().length < 3) return setLocal(result === 'damaged' ? 'Say what is wrong' : 'Say where it was found')
    setLocal('')
    save.mutate()
  }
  const names = assets.length <= 3 ? sentence(assets.map((a) => a.tag)) : `${plural(assets.length, 'asset')}`
  return (
    <Dialog
      open
      className="wrap-anywhere"
      onOpenChange={(o) => !o && onClose()}
      title="Other marks"
      description={names}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="mark-form" type="submit" loading={save.isPending}>{result === 'not_checked' ? 'Clear the mark' : 'Save the mark'}</Button>
        </>
      }
    >
      <form id="mark-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Segmented className={SEG_TOUCH} label="The mark" value={result} onChange={(r) => { setResult(r); setLocal('') }} options={MARKS} />
        {needsNote ? (
          <Field label={result === 'damaged' ? 'What is wrong?' : 'Where was it found?'} error={local} hint={assets.length > 1 ? `The same words go with each of the ${assets.length} assets.` : `${note.length}/500`}>
            <Textarea rows={3} value={note} maxLength={500} onChange={(e) => { setNote(e.target.value); setLocal('') }} autoFocus />
          </Field>
        ) : (
          <p className="text-[13px] text-dim">The asset goes back to “not checked”.</p>
        )}
      </form>
    </Dialog>
  )
}

/**
 * Close an audit run. Two explicit choices, both off: without them the run is closed and recorded and no asset changes. Each is explained in
 * words, and what could not be applied (an asset that changed since the run began) is listed with its reason afterwards.
 */
export function CloseAuditDialog({ run, onClose, onDone }: { run: AuditRun; onClose: () => void; onDone: (r: AuditRun) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const [applyMissing, setApplyMissing] = useState(false)
  const [applyFound, setApplyFound] = useState(false)
  const c: AuditSummary = run.counts
  const save = useMutation({
    mutationFn: () => post<AuditRun>(`/hrms/assets/audits/${run.id}/close`, { applyMissing, applyFound }),
    onSuccess: (r) => {
      toast.success(`Closed “${r.title}”`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(r)
    },
    onError: errMsg,
  })
  const closeOnce = useSingle(save.mutateAsync)
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="wrap-anywhere max-w-xl"
      title="Close the audit"
      description={run.title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Keep it open</Button>
          <Button onClick={() => closeOnce()} loading={save.isPending}>Close the audit</Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-[13.5px]">
          {c.total} assets: <b>{c.found}</b> found, <b>{c.missing}</b> not found, <b>{c.wrongPlace}</b> in the wrong place, <b>{c.damaged}</b> damaged, <b>{c.notChecked}</b> not checked.
        </p>
        {c.notChecked > 0 && <Callout tone="warn" role="status">{plural(c.notChecked, 'asset')} {c.notChecked === 1 ? 'has' : 'have'} not been checked. Closing is final: a closed audit cannot be marked any more.</Callout>}
        <fieldset className="space-y-3 rounded-2xl border border-line p-3.5">
          <legend className="px-1 text-xs font-extrabold uppercase tracking-wider text-faint">What should closing change?</legend>
          <div>
            <Checkbox className="min-h-9" checked={applyMissing} onChange={setApplyMissing} label={<b>Mark the missing ones as missing</b>} />
            <p className="ml-6 text-xs text-dim">
              The {plural(c.missing, 'asset')} marked not found become <b>Missing</b> in the register. One that is with an employee stays on their record as the last holder, and its loan is closed as lost: it cannot be reopened, so if it turns up, mark the asset found instead. An asset whose status or holder changed since the audit began is left alone and listed afterwards.
            </p>
          </div>
          <div>
            <Checkbox className="min-h-9" checked={applyFound} onChange={setApplyFound} label={<b>Bring back the found ones</b>} />
            <p className="ml-6 text-xs text-dim">
              An asset marked found that the register has as <b>Missing</b> becomes <b>Available</b> again. One that was reported missing after the check that found it is left alone and listed afterwards.
            </p>
          </div>
        </fieldset>
        <p className="text-xs text-faint">
          {applyMissing || applyFound
            ? `On closing: ${[applyMissing && 'assets marked not found are recorded as missing', applyFound && 'assets marked found are brought back'].filter(Boolean).join(' and ')}.`
            : 'Neither box is ticked, so the audit is closed and recorded and no asset is changed.'}
        </p>
      </div>
    </Dialog>
  )
}
