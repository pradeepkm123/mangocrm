import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Clock, ShieldCheck } from 'lucide-react'
import { ApiError, del, post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { useServerErrors } from '../../hr/ui'
import { FilePicker } from '../FilePicker'
import { useReturnFocus } from '../util'
import { useConfirmBack } from './hooks'
import type { Concerns, FormOptions, Kind, MyTicket } from './types'
import { GRIEVANCE_FILES, GRIEVANCE_PURPOSE, whoReads } from './util'

const COPY: Record<Kind, { title: string; description: string; send: string }> = {
  feedback: {
    title: 'Send feedback',
    description: 'An idea, a suggestion or something that would make work easier. HR reads it and answers here.',
    send: 'Send feedback',
  },
  complaint: {
    title: 'Send a confidential complaint',
    description: 'Something at work that is not right. Only the people named below read it, and you follow what happens to it here.',
    send: 'Send the complaint',
  },
}

/**
 * The form for feedback (a suggestion, an idea, an IT problem) or a confidential complaint. The categories, the choices of who it is
 * about and the limits are the server's (sent with the person's own list); what the form says about who reads the ticket follows the
 * server's visibility rule (see whoReads). A complaint can be marked "about HR" or "about the Super Admin", which sends it to the
 * people who are not that person.
 */
export function FeedbackForm({ kind, options, onClose, onSent }: { kind: Kind; options: FormOptions; onClose: () => void; onSent: (t: MyTicket) => void }) {
  const qc = useQueryClient()
  const confirm = useConfirmBack()
  useReturnFocus()
  const { errors, onError, clear } = useServerErrors()
  const copy = COPY[kind]
  const categories = options.categories.filter((c) => c.kind === kind)
  const [f, setF] = useState({ category: '', subject: '', description: '' })
  const [concerns, setConcerns] = useState<Concerns>('none')
  const [files, setFiles] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [local, setLocal] = useState<Record<string, string>>({})
  // The hourly limit: the server's own sentence (it names the time to try again).
  const [limited, setLimited] = useState('')
  const [sent, setSent] = useState(false)
  const category = categories.find((c) => c.key === f.category)
  const dirty = Boolean(f.subject.trim() || f.description.trim() || files.length || f.category)
  const readers = whoReads(category, kind === 'complaint' ? concerns : 'none')
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setF((x) => ({ ...x, [k]: v }))
    setLocal((l) => (l[k] ? Object.fromEntries(Object.entries(l).filter(([key]) => key !== k)) : l))
  }

  const send = useMutation({
    mutationFn: () =>
      post<MyTicket>('/hrms/my/feedback', {
        category: f.category,
        subject: f.subject.trim(),
        description: f.description.trim(),
        ...(kind === 'complaint' ? { concerns } : {}),
        ...(files.length ? { fileIds: files.map((x) => x.id) } : {}),
      }),
    onSuccess: (t) => {
      setSent(true)
      toast.success(`Sent as ${t.ticketId}. You will be told here in the app when HR replies. Nothing is emailed.`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onSent(t)
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 429) setLimited(e.message)
      else onError(e)
    },
  })

  const submit = () => {
    const bad: Record<string, string> = {}
    if (!f.category) bad.category = 'Choose what this is about'
    if (f.subject.trim().length < 3) bad.subject = 'Give it a subject'
    if (f.description.trim().length < 10) bad.description = 'Describe it in a few words'
    clear()
    setLimited('')
    setLocal(bad)
    if (!Object.keys(bad).length) send.mutate()
  }

  // Files put up for this form that no ticket holds yet are taken back when the form is given up.
  const close = () => {
    if (!sent) for (const x of files) del(`/files/${x.id}`).catch(() => undefined)
    onClose()
  }
  const tryClose = async () => {
    if (send.isPending) return
    if (dirty && !(await confirm({ title: 'Throw away what you wrote?', body: 'Nothing has been sent yet. Your text and attachments will be lost.', confirm: 'Throw it away', danger: true })).ok) return
    close()
  }
  const err = (k: string) => local[k] || errors[k]

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && void tryClose()}
      className="max-w-2xl"
      title={copy.title}
      description={copy.description}
      footer={
        <>
          <Button variant="secondary" onClick={() => void tryClose()}>Cancel</Button>
          <Button form="feedback-form" type="submit" loading={send.isPending} disabled={uploading}>{uploading ? 'Uploading files…' : copy.send}</Button>
        </>
      }
    >
      <form id="feedback-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        {limited && (
          <div role="alert" className="flex items-start gap-2.5 rounded-2xl border border-warn/30 bg-warn-d px-3.5 py-3 text-[13px] text-warn">
            <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <p><b>Too many tickets for now.</b> {limited}</p>
          </div>
        )}
        <Field label={kind === 'complaint' ? 'What is it about?' : 'What kind of feedback?'} error={err('category')}>
          <Select value={f.category} onChange={(e) => set('category', e.target.value)} autoFocus>
            <option value="">Choose…</option>
            {categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </Select>
        </Field>
        <Field label="Subject" error={err('subject')} hint={`${f.subject.length}/${options.limits.subject}`}>
          <Input value={f.subject} onChange={(e) => set('subject', e.target.value)} maxLength={options.limits.subject} placeholder={kind === 'complaint' ? 'In a few words: what happened' : 'In a few words: what is your idea'} />
        </Field>
        <Field label="Description" error={err('description')} hint={`${f.description.length}/${options.limits.description}. A new line starts a new paragraph.`}>
          <Textarea rows={6} value={f.description} onChange={(e) => set('description', e.target.value)} maxLength={options.limits.description} placeholder={kind === 'complaint' ? 'What happened, when, and who was involved. Write as much as you are comfortable with.' : 'Tell us more: what could be better, and how.'} />
        </Field>
        <Field label="Attachments (optional)" error={err('fileIds')}>
          <FilePicker
            label="Attach files to the ticket"
            purpose={GRIEVANCE_PURPOSE}
            value={files}
            onChange={setFiles}
            kinds={GRIEVANCE_FILES}
            max={options.limits.files}
            onBusy={setUploading}
            hint={`A picture, a PDF, a text file or a Word file, up to 10 MB each, up to ${options.limits.files} files. Only the people named below can open them.`}
          />
        </Field>
        {kind === 'complaint' && (
          <fieldset className="rounded-2xl border border-line p-3">
            <legend className="px-1 text-xs font-bold text-dim">Is this about HR or the Super Admin?</legend>
            <div role="radiogroup" aria-label="Who this is about" className="space-y-1.5">
              {options.concerns.map((c) => (
                <label key={c.key} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 transition hover:bg-hover', concerns === c.key ? 'border-accent bg-tint' : 'border-line')}>
                  <input type="radio" name="concerns" value={c.key} checked={concerns === c.key} onChange={() => setConcerns(c.key)} className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]" />
                  <span className="min-w-0">
                    <b className="block text-[13px]">{c.label}</b>
                    <span className="block text-xs text-dim">{c.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <section aria-label="Who will read this" aria-live="polite" className="rounded-2xl bg-tint p-3.5">
          <h3 className="flex items-center gap-2 text-[13px] font-extrabold"><ShieldCheck className="h-4 w-4 text-accent" aria-hidden /> Who will read this</h3>
          <p className="mt-1 text-[13px]">{readers.readers}</p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-dim">
            {readers.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </section>
      </form>
    </Dialog>
  )
}
