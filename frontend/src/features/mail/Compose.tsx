import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FileText, Loader2, Mail, Paperclip, Send, X } from 'lucide-react'
import { get, post } from '@/lib/api'
import { uploadFile, fmtBytes } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn, fmtDate } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button, buttonClass } from '@/components/ui/button'
import { Checkbox, Field, Input, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../shared'

export type Security = 'ssl' | 'starttls' | 'none'
export type Server = { host: string; port: number; security: Security }
export type Check = { ok: boolean; error?: string }
export type TestResult = { smtp: Check; imap?: Check | null; at?: string }
export type Account = { email: string; fromName?: string; username?: string; smtp: Server; imap: Server | null; signature?: string; saveToSent: boolean; connectedAt?: string; lastTest: TestResult | null }
export type MailStatus = { connected: boolean; account: Account | null; hasPassword: boolean; relay: { available: boolean; fromEmail: string | null }; canSend: boolean; via: 'own' | 'relay' | null; canReadInbox: boolean }
export type LogRow = { id: string; userName?: string; via: 'own' | 'relay'; from: string; to: string[]; cc?: string[]; subject: string; preview?: string; status: 'sent' | 'failed'; response?: string; error?: string; sentCopy?: string; attachmentNames?: string[]; createdAt: string }
export type RelatedKind = 'lead' | 'customer' | 'service' | 'billing'
/** What the compose window starts with. `related` records what the email is about; `pdf` names the billing PDF the server attaches. */
export type Draft = { to?: string; subject?: string; text?: string; related?: { kind: RelatedKind; id: string }; pdf?: string }
type DocDraft = { to: string[]; subject: string; text: string; attachment: { filename: string; contentType: string } | null; related: { kind: 'billing'; id: string } }
type Sent = { id: string; to: string[]; subject: string; userName?: string; sentAt: string }

/** Keys start with "mail", so the server's `changed { entity: 'mail' }` events refresh them. */
export const useMailStatus = (enabled = true) => useQuery({ queryKey: ['mail', 'me'], queryFn: () => get<MailStatus>('/mail/me'), enabled })
const emails = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)

/** Mail in the CRM needs the permission and the plan feature (communications). */
export function useMailAccess() {
  const profile = useAuth((s) => s.profile)
  return allowed(profile, { perm: 'mail.use', feature: 'whatsapp' })
}

/** Shown instead of the form when neither a mailbox nor the organisation relay can send. Never pretends to send. */
function NotSetUp() {
  const can = useCan()
  return (
    <div className="rounded-2xl border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">
      <b>Email is not set up.</b> Connect your mailbox in{' '}
      <Link to="/mail" className="font-bold underline">
        Mail → Settings
      </Link>
      {can('mail.manage') ? ', or set up the organisation relay so everyone can send.' : ', or ask an administrator to set up the organisation relay.'} Nothing has been sent.
    </div>
  )
}

