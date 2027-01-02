import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { FilePlus2, FileText, UserRoundX } from 'lucide-react'
import { ApiError, get, post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { useReturnFocus } from '../util'
import type { TemplateList } from '../docs/types'
import { fixFor, humanise } from '../docs/util'
import { letterBlockers } from './blockers'
import type { CaseDetail, LetterType, MadeLetter, Missing } from './types'
import { BlockedLink, Callout, OpenButton } from './ui'
import { LETTER_LABEL, LETTER_STATE, LETTER_TYPES, caseKey, fmtDay, isStale, refreshLists, useCase, useFieldErrors, useOpenLink, useSingle, who } from './util'

/** The papers of an exit: the relieving letter and the experience certificate, made from an approved template, then approved and released in Employee documents. */
export function LettersSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const q = useCase(id)
  const c = q.data
  const opener = useOpenLink()
  const [making, setMaking] = useState<LetterType | null>(null)
  const notFound = q.error instanceof ApiError && q.error.status === 404
  const blockers = c ? letterBlockers(c) : []
  const closed = c ? !c.open : false
  return (
    <>
      <Sheet
        open
        className="wrap-anywhere"
        onOpenChange={(o) => !o && !making && onClose()}
        title={c ? `Letters: ${c.caseNo}` : 'Letters'}
        description={c ? `${who(c.employee)} · last working day ${fmtDay(c.lastWorkingDay)}` : notFound ? 'Not found' : 'Loading the letters'}
      >
        {notFound ? (
          <Empty title="Case not found" icon={<UserRoundX className="h-6 w-6" />} action={<Button variant="secondary" onClick={onClose}>Close</Button>}>There is no such case. Check the link, or choose one from the list.</Empty>
        ) : q.error && !c ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !c ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the letters"><Skeleton className="h-8" /><Skeleton className="h-32" /><Skeleton className="h-32" /></div>
        ) : (
          <div className="space-y-5">
            {opener.blocked && <BlockedLink link={opener.blocked} onClose={opener.clearBlocked} />}
            <Callout title="How the letters work">
              A letter is made as a draft from an approved template, with the last working day filled in from this case. It is then approved by another HR person or the Super Admin and released in Employee documents. Nothing is emailed or texted from here; releasing a letter puts a "document is ready with HR" notice in the employee's own notifications in the app.
            </Callout>
            {closed ? (
              <Callout tone="info">This case is {c.statusLabel.toLowerCase()}. Letters for a closed case are made in Employee documents.</Callout>
            ) : blockers.length > 0 ? (
              <Callout tone="warn" title="Letters cannot be made yet">
                <ul className="mt-1 list-disc space-y-0.5 pl-5" aria-label="What is not done yet">
                  {blockers.map((b) => <li key={b.key} className="wrap-anywhere">{b.label}</li>)}
                </ul>
                <Link to={`/hrms/exits/clearance?case=${c.id}`} className="mt-1 inline-flex min-h-9 items-center text-xs font-bold text-accent underline">Open the clearance</Link>
              </Callout>
            ) : null}
            <ul className="space-y-3">
              {LETTER_TYPES.map((t) => (
                <LetterCard key={t} c={c} type={t} opener={opener} canMake={!closed && blockers.length === 0} onMake={() => setMaking(t)} />
              ))}
            </ul>
            <p className="text-xs text-dim">{c.letters.released ? 'Both letters are released.' : 'Both letters must be released before the exit can be completed, unless the Super Admin closes it early.'}</p>
          </div>
        )}
      </Sheet>
      {c && making && (
        <MakeLetterDialog
          c={c}
          type={making}
          onClose={() => setMaking(null)}
          onDone={(r) => {
            qc.setQueryData<CaseDetail>(caseKey(id), (old) => old && { ...old, letters: r.letters })
            refreshLists(qc)
            setMaking(null)
          }}
          onStale={() => { setMaking(null); refreshLists(qc); void q.refetch() }}
          onRead={() => void q.refetch()}
        />
      )}
    </>
  )
}

