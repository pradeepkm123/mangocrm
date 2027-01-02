import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckCircle2, History, Plus } from 'lucide-react'
import { ApiError, get, patch, post } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Sheet, SheetCloseButton } from '@/components/ui/dialog'
import { useSheetDirty } from '@/components/ui/sheet-state'
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc'
import { useReturnFocus } from '../util'
import { Callout } from './ui'
import { EXTRA_NAME, checkText } from './templateCheck'
import type { Template, TemplateList } from './types'
import { humanise, refreshOnConflict, useAsk } from './util'

type Focus = 'body' | 'subject'

/**
 * Write or edit a letter template. The palette lists the placeholders the server allows (its own catalogue), a live check flags any
 * other as it is typed, and the server's refusal is shown if one still gets through. A saved edit is a new version and puts the
 * template back to draft; only an approved template makes letters, so Approve is its own step, kept apart from Save.
 */
export function TemplateEditor({ id, list, onClose, onOpen }: { id: string; list: TemplateList; onClose: () => void; onOpen: (id: string) => void }) {
  const fresh = id === 'new'
  const q = useQuery({ queryKey: ['hrms', 'template', id], queryFn: () => get<Template>(`/hrms/templates/${id}`), enabled: !fresh, retry: false })
  useReturnFocus()
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-3xl"
      title={fresh ? 'New template' : q.data?.name || 'Template'}
      description={fresh ? 'A letter written once, with placeholders the employee’s record fills in.' : q.data ? `${q.data.typeLabel} · version ${q.data.version}` : undefined}
      footer={<SheetCloseButton />}
    >
      {!fresh && q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !fresh && !q.data ? (
        <div className="space-y-2"><Skeleton className="h-8 w-1/2" /><Skeleton className="h-64" /></div>
      ) : (
        // Keyed by version, so what the server answers after a save or an approval is what the form shows.
        <Form key={`${id}:${q.data?.version ?? 0}:${q.data?.status ?? ''}`} template={q.data} list={list} onOpen={onOpen} />
      )}
    </Sheet>
  )
}

