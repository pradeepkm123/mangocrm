import { useMemo, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { CheckCircle2, FileText, Loader2, Mail, Paperclip, PenSquare, RefreshCw, Reply, X, XCircle } from 'lucide-react'
import { api, del, download, get, post, put, qs } from '@/lib/api'
import { uploadFile, fmtBytes } from '@/lib/files'
import type { FileRef, Page } from '@/lib/types'
import { ago, cn, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'

type Security = 'ssl' | 'starttls' | 'none'
type Server = { host: string; port: number; security: Security }
type Check = { ok: boolean; error?: string }
type TestResult = { smtp: Check; imap?: Check | null; at?: string }
type Account = { email: string; fromName?: string; username?: string; smtp: Server; imap: Server | null; signature?: string; saveToSent: boolean; connectedAt?: string; lastTest: TestResult | null }
type MailStatus = { connected: boolean; account: Account | null; hasPassword: boolean; relay: { available: boolean; fromEmail: string | null }; canSend: boolean; via: 'own' | 'relay' | null; canReadInbox: boolean }
type Addr = { name: string; address: string }
type Item = { uid: number; subject: string; date: string | null; from: Addr; to: Addr[]; seen: boolean; size: number; hasAttachments: boolean }
type Inbox = { data: Item[]; meta: { total: number; page: number; limit: number; pages: number; folder: string } }
type Message = { uid: number; folder: string; subject: string; date: string | null; from: Addr; to: Addr[]; cc: Addr[]; replyTo: Addr | null; messageId?: string; text: string; html: string | null; attachments: { index: number; filename: string; contentType: string; size: number }[]; lead?: { id: string; leadNo?: number; name: string } | null; customer?: { id: string; name: string } | null }
type LogRow = { id: string; userName?: string; via: 'own' | 'relay'; from: string; to: string[]; cc?: string[]; subject: string; preview?: string; status: 'sent' | 'failed'; response?: string; error?: string; sentCopy?: string; createdAt: string }
type Relay = { relay: { enabled: boolean; host: string; port: number; security: Security; username?: string; fromEmail: string; fromName?: string; lastTest: TestResult | null } | null; hasPassword: boolean }
type Draft = { to?: string; subject?: string; text?: string }

const useMailStatus = () => useQuery({ queryKey: ['mail', 'me'], queryFn: () => get<MailStatus>('/mail/me') })
const who = (a?: Addr | null) => (a ? a.name || a.address : '')
const emails = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)

export default function MailPage() {
  const status = useMailStatus()
  const can = useCan()
  const s = status.data
  const [tab, setTab] = useState<string | null>(null)
  const [compose, setCompose] = useState<Draft | null>(null)
  const tabs = s ? [...(s.canReadInbox ? [{ value: 'inbox', label: 'Inbox' }, { value: 'sent', label: 'Sent' }] : []), { value: 'log', label: 'Sent from CRM' }, { value: 'settings', label: 'Settings' }] : []
  const current = tab && tabs.some((t) => t.value === tab) ? tab : s ? (s.canReadInbox ? 'inbox' : s.canSend ? 'log' : 'settings') : 'settings'
  return (
    <div className="page-in">
      <PageHeader
        kicker="Email"
        title="Mail"
        subtitle={s ? (s.via === 'own' ? `Connected as ${s.account?.email}` : s.via === 'relay' ? `Sending through the organisation address ${s.relay.fromEmail}; replies come to your email` : 'No mailbox connected') : undefined}
        actions={
          s?.canSend && (
            <Button size="sm" onClick={() => setCompose({})}>
              <PenSquare className="h-4 w-4" /> Compose
            </Button>
          )
        }
      />
      {status.error ? (
        <ErrorState error={status.error} onRetry={() => status.refetch()} />
      ) : !s ? (
        <SkeletonRows rows={6} />
      ) : (
        <>
          {!s.canSend && (
            <div className="mb-3 rounded-panel border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">
              <b>Email is not set up.</b> Connect your mailbox below{can('mail.manage') ? ', or set up the organisation relay so everyone can send' : ', or ask an administrator to set up the organisation relay'}.
            </div>
          )}
          <Segmented className="mb-4 flex-wrap" value={current} onChange={setTab} options={tabs} />
          {current === 'inbox' || current === 'sent' ? (
            <Folder key={current} folder={current} onReply={setCompose} />
          ) : current === 'log' ? (
            <SendLog />
          ) : (
            <div className="space-y-4">
              <MailboxSettings s={s} />
              {can('mail.manage') && <RelaySettings />}
            </div>
          )}
        </>
      )}
      {compose && s && <Compose draft={compose} status={s} onClose={() => setCompose(null)} />}
    </div>
  )
}

function Folder({ folder, onReply }: { folder: 'inbox' | 'sent'; onReply: (d: Draft) => void }) {
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<number | null>(null)
  // IMAP reads are per user; keep them out of the shared 'mail' key so other people's sends do not refetch them.
  const q = useQuery({ queryKey: ['mailbox', folder, page], queryFn: () => api<Inbox>(`/mail/inbox${qs({ folder, page, limit: 25 })}`), placeholderData: keepPreviousData, staleTime: 60_000, retry: false })
  return (
    <Panel
      pad={false}
      title={folder === 'inbox' ? 'Inbox' : 'Sent'}
      actions={
        <Button size="sm" variant="secondary" loading={q.isFetching} onClick={() => q.refetch()}>
          <RefreshCw className="h-4 w-4" /> Refresh
        </Button>
      }
    >
      {q.isLoading ? (
        <div className="p-5">
          <SkeletonRows rows={6} />
        </div>
      ) : q.error ? (
        <div className="p-5">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </div>
      ) : !q.data?.data.length ? (
        <Empty title={folder === 'inbox' ? 'Your inbox is empty' : 'Nothing in Sent'} icon={<Mail className="h-6 w-6" />} />
      ) : (
        <ul>
          {q.data.data.map((m) => (
            <li key={m.uid}>
              <button type="button" onClick={() => setOpen(m.uid)} className="flex w-full items-start gap-3 border-t border-line px-5 py-3 text-left hover:bg-hover">
                <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', m.seen ? 'bg-transparent' : 'bg-accent')} aria-label={m.seen ? undefined : 'Unread'} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className={cn('truncate text-[13.5px]', !m.seen && 'font-extrabold')}>{folder === 'sent' ? `To: ${m.to.map(who).join(', ')}` : who(m.from)}</span>
                    {m.hasAttachments && <Paperclip className="h-3.5 w-3.5 shrink-0 text-faint" aria-label="Has attachments" />}
                    <span className="ml-auto shrink-0 text-[11px] text-faint">{ago(m.date)}</span>
                  </div>
                  <span className={cn('block truncate text-xs', m.seen ? 'text-dim' : 'font-bold text-fg')}>{m.subject}</span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
      {q.data && (
        <div className="px-5 pb-4">
          <Pagination page={q.data.meta.page} pages={q.data.meta.pages} total={q.data.meta.total} onPage={setPage} />
        </div>
      )}
      {open != null && <MessageView uid={open} folder={folder} onClose={() => setOpen(null)} onReply={onReply} />}
    </Panel>
  )
}

/** Remote content stays blocked until the reader asks for it (tracking pixels); scripts never run. */
function htmlDoc(html: string, images: boolean) {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data: cid:${images ? ' https: http:' : ''}`
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{font-family:system-ui,sans-serif;font-size:14px;color:#1f2330;margin:12px;word-wrap:break-word}img{max-width:100%;height:auto}</style></head><body>${html}</body></html>`
}

function MessageView({ uid, folder, onClose, onReply }: { uid: number; folder: 'inbox' | 'sent'; onClose: () => void; onReply: (d: Draft) => void }) {
  const qc = useQueryClient()
  const [images, setImages] = useState(false)
  const [busy, setBusy] = useState<number | null>(null)
  const q = useQuery({ queryKey: ['mailbox', 'message', folder, uid], queryFn: () => get<Message>(`/mail/messages/${uid}${qs({ folder })}`), retry: false })
  const m = q.data
  const unread = useMutation({
    mutationFn: () => post(`/mail/messages/${uid}/seen`, { folder, seen: false }),
    onSuccess: () => {
      toast.success('Marked as unread')
      qc.invalidateQueries({ queryKey: ['mailbox', folder] })
      onClose()
    },
    onError: errMsg,
  })
  const srcDoc = useMemo(() => (m?.html ? htmlDoc(m.html, images) : ''), [m?.html, images])
  const hasRemote = !!m?.html && /<img[^>]+src=["']?https?:/i.test(m.html)
  const reply = () => {
    if (!m) return
    const to = (m.replyTo || m.from).address
    const quoted = m.text ? `\n\nOn ${fmtDateTime(m.date)}, ${who(m.from)} wrote:\n${m.text.split('\n').slice(0, 40).map((l) => `> ${l}`).join('\n')}` : ''
    onReply({ to, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, text: quoted })
    onClose()
  }
  const getAttachment = async (i: number, name: string) => {
    setBusy(i)
    try {
      await download(`/mail/messages/${uid}/attachments/${i}${qs({ folder })}`, name)
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(null)
    }
  }
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={m?.subject || 'Message'}
      description={m ? `${who(m.from)} <${m.from.address}> · ${fmtDateTime(m.date)}` : undefined}
      footer={
        m && (
          <>
            {folder === 'inbox' && (
              <Button variant="secondary" loading={unread.isPending} onClick={() => unread.mutate()}>
                Mark unread
              </Button>
            )}
            {folder === 'inbox' && (
              <Button onClick={reply}>
                <Reply className="h-4 w-4" /> Reply
              </Button>
            )}
          </>
        )
      }
    >
      {q.isLoading ? (
        <SkeletonRows rows={5} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : m ? (
        <div className="space-y-3">
          <div className="text-xs text-dim">
            <p>To: {m.to.map((a) => a.address).join(', ') || '—'}</p>
            {m.cc.length > 0 && <p>Cc: {m.cc.map((a) => a.address).join(', ')}</p>}
          </div>
          {(m.lead || m.customer) && (
            <div className="flex flex-wrap gap-1.5">
              {m.lead && (
                <Link to={`/leads/${m.lead.id}`} className="rounded-lg bg-tint px-2 py-0.5 text-[11.5px] font-extrabold text-accent hover:underline">
                  Lead #{m.lead.leadNo} {m.lead.name}
                </Link>
              )}
              {m.customer && (
                <Link to={`/customers/${m.customer.id}`} className="rounded-lg bg-info-d px-2 py-0.5 text-[11.5px] font-extrabold text-info hover:underline">
                  Customer: {m.customer.name}
                </Link>
              )}
            </div>
          )}
          {m.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {m.attachments.map((a) => (
                <button key={a.index} type="button" onClick={() => getAttachment(a.index, a.filename)} className="inline-flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-xs font-bold hover:text-accent">
                  {busy === a.index ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4 text-faint" />}
                  <span className="max-w-[14rem] truncate">{a.filename}</span>
                  <span className="text-faint">{fmtBytes(a.size)}</span>
                </button>
              ))}
            </div>
          )}
          {m.html ? (
            <>
              {hasRemote && !images && (
                <p className="flex flex-wrap items-center gap-2 rounded-xl bg-s2 px-3 py-2 text-xs text-dim">
                  Pictures from the internet are hidden to protect your privacy.
                  <Button size="sm" variant="secondary" onClick={() => setImages(true)}>
                    Show pictures
                  </Button>
                </p>
              )}
              <iframe title="Email content" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={srcDoc} className="h-[60vh] w-full rounded-xl border border-line bg-white" />
            </>
          ) : (
            <pre className="whitespace-pre-wrap break-words rounded-xl border border-line bg-surface p-4 font-sans text-[13.5px]">{m.text || '(no text)'}</pre>
          )}
        </div>
      ) : null}
    </Sheet>
  )
}

function SendLog() {
  const can = useCan()
  const [page, setPage] = useState(1)
  const [q, setQ] = useState('')
  const [all, setAll] = useState(false)
  const params = { page, q, all: all ? '1' : undefined }
  const list = useQuery({ queryKey: ['mail', 'log', params], queryFn: () => api<Page<LogRow>>(`/mail/log${qs(params)}`), placeholderData: keepPreviousData })
  return (
    <Panel title="Emails sent from the CRM" pad={false}>
      <div className="flex flex-wrap items-end gap-3 px-5 pb-3">
        <Field label="Search subject or recipient" className="min-w-0 flex-1">
          <Input
            value={q}
            onChange={(e) => {
              setQ(e.target.value)
              setPage(1)
            }}
            maxLength={100}
          />
        </Field>
        {can('mail.manage') && <Checkbox checked={all} onChange={(v) => (setAll(v), setPage(1))} label="Everyone’s emails" className="pb-2.5" />}
      </div>
      {list.isLoading ? (
        <div className="p-5">
          <SkeletonRows rows={5} />
        </div>
      ) : list.error ? (
        <div className="p-5">
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        </div>
      ) : !list.data?.data.length ? (
        <Empty title="Nothing sent yet" />
      ) : (
        <ul>
          {list.data.data.map((l) => (
            <li key={l.id} className="border-t border-line px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <b className="min-w-0 flex-1 truncate text-[13.5px]">{l.subject}</b>
                <Badge tone={l.status === 'sent' ? 'ok' : 'bad'}>{l.status === 'sent' ? 'Accepted by server' : 'Failed'}</Badge>
                <Badge>{l.via === 'own' ? 'Own mailbox' : 'Org relay'}</Badge>
              </div>
              <p className="truncate text-xs text-dim">
                To {l.to.join(', ')}
                {all && l.userName ? ` · by ${l.userName}` : ''} · {fmtDateTime(l.createdAt)}
              </p>
              {l.status === 'sent' && l.response && <p className="truncate text-[11px] text-faint">Server: {l.response}</p>}
              {l.error && <p className="text-xs text-bad">{l.error}</p>}
              {l.sentCopy?.startsWith('failed') && <p className="text-[11px] text-warn">Copy to Sent folder {l.sentCopy}</p>}
            </li>
          ))}
        </ul>
      )}
      {list.data && (
        <div className="px-5 pb-4">
          <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={setPage} />
        </div>
      )}
    </Panel>
  )
}

const PRESETS: Record<string, { label: string; smtp: Server; imap: Server }> = {
  gmail: { label: 'Gmail / Google Workspace', smtp: { host: 'smtp.gmail.com', port: 465, security: 'ssl' }, imap: { host: 'imap.gmail.com', port: 993, security: 'ssl' } },
  outlook: { label: 'Outlook / Microsoft 365', smtp: { host: 'smtp.office365.com', port: 587, security: 'starttls' }, imap: { host: 'outlook.office365.com', port: 993, security: 'ssl' } },
  zoho: { label: 'Zoho Mail (India)', smtp: { host: 'smtp.zoho.in', port: 465, security: 'ssl' }, imap: { host: 'imap.zoho.in', port: 993, security: 'ssl' } },
  yahoo: { label: 'Yahoo Mail', smtp: { host: 'smtp.mail.yahoo.com', port: 465, security: 'ssl' }, imap: { host: 'imap.mail.yahoo.com', port: 993, security: 'ssl' } },
}

function ServerFields({ value, onChange, label }: { value: Server; onChange: (s: Server) => void; label: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_100px_150px]">
      <Field label={`${label} server`}>
        <Input value={value.host} onChange={(e) => onChange({ ...value, host: e.target.value.trim() })} placeholder={label === 'SMTP' ? 'smtp.example.com' : 'imap.example.com'} />
      </Field>
      <Field label="Port">
        <Input inputMode="numeric" value={value.port || ''} onChange={(e) => onChange({ ...value, port: Number(e.target.value.replace(/\D/g, '')) })} />
      </Field>
      <Field label="Security">
        <Select value={value.security} onChange={(e) => onChange({ ...value, security: e.target.value as Security })}>
          <option value="ssl">SSL/TLS</option>
          <option value="starttls">STARTTLS</option>
          <option value="none">None</option>
        </Select>
      </Field>
    </div>
  )
}

function TestLine({ name, c }: { name: string; c?: Check | null }) {
  if (!c) return null
  return (
    <p className={cn('flex items-start gap-2 text-xs', c.ok ? 'text-ok' : 'text-bad')}>
      {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" />}
      <span>
        <b>{name}:</b> {c.ok ? 'signed in successfully' : c.error}
      </span>
    </p>
  )
}

function MailboxSettings({ s }: { s: MailStatus }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const a = s.account
  const [f, setF] = useState({
    email: a?.email || '',
    fromName: a?.fromName || '',
    username: a?.username || '',
    password: '',
    smtp: a?.smtp || ({ host: '', port: 465, security: 'ssl' } as Server),
    readInbox: a ? !!a.imap : true,
    imap: a?.imap || ({ host: '', port: 993, security: 'ssl' } as Server),
    signature: a?.signature || '',
    saveToSent: a?.saveToSent || false,
  })
  const [result, setResult] = useState<TestResult | null>(a?.lastTest || null)
  const done = () => qc.invalidateQueries({ queryKey: ['mail'] })
  const save = useMutation({
    mutationFn: () =>
      put<MailStatus & { test: TestResult }>('/mail/me', {
        email: f.email,
        fromName: f.fromName || undefined,
        username: f.username || undefined,
        password: f.password,
        smtp: f.smtp,
        imap: f.readInbox ? f.imap : null,
        signature: f.signature || undefined,
        saveToSent: f.readInbox && f.saveToSent,
      }),
    onSuccess: (r) => {
      setResult(r.test)
      setF((x) => ({ ...x, password: '' }))
      if (r.test.smtp.ok && (!r.test.imap || r.test.imap.ok)) toast.success('Mailbox connected')
      else toast.error('Saved, but the mail server refused the connection — see the details below')
      done()
      qc.invalidateQueries({ queryKey: ['mailbox'] })
    },
    onError: errMsg,
  })
  const test = useMutation({ mutationFn: () => post<TestResult>('/mail/me/test'), onSuccess: setResult, onError: errMsg })
  const remove = useMutation({
    mutationFn: () => del('/mail/me'),
    onSuccess: () => {
      toast.success('Mailbox disconnected')
      setResult(null)
      done()
    },
    onError: errMsg,
  })
  const preset = (k: string) => {
    const p = PRESETS[k]
    if (p) setF((x) => ({ ...x, smtp: p.smtp, imap: p.imap }))
  }
  const valid = /.+@.+\..+/.test(f.email) && f.smtp.host && f.smtp.port && (f.password || s.hasPassword || a) && (!f.readInbox || (f.imap.host && f.imap.port))
  return (
    <Panel title="Your mailbox" actions={<Badge tone={s.connected ? 'ok' : 'neutral'}>{s.connected ? 'Connected' : 'Not connected'}</Badge>}>
      <p className="mb-3 text-[13px] text-dim">Emails you send from the CRM go out from your own address. The password is stored encrypted. For Gmail, Outlook and Zoho with two-step sign-in, create an app password.</p>
      <div className="space-y-3">
        <Field label="Email provider" hint="Fills in the server settings; you can change them.">
          <Select defaultValue="" onChange={(e) => preset(e.target.value)}>
            <option value="">Other / custom</option>
            {Object.entries(PRESETS).map(([k, p]) => (
              <option key={k} value={k}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Email address">
            <Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value.trim() })} />
          </Field>
          <Field label="Your name (shown to recipients)">
            <Input value={f.fromName} onChange={(e) => setF({ ...f, fromName: e.target.value })} maxLength={80} />
          </Field>
          <Field label="Username" hint="Leave empty if it is the email address">
            <Input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value.trim() })} maxLength={160} autoComplete="off" />
          </Field>
          <Field label="Password or app password" hint={s.hasPassword ? 'Saved. Leave empty to keep it.' : undefined}>
            <Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" placeholder={s.hasPassword ? '•••••••• saved' : ''} />
          </Field>
        </div>
        <ServerFields label="SMTP" value={f.smtp} onChange={(smtp) => setF({ ...f, smtp })} />
        <Checkbox checked={f.readInbox} onChange={(v) => setF({ ...f, readInbox: v })} label="Read my inbox here (IMAP)" />
        {f.readInbox && (
          <>
            <ServerFields label="IMAP" value={f.imap} onChange={(imap) => setF({ ...f, imap })} />
            <Checkbox checked={f.saveToSent} onChange={(v) => setF({ ...f, saveToSent: v })} label="Put a copy of emails sent from the CRM in my Sent folder" />
          </>
        )}
        <Field label="Signature">
          <Textarea value={f.signature} onChange={(e) => setF({ ...f, signature: e.target.value })} maxLength={2000} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!valid} loading={save.isPending} onClick={() => save.mutate()}>
            Save and test
          </Button>
          {s.connected && (
            <Button variant="secondary" loading={test.isPending} onClick={() => test.mutate()}>
              Test again
            </Button>
          )}
          {a && (
            <Button variant="ghost" className="text-bad" loading={remove.isPending} onClick={async () => (await confirm({ title: 'Disconnect your mailbox?', body: 'The saved password is deleted. Your email history in the CRM stays.', confirm: 'Disconnect', danger: true })).ok && remove.mutate()}>
              Disconnect
            </Button>
          )}
        </div>
        {result && (
          <div className="space-y-1 rounded-xl bg-s2 px-3 py-2">
            <TestLine name="Sending (SMTP)" c={result.smtp} />
            <TestLine name="Reading (IMAP)" c={result.imap} />
            {result.at && <p className="text-[11px] text-faint">Tested {fmtDateTime(result.at)}</p>}
          </div>
        )}
      </div>
    </Panel>
  )
}

function RelaySettings() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const q = useQuery({ queryKey: ['mail', 'relay'], queryFn: () => get<Relay>('/mail/relay') })
  return (
    <Panel title="Organisation relay" actions={q.data && <Badge tone={q.data.relay?.enabled ? 'ok' : 'neutral'}>{q.data.relay?.enabled ? 'On' : 'Off'}</Badge>}>
      <p className="mb-3 text-[13px] text-dim">People without their own mailbox send through this account. Emails show the organisation address; replies go to the person who sent them.</p>
      {q.isLoading ? <SkeletonRows rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data && <RelayForm r={q.data} onSaved={() => qc.invalidateQueries({ queryKey: ['mail'] })} confirm={confirm} />}
    </Panel>
  )
}

function RelayForm({ r, onSaved, confirm }: { r: Relay; onSaved: () => void; confirm: ReturnType<typeof useConfirm> }) {
  const x = r.relay
  const [f, setF] = useState({ enabled: x?.enabled ?? true, server: { host: x?.host || '', port: x?.port || 587, security: x?.security || ('starttls' as Security) }, username: x?.username || '', password: '', fromEmail: x?.fromEmail || '', fromName: x?.fromName || '' })
  const [result, setResult] = useState<TestResult | null>(x?.lastTest || null)
  const save = useMutation({
    mutationFn: () => put<Relay & { test: TestResult }>('/mail/relay', { enabled: f.enabled, ...f.server, username: f.username || undefined, password: f.password, fromEmail: f.fromEmail, fromName: f.fromName || undefined }),
    onSuccess: (res) => {
      setResult(res.test)
      setF((v) => ({ ...v, password: '' }))
      if (res.test.smtp.ok) toast.success('Relay saved and tested')
      else toast.error('Saved, but the mail server refused the connection — see the details below')
      onSaved()
    },
    onError: errMsg,
  })
  const test = useMutation({ mutationFn: () => post<TestResult>('/mail/relay/test'), onSuccess: setResult, onError: errMsg })
  const remove = useMutation({
    mutationFn: () => del('/mail/relay'),
    onSuccess: () => {
      toast.success('Relay removed')
      setResult(null)
      onSaved()
    },
    onError: errMsg,
  })
  return (
    <div className="space-y-3">
      <Checkbox checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label="Let people without a mailbox send through the relay" />
      <ServerFields label="SMTP" value={f.server} onChange={(server) => setF({ ...f, server })} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Username">
          <Input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value.trim() })} autoComplete="off" />
        </Field>
        <Field label="Password" hint={r.hasPassword ? 'Saved. Leave empty to keep it.' : undefined}>
          <Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" placeholder={r.hasPassword ? '•••••••• saved' : ''} />
        </Field>
        <Field label="From address">
          <Input type="email" value={f.fromEmail} onChange={(e) => setF({ ...f, fromEmail: e.target.value.trim() })} placeholder="crm@yourcompany.com" />
        </Field>
        <Field label="From name">
          <Input value={f.fromName} onChange={(e) => setF({ ...f, fromName: e.target.value })} maxLength={80} />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!f.server.host || !f.fromEmail || (!f.password && !r.hasPassword)} loading={save.isPending} onClick={() => save.mutate()}>
          Save and test
        </Button>
        {x && r.hasPassword && (
          <Button variant="secondary" loading={test.isPending} onClick={() => test.mutate()}>
            Test again
          </Button>
        )}
        {x && (
          <Button variant="ghost" className="text-bad" loading={remove.isPending} onClick={async () => (await confirm({ title: 'Remove the organisation relay?', body: 'People without their own mailbox will not be able to send email.', confirm: 'Remove', danger: true })).ok && remove.mutate()}>
            Remove
          </Button>
        )}
      </div>
      {result && (
        <div className="rounded-xl bg-s2 px-3 py-2">
          <TestLine name="Relay (SMTP)" c={result.smtp} />
        </div>
      )}
    </div>
  )
}

function Compose({ draft, status, onClose }: { draft: Draft; status: MailStatus; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ to: draft.to || '', cc: '', bcc: '', subject: draft.subject || '', text: draft.text || '' })
  const [showCc, setShowCc] = useState(false)
  const [files, setFiles] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const send = useMutation({
    mutationFn: () => post<LogRow>('/mail/send', { to: emails(f.to), cc: emails(f.cc), bcc: emails(f.bcc), subject: f.subject, text: f.text, fileIds: files.map((x) => x.id) }),
    onSuccess: () => {
      toast.success('The mail server accepted your email')
      qc.invalidateQueries({ queryKey: ['mail'] })
      qc.invalidateQueries({ queryKey: ['mailbox', 'sent'] })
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