/** The compose window: your mailbox (or the organisation relay), attachments, and an optional PDF of a billing document. */
export function Compose({ draft, status, onClose, onSent }: { draft: Draft; status: MailStatus; onClose: () => void; onSent?: (r: LogRow) => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ to: draft.to || '', cc: '', bcc: '', subject: draft.subject || '', text: draft.text || '' })
  const [showCc, setShowCc] = useState(false)
  const [files, setFiles] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [withPdf, setWithPdf] = useState(!!draft.pdf)
  const send = useMutation({
    mutationFn: () =>
      post<LogRow>('/mail/send', {
        to: emails(f.to),
        cc: emails(f.cc),
        bcc: emails(f.bcc),
        subject: f.subject,
        text: f.text,
        fileIds: files.map((x) => x.id),
        ...(draft.related ? { related: draft.related } : {}),
        ...(draft.pdf && withPdf ? { attachPdf: true } : {}),
      }),
    onSuccess: (r) => {
      toast.success('The mail server accepted your email')
      qc.invalidateQueries({ queryKey: ['mail'] })
      qc.invalidateQueries({ queryKey: ['mailbox', 'sent'] })
      onSent?.(r)
      onClose()
    },
    onError: (e) => {
      errMsg(e)
      qc.invalidateQueries({ queryKey: ['mail', 'log'] })
    },
  })
  const attach = async (list: FileList | null) => {
    if (!list?.length) return
    setUploading(true)
    try {
      for (const file of Array.from(list).slice(0, 10 - files.length)) {
        const up = await uploadFile(file, 'mail.attachment')
        setFiles((x) => [...x, up])
      }
    } catch (e) {
      errMsg(e)
    } finally {
      setUploading(false)
    }
  }
  if (!status.canSend)
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()} title="New email" footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
        <NotSetUp />
      </Dialog>
    )
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="New email"
      description={status.via === 'own' ? `From ${status.account?.email}` : `From ${status.relay.fromEmail} (organisation relay) — replies come to you`}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!emails(f.to).length || !f.subject.trim() || !f.text.trim() || uploading} loading={send.isPending} onClick={() => send.mutate()}>
            Send
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="To" hint="Separate several addresses with commas">
          <div className="flex gap-2">
            <Input type="email" multiple value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} autoFocus={!draft.to} />
            {!showCc && (
              <Button variant="ghost" size="sm" className="h-10" onClick={() => setShowCc(true)}>
                Cc/Bcc
              </Button>
            )}
          </div>
        </Field>
        {showCc && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Cc">
              <Input type="email" multiple value={f.cc} onChange={(e) => setF({ ...f, cc: e.target.value })} />
            </Field>
            <Field label="Bcc">
              <Input type="email" multiple value={f.bcc} onChange={(e) => setF({ ...f, bcc: e.target.value })} />
            </Field>
          </div>
        )}
        <Field label="Subject">
          <Input value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} maxLength={300} />
        </Field>
        <Field label="Message" hint={status.via === 'own' && status.account?.signature ? 'Your signature is added at the end.' : undefined}>
          <Textarea value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} className="min-h-48" autoFocus={!!draft.to} />
        </Field>
        {draft.pdf && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-s2 px-3 py-2">
            <Checkbox checked={withPdf} onChange={setWithPdf} label={<span className="inline-flex items-center gap-1.5"><FileText className="h-4 w-4 text-faint" /> Attach {draft.pdf}</span>} />
            <span className="text-[11.5px] text-faint">The PDF is made from the document when you send.</span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <label className={cn('inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-3 text-xs font-bold hover:bg-hover', (uploading || files.length >= 10) && 'pointer-events-none opacity-60')}>
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />} Attach files
            <input type="file" multiple className="sr-only" accept="image/*,application/pdf,.docx,.xlsx,.csv,.txt" onChange={(e) => (attach(e.target.files), (e.target.value = ''))} />
          </label>
          {files.map((x) => (
            <span key={x.id} className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2 py-1 text-xs font-bold">
              <span className="max-w-[10rem] truncate">{x.name}</span>
              <span className="text-faint">{fmtBytes(x.size)}</span>
              <button type="button" onClick={() => setFiles((all) => all.filter((y) => y.id !== x.id))} className="text-faint hover:text-bad" aria-label={`Remove ${x.name}`}>
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
        </div>
      </div>
    </Dialog>
  )
}

/**
 * "Email" on lead and customer pages: opens the CRM compose window (your mailbox or the
 * organisation relay), recorded against the record. Falls back to a mailto: link only when the
 * person cannot send from the CRM (no mailbox and no relay, or no mail access).
 */
export function EmailButton({ email, related, className }: { email: string; related: { kind: 'lead' | 'customer'; id: string }; className?: string }) {
  const access = useMailAccess()
  const status = useMailStatus(access)
  const [open, setOpen] = useState(false)
  if (!access || status.data?.canSend === false || status.error)
    return (
      <a href={`mailto:${email}`} className={cn(buttonClass({ variant: 'secondary' }), className)}>
        <Mail className="h-4 w-4" /> Email
      </a>
    )
  return (
    <>
      <Button variant="secondary" className={className} loading={status.isLoading} onClick={() => setOpen(true)}>
        <Mail className="h-4 w-4" /> Email
      </Button>
      {open && status.data && <Compose draft={{ to: email, related }} status={status.data} onClose={() => setOpen(false)} />}
    </>
  )
}

/** Emails the server accepted about a record (newest first). */
const useSentAbout = (kind: RelatedKind, id: string, enabled: boolean) =>
  useQuery({ queryKey: ['mail', 'related', kind, id], queryFn: () => get<Sent[]>(`/mail/related/${kind}/${id}`), enabled, retry: false })

/**
 * "Send by email" for a quotation or invoice: the compose window prefilled with the customer's
 * address, subject and summary, with the document's PDF attached by the server. Without a mailbox
 * or relay the window says so and nothing is sent.
 */
export function SendDocEmail({ docId }: { docId: string }) {
  const access = useMailAccess()
  const status = useMailStatus(access)
  const [draft, setDraft] = useState<Draft | null>(null)
  const load = useMutation({
    mutationFn: () => get<DocDraft>(`/mail/drafts/billing/${docId}`),
    onSuccess: (d) => setDraft({ to: d.to.join(', '), subject: d.subject, text: d.text, related: d.related, pdf: d.attachment?.filename }),
    onError: errMsg,
  })
  if (!access) return null
  return (
    <>
      <Button variant="secondary" loading={load.isPending || status.isLoading} onClick={() => (status.data?.canSend ? load.mutate() : setDraft({}))}>
        <Send className="h-4 w-4" /> Send by email
      </Button>
      {draft && status.data && <Compose draft={draft} status={status.data} onClose={() => setDraft(null)} />}
    </>
  )
}

/** "Emailed 8 Dec 2026 to ravi@customer.in" under a document, from the mail log. */
export function EmailedNote({ kind, id, className }: { kind: RelatedKind; id: string; className?: string }) {
  const access = useMailAccess()
  const q = useSentAbout(kind, id, access)
  const last = q.data?.[0]
  if (!last) return null
  const more = q.data!.length - 1
  return (
    <span className={cn('text-[13px] text-dim', className)} title={q.data!.map((s) => `${fmtDate(s.sentAt)} · ${s.to.join(', ')}${s.userName ? ` · ${s.userName}` : ''}`).join('\n')}>
      <Mail className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-faint" />
      Emailed {fmtDate(last.sentAt)} to {last.to.join(', ')}
      {more > 0 && ` (+${more} earlier)`}
    </span>
  )
}