function LetterCard({ c, type, opener, canMake, onMake }: { c: CaseDetail; type: LetterType; opener: ReturnType<typeof useOpenLink>; canMake: boolean; onMake: () => void }) {
  const l = c.letters[type]
  const st = LETTER_STATE[l.state]
  const label = LETTER_LABEL[type]
  // A revoked letter may be made again; any other made letter is the one to work on (the server allows one of a kind).
  const offer = l.state === 'missing' || l.state === 'revoked'
  return (
    <li className="space-y-2 rounded-2xl border border-line bg-surface p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <b className="min-w-0 flex-1 text-[14px]">{label}</b>
        <Badge tone={st.tone}>{st.label}</Badge>
      </div>
      {l.referenceNo && <p className="wrap-anywhere text-xs text-dim">Reference {l.referenceNo}</p>}
      <div className="flex flex-wrap gap-2">
        {l.documentId && (
          <>
            <OpenButton busy={opener.busy === l.documentId} onClick={() => void opener.open(l.documentId!, `/hrms/documents/${l.documentId}/open`, label)} label={`Open the ${label.toLowerCase()}`}>Open</OpenButton>
            <Link to={`/hrms/documents?doc=${l.documentId}`} className="inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-xs font-bold text-accent hover:bg-hover"><FileText className="h-4 w-4" aria-hidden /> {l.state === 'released' ? 'See it in Employee documents' : 'Approve and release it in Employee documents'}</Link>
          </>
        )}
        {offer && <Button size="sm" className="min-h-9" onClick={onMake} disabled={!canMake}><FilePlus2 className="h-4 w-4" aria-hidden /> Make the {label.toLowerCase()}</Button>}
      </div>
      {offer && !canMake && c.open && <p className="text-xs text-faint">It can be made once the things above are done.</p>}
      {l.state === 'draft' && <p className="text-xs text-dim">It is a draft: another HR person or the Super Admin approves it, then it is released.</p>}
    </li>
  )
}

