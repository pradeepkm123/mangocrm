import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router-dom'
import { toast } from 'sonner'
import { ApiError, get, post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Skeleton } from '@/components/ui/misc'
import { useReturnFocus } from '../util'
import { EmployeePicker, type Picked } from './EmployeePicker'
import { Callout } from './ui'
import type { EmpDoc, MissingDetail, TemplateList } from './types'
import { fixFor, humanise, refreshOnConflict } from './util'

type Problem = { message: string; missing?: MissingDetail[]; settings?: boolean }

/**
 * Make a letter (a draft with a DRAFT-watermarked preview) for one employee from an approved template, or make an existing letter
 * again (`document`: a new version, the letter back to draft). Only an approved template makes a letter, and the server refuses a
 * letter that would print a blank: it names every missing detail, and this dialog lists them as a checklist with where to put each
 * right. `employee` and `type` start the dialog with the person and the kind of letter already chosen.
 */
export function GenerateDialog({ employee, type: startType, document: again, onClose, onDone }: {
  employee?: Picked | null
  type?: string
  document?: EmpDoc
  onClose: () => void
  onDone: (d: EmpDoc) => void
}) {
  const qc = useQueryClient()
  const here = useLocation().pathname
  useReturnFocus()
  const tpl = useQuery({ queryKey: ['hrms', 'templates'], queryFn: () => get<TemplateList>('/hrms/templates') })
  const [emp, setEmp] = useState<Picked | null>(again?.employee ? { id: again.userId, name: again.employee.name, employeeCode: again.employee.employeeCode, title: again.employee.title } : employee || null)
  const [type, setType] = useState(again?.type || startType || '')
  const [templateId, setTemplateId] = useState(again?.template?.id || '')
  const [extra, setExtra] = useState<Record<string, string>>({})
  const [title, setTitle] = useState('')
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState<Problem | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [local, setLocal] = useState<Record<string, string>>({})
  const fixed = Boolean(again || employee)

  const data = tpl.data
  const approved = (data?.items || []).filter((t) => t.type === type && t.status === 'approved')
  // The only approved template of the type is used without asking; with several, the one chosen (the document's own when it is still approved).
  const chosen = approved.length === 1 ? approved[0] : approved.find((t) => t.id === templateId) || null
  const extras = chosen?.extras || []
  const typeLabel = data?.types.find((t) => t.key === type)?.label || again?.typeLabel || 'letter'

  const make = useMutation({
    mutationFn: () => {
      const values = Object.fromEntries(extras.map((k) => [k, (extra[k] || '').trim()]))
      const common = { ...(chosen ? { templateId: chosen.id } : {}), ...(extras.length ? { extra: values } : {}), ...(note.trim() ? { note: note.trim() } : {}) }
      return again
        ? post<EmpDoc>(`/hrms/documents/${again.id}/regenerate`, common)
        : post<EmpDoc>('/hrms/documents/generate', { userId: emp!.id, type, ...common, ...(title.trim() ? { title: title.trim() } : {}) })
    },
    onSuccess: (doc) => {
      toast.success(`${again ? 'Made again' : 'Draft made'}: ${doc.referenceNo || doc.title}. Preview it, then ask another HR person or the Super Admin to approve it.`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(doc)
    },
    onError: (e) => {
      refreshOnConflict(qc, e)
      if (e instanceof ApiError) {
        const missing = (e.details?.missing as MissingDetail[] | undefined) || undefined
        setProblem({ message: e.message, missing, settings: e.code === 'LETTER_SETTINGS_MISSING' })
        setFields(e.fieldErrors())
      } else setProblem({ message: (e as Error).message || 'The letter could not be made.' })
    },
  })

  const submit = () => {
    const bad: Record<string, string> = {}
    if (!emp) bad.employee = 'Choose the employee'
    if (!type) bad.type = 'Choose what kind of letter this is'
    else if (!approved.length) bad.type = `There is no approved template for the ${typeLabel.toLowerCase()}`
    else if (!chosen) bad.template = 'Choose which template to use'
    for (const k of extras) if (!(extra[k] || '').trim()) bad[`extra.${k}`] = 'Type this value: the letter prints it as you write it'
    setProblem(null)
    setFields({})
    setLocal(bad)
    if (!Object.keys(bad).length) make.mutate()
  }
  const err = (k: string) => local[k] || fields[k]
  const sameFixPage = (to: string) => to.split('?')[0] === here

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-xl"
      title={again ? `Make “${again.title}” again` : 'Generate a letter'}
      description={again ? 'This adds a new version and puts the letter back to draft: it must be approved again. The earlier versions stay.' : 'A draft with a watermarked preview. Another HR person, or the Super Admin, approves it before it is released.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="generate-form" type="submit" loading={make.isPending} disabled={tpl.isLoading || Boolean(tpl.error)}>{again ? 'Make a new version' : 'Make the draft'}</Button>
        </>
      }
    >
      {tpl.error ? (
        <Callout tone="bad" role="alert" title="The templates could not be loaded">{(tpl.error as Error).message}</Callout>
      ) : tpl.isLoading ? (
        <div className="space-y-2" aria-busy="true"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-24" /></div>
      ) : (
        <form id="generate-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Field label="Employee" error={err('employee') || err('userId')}>
            {fixed && emp ? (
              <div className="rounded-xl border border-line bg-s2 px-3 py-2">
                <b className="block truncate text-[13.5px]">{emp.name}</b>
                <span className="block truncate text-xs text-dim">{[emp.employeeCode, emp.title].filter(Boolean).join(' · ') || 'Employee'}</span>
              </div>
            ) : (
              <EmployeePicker label="Search for the employee" value={emp} onChange={(p) => { setEmp(p); setLocal((l) => ({ ...l, employee: '' })) }} invalid={Boolean(err('employee'))} autoFocus />
            )}
          </Field>
          <Field label="Letter type" error={err('type')}>
            {again ? (
              <p className="rounded-xl border border-line bg-s2 px-3 py-2 text-[13.5px] font-semibold">{again.typeLabel}</p>
            ) : (
              <Select value={type} onChange={(e) => { setType(e.target.value); setTemplateId(''); setExtra({}); setLocal((l) => ({ ...l, type: '' })) }}>
                <option value="">Choose a letter type…</option>
                {(data?.types || []).map((t) => <option key={t.key} value={t.key}>{t.label}{(data?.approved[t.key] || 0) === 0 ? ' (no approved template yet)' : ''}</option>)}
              </Select>
            )}
          </Field>
          {type && !approved.length && (
            <Callout tone="warn" title={`No approved template for the ${typeLabel.toLowerCase()}`}>
              Only an approved template makes a letter. <Link to="/hrms/templates" className="font-bold text-accent underline">Open Document Templates</Link> to install the standard set or write one, then approve it.
            </Callout>
          )}
          {approved.length > 1 && (
            <Field label="Template" error={err('template')} hint="More than one template is approved for this letter. Choose which one to use.">
              <Select value={templateId} onChange={(e) => { setTemplateId(e.target.value); setExtra({}) }}>
                <option value="">Choose a template…</option>
                {approved.map((t) => <option key={t.id} value={t.id}>{t.name} (version {t.version})</option>)}
              </Select>
            </Field>
          )}
          {approved.length === 1 && <p className="text-xs text-faint">Made from the approved template “{approved[0].name}”, version {approved[0].version}.</p>}
          {extras.length > 0 && (
            <fieldset className="space-y-3 rounded-2xl border border-line p-3.5">
              <legend className="px-1 text-xs font-bold text-dim">This template asks for {extras.length === 1 ? 'a value' : 'values'} you type</legend>
              {extras.map((k) => (
                <Field key={k} label={humanise(k)} error={err(`extra.${k}`) || err('extra')} hint="Printed in the letter exactly as you write it, for example the day written out in full.">
                  <Input value={extra[k] || ''} maxLength={200} onChange={(e) => { setExtra((x) => ({ ...x, [k]: e.target.value })); setLocal((l) => ({ ...l, [`extra.${k}`]: '' })) }} />
                </Field>
              ))}
            </fieldset>
          )}
          {!again && (
            <Field label="Title (optional)" error={err('title')} hint={type ? `Left empty, it is “${typeLabel}”.` : 'Left empty, it is named after the kind of letter.'}>
              <Input value={title} maxLength={150} onChange={(e) => setTitle(e.target.value)} />
            </Field>
          )}
          <Field label="Note about this version (optional)" error={err('note')}>
            <Textarea rows={2} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {problem && (
            <Callout tone="bad" role="alert" title={problem.missing?.length ? 'This letter cannot be made yet' : problem.settings ? 'Say who signs the letters first' : 'The letter was not made'}>
              <p>{problem.missing?.length ? problem.message.replace(/^This letter cannot be made yet\.\s*/, '') : problem.message}</p>
              {problem.missing && problem.missing.length > 0 && (
                <ul className="mt-2 space-y-1.5" aria-label="What is missing">
                  {problem.missing.map((m) => {
                    const fix = fixFor(m.key, emp?.id)
                    return (
                      <li key={m.key} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span aria-hidden>☐</span>
                        <span className="font-semibold text-fg">{m.label.charAt(0).toUpperCase() + m.label.slice(1)}</span>
                        {fix && (sameFixPage(fix.to)
                          ? <button type="button" onClick={onClose} className="min-h-9 text-xs font-bold text-accent underline">Close this and fill it in below</button>
                          : <Link to={fix.to} className="inline-flex min-h-9 items-center text-xs font-bold text-accent underline">{fix.label}</Link>)}
                      </li>
                    )
                  })}
                </ul>
              )}
              {problem.settings && <Link to="/hrms/templates?tab=settings" className="mt-1 inline-flex min-h-9 items-center text-xs font-bold text-accent underline">Open the letter settings</Link>}
            </Callout>
          )}
        </form>
      )}
    </Dialog>
  )
}
