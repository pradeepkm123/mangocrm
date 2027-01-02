import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarClock, Lock, UserRoundX } from 'lucide-react'
import { ApiError, get, post, put as putJson, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { useSheetDirty } from '@/components/ui/sheet-state'
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { fmtWhen, fromInput, nowInput, toInput, useReturnFocus } from '../util'
import { CasePicker, PersonPicker, type PickedPerson } from './pickers'
import type { ExitRow, InterviewRead, InterviewRow, InterviewStatus, Rehire } from './types'
import { Callout, Fact, Facts, Fieldset } from './ui'
import { REHIRE_LABEL, fmtDay, interviewWord, isStale, refreshLists, useExitMeta, useFieldErrors, useSingle } from './util'

const TEXT_MAX = 3000
const interviewKey = (id: string) => ['exit-interview', id] as const
const notesKey = (id: string) => ['exit-interview-notes', id] as const

/** What the form holds: every box as text ('' is empty). */
type Values = {
  conductedOn: string
  reasonForLeaving: string
  experience: string
  managementFeedback: string
  workplaceConcerns: string
  suggestions: string
  rehireEligible: '' | Rehire
}
const TEXTS = [
  { key: 'reasonForLeaving', label: 'Reason for leaving, as they gave it', hint: 'Needed to complete the interview.' },
  { key: 'experience', label: 'Their experience of working here' },
  { key: 'managementFeedback', label: 'Feedback about management' },
  { key: 'workplaceConcerns', label: 'Concerns about the workplace' },
  { key: 'suggestions', label: 'Suggestions' },
] as const

const valuesOf = (iv: InterviewRead['interview']): Values => ({
  conductedOn: iv?.conductedOn || '',
  reasonForLeaving: iv?.reasonForLeaving || '',
  experience: iv?.experience || '',
  managementFeedback: iv?.managementFeedback || '',
  workplaceConcerns: iv?.workplaceConcerns || '',
  suggestions: iv?.suggestions || '',
  rehireEligible: iv?.rehireEligible || '',
})

/**
 * The exit interview of a case. Everything said in it is confidential, so the server records every reading: it is read when this panel opens and
 * not again until a change or a press, and no copy is kept after the panel closes. The private notes are not sent with it: they come only on a
 * separate press that says it is recorded again. Saving sends only what changed and answers with the status alone, never the words.
 */
export function InterviewSheet({ id, row, onClose }: { id: string; row?: InterviewRow; onClose: () => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const [schedule, setSchedule] = useState(false)
  const [told, setTold] = useState<string | null>(null)
  const toldAt = useRef<HTMLDivElement>(null)
  const q = useQuery({
    queryKey: interviewKey(id),
    queryFn: () => get<InterviewRead>(`/hrms/exits/${id}/interview`),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: 'always',
  })
  const d = q.data
  // The person and the last working day: from this panel's own answer (it names its case), else from the list row that was opened while it loads.
  const emp = d?.case.employee ?? row?.employee ?? null
  const lastDay = d?.case.lastWorkingDay ?? row?.lastWorkingDay
  const notFound = q.error instanceof ApiError && q.error.status === 404
  const stale = (m: string) => {
    setSchedule(false)
    setTold(m)
    refreshLists(qc)
    void q.refetch()
    // The refusal is at the top of the panel and the Save button is far below it: the panel goes back to the refusal, so that it is seen (what was typed stays where it is).
    setTimeout(() => toldAt.current?.scrollIntoView({ block: 'nearest' }), 50)
  }
  return (
    <>
      <Sheet
        open
        className="wrap-anywhere"
        onOpenChange={(o) => !o && !schedule && onClose()}
        title={d ? `Exit interview: ${d.case.caseNo}` : 'Exit interview'}
        description={emp ? `${emp.name}${emp.employeeCode ? ` (${emp.employeeCode})` : ''} · confidential` : notFound ? 'Not found' : 'Confidential: every reading is recorded'}
      >
        {notFound ? (
          <Empty title="Case not found" icon={<UserRoundX className="h-6 w-6" />} action={<Button variant="secondary" onClick={onClose}>Close</Button>}>There is no such case. Check the link, or choose one from the list.</Empty>
        ) : q.error && !d ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !d ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the interview"><Skeleton className="h-8" /><Skeleton className="h-40" /><Skeleton className="h-32" /></div>
        ) : (
          <div className="space-y-5">
            {told && <div ref={toldAt}><Callout tone="warn" role="alert" title="The interview changed">{told} It was read again just now; what you typed is still in the boxes.</Callout></div>}
            <Callout title="Confidential">What is said in an exit interview is for HR and the Super Admin only. Every time it is opened is recorded, and the private notes are recorded again when they are opened. The employee is told nothing.</Callout>
            <Summary d={d} onSchedule={() => setSchedule(true)} />
            <InterviewForm key={id} id={id} d={d} onStale={stale} />
          </div>
        )}
      </Sheet>
      {schedule && d && (
        <ScheduleDialog
          target={{ id, caseNo: d.case.caseNo, employeeId: emp?.id, lastWorkingDay: lastDay }}
          current={d.interview?.scheduledFor ?? null}
          onClose={() => setSchedule(false)}
          onDone={() => { setSchedule(false); setTold(null); void q.refetch() }}
        />
      )}
    </>
  )
}

/** Who holds the interview and when, and the button to fix or move the day. */
function Summary({ d, onSchedule }: { d: InterviewRead; onSchedule: () => void }) {
  const iv = d.interview
  const done = iv?.status === 'completed'
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={done ? 'ok' : iv ? 'info' : 'neutral'}>{interviewWord(iv)}</Badge>
        {d.canEdit && !done && <Button size="sm" variant="secondary" className="min-h-9" onClick={onSchedule}><CalendarClock className="h-4 w-4" aria-hidden /> {iv?.scheduledFor ? 'Move the interview' : 'Schedule the interview'}</Button>}
      </div>
      <Facts>
        <Fact label="Scheduled for">{iv?.scheduledFor ? fmtWhen(iv.scheduledFor) : 'Not scheduled'}</Fact>
        <Fact label="Interviewer">{iv?.conductedBy?.name || 'Not set'}</Fact>
        <Fact label="Held on">{iv?.conductedOn ? fmtDay(iv.conductedOn) : 'Not yet'}</Fact>
        {iv?.completedAt && <Fact label="Completed">{fmtWhen(iv.completedAt)}</Fact>}
      </Facts>
      {!d.canEdit && <Callout tone="info">The case is {d.case.status.replace('_', ' ')}, so the interview can no longer be changed.</Callout>}
    </div>
  )
}

