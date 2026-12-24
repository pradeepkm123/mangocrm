import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Ban, CheckCircle2, CornerDownRight, FileCheck2, Lock, Paperclip, Sparkles, UserCheck } from 'lucide-react'
import { api, get, post, put, qs } from '@/lib/api'
import type { ProofNeed, Task } from '@/lib/types'
import { uploadFile, shrinkImage } from '@/lib/files'
import { cn } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { Badge } from '@/components/ui/misc'
import { errMsg } from '../shared'

/** Work structure on a to-do: sub-tasks, "waits for", proof and its check, blockers (backend modules/work). */
export type Work = { subs: Record<string, { n: number; open: number }>; waiting: Record<string, string[]> }

export const PROOF_OPTIONS: { value: ProofNeed; label: string }[] = [
  { value: 'photo', label: 'A photo' },
  { value: 'document', label: 'A document' },
  { value: 'customer_reply', label: 'The customer’s reply' },
  { value: 'invoice', label: 'The invoice' },
  { value: 'payment', label: 'The payment' },
  { value: 'dispatch', label: 'The delivered challan' },
]
export const proofLabel = (n: ProofNeed) => PROOF_OPTIONS.find((o) => o.value === n)?.label || n
const RECORD: ProofNeed[] = ['invoice', 'payment', 'dispatch']
const idOf = (v: unknown) => (typeof v === 'object' && v ? (v as { id: string }).id : (v as string | undefined))

/** The giver (or a manager who gives out to-dos) checks the proof; never the person who did it. */
export const mayCheck = (t: Task, meId: string | undefined, canAssign: boolean) =>
  t.verify?.state === 'waiting_check' && idOf(t.assigneeId) !== meId && (idOf(t.createdBy) === meId || canAssign)

/** Chips under a to-do's title: its parent, sub-tasks, what it waits for, the proof and a blocker. */
export function WorkChips({ t, work }: { t: Task; work?: Work }) {
  const parent = typeof t.parentId === 'object' && t.parentId ? t.parentId : null
  const subs = work?.subs[t.id]
  const waits = work?.waiting[t.id]
  const v = t.verify?.state
  const chips = [
    parent && <span key="p" className="inline-flex items-center gap-0.5"><CornerDownRight className="h-3 w-3" aria-hidden />Part of “{parent.title}”</span>,
    subs && <span key="s">{subs.n - subs.open}/{subs.n} sub-tasks done</span>,
    waits && <span key="w" className="inline-flex items-center gap-0.5 text-warn"><Lock className="h-3 w-3" aria-hidden />Waits for {waits.map((x) => `“${x}”`).join(', ')}</span>,
    t.blocker && !t.done && <Badge key="b" tone="bad">Blocked: {t.blocker.reason}</Badge>,
    t.proof && !v && !t.done && <span key="n" className="inline-flex items-center gap-0.5"><Paperclip className="h-3 w-3" aria-hidden />Needs {proofLabel(t.proof.need).toLowerCase()}</span>,
    v === 'waiting_proof' && <Badge key="v" tone="warn">Waiting for proof: {proofLabel(t.proof!.need).toLowerCase()}</Badge>,
    v === 'waiting_check' && <Badge key="v" tone="info">Proof waiting to be checked</Badge>,
    v === 'verified' && <Badge key="v" tone="ok">Proof checked{t.verify?.byName ? ` · ${t.verify.byName}` : ''}</Badge>,
    v === 'disputed' && <Badge key="v" tone="bad">Proof sent back{t.verify?.note ? `: ${t.verify.note}` : ''}</Badge>,
  ].filter(Boolean)
  return chips.length ? <>{chips}</> : null
}

type Doc = { id: string; number: string; status: string; customerSnapshot?: { name?: string; company?: string } }

