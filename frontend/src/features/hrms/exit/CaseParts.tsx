import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Paperclip, Send } from 'lucide-react'
import { post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Field, Textarea } from '@/components/ui/form'
import { Badge } from '@/components/ui/misc'
import { useSheetDirty } from '@/components/ui/sheet-state'
import { errMsg } from '../../shared'
import { FilePicker } from '../FilePicker'
import { fmtWhen } from '../util'
import type { CaseDetail, HistoryEvent, Note } from './types'
import { Callout, ItemBadge, Papers, ProgressBar } from './ui'
import { EXIT_FILES, EXIT_PURPOSE, fmtDay, interviewWord, isStale, paperPath, plural, useSingle, words, type useOpenLink } from './util'

const NOTE_MAX = 2000
const MAX_NOTES = 200
const MAX_PAPERS = 10

/** The papers of a case: opened through the audited opener when pressed (every opening is recorded), and more can be attached while the case is open. */
export function PapersBlock({ c, opener, onChanged, onStale }: { c: CaseDetail; opener: ReturnType<typeof useOpenLink>; onChanged: () => void; onStale: (m: string) => void }) {
  const [adding, setAdding] = useState(false)
  const [files, setFiles] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  // Papers put up and not yet attached to the case: closing the sheet asks first.
  useSheetDirty(files.length > 0)
  const room = MAX_PAPERS - c.supportingFiles.length
  const save = useMutation({
    mutationFn: () => post<{ files: unknown[] }>(`/hrms/exits/${c.id}/files`, { fileIds: files.map((f) => f.id) }),
    onSuccess: () => {
      toast.success(`${plural(files.length, 'paper')} attached.`)
      setFiles([])
      setAdding(false)
      onChanged()
    },
    onError: (e) => (isStale(e) ? onStale(e.message) : errMsg(e)),
  })
  const attach = useSingle(save.mutateAsync)
  return (
    <div className="space-y-2">
      {c.supportingFiles.length ? (
        <Papers label="Supporting papers" files={c.supportingFiles} busy={opener.busy} onOpen={(f) => void opener.open(f.id, paperPath(c.id, f.id), f.name)} />
      ) : (
        <p className="text-[13px] text-dim">No papers are attached.</p>
      )}
      {c.supportingFiles.length > 0 && <p className="text-xs text-faint">Each paper opens in a new tab, and every opening is recorded in the audit history (it is not listed under History below).</p>}
      {c.open && room > 0 && !adding && (
        <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setAdding(true)}><Paperclip className="h-4 w-4" aria-hidden /> Attach papers</Button>
      )}
      {c.open && room <= 0 && <p className="text-xs text-faint">A case holds up to {MAX_PAPERS} papers.</p>}
      {adding && (
        <div className="space-y-2 rounded-2xl border border-line p-3">
          <FilePicker label="Papers to attach" purpose={EXIT_PURPOSE} kinds={EXIT_FILES} max={room} value={files} onChange={setFiles} onBusy={setUploading} hint={`${plural(room, 'more paper')} can be attached: ${EXIT_FILES.kinds}, up to 10 MB each.`} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" className="min-h-9" onClick={() => attach(undefined)} disabled={!files.length || uploading} loading={save.isPending}>Attach {files.length ? plural(files.length, 'paper') : 'them'}</Button>
            <Button size="sm" variant="ghost" className="min-h-9" onClick={() => { setAdding(false); setFiles([]) }} disabled={save.isPending}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  )
}

/** The notes of the management discussion (HR and the Super Admin only), and a box to add one while the case is open. */
export function NotesBlock({ c, onChanged, onStale }: { c: CaseDetail; onChanged: () => void; onStale: (m: string) => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  // A note typed and not yet added: closing the sheet asks first.
  useSheetDirty(text.trim().length > 0)
  const add = useMutation({
    mutationFn: () => post<{ notes: Note[] }>(`/hrms/exits/${c.id}/notes`, { text: text.trim() }),
    onSuccess: () => {
      toast.success('The note was added.')
      setText('')
      onChanged()
    },
    onError: (e) => (isStale(e) ? onStale(e.message) : errMsg(e)),
  })
  const send = useSingle(add.mutateAsync)
  const full = c.managementNotes.length >= MAX_NOTES
  return (
    <div className="space-y-2.5">
      {c.managementNotes.length ? (
        <ul className="space-y-2" aria-label="Management notes">
          {c.managementNotes.map((n) => (
            <li key={n.id} className="rounded-2xl border border-line bg-s2 px-3.5 py-2.5">
              <p className="whitespace-pre-wrap wrap-anywhere text-[13.5px]">{n.text}</p>
              <small className="mt-1 block text-xs text-faint">{n.by?.name || 'A former colleague'} · {fmtWhen(n.at)}</small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-dim">No notes yet. Notes are for HR and the Super Admin only; the employee never sees them.</p>
      )}
      {c.can.addNote && !full && (
        <form
          className="space-y-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            if (!text.trim()) return setError('Write the note first')
            setError('')
            send(undefined)
          }}
        >
          <Field label="Add a note" error={error} hint={`${text.length}/${NOTE_MAX}`}>
            <Textarea rows={3} value={text} maxLength={NOTE_MAX} onChange={(e) => { setText(e.target.value); if (error) setError('') }} />
          </Field>
          <Button type="submit" size="sm" className="min-h-9" loading={add.isPending}><Send className="h-4 w-4" aria-hidden /> Add the note</Button>
        </form>
      )}
      {full && <p className="text-xs text-faint">A case holds up to {MAX_NOTES} notes.</p>}
    </div>
  )
}

/** The ten clearance items at a glance (counted by the server), with the way on to the clearance page. */
export function ClearanceSummary({ c }: { c: CaseDetail }) {
  const { progress, items } = c.clearance
  return (
    <div className="space-y-3">
      <ProgressBar p={progress} />
      <ul className="grid gap-1.5 sm:grid-cols-2" aria-label="The ten clearance items">
        {items.map((i) => (
          <li key={i.key} className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-xl border border-line px-3 py-1.5">
            <span className="min-w-0 wrap-anywhere text-[13px] font-semibold">{i.label}</span>
            <ItemBadge status={i.status} />
          </li>
        ))}
      </ul>
      <Link to={`/hrms/exits/clearance?case=${c.id}`} className="inline-flex min-h-9 items-center rounded-full px-3 text-xs font-bold text-accent hover:bg-hover">Open the clearance of this case</Link>
    </div>
  )
}

const LETTER_WORD = { missing: 'not made', draft: 'a draft', approved: 'approved', released: 'released', revoked: 'revoked' } as const

/** Where the interview, the letters and the settlement stand, with a way on to each. The settlement says exactly what the server says. */
export function OtherSteps({ c }: { c: CaseDetail }) {
  const iv = c.interview
  const rl = c.letters.relieving_letter
  const ec = c.letters.experience_certificate
  return (
    <ul className="space-y-1.5">
      <li className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <b>Exit interview</b>
        <Badge tone={iv?.status === 'completed' ? 'ok' : iv ? 'info' : 'neutral'}>{interviewWord(iv)}</Badge>
        {iv?.status === 'scheduled' && iv.scheduledFor && <span className="text-dim">{fmtWhen(iv.scheduledFor)}</span>}
        {iv?.status === 'completed' && iv.conductedOn && <span className="text-dim">held {fmtDay(iv.conductedOn)}</span>}
        <Link to={`/hrms/exits/interviews?case=${c.id}`} className="inline-flex min-h-9 items-center rounded-full px-3 text-xs font-bold text-accent hover:bg-hover">Open the interview</Link>
      </li>
      <li className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <b>Letters</b>
        <span className="text-dim">Relieving letter: {LETTER_WORD[rl.state]}. Experience certificate: {LETTER_WORD[ec.state]}.</span>
        <Link to={`/hrms/exits/letters?case=${c.id}`} className="inline-flex min-h-9 items-center rounded-full px-3 text-xs font-bold text-accent hover:bg-hover">Open the letters</Link>
      </li>
      <li className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <b>Final settlement</b>
        <span className="wrap-anywhere text-dim">{c.settlement.label}</span>
      </li>
    </ul>
  )
}

/** What happened to the case, newest first, as the server recorded it (an opening of a paper is in the audit history, not here). */
export function History({ events }: { events: HistoryEvent[] }) {
  if (!events.length) return <p className="text-[13px] text-dim">Nothing has been recorded yet.</p>
  return (
    <ol className="space-y-2" aria-label="History of the case">
      {events.map((e) => (
        <li key={e.id} className="border-l-2 border-line pl-3">
          <p className="wrap-anywhere text-[13px]">{words(e.summary.replace(/\bnot_applicable\b/g, 'not applicable'))}</p>
          <small className="text-xs text-faint">{e.by?.name || 'The system'} · {fmtWhen(e.at)}</small>
        </li>
      ))}
    </ol>
  )
}

/** A line of who did what and when (a review, an approval, a withdrawal), with its notes. */
export function Decision({ title, by, at, text, label }: { title: string; by: { name: string } | null; at: string; text?: string | null; label?: string }) {
  return (
    <div className="rounded-2xl border border-line px-3.5 py-2.5 text-[13px]">
      <b>{title}</b> <span className="text-dim">by {by?.name || 'a former colleague'} · {fmtWhen(at)}</span>
      {text && <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-dim"><span className="font-semibold text-fg">{label || 'Notes'}: </span>{text}</p>}
    </div>
  )
}

/** A case whose server words must be read again (something changed under the panel): an alert with the server's words and a way to read it again. */
export function StaleNote({ message, onRead }: { message: string; onRead: () => void }) {
  return (
    <Callout tone="warn" role="alert" title="The case changed">
      <p>{message}</p>
      <p className="mt-1">It was read again just now, so what the panel shows is how it stands.</p>
      <Button size="sm" variant="secondary" className="mt-2 min-h-9" onClick={onRead}>Read it again</Button>
    </Callout>
  )
}