/** The line under a box that someone else has filled in since this person began to change it. */
const clashWords = (now: string | undefined | null) => (now ? `Someone else saved this while you were typing: "${now}". Saving replaces their words.` : 'Someone else emptied this box while you were typing. Saving puts your words in.')

function InterviewForm({ id, d, onStale }: { id: string; d: InterviewRead; onStale: (m: string) => void }) {
  const qc = useQueryClient()
  const { errors, onError, clear } = useFieldErrors()
  const base = valuesOf(d.interview)
  const done = d.interview?.status === 'completed'
  // Only what this person typed is kept here, with the words the box held when they began. Every other box follows the interview as it was last read,
  // so a re-read (after a refused save, or a change of the day) shows what someone else saved instead of quietly putting the old words back.
  const [edits, setEdits] = useState<Partial<Record<keyof Values, { val: string; from: string }>>>({})
  const v: Values = { ...base }
  for (const k of Object.keys(edits) as (keyof Values)[]) (v as Record<string, string>)[k] = edits[k]?.val ?? ''
  // A box this person changed, which someone else has saved different words into since: saving replaces theirs.
  const clash = (k: keyof Values) => Boolean(edits[k]) && edits[k]?.from !== base[k]
  const [local, setLocal] = useState<Record<string, string>>({})
  // The private notes are asked for on a press of their own and only then sent back for, or changed by, this form.
  const [asked, setAsked] = useState(false)
  const [notes, setNotes] = useState<string | null>(null)
  const notesQ = useQuery({
    queryKey: notesKey(id),
    queryFn: () => get<InterviewRead>(`/hrms/exits/${id}/interview${qs({ include: 'notes' })}`),
    enabled: asked,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const loadedNotes = notesQ.data ? (notesQ.data.interview?.confidentialNotes ?? '') : null
  const notesShown = notes ?? loadedNotes
  const disabled = !d.canEdit
  const set = <K extends keyof Values>(k: K, val: Values[K]) => {
    setEdits((x) => ({ ...x, [k]: { val, from: x[k]?.from ?? base[k] } }))
    setLocal((l) => (l[k] ? { ...l, [k]: '' } : l))
  }
  const diff = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    if (v.conductedOn !== base.conductedOn) out.conductedOn = v.conductedOn || null
    for (const t of TEXTS) if (v[t.key].trim() !== base[t.key]) out[t.key] = v[t.key].trim()
    if (v.rehireEligible !== base.rehireEligible) out.rehireEligible = v.rehireEligible || null
    if (notes !== null && loadedNotes !== null && notes.trim() !== loadedNotes) out.confidentialNotes = notes.trim()
    return out
  }
  const changes = diff()
  const dirty = Object.keys(changes).length > 0
  // Escape, a click outside and Close ask before throwing the edits away.
  useSheetDirty(dirty)

  const save = useMutation({
    mutationFn: (complete: boolean) => putJson<{ interview: InterviewStatus | null }>(`/hrms/exits/${id}/interview`, { ...diff(), ...(complete ? { complete: true } : {}), ...(d.interview?.updatedAt ? { updatedAt: d.interview.updatedAt } : {}) }),
    onSuccess: (r, complete) => {
      toast.success(complete ? 'The interview is completed.' : 'The interview was saved.')
      // The answer holds the status alone: the words stay as typed, and they are what the form compares with next.
      qc.setQueryData<InterviewRead>(interviewKey(id), (old) => old && {
        ...old,
        interview: {
          ...(old.interview ?? { status: 'scheduled', scheduledFor: null, conductedOn: null, conductedBy: null, completedAt: null, updatedAt: null, reasonForLeaving: null, experience: null, managementFeedback: null, workplaceConcerns: null, suggestions: null, rehireEligible: null }),
          ...(r.interview ?? {}),
          conductedOn: v.conductedOn || null,
          reasonForLeaving: v.reasonForLeaving.trim() || null,
          experience: v.experience.trim() || null,
          managementFeedback: v.managementFeedback.trim() || null,
          workplaceConcerns: v.workplaceConcerns.trim() || null,
          suggestions: v.suggestions.trim() || null,
          rehireEligible: v.rehireEligible || null,
        },
      })
      // What was sent is now the interview: the boxes typed in meanwhile stay as edits, and start from it.
      setEdits((x) => Object.fromEntries(Object.entries(x).filter(([k, e]) => e && e.val.trim() !== (v as Record<string, string>)[k].trim()).map(([k, e]) => [k, { val: e!.val, from: (v as Record<string, string>)[k].trim() }])))
      if (notes !== null) qc.setQueryData<InterviewRead>(notesKey(id), (old) => old && { ...old, interview: old.interview && { ...old.interview, confidentialNotes: notes.trim() || null } })
      refreshLists(qc)
    },
    onError: (e) => (isStale(e) ? onStale(e.message) : onError(e)),
  })
  const send = useSingle(save.mutateAsync)
  const go = (complete: boolean) => {
    clear()
    const bad: Record<string, string> = {}
    // A finished interview keeps its day, its reason and its rehire answer: the server refuses to empty them, and so does this form.
    if (complete || done) {
      if (!v.conductedOn) bad.conductedOn = 'Say the day the interview was held'
      if (!v.reasonForLeaving.trim()) bad.reasonForLeaving = 'Write the reason for leaving as they gave it'
      if (!v.rehireEligible) bad.rehireEligible = 'Choose whether they could be hired again'
    }
    setLocal(bad)
    if (Object.keys(bad).length) return
    send(complete)
  }
  const err = (k: string) => local[k] || errors[k]

  return (
    <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); if (dirty && !disabled) go(false) }}>
      <Fieldset legend={done ? 'What was said' : 'Record the interview'}>
        <div className="space-y-3">
          <Field label="Day the interview was held" error={err('conductedOn')} hint={clash('conductedOn') ? clashWords(base.conductedOn && fmtDay(base.conductedOn)) : undefined}>
            <Input type="date" value={v.conductedOn} onChange={(e) => set('conductedOn', e.target.value)} disabled={disabled} />
          </Field>
          {TEXTS.map((t) => (
            <Field key={t.key} label={t.label} error={err(t.key)} hint={clash(t.key) ? clashWords(base[t.key]) : 'hint' in t ? `${t.hint} ${v[t.key].length}/${TEXT_MAX}` : `${v[t.key].length}/${TEXT_MAX}`}>
              <Textarea rows={3} value={v[t.key]} maxLength={TEXT_MAX} onChange={(e) => set(t.key, e.target.value)} disabled={disabled} />
            </Field>
          ))}
          <Field label="Could they be hired again?" error={err('rehireEligible')} hint={clash('rehireEligible') ? clashWords(base.rehireEligible && (REHIRE_LABEL[base.rehireEligible] ?? base.rehireEligible)) : 'Needed to complete the interview.'}>
            <Select value={v.rehireEligible} onChange={(e) => set('rehireEligible', e.target.value as Values['rehireEligible'])} disabled={disabled}>
              <option value="">Not decided</option>
              {d.rehireOptions.map((o) => <option key={o.key} value={o.key}>{REHIRE_LABEL[o.key] ?? o.label}</option>)}
            </Select>
          </Field>
        </div>
      </Fieldset>

      <Fieldset legend="Private notes">
        {!asked ? (
          <div className="space-y-2">
            <p className="text-[13px] text-dim">The interviewer&apos;s private notes are not sent with the interview. Opening them is recorded in the history of the audit again.</p>
            <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setAsked(true)}><Lock className="h-4 w-4" aria-hidden /> Show the private notes (recorded again)</Button>
          </div>
        ) : notesQ.error ? (
          <ErrorState error={notesQ.error} onRetry={() => void notesQ.refetch()} />
        ) : notesShown === null ? (
          <Skeleton className="h-24" aria-busy="true" />
        ) : (
          <Field label="Private notes" error={err('confidentialNotes')} hint={`${notesShown.length}/${TEXT_MAX}`}>
            <Textarea rows={4} value={notesShown} maxLength={TEXT_MAX} onChange={(e) => setNotes(e.target.value)} disabled={disabled} />
          </Field>
        )}
      </Fieldset>

      {done && <Callout tone="ok">The interview is completed. Its day, the reason for leaving and the rehire answer must stay filled in; the other boxes can still be corrected.</Callout>}
      {d.canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="min-h-9" loading={save.isPending && !save.variables} disabled={!dirty}>{done ? 'Save the changes' : 'Save'}</Button>
          {!done && <Button type="button" variant="primary" className="min-h-9" onClick={() => go(true)} loading={save.isPending && save.variables === true}>Complete the interview</Button>}
        </div>
      )}
      {d.canEdit && !dirty && <p className="text-xs text-faint">Nothing has changed since the last save.</p>}
    </form>
  )
}