/** Search invoices or delivery challans by number or customer (needs billing.view). */
function DocPicker({ type, value, onPick }: { type: 'invoice' | 'challan'; value: string; onPick: (d: Doc) => void }) {
  const [q, setQ] = useState('')
  const list = useQuery({
    queryKey: ['billing', 'docs', 'pick', type, q],
    queryFn: () => api<{ data: Doc[] }>(`/billing/docs${qs({ type, q: q || undefined, limit: 8 })}`).then((r) => r.data),
  })
  return (
    <div className="grid gap-2">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${type === 'invoice' ? 'invoices' : 'challans'} by number or customer`} aria-label={`Search ${type === 'invoice' ? 'invoices' : 'challans'}`} />
      <ul className="grid max-h-48 gap-1 overflow-y-auto" aria-label={type === 'invoice' ? 'Invoices' : 'Challans'}>
        {(list.data || []).filter((d) => !['Draft', 'Cancelled'].includes(d.status)).map((d) => (
          <li key={d.id}>
            <button
              type="button"
              onClick={() => onPick(d)}
              aria-pressed={value === d.id}
              className={cn('press flex w-full items-center justify-between gap-2 rounded-[14px] px-3 py-2 text-left text-[13px]', value === d.id ? 'bg-tint text-accent ring-1 ring-inset ring-[color-mix(in_srgb,var(--accent)_35%,transparent)]' : 'hover:bg-hover')}
            >
              <b>{d.number}</b>
              <span className="min-w-0 truncate text-dim">{d.customerSnapshot?.company || d.customerSnapshot?.name} · {d.status}</span>
            </button>
          </li>
        ))}
        {list.data && !list.data.length && <li className="px-3 py-2 text-[13px] text-dim">Nothing found.</li>}
      </ul>
    </div>
  )
}

/**
 * Marking a to-do done that needs proof: give the photo, document, customer's reply, or pick the
 * invoice / challan. Without it the to-do stays open, waiting for proof (the server decides).
 */
export function ProofDialog({ task, onClose }: { task: Task | null; onClose: () => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const need = task?.proof?.need
  const [files, setFiles] = useState<{ id: string; name: string }[]>([])
  const [note, setNote] = useState('')
  const [doc, setDoc] = useState<Doc | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setFiles([]); setNote(''); setDoc(null) }, [task?.id])
  const m = useMutation({
    mutationFn: () => api<{ data: Task }>(`/tasks/${task!.id}`, { method: 'PATCH', body: { done: true, proof: { fileIds: files.length ? files.map((f) => f.id) : undefined, note: note.trim() || undefined, docId: doc?.id } } }).then((r) => r.data),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['tasks'] })
      qc.invalidateQueries({ queryKey: ['guide'] })
      const s = t.verify?.state
      if (s === 'waiting_proof') toast.warning('Waiting for proof', { description: need === 'payment' ? 'It is done by itself when the payment is recorded.' : `Add ${proofLabel(need!).toLowerCase()} to finish it.` })
      else if (s === 'waiting_check') toast.success('Done — the proof goes to the giver to check')
      else toast.success('Done — proof checked')
      onClose()
    },
    onError: errMsg,
  })
  const pick = async (list: FileList | null) => {
    if (!list?.length) return
    setBusy(true)
    try {
      for (const f of Array.from(list).slice(0, 5 - files.length)) {
        const up = await uploadFile(f.type.startsWith('image/') ? await shrinkImage(f) : f, 'task.proof', f.name)
        setFiles((x) => [...x, { id: up.id, name: up.name }])
      }
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
    }
  }
  if (!task || !need) return null
  const record = RECORD.includes(need)
  return (
    <Dialog
      open={Boolean(task)}
      onOpenChange={(o) => !o && onClose()}
      title="Finish with proof"
      description={`“${task.title}” needs ${proofLabel(need).toLowerCase()}.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={m.isPending} disabled={busy} onClick={() => m.mutate()}><CheckCircle2 className="h-4 w-4" /> Mark done</Button>
        </>
      }
    >
      <div className="grid gap-4">
        {record ? (
          can('billing.view') ? (
            <Field label={need === 'dispatch' ? 'Delivered challan' : need === 'payment' ? 'Invoice the payment is for' : 'Invoice'} hint={need === 'payment' ? 'Checked against the payments recorded on it; done by itself when one comes in.' : 'Checked against the record itself.'}>
              <DocPicker type={need === 'dispatch' ? 'challan' : 'invoice'} value={doc?.id || ''} onPick={setDoc} />
            </Field>
          ) : (
            <p className="rounded-[16px] bg-tint px-3.5 py-3 text-[13px] text-dim">Picking the record needs access to billing. Marked done now, it waits for proof until the record is linked{need === 'payment' ? ' or the payment is recorded' : ''}.</p>
          )
        ) : (
          <>
            <Field label={need === 'photo' ? 'Photo' : need === 'document' ? 'Document' : 'Screenshot (optional)'}>
              <div className="grid gap-2">
                <label className={cn('press inline-flex w-fit cursor-pointer items-center gap-2 rounded-full border border-card-line px-3.5 py-2 text-[13px] font-bold', busy && 'opacity-60')}>
                  <Paperclip className="h-4 w-4" /> {busy ? 'Uploading…' : 'Add a file'}
                  <input type="file" className="sr-only" accept={need === 'photo' ? 'image/*' : undefined} capture={need === 'photo' ? 'environment' : undefined} multiple onChange={(e) => { pick(e.target.files); e.target.value = '' }} aria-label="Add a proof file" />
                </label>
                {files.length > 0 && (
                  <ul className="flex flex-wrap gap-1.5">
                    {files.map((f) => (
                      <li key={f.id}><Badge tone="accent">{f.name} <button type="button" className="ml-1" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}>×</button></Badge></li>
                    ))}
                  </ul>
                )}
              </div>
            </Field>
            <Field label={need === 'customer_reply' ? 'What the customer said' : 'Note (optional)'}>
              <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
            </Field>
          </>
        )}
      </div>
    </Dialog>
  )
}