/** Make one of the two letters from an approved template. The server lists, in words, what is missing when it refuses, and this shows it with where to put each right. */
function MakeLetterDialog({ c, type, onClose, onDone, onStale, onRead }: {
  c: CaseDetail
  type: LetterType
  onClose: () => void
  onDone: (r: MadeLetter) => void
  onStale: () => void
  onRead: () => void
}) {
  useReturnFocus()
  const tpl = useQuery({ queryKey: ['hrms', 'templates'], queryFn: () => get<TemplateList>('/hrms/templates') })
  const { errors, clear, onError } = useFieldErrors()
  const [templateId, setTemplateId] = useState('')
  const [extra, setExtra] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  const [local, setLocal] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<{ message: string; missing?: Missing[]; settings?: boolean } | null>(null)
  const label = LETTER_LABEL[type]
  const approved = (tpl.data?.items || []).filter((t) => t.type === type && t.status === 'approved')
  const chosen = approved.length === 1 ? approved[0] : approved.find((t) => t.id === templateId) || null
  // The last working day is filled in from the case by the server: a value typed for it would be ignored.
  const extras = (chosen?.extras || []).filter((k) => k !== 'last_working_day')
  const run = useMutation({
    mutationFn: () => post<MadeLetter>(`/hrms/exits/${c.id}/letters`, {
      type,
      ...(chosen ? { templateId: chosen.id } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(extras.length ? { extra: Object.fromEntries(extras.map((k) => [k, (extra[k] || '').trim()])) } : {}),
    }),
    onSuccess: (r) => {
      toast.success(`The ${label.toLowerCase()} was made as a draft${r.document.referenceNo ? ` (${r.document.referenceNo})` : ''}. Open it, then approve and release it in Employee documents.`)
      onDone(r)
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'EXIT_NOT_READY') {
        setProblem({ message: e.message, missing: (e.details?.missing as Missing[] | undefined) ?? [] })
        onRead()
        return
      }
      // The letter service names what it lacks: the signatory in the letter settings (409), or details of the employee or values to type (422).
      if (e instanceof ApiError && (e.code === 'LETTER_SETTINGS_MISSING' || e.code === 'MISSING_DETAILS')) {
        const named = e.details?.missing as Missing[] | undefined
        setProblem({ message: e.message, missing: named?.length ? named : [{ key: 'signatory_name', label: 'Who signs the letters' }], settings: true })
        return
      }
      if (isStale(e)) {
        toast.error(e.message)
        return onStale()
      }
      onError(e)
    },
  })
  const send = useSingle(run.mutateAsync)
  const go = () => {
    clear()
    setProblem(null)
    const bad: Record<string, string> = {}
    if (!approved.length) bad.template = `There is no approved template for the ${label.toLowerCase()}`
    else if (!chosen) bad.template = 'Choose which template to use'
    for (const k of extras) if (!(extra[k] || '').trim()) bad[`extra.${k}`] = 'Type this value: the letter prints it as you write it'
    setLocal(bad)
    if (!Object.keys(bad).length) send(undefined)
  }
  const err = (k: string) => local[k] || errors[k]
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-lg wrap-anywhere"
      title={`Make the ${label.toLowerCase()}`}
      description={`${c.caseNo}: a draft for ${who(c.employee)}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="exit-letter-form" type="submit" loading={run.isPending} disabled={tpl.isLoading || Boolean(tpl.error)}>Make the draft</Button>
        </>
      }
    >
      {tpl.error ? (
        <Callout tone="bad" role="alert" title="The templates could not be loaded">{(tpl.error as Error).message}</Callout>
      ) : tpl.isLoading ? (
        <div className="space-y-2" aria-busy="true"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-24" /></div>
      ) : (
        <form id="exit-letter-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); go() }}>
          {!approved.length && (
            <Callout tone="warn" title={`No approved template for the ${label.toLowerCase()}`}>
              Only an approved template makes a letter. <Link to="/hrms/templates" className="font-bold text-accent underline">Open Document Templates</Link> to install the standard set or write one, then approve it.
            </Callout>
          )}
          {approved.length > 1 && (
            <Field label="Template" error={err('template')} hint="More than one template is approved for this letter. Choose which one to use.">
              <Select value={templateId} onChange={(e) => { setTemplateId(e.target.value); setExtra({}); setLocal({}) }} autoFocus>
                <option value="">Choose a template…</option>
                {approved.map((t) => <option key={t.id} value={t.id}>{t.name} (version {t.version})</option>)}
              </Select>
            </Field>
          )}
          {approved.length === 1 && <p className="text-xs text-faint">Made from the approved template “{approved[0].name}”, version {approved[0].version}. The last working day, {fmtDay(c.lastWorkingDay)}, is filled in from the case.</p>}
          {extras.length > 0 && (
            <fieldset className="space-y-3 rounded-2xl border border-line p-3.5">
              <legend className="px-1 text-xs font-bold text-dim">This template asks for {extras.length === 1 ? 'a value' : 'values'} you type</legend>
              {extras.map((k) => (
                <Field key={k} label={humanise(k)} error={err(`extra.${k}`) || err('extra')} hint="Printed in the letter exactly as you write it, on one line.">
                  <Input value={extra[k] || ''} maxLength={200} onChange={(e) => { setExtra((x) => ({ ...x, [k]: e.target.value })); setLocal((l) => ({ ...l, [`extra.${k}`]: '' })) }} />
                </Field>
              ))}
            </fieldset>
          )}
          {approved.length === 0 && err('template') && <p role="alert" className="text-xs font-semibold text-bad">{err('template')}</p>}
          <Field label="Note about this draft (optional)" error={err('note')} hint={`${note.length}/300`}>
            <Textarea rows={2} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {problem && (
            <Callout tone="bad" role="alert" title={problem.settings ? 'Some details are missing' : problem.missing?.length ? 'The letter cannot be made yet' : 'The letter was not made'}>
              <p>{problem.message}</p>
              {problem.missing && problem.missing.length > 0 && (
                <ul className="mt-2 space-y-1.5" aria-label="What is missing">
                  {problem.missing.map((m) => {
                    const fix = problem.settings ? fixFor(m.key, c.employee?.id) : m.key === 'approval' ? null : { label: 'Open the clearance', to: `/hrms/exits/clearance?case=${c.id}` }
                    return (
                      <li key={m.key} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span aria-hidden>☐</span>
                        <span className="font-semibold text-fg">{m.label.charAt(0).toUpperCase() + m.label.slice(1)}</span>
                        {fix && <Link to={fix.to} className="inline-flex min-h-9 items-center text-xs font-bold text-accent underline">{fix.label}</Link>}
                      </li>
                    )
                  })}
                </ul>
              )}
            </Callout>
          )}
        </form>
      )}
    </Dialog>
  )
}
