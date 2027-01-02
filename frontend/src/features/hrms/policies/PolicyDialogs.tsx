import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, del, patch, post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Skeleton } from '@/components/ui/misc'
import { Callout } from '../docs/ui'
import { useReturnFocus } from '../util'
import { PaperPicker } from './PaperPicker'
import type { PolicyDetail, PolicyList } from './types'
import { isConflict, useSingle } from './util'

/** The problem a save came back with: the words beside their fields first, and whatever else the server said above the buttons. */
function useProblem() {
  const [problem, setProblem] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [local, setLocal] = useState<Record<string, string>>({})
  return {
    problem, fields, local,
    fail: (e: unknown) => {
      setProblem((e as Error).message || 'It was not saved.')
      setFields(e instanceof ApiError ? e.fieldErrors() : {})
    },
    check: (bad: Record<string, string>) => {
      setProblem('')
      setFields({})
      setLocal(bad)
      return !Object.keys(bad).length
    },
    clear: (k: string) => setLocal((l) => (l[k] ? { ...l, [k]: '' } : l)),
    err: (...keys: string[]) => keys.map((k) => local[k] || fields[k]).find(Boolean),
  }
}

// ---------- A new policy ----------

/**
 * Write a new policy as a draft: its title, category and summary, and optionally the first version (a PDF or a Word file uploaded with the
 * purpose the server names). A paper uploaded here and not saved is not kept. Nothing is told to any employee: a policy reaches them only
 * through a Company News announcement that HR writes.
 */