/** The giver checks the proof: accept it, or send it back with what is wrong (the to-do opens again). */
export function CheckDialog({ task, onClose }: { task: Task | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  useEffect(() => setNote(''), [task?.id])
  const m = useMutation({
    mutationFn: (ok: boolean) => post<Task>(`/tasks/${task!.id}/verify`, { ok, note: note.trim() || undefined }),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['tasks'] })
      toast.success(t.verify?.state === 'verified' ? 'Proof accepted' : 'Sent back to them')
      onClose()
    },
    onError: errMsg,
  })
  if (!task?.proof) return null
  return (
    <Dialog
      open={Boolean(task)}
      onOpenChange={(o) => !o && onClose()}
      title="Check the proof"
      description={task.title}
      footer={
        <>
          <Button variant="secondary" disabled={!note.trim()} loading={m.isPending && m.variables === false} onClick={() => m.mutate(false)}><Ban className="h-4 w-4" /> Send back</Button>
          <Button loading={m.isPending && m.variables === true} onClick={() => m.mutate(true)}><UserCheck className="h-4 w-4" /> Accept</Button>
        </>
      }
    >
      <div className="grid gap-3">
        {task.proofUrls?.length ? (
          <ul className="grid gap-1.5" aria-label="Proof files">
            {task.proofUrls.map((u, i) => (
              <li key={u}><a className="inline-flex items-center gap-1.5 text-[13.5px] font-bold text-accent hover:underline" href={u} target="_blank" rel="noreferrer"><FileCheck2 className="h-4 w-4" /> Proof file {i + 1}</a></li>
            ))}
          </ul>
        ) : null}
        {task.proof.note && <p className="rounded-[16px] bg-tint px-3.5 py-3 text-[13.5px]">“{task.proof.note}”</p>}
        <Field label="What is wrong (to send it back)">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
      </div>
    </Dialog>
  )
}

/** Report what blocks a to-do (the other side is told), or say it is no longer blocked. */
export function BlockerDialog({ task, onClose }: { task: Task | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [reason, setReason] = useState('')
  useEffect(() => setReason(task?.blocker?.reason || ''), [task?.id, task?.blocker?.reason])
  const m = useMutation({
    mutationFn: (clear: boolean) => (clear ? api<{ data: Task }>(`/tasks/${task!.id}/blocker`, { method: 'DELETE' }).then((r) => r.data) : put<Task>(`/tasks/${task!.id}/blocker`, { reason: reason.trim() })),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['tasks'] })
      toast.success(t.blocker ? 'Blocker reported' : 'No longer blocked')
      onClose()
    },
    onError: errMsg,
  })
  if (!task) return null
  return (
    <Dialog
      open={Boolean(task)}
      onOpenChange={(o) => !o && onClose()}
      title={task.blocker ? 'Blocked' : 'Report a blocker'}
      description={task.title}
      footer={
        <>
          {task.blocker ? <Button variant="secondary" loading={m.isPending && m.variables === true} onClick={() => m.mutate(true)}>No longer blocked</Button> : <Button variant="secondary" onClick={onClose}>Cancel</Button>}
          <Button disabled={reason.trim().length < 3} loading={m.isPending && m.variables === false} onClick={() => m.mutate(false)}>{task.blocker ? 'Update' : 'Report'}</Button>
        </>
      }
    >
      <Field label="What is blocking it" hint="The person who gave it is told now; if it stays blocked, the Blocked to-do rule tells the manager too.">
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
      </Field>
    </Dialog>
  )
}