function Form({ template: t, list, onOpen }: { template?: Template; list: TemplateList; onOpen: (id: string) => void }) {
  const qc = useQueryClient()
  const confirm = useAsk()
  const [f, setF] = useState({ type: t?.type || '', name: t?.name || '', subject: t?.subject || '', body: t?.body || '', notice: t?.notice || '' })
  const [problems, setProblems] = useState<string[]>([])
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({})
  const [extraName, setExtraName] = useState('')
  const last = useRef<Focus>('body')
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const subjectRef = useRef<HTMLInputElement>(null)

  const salaryOk = Boolean(list.types.find((x) => x.key === f.type)?.salary)
  const body = checkText(f.body, list.placeholders, salaryOk, 'body')
  const subject = checkText(f.subject, list.placeholders, salaryOk, 'subject')
  const live = [...subject.problems, ...body.problems]
  const asks = [...new Set([...subject.found, ...body.found].filter((x) => x.kind === 'extra' && x.ok).map((x) => x.token.slice(8, -2)))]
  const dirty = !t || f.name !== t.name || f.subject !== t.subject || f.body !== (t.body || '') || f.notice !== (t.notice || '')
  // A new template holds edits once something is written in it; a saved one when it differs from the saved version.
  useSheetDirty(t ? dirty : Boolean(f.name.trim() || f.subject.trim() || f.body.trim() || f.notice.trim()))
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setF((x) => ({ ...x, [k]: v }))
    setFieldErr((e) => (e[k] ? { ...e, [k]: '' } : e))
  }

  /** Puts a placeholder at the caret of the box that was last used (the body unless the subject was). */
  const insert = (token: string) => {
    const where = last.current
    const el = where === 'subject' ? subjectRef.current : bodyRef.current
    const text = f[where]
    const from = el?.selectionStart ?? text.length
    const to = el?.selectionEnd ?? text.length
    set(where, `${text.slice(0, from)}${token}${text.slice(to)}`)
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(from + token.length, from + token.length)
    })
  }

  const refused = (e: unknown) => {
    refreshOnConflict(qc, e)
    if (e instanceof ApiError) {
      const raw = e.details?.fieldErrors as Record<string, string[] | string> | undefined
      const bodyProblems = raw?.body ? (Array.isArray(raw.body) ? raw.body : [raw.body]) : []
      setProblems(bodyProblems.length ? bodyProblems : [e.message])
      setFieldErr(Object.fromEntries(Object.entries(e.fieldErrors()).filter(([k]) => k !== 'body')))
    } else setProblems([(e as Error).message])
  }
  const saved = (r: Template, what: string) => {
    toast.success(what)
    qc.setQueryData(['hrms', 'template', r.id], r)
    qc.invalidateQueries({ queryKey: ['hrms'] })
    setProblems([])
  }

  const save = useMutation({
    mutationFn: () => {
      const common = { name: f.name.trim(), subject: f.subject.trim(), body: f.body, notice: f.notice.trim() }
      return t ? patch<Template>(`/hrms/templates/${t.id}`, common) : post<Template>('/hrms/templates', { type: f.type, ...common })
    },
    onSuccess: (r) => {
      saved(r, t ? `Saved as version ${r.version}. It is a draft until you approve it.` : 'Template saved as a draft. Approve it before it makes letters.')
      if (!t) onOpen(r.id)
    },
    onError: refused,
  })
  const approve = useMutation({
    mutationFn: () => post<Template>(`/hrms/templates/${t!.id}/approve`),
    onSuccess: (r) => saved(r, `Approved version ${r.version}. Letters of this type are made from it now.`),
    onError: refused,
  })
  const askApprove = async () => {
    if (!t) return
    const ok = (await confirm({
      title: `Approve “${t.name}”, version ${t.version}?`,
      body: t.isDefault
        ? 'This is the standard wording supplied with MangoFlo, in plain general terms. It is not legal advice. Approve it only after your own adviser has reviewed it. From now on it makes letters.'
        : 'From now on letters of this type are made from this text. Editing it later puts it back to draft until it is approved again.',
      confirm: 'Approve',
    })).ok
    if (ok) approve.mutate()
  }

  const submit = () => {
    const bad: Record<string, string> = {}
    if (!t && !f.type) bad.type = 'Choose a letter type'
    if (f.name.trim().length < 3) bad.name = 'Name the template'
    if (f.body.trim().length < 10) bad.body = 'Write the letter'
    setFieldErr(bad)
    setProblems([])
    // A placeholder the live check flags is still sent: the server is the one that refuses it, and its message is shown.
    if (!Object.keys(bad).length) save.mutate()
  }
  const extraOk = EXTRA_NAME.test(extraName)

  return (
    <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }} aria-label="Template">
      {t && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={t.status === 'approved' ? 'ok' : 'warn'}>{t.status === 'approved' ? 'Approved' : 'Draft'}</Badge>
          <Badge>Version {t.version}</Badge>
          {t.isDefault && <Badge tone="info">Standard wording</Badge>}
          <span className="text-xs text-dim">
            {t.status === 'approved' ? `Letters are made from this version. Approved ${fmtDateTime(t.approvedAt)}${t.approvedBy ? ` by ${t.approvedBy.name}` : ''}.` : 'It makes no letters until it is approved.'}
          </span>
        </div>
      )}
      {t?.isDefault && (t.notice || t.status === 'draft') && (
        <Callout tone="warn" title="Standard wording: have it reviewed">{t.notice || 'Have your own adviser review this text before you approve it.'}</Callout>
      )}
      {t?.status === 'approved' && dirty && <Callout tone="info" title="Saving a change puts it back to draft">The change is saved as a new version, and the template makes no letters until it is approved again. The version now in use is kept in the earlier versions.</Callout>}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Letter type" error={fieldErr.type} hint={t ? 'The type of a template cannot be changed.' : undefined}>
          {t ? (
            <p className="rounded-xl border border-line bg-s2 px-3 py-2 text-[13.5px] font-semibold">{t.typeLabel}</p>
          ) : (
            <Select value={f.type} onChange={(e) => set('type', e.target.value)} autoFocus>
              <option value="">Choose a letter type…</option>
              {list.types.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            </Select>
          )}
        </Field>
        <Field label="Name" error={fieldErr.name}>
          <Input value={f.name} maxLength={100} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Offer letter, our own wording" autoFocus={Boolean(t)} />
        </Field>
      </div>
      <Field label="Subject line (optional)" error={fieldErr.subject} hint="Printed above the letter. It can use placeholders too.">
        <Input ref={subjectRef} value={f.subject} maxLength={150} onFocus={() => (last.current = 'subject')} onChange={(e) => set('subject', e.target.value)} />
      </Field>

      <section aria-label="Placeholders" className="rounded-2xl border border-line p-3.5">
        <h4 className="text-[13px] font-extrabold">Placeholders</h4>
        <p className="mt-0.5 text-xs text-dim">
          Press one to put it in the box you were typing in. The employee’s record fills it in when a letter is made, and a letter that would print a blank is refused. Nothing else in double braces is allowed.
        </p>
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Allowed placeholders">
          {list.placeholders.map((p) => {
            const blocked = p.salary && !salaryOk
            return (
              <li key={p.key}>
                <button
                  type="button"
                  onClick={() => insert(p.token)}
                  disabled={blocked}
                  title={blocked ? 'Only the offer letter, the appointment letter and the salary revision letter may print salary figures' : p.label}
                  aria-label={`Insert ${p.label} ${p.token}`}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-tint px-2.5 text-xs font-bold text-accent hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span>{p.label}</span>
                  <code className="rounded bg-surface px-1 text-[11px] text-dim">{p.token}</code>
                </button>
              </li>
            )
          })}
        </ul>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label={`A value you type each time (${list.extraSyntax})`} hint="For something only known when the letter is made, such as a last working day. Lower case letters, digits and underscores." className="min-w-0 flex-1 basis-64">
            <Input value={extraName} maxLength={30} onChange={(e) => setExtraName(e.target.value.toLowerCase())} placeholder="e.g. last_working_day" aria-label="Name of a value to type when the letter is made" />
          </Field>
          <Button type="button" variant="secondary" className="min-h-10" disabled={!extraOk} onClick={() => { insert(`{{extra.${extraName}}}`); setExtraName('') }}><Plus className="h-4 w-4" aria-hidden /> Insert it</Button>
        </div>
      </section>

      <Field label="The letter" error={fieldErr.body} hint={`${f.body.length}/20000. A line starting with ## is a heading and a line starting with - is a bullet. A blank line starts a new paragraph. Text only: nothing is read as HTML.`}>
        <Textarea ref={bodyRef} rows={14} value={f.body} maxLength={20000} onFocus={() => (last.current = 'body')} onChange={(e) => set('body', e.target.value)} className="font-mono text-[12.5px]" spellCheck />
      </Field>

      <div aria-live="polite" className="space-y-2">
        {live.length > 0 ? (
          <Callout tone="bad" role="alert" title="This text uses a placeholder that is not allowed">
            <ul className="list-disc pl-5">{live.map((p) => <li key={p}>{p}</li>)}</ul>
            <p className="mt-1 text-xs">The server will refuse to save it until these are fixed.</p>
          </Callout>
        ) : (
          (subject.found.length > 0 || body.found.length > 0) && <p className="flex items-center gap-1.5 text-xs font-semibold text-ok"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> Every placeholder in this text is allowed.</p>
        )}
        {asks.length > 0 && <p className="text-xs text-dim">Whoever makes a letter from this will be asked to type: {asks.map(humanise).join(', ')}.</p>}
      </div>

      <Field label="Note for whoever approves it (optional)" error={fieldErr.notice}>
        <Textarea rows={2} value={f.notice} maxLength={300} onChange={(e) => set('notice', e.target.value)} />
      </Field>

      {problems.length > 0 && (
        <Callout tone="bad" role="alert" title={problems.length > 1 ? 'The server refused it, for these reasons' : 'The server refused it'}>
          <ul className={problems.length > 1 ? 'list-disc pl-5' : ''}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </Callout>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" loading={save.isPending} disabled={!dirty || approve.isPending}>{t ? 'Save as a new version' : 'Save the template'}</Button>
        {t && t.status === 'draft' && (
          <Button type="button" variant="secondary" onClick={askApprove} loading={approve.isPending} disabled={dirty || save.isPending}><CheckCircle2 className="h-4 w-4" aria-hidden /> Approve version {t.version}</Button>
        )}
        {t && t.status === 'draft' && dirty && <span className="text-xs text-faint">Save your changes first; the saved version is the one that is approved.</span>}
        {t && t.status === 'approved' && <span className="text-xs text-faint">Only an approved template makes letters.</span>}
      </div>

      {t?.revisions && t.revisions.length > 0 && (
        <details className="rounded-2xl border border-line p-3.5">
          <summary className="flex min-h-9 cursor-pointer items-center gap-1.5 text-[13px] font-extrabold"><History className="h-4 w-4" aria-hidden /> Earlier versions ({t.revisions.length})</summary>
          <ul className="mt-2 space-y-2" aria-label="Earlier versions">
            {[...t.revisions].sort((a, b) => b.version - a.version).map((r) => (
              <li key={r.version} className="rounded-xl bg-s2 p-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <b>Version {r.version}</b>
                  <span className="text-faint">{r.name} · saved {fmtDateTime(r.savedAt)}</span>
                  <Button type="button" size="sm" variant="ghost" className="ml-auto min-h-9" onClick={() => setF((x) => ({ ...x, name: r.name, subject: r.subject, body: r.body }))}>Put this text in the editor</Button>
                </div>
                <p className="mt-1 line-clamp-3 whitespace-pre-line break-words text-dim">{r.body}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </form>
  )
}
