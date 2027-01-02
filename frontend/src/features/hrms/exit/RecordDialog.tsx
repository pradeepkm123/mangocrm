import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, patch, post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { addDays, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form'
import { FilePicker } from '../FilePicker'
import { useReturnFocus } from '../util'
import { PersonPicker, type PickedPerson } from './pickers'
import type { CaseDetail } from './types'
import { Callout, Fieldset } from './ui'
import { EXIT_FILES, EXIT_PURPOSE, isStale, refreshLists, useExitMeta, useExitSettings, useFieldErrors, useMe, useSingle } from './util'

const MAX_LAST_DAY_DAYS = 730
const TEXT_MAX = 1000

/**
 * Record a resignation for an employee (HR or the Super Admin, on the employee's behalf: a letter, an email, a word), or change the details of
 * one that is not approved yet. The employee has no page and is told nothing. The notice period starts from the company's default; a different
 * one for this case needs a reason. The server checks everything again and says so in its own words beside the field.
 */
export function RecordDialog({ c, notice, onClose, onDone, onStale }: {
  /** The case being edited; missing when a resignation is recorded. */
  c?: CaseDetail
  /** What the server said when the case had changed under the form, so the person sees why it was read again. */
  notice?: string
  onClose: () => void
  onDone: (c: CaseDetail) => void
  onStale?: (message: string) => void
}) {
  const qc = useQueryClient()
  useReturnFocus()
  const me = useMe()
  const meta = useExitMeta().data
  const settings = useExitSettings().data
  const { errors, onError, clear } = useFieldErrors()
  const today = meta?.today || ymd()
  const companyDays = settings?.noticeDays
  const [person, setPerson] = useState<PickedPerson | null>(null)
  const [f, setF] = useState({
    receivedOn: c?.receivedOn || today,
    resignationDate: c?.resignationDate || '',
    proposedLastDay: c?.proposedLastDay || '',
    reasonCategory: c?.reason.category || '',
    reasonText: c?.reason.text || '',
    remarks: c?.remarks || '',
    different: Boolean(c?.notice.overridden),
    noticeDays: c?.notice.overridden ? String(c.notice.noticeDays) : '',
    noticeReason: c?.notice.overrideReason || '',
  })
  const [papers, setPapers] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [local, setLocal] = useState<Record<string, string>>({})
  const [dup, setDup] = useState('')
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setF((x) => ({ ...x, [k]: v }))
    setLocal((l) => (l[k] ? { ...l, [k]: '' } : l))
  }
  const reasons = meta?.reasons || c?.options.reasons || []

  const body = () => {
    const days = f.different ? Number(f.noticeDays) : null
    if (c) {
      // A change sends only what differs; an emptied box clears the field, and "the company's notice" puts the default back.
      const out: Record<string, unknown> = {}
      if (f.receivedOn !== c.receivedOn) out.receivedOn = f.receivedOn
      if (f.resignationDate !== c.resignationDate) out.resignationDate = f.resignationDate
      if (f.proposedLastDay !== c.proposedLastDay) out.proposedLastDay = f.proposedLastDay
      if (f.reasonCategory !== c.reason.category) out.reasonCategory = f.reasonCategory
      if (f.reasonText.trim() !== (c.reason.text || '')) out.reasonText = f.reasonText.trim()
      if (f.remarks.trim() !== (c.remarks || '')) out.remarks = f.remarks.trim()
      if (f.different) {
        if (!c.notice.overridden || days !== c.notice.noticeDays || f.noticeReason.trim() !== (c.notice.overrideReason || '')) {
          out.noticeDays = days
          out.noticeReason = f.noticeReason.trim()
        }
      } else if (c.notice.overridden) out.noticeDays = null
      return out
    }
    return {
      userId: person?.id,
      receivedOn: f.receivedOn || undefined,
      resignationDate: f.resignationDate,
      proposedLastDay: f.proposedLastDay,
      reasonCategory: f.reasonCategory,
      ...(f.reasonText.trim() ? { reasonText: f.reasonText.trim() } : {}),
      ...(f.remarks.trim() ? { remarks: f.remarks.trim() } : {}),
      ...(f.different ? { noticeDays: days, noticeReason: f.noticeReason.trim() } : {}),
      ...(papers.length ? { fileIds: papers.map((p) => p.id) } : {}),
    }
  }

  const save = useMutation({
    mutationFn: () => (c ? patch<CaseDetail>(`/hrms/exits/${c.id}`, body()) : post<CaseDetail>('/hrms/exits', body())),
    onSuccess: (saved) => {
      toast.success(c ? `Saved the changes to ${saved.caseNo}${c.status === 'under_review' ? '. The review was cleared: it must be reviewed again' : ''}` : `Recorded ${saved.caseNo}. The employee is told nothing.`)
      refreshLists(qc)
      onDone(saved)
    },
    onError: (e) => {
      if (c && isStale(e)) return onStale?.(e.message)
      if (!c && e instanceof ApiError && e.status === 409) return setDup(e.message)
      onError(e)
    },
  })
  const send = useSingle(save.mutateAsync)

  const submit = () => {
    const bad: Record<string, string> = {}
    if (!c && !person) bad.person = 'Choose the employee who is leaving'
    else if (!c && person && person.id === me.id && !me.superAdmin) bad.person = 'You cannot record your own resignation. Ask a colleague in HR or the Super Admin.'
    if (!f.resignationDate) bad.resignationDate = 'Choose the date of the resignation'
    if (!f.receivedOn) bad.receivedOn = 'Choose the day the letter was received'
    else if (f.receivedOn > today) bad.receivedOn = 'The letter cannot have been received in the future'
    else if (f.resignationDate && f.resignationDate > f.receivedOn) bad.resignationDate = 'The resignation date cannot be after the day the letter was received'
    if (!f.proposedLastDay) bad.proposedLastDay = 'Choose the proposed last working day'
    else if (f.resignationDate && f.proposedLastDay < f.resignationDate) bad.proposedLastDay = 'The proposed last working day cannot be before the resignation date'
    else if (f.resignationDate && f.proposedLastDay > addDays(f.resignationDate, MAX_LAST_DAY_DAYS)) bad.proposedLastDay = 'The proposed last working day is too far from the resignation date'
    if (!f.reasonCategory) bad.reasonCategory = 'Choose why they are leaving'
    if (f.reasonCategory === 'other' && !f.reasonText.trim()) bad.reasonText = 'Say in a few words why they are leaving'
    if (f.different) {
      const n = Number(f.noticeDays)
      if (f.noticeDays.trim() === '' || !Number.isInteger(n) || n < 0 || n > 365) bad.noticeDays = 'Use whole days, from 0 to 365'
      else if (n !== companyDays && f.noticeReason.trim().length < 3) bad.noticeReason = `The company’s notice period is ${companyDays} days. Say why this case has ${n}.`
    }
    clear()
    setDup('')
    setLocal(bad)
    if (Object.keys(bad).length) return
    if (c && !Object.keys(body()).length) {
      toast.info('Nothing was changed')
      return
    }
    send(undefined)
  }
  const err = (k: string) => local[k] || errors[k]

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-2xl wrap-anywhere"
      title={c ? `Edit ${c.caseNo}` : 'Record a resignation'}
      description={c ? 'Only a case that is not approved yet can be edited. Editing a reviewed case clears the review.' : 'HR records it for the employee, from a letter, an email or a word. The employee has no page here and is told nothing.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="record-form" type="submit" loading={save.isPending} disabled={uploading || !meta}>{uploading ? 'Waiting for uploads to finish…' : c ? 'Save the changes' : 'Record the resignation'}</Button>
        </>
      }
    >
      <form id="record-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        {notice && <Callout tone="warn" role="alert" title="This case was changed by someone else">{notice} It was read again: check the fields and save once more.</Callout>}
        {c?.status === 'under_review' && <Callout tone="warn" role="status">This case has been reviewed. Saving a change clears the review, and it must be reviewed again.</Callout>}
        {!c && (
          <Field label="Employee who is leaving" error={dup || err('person') || err('userId')}>
            <PersonPicker label="Search for the employee who is leaving" value={person} onChange={(p) => { setPerson(p); setDup(''); setLocal((l) => ({ ...l, person: '' })) }} invalid={Boolean(dup || err('person') || err('userId'))} autoFocus />
          </Field>
        )}
        <Fieldset legend="Dates">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Letter received on" error={err('receivedOn')}>
              <Input type="date" value={f.receivedOn} max={today} onChange={(e) => set('receivedOn', e.target.value)} />
            </Field>
            <Field label="Resignation date" error={err('resignationDate')}>
              <Input type="date" value={f.resignationDate} max={f.receivedOn || today} onChange={(e) => set('resignationDate', e.target.value)} />
            </Field>
            <Field label="Proposed last working day" error={err('proposedLastDay')}>
              <Input type="date" value={f.proposedLastDay} min={f.resignationDate || undefined} onChange={(e) => set('proposedLastDay', e.target.value)} />
            </Field>
          </div>
          <p className="mt-2 text-xs text-faint">The Super Admin confirms the last working day when the resignation is approved. Until then it is the proposed day.</p>
        </Fieldset>
        <Fieldset legend="Reason">
          <div className="space-y-3">
            <Field label="Why are they leaving?" error={err('reasonCategory')}>
              <Select value={f.reasonCategory} onChange={(e) => set('reasonCategory', e.target.value)} disabled={!reasons.length}>
                <option value="">Choose a reason…</option>
                {reasons.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
              </Select>
            </Field>
            <Field label={f.reasonCategory === 'other' ? 'In a few words (required)' : 'In their words (optional)'} error={err('reasonText')} hint={`${f.reasonText.length}/${TEXT_MAX}`}>
              <Textarea rows={2} value={f.reasonText} maxLength={TEXT_MAX} onChange={(e) => set('reasonText', e.target.value)} />
            </Field>
          </div>
        </Fieldset>
        <Fieldset legend="Notice period">
          <p className="text-[13px] text-dim">
            {companyDays === undefined ? 'Reading the company’s notice period…' : <>The company’s notice period is <b className="text-fg">{companyDays} days</b>{settings?.own.noticeDays ? '' : ' (the default: the company has not set its own)'}. It is used unless this case has a different one.</>}
          </p>
          <Checkbox className="mt-2 min-h-9" checked={f.different} onChange={(v) => { set('different', v); if (!v) setLocal((l) => ({ ...l, noticeDays: '', noticeReason: '' })) }} label="This case has a different notice period" />
          {f.different && (
            <div className="mt-2 grid gap-3 sm:grid-cols-[9rem_1fr]">
              <Field label="Notice days" error={err('noticeDays')}>
                <Input type="number" inputMode="numeric" min={0} max={365} value={f.noticeDays} onChange={(e) => set('noticeDays', e.target.value)} />
              </Field>
              <Field label="Why is it different? (required)" error={err('noticeReason')} hint={`${f.noticeReason.length}/300`}>
                <Textarea rows={2} value={f.noticeReason} maxLength={300} onChange={(e) => set('noticeReason', e.target.value)} />
              </Field>
            </div>
          )}
        </Fieldset>
        <Field label="Remarks (optional)" error={err('remarks')} hint={`${f.remarks.length}/${TEXT_MAX}`}>
          <Textarea rows={2} value={f.remarks} maxLength={TEXT_MAX} onChange={(e) => set('remarks', e.target.value)} />
        </Field>
        {!c && (
          <Fieldset legend="Papers (optional)">
            <FilePicker label="Supporting papers" purpose={EXIT_PURPOSE} kinds={EXIT_FILES} max={10} value={papers} onChange={setPapers} onBusy={setUploading} hint="The resignation letter or an email, as a PDF or a picture, up to 10 MB each and up to 10 files. They open only from the case, and every opening is recorded." />
          </Fieldset>
        )}
      </form>
    </Dialog>
  )
}