type Suggestion = { userId: string; name: string; score: number; reasons: string[]; me: boolean }

/** Who could take it: people ranked by skill, branch and open work, each with the reasons; never someone on leave. */
export function SuggestPeople({ date, title, related, onPick }: { date: string; title: string; related?: { kind: string; id: string }; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const q = useQuery({
    queryKey: ['tasks', 'suggest', date, title, related?.kind, related?.id],
    queryFn: () => get<{ suggestions: Suggestion[]; onLeave: { userId: string; name: string; why: string }[] }>(`/tasks/suggest${qs({ date, title: title || undefined, kind: related?.kind, id: related?.id })}`),
    enabled: open,
  })
  return (
    <div className="-mt-2">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="inline-flex items-center gap-1 text-xs font-bold text-accent hover:underline">
        <Sparkles className="h-3.5 w-3.5" /> {open ? 'Hide suggestions' : 'Suggest who could take it'}
      </button>
      {open && (
        <div className="mt-2 grid gap-1.5 rounded-[18px] border border-card-line p-2" aria-label="Suggestions">
          {q.isLoading && <p className="px-2 py-1 text-[13px] text-dim">Looking at skills, leave and open work…</p>}
          {q.data?.suggestions.map((s) => (
            <button key={s.userId} type="button" onClick={() => { onPick(s.me ? '' : s.userId); setOpen(false) }} className="press rounded-[14px] px-2.5 py-2 text-left hover:bg-hover" aria-label={`Give it to ${s.name}`}>
              <b className="text-[13.5px]">{s.name}{s.me ? ' (me)' : ''}</b>
              <span className="mt-0.5 block text-[12px] text-dim">{s.reasons.join(' · ')}</span>
            </button>
          ))}
          {q.data && !q.data.suggestions.length && <p className="px-2 py-1 text-[13px] text-dim">No one free to suggest for this day.</p>}
          {q.data?.onLeave.length ? <p className="px-2.5 pb-1 text-[12px] text-faint">Not suggested: {q.data.onLeave.map((l) => `${l.name} (${l.why.toLowerCase()})`).join(', ')}</p> : null}
        </div>
      )}
    </div>
  )
}

type Correction = { id: string; userName: string; department: string | null; skills: string[] | null; note: string | null; status: 'pending' | 'applied' | 'declined'; decisionNote: string | null; createdAt: string }
const splitSkills = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)

/** The person's own department and skills, and asking HR to correct them. */
export function MySkillsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const me = useQuery({ queryKey: ['work', 'me'], queryFn: () => get<{ department: string | null; skills: string[]; requests: Correction[] }>('/work/me'), enabled: open })
  const [dept, setDept] = useState('')
  const [skills, setSkills] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => {
    if (open && me.data) { setDept(me.data.department || ''); setSkills(me.data.skills.join(', ')); setNote('') }
  }, [open, me.data])
  const m = useMutation({
    mutationFn: () => post('/work/me/corrections', {
      ...(dept.trim() !== (me.data?.department || '') ? { department: dept.trim() } : {}),
      ...(skills !== me.data?.skills.join(', ') ? { skills: splitSkills(skills) } : {}),
      note: note.trim() || undefined,
    }),
    onSuccess: () => { toast.success('Sent to HR'); qc.invalidateQueries({ queryKey: ['work', 'me'] }) },
    onError: errMsg,
  })
  const pending = me.data?.requests.find((r) => r.status === 'pending')
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="My department & skills"
      description="Used to suggest who could take a to-do. HR keeps them; ask them to correct anything wrong."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Close</Button>
          <Button loading={m.isPending} onClick={() => m.mutate()}>Ask HR to correct</Button>
        </>
      }
    >
      <div className="grid gap-4">
        <p className="text-[13.5px]"><b>Now:</b> {me.data ? `${me.data.department || 'No department'} · ${me.data.skills.length ? me.data.skills.join(', ') : 'no skills listed'}` : '…'}</p>
        <Field label="Department"><Input value={dept} onChange={(e) => setDept(e.target.value)} maxLength={60} /></Field>
        <Field label="Skills" hint="Separate them with commas."><Input value={skills} onChange={(e) => setSkills(e.target.value)} /></Field>
        <Field label="Note for HR (optional)"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
        {pending && <p className="text-[12.5px] text-dim">A request is waiting for HR (sent {new Date(pending.createdAt).toLocaleDateString('en-IN')}).</p>}
        {me.data?.requests.filter((r) => r.status !== 'pending').slice(0, 2).map((r) => (
          <p key={r.id} className="text-[12.5px] text-dim">Your request was {r.status}{r.decisionNote ? `: ${r.decisionNote}` : '.'}</p>
        ))}
      </div>
    </Dialog>
  )
}

