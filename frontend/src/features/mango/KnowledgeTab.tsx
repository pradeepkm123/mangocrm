import { useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { BookOpen, FileText, Plus, Search } from 'lucide-react'
import { del, get, patch, post, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'

/**
 * The knowledge centre: the company's own documents (policies, price rules, how-tos). Ask a question
 * and the answer is a passage of one document, with the document named; with no good match there
 * is no answer. People who manage settings write the documents.
 */
type DocRow = { id: string; title: string; tags: string[]; status: 'published' | 'draft'; version: number; updatedAt: string; updatedByName: string | null; preview?: string; body?: string }
type Passage = { text: string; score: number; source: { id: string; title: string; version: number; updatedAt: string } }
type Answer = { answer: Passage | null; more: Passage[] }

export function KnowledgeTab({ focus }: { focus: string | null }) {
  const can = useCan()
  const [, setParams] = useSearchParams()
  const writes = can('settings.manage')
  const [q, setQ] = useState('')
  const [ask, setAsk] = useState('')
  const [asked, setAsked] = useState('')
  const [open, setOpen] = useState<string | null>(focus)
  const [editing, setEditing] = useState<DocRow | 'new' | null>(null)
  useEffect(() => setOpen(focus), [focus])
  const docs = useQuery({ queryKey: ['knowledge', 'list', q], queryFn: () => get<DocRow[]>(`/knowledge${qs({ q: q || undefined })}`), placeholderData: keepPreviousData })
  const answer = useQuery({ queryKey: ['knowledge', 'ask', asked], queryFn: () => get<Answer>(`/knowledge/ask${qs({ q: asked })}`), enabled: asked.length >= 2 })
  const openDoc = (id: string | null) => { setOpen(id); setParams((p) => { if (id) p.set('id', id); else p.delete('id'); return p }, { replace: true }) }
  const submit = (e: FormEvent) => { e.preventDefault(); if (ask.trim().length >= 2) setAsked(ask.trim()) }
  return (
    <div className="grid gap-4">
      <Panel title="Ask the company’s documents">
        <form className="flex flex-wrap gap-2" onSubmit={submit}>
          <Input className="min-w-0 flex-1" value={ask} onChange={(e) => setAsk(e.target.value)} maxLength={300} placeholder="e.g. How many days does a refund take?" aria-label="Question" />
          <Button type="submit" disabled={ask.trim().length < 2} loading={answer.isFetching}><Search className="h-4 w-4" /> Ask</Button>
        </form>
        {answer.error ? (
          <div className="mt-3"><ErrorState error={answer.error} onRetry={answer.refetch} /></div>
        ) : answer.data ? (
          answer.data.answer ? (
            <section className="mt-3 grid gap-2" aria-label="Answer">
              <PassageCard p={answer.data.answer} onOpen={openDoc} lead />
              {answer.data.more.map((p) => <PassageCard key={p.source.id} p={p} onOpen={openDoc} />)}
            </section>
          ) : (
            <p className="mt-3 rounded-xl bg-s2 px-3 py-2 text-[13px] text-dim" role="status">None of the company’s documents answers that.{writes ? ' Add a document below so Mango can answer it next time.' : ' Ask your administrator.'}</p>
          )
        ) : null}
      </Panel>
      <Panel title="Documents" actions={writes ? <Button size="sm" onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> New document</Button> : undefined}>
        <Input className="mb-3" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the documents" aria-label="Search the documents" />
        {docs.error ? (
          <ErrorState error={docs.error} onRetry={docs.refetch} />
        ) : !docs.data ? (
          <SkeletonRows rows={3} />
        ) : !docs.data.length ? (
          <Empty title={q ? 'No document matches' : 'No documents yet'} icon={<BookOpen className="h-6 w-6" />}>
            {writes ? 'Write down the company’s rules — returns, warranty, discounts, how jobs are done — and Mango answers from them, naming the document.' : 'Your company’s documents show here when they are added.'}
          </Empty>
        ) : (
          <ul className="divide-y divide-line" aria-label="Documents">
            {docs.data.map((d) => (
              <li key={d.id}>
                <button type="button" className="flex w-full items-start gap-3 py-3 text-left hover:bg-hover" onClick={() => openDoc(d.id)} aria-label={`Open ${d.title}`}>
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-dim" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2"><b className="text-[14px]">{d.title}</b>{d.status === 'draft' && <Badge tone="warn">Draft</Badge>}{d.tags.map((t) => <Badge key={t}>{t}</Badge>)}</span>
                    <span className="block truncate text-[12.5px] text-dim">{d.preview}</span>
                    <span className="block text-[11.5px] text-faint">Version {d.version} · {fmtDate(d.updatedAt)}{d.updatedByName ? ` · ${d.updatedByName}` : ''}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <DocReader id={open} onClose={() => openDoc(null)} onEdit={(d) => { openDoc(null); setEditing(d) }} />
      <DocDialog value={editing} onClose={() => setEditing(null)} />
    </div>
  )
}

function PassageCard({ p, onOpen, lead }: { p: Passage; onOpen: (id: string) => void; lead?: boolean }) {
  return (
    <div className={lead ? 'rounded-[18px] border border-card-line p-3' : 'rounded-[18px] bg-s2 p-3'}>
      <p className="whitespace-pre-line text-[13.5px]">{p.text}</p>
      <p className="mt-1.5 text-[12px] text-dim">
        {lead ? 'Source: ' : 'Also in: '}
        <button type="button" className="font-bold text-accent hover:underline" onClick={() => onOpen(p.source.id)}>“{p.source.title}”</button>, version {p.source.version}
      </p>
    </div>
  )
}

function DocReader({ id, onClose, onEdit }: { id: string | null; onClose: () => void; onEdit: (d: DocRow) => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const d = useQuery({ queryKey: ['knowledge', 'doc', id], queryFn: () => get<DocRow>(`/knowledge/${id}`), enabled: Boolean(id) })
  const remove = useMutation({
    mutationFn: () => del(`/knowledge/${id}`),
    onSuccess: () => { toast.success('Document removed'); qc.invalidateQueries({ queryKey: ['knowledge'] }); onClose() },
    onError: errMsg,
  })
  const doc = d.data
  return (
    <Dialog
      open={Boolean(id)}
      onOpenChange={(o) => !o && onClose()}
      title={doc?.title || 'Document'}
      description={doc ? `Version ${doc.version} · updated ${fmtDate(doc.updatedAt)}${doc.updatedByName ? ` by ${doc.updatedByName}` : ''}${doc.status === 'draft' ? ' · draft (Mango does not answer from it)' : ''}` : undefined}
      footer={
        <>
          {can('settings.manage') && doc && (
            <>
              <Button variant="ghost" onClick={async () => { if ((await confirm({ title: `Remove “${doc.title}”?`, body: 'Mango stops answering from it.', confirm: 'Remove', danger: true })).ok) remove.mutate() }}>Remove</Button>
              <Button variant="secondary" onClick={() => onEdit(doc)}>Edit</Button>
            </>
          )}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      {d.error ? <ErrorState error={d.error} onRetry={d.refetch} /> : !doc ? <SkeletonRows rows={4} /> : <div className="whitespace-pre-line text-[14px] leading-relaxed">{doc.body}</div>}
    </Dialog>
  )
}

function DocDialog({ value, onClose }: { value: DocRow | 'new' | null; onClose: () => void }) {
  const qc = useQueryClient()
  const editing = value && value !== 'new' ? value : null
  const [f, setF] = useState({ title: '', body: '', tags: '', status: 'published' as DocRow['status'] })
  useEffect(() => {
    if (value === 'new') setF({ title: '', body: '', tags: '', status: 'published' })
    else if (value) setF({ title: value.title, body: value.body || '', tags: value.tags.join(', '), status: value.status })
  }, [value])
  const m = useMutation({
    mutationFn: () => {
      const body = { title: f.title.trim(), body: f.body.trim(), tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean), status: f.status }
      return editing ? patch<DocRow>(`/knowledge/${editing.id}`, body) : post<DocRow>('/knowledge', body)
    },
    onSuccess: (d) => { toast.success(editing ? `Saved (version ${d.version})` : `Added “${d.title}”`); qc.invalidateQueries({ queryKey: ['knowledge'] }); onClose() },
    onError: errMsg,
  })
  return (
    <Dialog
      open={Boolean(value)}
      onOpenChange={(o) => !o && onClose()}
      title={editing ? 'Edit document' : 'New document'}
      description="Leave a blank line between paragraphs: Mango answers with the paragraph that fits the question."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={f.title.trim().length < 2 || f.body.trim().length < 10} loading={m.isPending} onClick={() => m.mutate()}>{editing ? 'Save' : 'Add document'}</Button></>}
    >
      <div className="grid gap-3">
        <Field label="Title"><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} maxLength={160} placeholder="e.g. Returns and refunds" /></Field>
        <Field label="Text"><Textarea rows={10} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} maxLength={20000} /></Field>
        <Field label="Tags (optional, with commas)"><Input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} placeholder="e.g. policy, returns" /></Field>
        <Field label="Status">
          <Segmented value={f.status} onChange={(status) => setF({ ...f, status })} options={[{ value: 'published', label: 'Published' }, { value: 'draft', label: 'Draft' }]} />
        </Field>
      </div>
    </Dialog>
  )
}
