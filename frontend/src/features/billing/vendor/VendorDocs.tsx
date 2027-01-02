import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ExternalLink, FileText, Pencil, Plus, Trash2 } from 'lucide-react'
import { api, get } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { AttachButton } from '@/components/media'
import { errMsg } from '../../shared'
import { DOC_KINDS, DOC_STATE, type DocKind, type VendorDoc } from './types'

type DocsPage = { data: VendorDoc[]; meta: { vendorId: string; name: string; count: number; expired: number; expiring: number } }
const PURPOSE = 'vendor.document'
const ACCEPT = 'image/*,application/pdf'

/**
 * A vendor's documents (backend billing-plus/vendor-docs.js): each with its number, expiry and file (a
 * PDF or a photo). Staff who edit vendors add, change, replace and remove them; the staff who edit
 * vendors are told when one is within 30 days of its expiry and when it has expired.
 */
export function VendorDocs({ vendorId, name }: { vendorId: string; name: string }) {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const edit = can('vendors.edit')
  const key = ['billing', 'vendors', 'docs', vendorId]
  const list = useQuery({ queryKey: key, queryFn: () => api<DocsPage>(`/billing/vendors/${vendorId}/documents`) })
  const [editing, setEditing] = useState<VendorDoc | 'new' | null>(null)
  const saved = (r: DocsPage) => {
    qc.setQueryData(key, r)
    qc.invalidateQueries({ queryKey: ['billing', 'vendors'] })
  }
  const remove = useMutation({
    mutationFn: (d: VendorDoc) => api<DocsPage>(`/billing/vendors/${vendorId}/documents/${d.id}`, { method: 'DELETE' }),
    onSuccess: (r) => { toast.success('Document removed'); saved(r) },
    onError: errMsg,
  })
  const replace = useMutation({
    mutationFn: ({ d, f }: { d: VendorDoc; f: FileRef }) => api<DocsPage>(`/billing/vendors/${vendorId}/documents/${d.id}`, { method: 'PATCH', body: { fileId: f.id } }),
    onSuccess: (r) => { toast.success('File replaced'); saved(r) },
    onError: errMsg,
  })
  if (list.error) return <ErrorState error={list.error} onRetry={list.refetch} />
  if (!list.data) return <SkeletonRows rows={3} />
  const docs = list.data.data
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 text-[13px] text-dim">
          {docs.length ? [`${docs.length} document${docs.length === 1 ? '' : 's'}`, list.data.meta.expired && `${list.data.meta.expired} expired`, list.data.meta.expiring && `${list.data.meta.expiring} expiring within 30 days`].filter(Boolean).join(' · ') : null}
        </p>
        {edit && <Button size="sm" onClick={() => setEditing('new')}><Plus className="h-4 w-4" /> Add a document</Button>}
      </div>
      {!docs.length ? (
        <Empty title="No documents yet" icon={<FileText className="h-6 w-6" />}>{edit ? `Keep ${name}'s GST certificate, PAN card, cancelled cheque, agreement and MSME certificate here, with their expiry dates.` : undefined}</Empty>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line" aria-label="Documents">
          {docs.map((d) => (
            <li key={d.id} className="flex flex-wrap items-start gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <b className="text-[13.5px]">{d.label}</b>
                  <Badge tone={DOC_STATE[d.state][1]}>{DOC_STATE[d.state][0]}</Badge>
                </span>
                <span className="block text-[12.5px] text-dim">
                  {[d.number, d.expiresOn && `${d.state === 'expired' ? 'Expired' : 'Expires'} ${fmtDate(`${d.expiresOn}T12:00:00+05:30`)}${d.daysLeft != null && d.daysLeft >= 0 ? ` (${d.daysLeft === 0 ? 'today' : `in ${d.daysLeft} day${d.daysLeft === 1 ? '' : 's'}`})` : ''}`, d.note].filter(Boolean).join(' · ')}
                </span>
                <span className="block text-xs text-faint">Added {fmtDate(d.addedAt)}{d.addedByName ? ` by ${d.addedByName}` : ''}</span>
              </div>
              <span className="flex flex-wrap items-center gap-1.5">
                {d.file && (
                  <a href={d.file.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-bold text-accent hover:underline">
                    <ExternalLink className="h-3.5 w-3.5" /> {d.file.mime === 'application/pdf' ? 'Open the PDF' : 'Open the photo'}
                  </a>
                )}
                {d.guarded && (edit
                  ? <Button size="sm" variant="ghost" onClick={() => void openGuarded(vendorId, d)}><ExternalLink className="h-3.5 w-3.5" /> Open the file</Button>
                  : <span className="text-xs text-dim">Only staff who edit vendors open it</span>)}
                {edit && (
                  <>
                    <AttachButton purpose={PURPOSE} accept={ACCEPT} label="Replace the file" onUploaded={(f) => replace.mutate({ d, f })} />
                    <Button size="icon" variant="ghost" aria-label={`Change ${d.label}`} onClick={() => setEditing(d)}><Pencil className="h-4 w-4" /></Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Remove ${d.label}`}
                      onClick={async () => { if ((await confirm({ title: `Remove the ${d.label.toLowerCase()}?`, body: 'It is no longer kept with this vendor.', confirm: 'Remove', danger: true })).ok) remove.mutate(d) }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <DocDialog vendorId={vendorId} doc={editing} onClose={() => setEditing(null)} onSaved={saved} />
    </div>
  )
}

/**
 * A cancelled cheque's file: asked for when opened (the look is recorded), in a tab opened at the click
 * so the browser does not block it.
 */
async function openGuarded(vendorId: string, d: VendorDoc) {
  const w = window.open('', '_blank')
  try {
    const f = await get<FileRef>(`/billing/vendors/${vendorId}/documents/${d.id}/file`)
    if (w) {
      w.opener = null
      w.location.href = f.url
    } else window.location.href = f.url
  } catch (e) {
    w?.close()
    errMsg(e)
  }
}

/** Adds a document (its file required) or changes one's kind, number, expiry and note. */
function DocDialog({ vendorId, doc, onClose, onSaved }: { vendorId: string; doc: VendorDoc | 'new' | null; onClose: () => void; onSaved: (r: DocsPage) => void }) {
  const isNew = doc === 'new'
  const d = doc && doc !== 'new' ? doc : null
  // A guarded paper (a cancelled cheque) cannot be given another kind (the API refuses it).
  const locked = Boolean(d?.guarded)
  const [kind, setKind] = useState<DocKind>('gst')
  const [number, setNumber] = useState('')
  const [expiresOn, setExpiresOn] = useState('')
  // A half-typed or impossible date (30 02 2027) leaves the box's value empty: only the box knows it was not understood.
  const dateRef = useRef<HTMLInputElement>(null)
  const [badDate, setBadDate] = useState(false)
  const checkDate = () => { const bad = Boolean(dateRef.current?.validity.badInput); setBadDate(bad); return bad }
  const [note, setNote] = useState('')
  const [file, setFile] = useState<FileRef | null>(null)
  const [opened, setOpened] = useState<VendorDoc | 'new' | null>(null)
  if (doc !== opened) {
    // A fresh form each time it opens.
    setOpened(doc)
    setKind(d?.kind || 'gst')
    setNumber(d?.number || '')
    setExpiresOn(d?.expiresOn || '')
    setBadDate(false)
    setNote(d?.note || '')
    setFile(null)
  }
  const m = useMutation({
    mutationFn: () => {
      const body = { kind, number: number.trim(), expiresOn: expiresOn || null, note: note.trim() }
      return isNew
        ? api<DocsPage>(`/billing/vendors/${vendorId}/documents`, { method: 'POST', body: { ...body, fileId: file!.id } })
        : api<DocsPage>(`/billing/vendors/${vendorId}/documents/${d!.id}`, { method: 'PATCH', body })
    },
    onSuccess: (r) => { toast.success(isNew ? 'Document added' : 'Document saved'); onSaved(r); onClose() },
    onError: errMsg,
  })
  return (
    <Dialog
      open={Boolean(doc)}
      onOpenChange={(o) => !o && onClose()}
      title={isNew ? 'Add a document' : `Change ${d?.label || 'the document'}`}
      description="The staff who edit vendors are told 30 days before it expires, and again once it has."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={isNew && !file} loading={m.isPending} onClick={() => !checkDate() && m.mutate()}>{isNew ? 'Add' : 'Save'}</Button></>}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Kind" hint={locked ? 'A cancelled cheque keeps its kind. To change it, remove it and add the document again.' : kind === 'cheque' ? 'Once a cancelled cheque, always one: its number and file are for staff who edit vendors.' : undefined}>
          <Select value={kind} disabled={locked} onChange={(e) => setKind(e.target.value as DocKind)}>
            {DOC_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </Select>
        </Field>
        <Field label="Number (optional)"><Input value={number} onChange={(e) => setNumber(e.target.value)} maxLength={60} /></Field>
        <Field label="Expires on (optional)" hint="Blank: it does not expire" error={badDate ? 'Enter a real date' : undefined}><Input ref={dateRef} type="date" value={expiresOn} onChange={(e) => { setExpiresOn(e.target.value); setBadDate(e.target.validity.badInput) }} onBlur={checkDate} /></Field>
        <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
        {isNew && (
          <Field label="File" hint="A PDF or a photo, up to 10 MB" className="sm:col-span-2">
            <span className="flex flex-wrap items-center gap-2">
              <AttachButton purpose={PURPOSE} accept={ACCEPT} label={file ? 'Choose another file' : 'Choose the file'} onUploaded={setFile} />
              {file && <span className="truncate text-[13px] text-dim">{file.name}</span>}
            </span>
          </Field>
        )}
      </div>
    </Dialog>
  )
}