/** HR: everyone's department and skills, and the corrections people asked for. */
export function TeamSkillsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['work', 'people'], queryFn: () => get<{ people: { userId: string; name: string; department: string | null; skills: string[] }[]; requests: (Correction & { userId: string })[] }>('/work/people'), enabled: open })
  const [edit, setEdit] = useState<{ userId: string; department: string; skills: string } | null>(null)
  const save = useMutation({
    mutationFn: () => put(`/work/people/${edit!.userId}`, { department: edit!.department.trim() || null, skills: splitSkills(edit!.skills) }),
    onSuccess: () => { toast.success('Saved'); setEdit(null); qc.invalidateQueries({ queryKey: ['work'] }) },
    onError: errMsg,
  })
  const decide = useMutation({
    mutationFn: ({ id, apply }: { id: string; apply: boolean }) => post(`/work/corrections/${id}/decide`, { apply }),
    onSuccess: (_r, v) => { toast.success(v.apply ? 'Applied' : 'Declined'); qc.invalidateQueries({ queryKey: ['work'] }) },
    onError: errMsg,
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Team skills" description="Departments and skills used for to-do suggestions." footer={<Button variant="secondary" onClick={() => onOpenChange(false)}>Close</Button>}>
      <div className="grid gap-4">
        {list.data?.requests.length ? (
          <section aria-label="Corrections asked for" className="grid gap-2">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-faint">Asked to correct · {list.data.requests.length}</h3>
            {list.data.requests.map((r) => (
              <div key={r.id} className="rounded-[16px] bg-tint px-3.5 py-3 text-[13px]">
                <b>{r.userName}</b>: {[r.department != null && `department “${r.department || 'none'}”`, r.skills && `skills ${r.skills.join(', ')}`].filter(Boolean).join(', ') || 'see the note'}
                {r.note && <span className="block text-dim">“{r.note}”</span>}
                <span className="mt-2 flex gap-2">
                  <Button size="sm" onClick={() => decide.mutate({ id: r.id, apply: true })} disabled={decide.isPending}>Apply</Button>
                  <Button size="sm" variant="secondary" onClick={() => decide.mutate({ id: r.id, apply: false })} disabled={decide.isPending}>Decline</Button>
                </span>
              </div>
            ))}
          </section>
        ) : null}
        <ul className="grid gap-1" aria-label="People">
          {list.data?.people.map((p) => (
            <li key={p.userId} className="rounded-[14px] px-2.5 py-2 hover:bg-hover">
              {edit?.userId === p.userId ? (
                <div className="grid gap-2">
                  <b className="text-[13.5px]">{p.name}</b>
                  <Input value={edit.department} onChange={(e) => setEdit({ ...edit, department: e.target.value })} placeholder="Department" aria-label={`Department of ${p.name}`} maxLength={60} />
                  <Input value={edit.skills} onChange={(e) => setEdit({ ...edit, skills: e.target.value })} placeholder="Skills, separated by commas" aria-label={`Skills of ${p.name}`} />
                  <span className="flex gap-2"><Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>Save</Button><Button size="sm" variant="secondary" onClick={() => setEdit(null)}>Cancel</Button></span>
                </div>
              ) : (
                <button type="button" className="block w-full text-left" onClick={() => setEdit({ userId: p.userId, department: p.department || '', skills: p.skills.join(', ') })} aria-label={`Edit ${p.name}`}>
                  <b className="text-[13.5px]">{p.name}</b>
                  <span className="block text-[12px] text-dim">{p.department || 'No department'} · {p.skills.length ? p.skills.join(', ') : 'no skills listed'}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  )
}