/**
 * Fix the day and time of an interview (India time) and who holds it. The interviewer is you unless another person is chosen; they must be in HR
 * or be the Super Admin, because they will hear what was said, and the server says so beside the box when they are not. Choosing someone else
 * tells them in the app. Without a case given, the dialog first asks which case.
 */
export function ScheduleDialog({ target, current, onClose, onDone }: {
  target: { id: string; caseNo?: string; employeeId?: string; lastWorkingDay?: string } | null
  current?: string | null
  onClose: () => void
  onDone: (caseId: string) => void
}) {
  const qc = useQueryClient()
  useReturnFocus()
  const today = useExitMeta().data?.today
  const { errors, onError, clear } = useFieldErrors()
  const [picked, setPicked] = useState<ExitRow | null>(null)
  const [when, setWhen] = useState(toInput(current))
  const [other, setOther] = useState(false)
  const [who, setWho] = useState<PickedPerson | null>(null)
  const [local, setLocal] = useState<Record<string, string>>({})
  const t = target ?? (picked ? { id: picked.id, caseNo: picked.caseNo, employeeId: picked.employee?.id, lastWorkingDay: picked.lastWorkingDay } : null)
  const run = useMutation({
    mutationFn: () => post(`/hrms/exits/${t!.id}/interview/schedule`, { scheduledFor: fromInput(when), ...(other && who ? { conductedBy: who.id } : {}) }),
    onSuccess: () => {
      toast.success('The interview is scheduled.')
      refreshLists(qc)
      onDone(t!.id)
    },
    onError,
  })
  const send = useSingle(run.mutateAsync)
  const go = () => {
    clear()
    const bad: Record<string, string> = {}
    const day = when.slice(0, 10)
    if (!t) bad.case = 'Choose the case'
    if (!when || !fromInput(when)) bad.scheduledFor = 'Choose the day and time'
    else if (today && day < today) bad.scheduledFor = 'The interview cannot be scheduled in the past'
    else if (today && t?.lastWorkingDay && t.lastWorkingDay >= today && day > t.lastWorkingDay) bad.scheduledFor = `The interview must be on or before the last working day (${fmtDay(t.lastWorkingDay)})`
    if (other && !who) bad.conductedBy = 'Choose who holds the interview, or hold it yourself'
    setLocal(bad)
    if (!Object.keys(bad).length) send(undefined)
  }
  const err = (k: string) => local[k] || errors[k]
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-lg wrap-anywhere"
      title="Schedule the exit interview"
      description={t?.caseNo ? `${t.caseNo}: India time` : 'India time'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="exit-schedule-form" type="submit" loading={run.isPending}>Schedule it</Button>
        </>
      }
    >
      <form id="exit-schedule-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); go() }}>
        {!target && (
          <Field label="Which resignation?" error={err('case')}>
            <CasePicker label="Resignation for the interview" value={picked} onChange={(c) => { setPicked(c); setLocal((l) => ({ ...l, case: '' })) }} invalid={Boolean(err('case'))} autoFocus />
          </Field>
        )}
        <Field label="Day and time (India time)" error={err('scheduledFor')} hint={t?.lastWorkingDay ? `On or before the last working day, ${fmtDay(t.lastWorkingDay)}, and not in the past.` : 'Not in the past, and on or before the last working day.'}>
          <Input type="datetime-local" value={when} min={nowInput()} onChange={(e) => { setWhen(e.target.value); setLocal((l) => ({ ...l, scheduledFor: '' })) }} autoFocus={Boolean(target)} />
        </Field>
        <div className="space-y-2">
          <Checkbox checked={other} onChange={(c) => { setOther(c); if (!c) setWho(null) }} label="Someone else holds the interview" className="min-h-9" />
          {other ? (
            <Field label="Interviewer" error={err('conductedBy')} hint="They must be in HR or be the Super Admin, because they will hear what is said. They are told in the app.">
              <PersonPicker label="Interviewer" value={who} onChange={setWho} except={t?.employeeId} invalid={Boolean(err('conductedBy'))} />
            </Field>
          ) : (
            <p className="text-xs text-dim">You hold the interview.</p>
          )}
        </div>
      </form>
    </Dialog>
  )
}