export function NewPolicyDialog({ meta, onClose, onCreated }: { meta?: PolicyList; onClose: () => void; onCreated: (p: PolicyDetail) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState('')
  const [summary, setSummary] = useState('')
  const [file, setFile] = useState<FileRef | null>(null)
  const [effectiveFrom, setEffectiveFrom] = useState('')
  const [note, setNote] = useState('')
  const [uploading, setUploading] = useState(false)
  const [saved, setSaved] = useState(false)
  const p = useProblem()
  const lim = meta?.limits

  const close = () => {
    if (file && !saved) del(`/files/${file.id}`).catch(() => undefined)
    onClose()
  }
  const create = useMutation({
    mutationFn: () => post<PolicyDetail>('/hrms/policies', {
      title: title.trim(), category, ...(summary.trim() ? { summary: summary.trim() } : {}),
      ...(file ? { version: { fileId: file.id, ...(effectiveFrom ? { effectiveFrom } : {}), ...(note.trim() ? { note: note.trim() } : {}) } } : {}),
    }),
    onSuccess: (policy) => {
      setSaved(true)
      toast.success(file ? 'The policy was created as a draft with its first version' : 'The policy was created as a draft')
      void qc.invalidateQueries({ queryKey: ['hrms', 'policies'] })
      onCreated(policy)
    },
    onError: p.fail,
  })
  const start = useSingle(create.mutateAsync)

  const submit = () => {
    const bad: Record<string, string> = {}
    if (title.trim().length < 3) bad.title = 'Write the policy title (at least 3 characters)'
    if (!category) bad.category = 'Choose a category'
    if (lim && summary.length > lim.summary) bad.summary = `The summary is up to ${lim.summary} characters`
    if (lim && note.length > lim.note) bad.note = `The note is up to ${lim.note} characters`
    if (uploading) bad.file = 'Wait for the paper to finish uploading'
    if (p.check(bad)) start()
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      className="max-w-xl [overflow-wrap:anywhere]"
      title="New policy"
      description="It starts as a draft. Nobody is told: employees read a policy only when you write a Company News announcement about it."
      footer={
        <>
          <Button variant="secondary" onClick={close}>Cancel</Button>
          <Button form="policy-new" type="submit" loading={create.isPending} disabled={uploading || !meta}>{uploading ? 'Uploading…' : 'Create the policy'}</Button>
        </>
      }
    >
      {!meta ? (
        <div className="space-y-2" aria-busy="true"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-20" /></div>
      ) : (
        <form id="policy-new" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Field label="Title" error={p.err('title')} hint={`Up to ${meta.limits.title} characters.`}>
            <Input value={title} maxLength={meta.limits.title} autoFocus onChange={(e) => { setTitle(e.target.value); p.clear('title') }} placeholder="e.g. Leave and attendance policy" />
          </Field>
          <Field label="Category" error={p.err('category')}>
            <Select value={category} onChange={(e) => { setCategory(e.target.value); p.clear('category') }}>
              <option value="">Choose a category…</option>
              {meta.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Summary (optional)" error={p.err('summary')} hint="What the policy is about, in a few lines. It is seen by HR only.">
            <Textarea rows={3} value={summary} maxLength={meta.limits.summary} onChange={(e) => { setSummary(e.target.value); p.clear('summary') }} />
          </Field>
          <Field label="First version (optional)" error={p.err('version.fileId', 'version', 'fileId', 'file')} hint="You can add it later with Add a version.">
            <PaperPicker label="Choose the first version of the policy" purpose={meta.filePurpose} value={file} onChange={(f) => { setFile(f); p.clear('file') }} onBusy={setUploading} invalid={Boolean(p.err('version', 'file'))} />
          </Field>
          {file && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="In force from (optional)" error={p.err('version.effectiveFrom')} hint="Today, if left empty.">
                <Input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
              </Field>
              <Field label="Note on this version (optional)" error={p.err('note')}>
                <Input value={note} maxLength={meta.limits.note} onChange={(e) => { setNote(e.target.value); p.clear('note') }} />
              </Field>
            </div>
          )}
          {p.problem && <Callout tone="bad" role="alert" title="The policy was not created">{p.problem}</Callout>}
        </form>
      )}
    </Dialog>
  )
}

// ---------- Add a version ----------

/** Add a newer paper to a policy. It is sent with the revision the page read: a change by someone else since is refused and the page reads the policy again. */
export function AddVersionDialog({ policy, meta, onClose, onDone, onConflict }: { policy: PolicyDetail; meta?: PolicyList; onClose: () => void; onDone: (p: PolicyDetail) => void; onConflict: (message: string) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const [file, setFile] = useState<FileRef | null>(null)
  const [effectiveFrom, setEffectiveFrom] = useState('')
  const [note, setNote] = useState('')
  const [uploading, setUploading] = useState(false)
  const [saved, setSaved] = useState(false)
  const p = useProblem()

  const close = () => {
    if (file && !saved) del(`/files/${file.id}`).catch(() => undefined)
    onClose()
  }
  const add = useMutation({
    mutationFn: () => post<PolicyDetail>(`/hrms/policies/${policy.id}/versions`, { fileId: file!.id, rev: policy.rev, ...(effectiveFrom ? { effectiveFrom } : {}), ...(note.trim() ? { note: note.trim() } : {}) }),
    onSuccess: (updated) => {
      setSaved(true)
      toast.success(updated.versions[0] ? `Version ${updated.versions[0].n} was added` : 'The version was added')
      void qc.invalidateQueries({ queryKey: ['hrms', 'policies'] })
      onDone(updated)
    },
    onError: (e) => {
      // Someone else changed the policy first (or retired it): the file is not kept, the panel reads the policy again and says so.
      if (isConflict(e)) {
        setSaved(false)
        close()
        onConflict((e as Error).message)
      } else p.fail(e)
    },
  })
  const start = useSingle(add.mutateAsync)

  const submit = () => {
    const bad: Record<string, string> = {}
    if (!file) bad.file = 'Choose the paper and wait for it to finish uploading'
    if (uploading) bad.file = 'Wait for the paper to finish uploading'
    if (meta && note.length > meta.limits.note) bad.note = `The note is up to ${meta.limits.note} characters`
    if (p.check(bad)) start()
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      className="max-w-xl [overflow-wrap:anywhere]"
      title="Add a version"
      description="The new paper is kept beside the earlier ones, which stay and still open. Nobody is told."
      footer={
        <>
          <Button variant="secondary" onClick={close}>Cancel</Button>
          <Button form="policy-version" type="submit" loading={add.isPending} disabled={uploading || !meta}>{uploading ? 'Uploading…' : 'Add the version'}</Button>
        </>
      }
    >
      {!meta ? (
        <div className="space-y-2" aria-busy="true"><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
      ) : (
        <form id="policy-version" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Field label="The paper" error={p.err('file', 'fileId')}>
            <PaperPicker label="Choose the new version of the policy" purpose={meta.filePurpose} value={file} onChange={(f) => { setFile(f); p.clear('file') }} onBusy={setUploading} invalid={Boolean(p.err('file', 'fileId'))} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="In force from (optional)" error={p.err('effectiveFrom')} hint="Today, if left empty.">
              <Input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
            </Field>
            <Field label="Note on this version (optional)" error={p.err('note')}>
              <Input value={note} maxLength={meta.limits.note} onChange={(e) => { setNote(e.target.value); p.clear('note') }} />
            </Field>
          </div>
          {p.problem && <Callout tone="bad" role="alert" title="The version was not added">{p.problem}</Callout>}
        </form>
      )}
    </Dialog>
  )
}

// ---------- Edit the details ----------

/** Change the title, category and summary, on the revision the page read: a change by someone else since is refused and the page reads the policy again. */
export function EditPolicyDialog({ policy, meta, onClose, onDone, onConflict }: { policy: PolicyDetail; meta?: PolicyList; onClose: () => void; onDone: (p: PolicyDetail) => void; onConflict: (message: string) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const [title, setTitle] = useState(policy.title)
  const [category, setCategory] = useState(policy.category)
  const [summary, setSummary] = useState(policy.summary || '')
  const p = useProblem()
  const changed = title.trim() !== policy.title || category !== policy.category || summary.trim() !== (policy.summary || '')

  const save = useMutation({
    mutationFn: () => patch<PolicyDetail>(`/hrms/policies/${policy.id}`, { rev: policy.rev, title: title.trim(), category, summary: summary.trim() }),
    onSuccess: (updated) => {
      toast.success('The policy was changed')
      void qc.invalidateQueries({ queryKey: ['hrms', 'policies'] })
      onDone(updated)
    },
    onError: (e) => {
      if (isConflict(e)) {
        onClose()
        onConflict((e as Error).message)
      } else p.fail(e)
    },
  })
  const start = useSingle(save.mutateAsync)

  const submit = () => {
    const bad: Record<string, string> = {}
    if (title.trim().length < 3) bad.title = 'Write the policy title (at least 3 characters)'
    if (!category) bad.category = 'Choose a category'
    if (meta && summary.length > meta.limits.summary) bad.summary = `The summary is up to ${meta.limits.summary} characters`
    if (p.check(bad)) start()
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-xl [overflow-wrap:anywhere]"
      title="Edit the policy"
      description="The title, the category and the summary. The versions and the status are changed with their own buttons."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="policy-edit" type="submit" loading={save.isPending} disabled={!changed || !meta}>{changed ? 'Save the changes' : 'No changes yet'}</Button>
        </>
      }
    >
      {!meta ? (
        <div className="space-y-2" aria-busy="true"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-20" /></div>
      ) : (
        <form id="policy-edit" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Field label="Title" error={p.err('title')} hint={`Up to ${meta.limits.title} characters.`}>
            <Input value={title} maxLength={meta.limits.title} autoFocus onChange={(e) => { setTitle(e.target.value); p.clear('title') }} />
          </Field>
          <Field label="Category" error={p.err('category')}>
            <Select value={category} onChange={(e) => { setCategory(e.target.value); p.clear('category') }}>
              {meta.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Summary" error={p.err('summary')}>
            <Textarea rows={4} value={summary} maxLength={meta.limits.summary} onChange={(e) => { setSummary(e.target.value); p.clear('summary') }} />
          </Field>
          {p.problem && <Callout tone="bad" role="alert" title="The policy was not changed">{p.problem}</Callout>}
        </form>
      )}
    </Dialog>
  )
}
