import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, del, post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { addDays, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Skeleton } from '@/components/ui/misc'
import { useReturnFocus } from '../util'
import { EmployeePicker, type Picked } from './EmployeePicker'
import { ScanPicker } from './ScanPicker'
import { Callout } from './ui'
import type { EmpDoc } from './types'
import { fmtDay, refreshOnConflict, useDocMeta } from './util'

/**
 * File a scanned paper in an employee's vault: upload it (a confidential `hr.doc` file, with a progress bar), then register it with
 * its type, title and last day. A filed paper counts as approved at once, because HR is the one who filed it.
 * With `document` it adds a newer scan to a paper already filed (a new version; the old ones stay and still open).
 */
export function UploadDialog({ employee, type: startType, document: scan, onClose, onDone }: {
  employee?: Picked | null
  type?: string
  document?: EmpDoc
  onClose: () => void
  onDone: (d: EmpDoc) => void
}) {
  const qc = useQueryClient()
  useReturnFocus()
  const meta = useDocMeta()
  const types = (meta.data?.types || []).filter((t) => t.how === 'template' || t.how === 'upload')
  const [emp, setEmp] = useState<Picked | null>(employee || null)
  const [type, setType] = useState(startType || '')
  const [title, setTitle] = useState('')
  const [validUntil, setValidUntil] = useState('')
  const [note, setNote] = useState('')
  const [file, setFile] = useState<FileRef | null>(null)
  const [uploading, setUploading] = useState(false)
  const [problem, setProblem] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [local, setLocal] = useState<Record<string, string>>({})
  const [saved, setSaved] = useState(false)
  const today = ymd()
  const typeText = types.find((t) => t.key === type)?.label

  // A paper uploaded here and not filed is not kept: closing the dialog (or a refusal that is not retried) leaves nothing behind.
  const close = () => {
    if (file && !saved) del(`/files/${file.id}`).catch(() => undefined)
    onClose()
  }

  const file_ = useMutation({
    mutationFn: () =>
      scan
        ? post<EmpDoc>(`/hrms/documents/${scan.id}/versions`, { fileId: file!.id, ...(note.trim() ? { note: note.trim() } : {}) })
        : post<EmpDoc>('/hrms/documents', { userId: emp!.id, type, title: title.trim(), fileId: file!.id, ...(validUntil ? { validUntil } : {}), ...(note.trim() ? { note: note.trim() } : {}) }),
    onSuccess: (doc) => {
      setSaved(true)
      toast.success(scan ? `Added version ${doc.currentVersion} of “${doc.title}”` : `Filed “${doc.title}” for ${doc.employee?.name || 'the employee'}`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(doc)
    },
    onError: (e) => {
      refreshOnConflict(qc, e)
      setProblem((e as Error).message || 'The paper was not filed.')
      setFields(e instanceof ApiError ? e.fieldErrors() : {})
    },
  })

  const submit = () => {
    const bad: Record<string, string> = {}
    if (!scan) {
      if (!emp) bad.employee = 'Choose the employee'
      if (!type) bad.type = 'Choose what kind of paper this is'
      if (title.trim().length < 2) bad.title = 'Give the document a title'
      if (validUntil && validUntil > addDays(today, 366 * 50)) bad.validUntil = 'That last day is too far ahead'
    }
    if (!file) bad.file = 'Choose the scanned paper and wait for it to finish uploading'
    setProblem('')
    setFields({})
    setLocal(bad)
    if (!Object.keys(bad).length) file_.mutate()
  }
  const err = (k: string) => local[k] || fields[k]

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      className="max-w-xl"
      title={scan ? `Add a newer scan to “${scan.title}”` : 'Upload a scanned paper'}
      description={scan ? 'It becomes the current version. The earlier scans stay in the version history and still open.' : 'A PDF or a picture, up to 10 MB. It is stored as a confidential file and opens only through the audited opener.'}
      footer={
        <>
          <Button variant="secondary" onClick={close}>Cancel</Button>
          <Button form="upload-form" type="submit" loading={file_.isPending} disabled={uploading || (!scan && !meta.data)}>{uploading ? 'Uploading…' : scan ? 'Add the scan' : 'File the paper'}</Button>
        </>
      }
    >
      {!scan && meta.isLoading ? (
        <div className="space-y-2" aria-busy="true"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
      ) : (
        <form id="upload-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
          {!scan && (
            <>
              <Field label="Employee" error={err('employee') || err('userId')}>
                {employee && emp ? (
                  <div className="rounded-xl border border-line bg-s2 px-3 py-2">
                    <b className="block truncate text-[13.5px]">{emp.name}</b>
                    <span className="block truncate text-xs text-dim">{[emp.employeeCode, emp.title].filter(Boolean).join(' · ') || 'Employee'}</span>
                  </div>
                ) : (
                  <EmployeePicker label="Search for the employee" value={emp} onChange={(p) => { setEmp(p); setLocal((l) => ({ ...l, employee: '' })) }} invalid={Boolean(err('employee'))} autoFocus />
                )}
              </Field>
              <Field label="What kind of paper is it?" error={err('type')} hint="A signed copy of a letter is filed under the letter's own type.">
                <Select value={type} onChange={(e) => { const v = e.target.value; setType(v); setLocal((l) => ({ ...l, type: '' })); if (!title.trim() || title === typeText) { setTitle(types.find((t) => t.key === v)?.label || ''); setLocal((l) => ({ ...l, title: '' })) } }}>
                  <option value="">Choose a type…</option>
                  {types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                </Select>
              </Field>
              <Field label="Title" error={err('title')}>
                <Input value={title} maxLength={150} onChange={(e) => { setTitle(e.target.value); setLocal((l) => ({ ...l, title: '' })) }} placeholder="e.g. Aadhaar card, front and back" />
              </Field>
            </>
          )}
          <Field label={scan ? 'The newer scan' : 'The scanned paper'} error={err('file') || err('fileId')}>
            <ScanPicker label="Choose the scanned paper" value={file} onChange={(f) => { setFile(f); setLocal((l) => ({ ...l, file: '' })) }} onBusy={setUploading} />
          </Field>
          {!scan && (
            <Field
              label="Valid until (optional)"
              error={err('validUntil')}
              hint={validUntil && validUntil < today ? `${fmtDay(validUntil)} has passed: the paper will show as expired.` : 'For a paper that runs out, such as a licence. It is flagged ahead of the day and after it.'}
            >
              <Input type="date" value={validUntil} max={addDays(today, 366 * 50)} onChange={(e) => setValidUntil(e.target.value)} className="sm:max-w-48" />
            </Field>
          )}
          <Field label="Note (optional)" error={err('note')}>
            <Textarea rows={2} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {problem && <Callout tone="bad" role="alert" title="The paper was not filed">{problem}</Callout>}
        </form>
      )}
    </Dialog>
  )
}
