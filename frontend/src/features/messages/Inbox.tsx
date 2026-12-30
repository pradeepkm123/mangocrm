import { useEffect, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, FileText, MessageSquarePlus, PackageX, Paperclip, Search, Send, X } from 'lucide-react'
import { cn, fmtDate, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'

/**
 * One inbox for the three kinds of reader (backend modules/conversations): staff in Messages, a
 * partner in the portal's Messages, an end customer on their pages. Each passes a Source with its own
 * calls; the server decides whom each may write to and lists only those.
 */
export type PartyKind = 'company' | 'vendor' | 'distributor' | 'dealer' | 'customer' | 'partner'
export type Ref = { kind: 'TradeTransfer' | 'WarrantyClaim' | 'ServiceRequest'; id: string; number: string }
export type FileView = { id: string; name: string; url: string; mime: string; size?: number }
export type Report = { kind: 'shortage' | 'damage'; serials: string[] }
export type Row = {
  id: string; kind: string; with: { kind: PartyKind; name: string }; subject: string; ref: Ref | null
  lastMessageAt: string; lastText: string; lastBy: string; messages: number; unread: number
}
export type Msg = { id: string; at: string; text: string; mine: boolean; ours: boolean; by: string; files: FileView[]; report: Report | null }
export type Thread = Row & { canWrite: boolean; items: Msg[] }
export type Contact = { kind: 'company' | 'partner' | 'customer'; id: string | null; name: string; partnerKind: string | null }
export type To = { kind: 'company' } | { kind: 'partner'; id: string } | { kind: 'customer'; id: string }
export type StartBody = { to: To; subject?: string; ref?: { kind: Ref['kind']; id: string }; text: string; fileIds?: string[]; report?: Report }

export type Source = {
  /** Query key base: staff and portal under 'conversations', so a realtime change refreshes them. */
  key: unknown[]
  list: (q: { q?: string; with?: string }) => Promise<{ items: Row[]; unread: number }>
  open: (id: string) => Promise<Thread>
  send: (id: string, body: { text: string; fileIds?: string[] }) => Promise<Thread>
  start: (body: StartBody) => Promise<Thread>
  contacts: (q: string) => Promise<Contact[]>
  upload: (file: File) => Promise<FileView>
  /** Staff: whom to show (vendors, partners, customers). */
  filters?: { value: string; label: string }[]
  /** Who may write here (a portal role may only read). */
  canWrite?: boolean
  /** Poll when there is no realtime connection (the customer's pages). */
  poll?: number
}

export const KIND_LABEL: Record<PartyKind, string> = { company: 'Company', vendor: 'Vendor', distributor: 'Distributor', dealer: 'Dealer', customer: 'Customer', partner: 'Partner' }
const KIND_TONE: Record<PartyKind, 'neutral' | 'ok' | 'info' | 'accent' | 'warn'> = { company: 'accent', vendor: 'warn', distributor: 'info', dealer: 'ok', customer: 'neutral', partner: 'neutral' }
const REF_LABEL: Record<Ref['kind'], string> = { TradeTransfer: 'Shipment', WarrantyClaim: 'Warranty claim', ServiceRequest: 'Service request' }
const REPORT_LABEL = { shortage: 'Shortage reported', damage: 'Damage reported' }
const FILE_TYPES = 'image/jpeg,image/png,image/webp,application/pdf'
const fail = (e: unknown) => toast.error((e as Error).message)

const when = (d: string) => {
  const t = new Date(d)
  const today = new Date()
  return t.toDateString() === today.toDateString() ? t.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }) : fmtDate(d)
}
const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?'

export function Inbox({ source, selected, onSelect, empty, toolbar }: {
  source: Source; selected: string | null; onSelect: (id: string | null) => void
  /** What to say when there is nothing yet. */
  empty?: ReactNode
  toolbar?: ReactNode
}) {
  const [q, setQ] = useState('')
  const [withWho, setWith] = useState(source.filters?.[0]?.value ?? '')
  const [composing, setComposing] = useState(false)
  const list = useQuery({
    queryKey: [...source.key, 'list', q, withWho],
    queryFn: () => source.list({ q: q || undefined, with: withWho || undefined }),
    placeholderData: keepPreviousData, refetchInterval: source.poll,
  })
  const items = list.data?.items || []
  const writable = source.canWrite !== false

  return (
    <div className="grid min-h-[60vh] overflow-hidden rounded-panel border border-card-line bg-surface shadow-panel md:grid-cols-[320px_1fr]">
      <aside className={cn('flex min-h-0 flex-col border-line md:border-r', selected && 'hidden md:flex')}>
        <div className="space-y-2 border-b border-line p-3">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search conversations" className="pl-8" />
            </div>
            {writable && <Button size="sm" onClick={() => setComposing(true)} aria-label="New conversation"><MessageSquarePlus className="h-4 w-4" /> New</Button>}
          </div>
          {source.filters && source.filters.length > 1 && (
            <Segmented label="Show" value={withWho} onChange={setWith} options={source.filters} className="w-full [&>*]:flex-1" />
          )}
          {toolbar}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {list.isLoading ? <div className="p-3"><SkeletonRows rows={5} /></div>
            : list.error ? <div className="p-3"><ErrorState error={list.error} onRetry={() => list.refetch()} /></div>
            : !items.length ? (empty ?? <Empty title={q ? 'Nothing matches' : 'No conversations yet'}>{writable && !q ? 'Start one with New.' : null}</Empty>)
            : (
              <ul>
                {items.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => onSelect(c.id)} className={cn('flex w-full gap-3 border-b border-line px-3 py-3 text-left hover:bg-hover', selected === c.id && 'bg-tint')}>
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-s2 text-[12px] font-extrabold text-dim">{initials(c.with.name)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className={cn('min-w-0 flex-1 truncate text-[13.5px]', c.unread ? 'font-extrabold' : 'font-bold')}>{c.with.name}</span>
                          <span className="shrink-0 text-[11px] text-faint">{when(c.lastMessageAt)}</span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-dim">
                          <Badge tone={KIND_TONE[c.with.kind]} className="px-1.5 py-0 text-[10.5px]">{KIND_LABEL[c.with.kind]}</Badge>
                          <span className="truncate">{c.ref ? `${REF_LABEL[c.ref.kind]} ${c.ref.number}` : c.subject || 'General'}</span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-2">
                          <span className={cn('min-w-0 flex-1 truncate text-[12.5px]', c.unread ? 'text-fg' : 'text-faint')}>{c.lastText}</span>
                          {c.unread > 0 && <span className="shrink-0 rounded-full bg-accent px-1.5 text-[10.5px] font-bold text-accent-fg" aria-label={`${c.unread} unread`}>{c.unread}</span>}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </div>
      </aside>
      <section className={cn('flex min-h-0 flex-col', !selected && 'hidden md:flex')}>
        {selected ? <ThreadView key={selected} source={source} id={selected} onBack={() => onSelect(null)} />
          : <div className="grid flex-1 place-items-center p-6"><Empty title="Choose a conversation">Messages with each party stay in one place, with their files.</Empty></div>}
      </section>
      {composing && <Compose source={source} onClose={() => setComposing(false)} onStarted={(t) => { setComposing(false); onSelect(t.id) }} />}
    </div>
  )
}

function ThreadView({ source, id, onBack }: { source: Source; id: string; onBack: () => void }) {
  const qc = useQueryClient()
  const t = useQuery({ queryKey: [...source.key, 'thread', id], queryFn: () => source.open(id), refetchInterval: source.poll })
  const end = useRef<HTMLDivElement>(null)
  const count = t.data?.items.length || 0
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [count])
  // Reading marks it read: the list and the badge follow.
  useEffect(() => { if (t.data) qc.invalidateQueries({ queryKey: [...source.key, 'list'] }); qc.invalidateQueries({ queryKey: [...source.key, 'unread'] }) }, [t.dataUpdatedAt])
  const send = useMutation({
    mutationFn: (b: { text: string; fileIds?: string[] }) => source.send(id, b),
    onSuccess: (data) => { qc.setQueryData([...source.key, 'thread', id], data); qc.invalidateQueries({ queryKey: [...source.key, 'list'] }) },
    onError: fail,
  })
  if (t.isLoading) return <div className="p-4"><SkeletonRows rows={6} /></div>
  if (t.error || !t.data) return <div className="p-4"><ErrorState error={t.error} onRetry={() => t.refetch()} /></div>
  const c = t.data
  return (
    <>
      <header className="flex items-center gap-3 border-b border-line px-4 py-3">
        <button type="button" onClick={onBack} className="-ml-1 rounded-lg p-1 text-dim hover:bg-hover md:hidden" aria-label="Back to conversations"><ArrowLeft className="h-5 w-5" /></button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[15px] font-extrabold">{c.with.name}</h2>
            <Badge tone={KIND_TONE[c.with.kind]}>{KIND_LABEL[c.with.kind]}</Badge>
          </div>
          <p className="truncate text-[12px] text-dim">{c.ref ? `${REF_LABEL[c.ref.kind]} ${c.ref.number}` : c.subject || 'General'}</p>
        </div>
      </header>
      <div className="min-h-[280px] flex-1 space-y-3 overflow-y-auto bg-s2/50 px-4 py-4" aria-live="polite">
        {c.items.map((m) => <Bubble key={m.id} m={m} />)}
        <div ref={end} />
      </div>
      {source.canWrite === false ? <p className="border-t border-line px-4 py-3 text-[12.5px] text-dim">Your role lets you read messages, not write them.</p>
        : c.canWrite ? <Composer source={source} busy={send.isPending} onSend={(b) => send.mutateAsync(b)} />
        : <p className="border-t border-line px-4 py-3 text-[12.5px] text-dim">This conversation is closed: the link between you ended or the account was switched off. It stays here to read.</p>}
    </>
  )
}

function Bubble({ m }: { m: Msg }) {
  return (
    <div className={cn('flex', m.ours ? 'justify-end' : 'justify-start')}>
      <div className={cn('max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[13.5px] shadow-sm sm:max-w-[70%]', m.ours ? 'rounded-br-md bg-accent text-accent-fg' : 'rounded-bl-md border border-line bg-surface')}>
        <p className={cn('mb-0.5 text-[11px] font-bold', m.ours ? 'text-accent-fg/80' : 'text-dim')}>{m.mine ? 'You' : m.by}</p>
        {m.report && (
          <p className={cn('mb-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-bold', m.ours ? 'bg-white/20' : 'bg-bad-d text-bad')}>
            <PackageX className="h-3.5 w-3.5" /> {REPORT_LABEL[m.report.kind]}{m.report.serials.length ? `: ${m.report.serials.join(', ')}` : ''}
          </p>
        )}
        <p className="whitespace-pre-wrap break-words">{m.text}</p>
        {m.files.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {m.files.map((f) => (
              <a key={f.id} href={f.url} target="_blank" rel="noreferrer" className={cn('flex max-w-[200px] items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] font-bold underline-offset-2 hover:underline', m.ours ? 'bg-white/15' : 'bg-s2')}>
                {f.mime.startsWith('image/') ? <img src={f.url} alt="" className="h-10 w-10 rounded object-cover" /> : <FileText className="h-4 w-4 shrink-0" />}
                <span className="truncate">{f.name}</span>
              </a>
            ))}
          </div>
        )}
        <p className={cn('mt-1 text-right text-[10.5px]', m.ours ? 'text-accent-fg/70' : 'text-faint')}>{fmtDateTime(m.at)}</p>
      </div>
    </div>
  )
}

/** Files picked for a message: uploaded as they are chosen, up to 5. */
function useAttachments(source: Source) {
  const [files, setFiles] = useState<FileView[]>([])
  const [uploading, setUploading] = useState(false)
  const pick = async (list: FileList | null) => {
    if (!list?.length) return
    const room = 5 - files.length
    if (room <= 0) return toast.error('Attach up to 5 files')
    setUploading(true)
    try {
      for (const f of Array.from(list).slice(0, room)) {
        if (!FILE_TYPES.split(',').includes(f.type)) { toast.error(`${f.name}: attach a photo (JPG, PNG, WebP) or a PDF`); continue }
        if (f.size > 10 * 1024 * 1024) { toast.error(`${f.name} is over 10 MB`); continue }
        const up = await source.upload(f)
        setFiles((x) => [...x, up])
      }
    } catch (e) { fail(e) } finally { setUploading(false) }
  }
  return { files, uploading, pick, remove: (id: string) => setFiles((x) => x.filter((f) => f.id !== id)), clear: () => setFiles([]) }
}

function Attachments({ a }: { a: ReturnType<typeof useAttachments> }) {
  if (!a.files.length) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {a.files.map((f) => (
        <span key={f.id} className="inline-flex max-w-[220px] items-center gap-1 rounded-lg bg-s2 px-2 py-1 text-[12px] font-bold">
          <span className="truncate">{f.name}</span>
          <button type="button" onClick={() => a.remove(f.id)} aria-label={`Remove ${f.name}`} className="text-faint hover:text-fg"><X className="h-3.5 w-3.5" /></button>
        </span>
      ))}
    </div>
  )
}

function AttachButton({ a }: { a: ReturnType<typeof useAttachments> }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input ref={input} type="file" accept={FILE_TYPES} multiple hidden onChange={(e) => { a.pick(e.target.files); e.target.value = '' }} />
      <Button type="button" variant="ghost" size="icon" onClick={() => input.current?.click()} loading={a.uploading} aria-label="Attach a photo or PDF"><Paperclip className="h-4 w-4" /></Button>
    </>
  )
}

function Composer({ source, busy, onSend }: { source: Source; busy: boolean; onSend: (b: { text: string; fileIds?: string[] }) => Promise<unknown> }) {
  const [text, setText] = useState('')
  const a = useAttachments(source)
  const go = async () => {
    if (!text.trim() || busy || a.uploading) return
    await onSend({ text: text.trim(), fileIds: a.files.map((f) => f.id) }).then(() => { setText(''); a.clear() }).catch(() => {})
  }
  return (
    <div className="space-y-2 border-t border-line p-3">
      <Attachments a={a} />
      <div className="flex items-end gap-2">
        <AttachButton a={a} />
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={4000} placeholder="Write a message" aria-label="Message"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go() } }} className="max-h-40 min-h-[40px] flex-1 resize-y" />
        <Button onClick={go} loading={busy} disabled={!text.trim() || a.uploading} aria-label="Send"><Send className="h-4 w-4" /></Button>
      </div>
    </div>
  )
}

/** A new conversation: whom (only those this reader may write to), a subject, the first message. */
function Compose({ source, onClose, onStarted }: { source: Source; onClose: () => void; onStarted: (t: Thread) => void }) {
  const qc = useQueryClient()
  const [q, setQ] = useState('')
  const [to, setTo] = useState<Contact | null>(null)
  const [subject, setSubject] = useState('')
  const [text, setText] = useState('')
  const a = useAttachments(source)
  const contacts = useQuery({ queryKey: [...source.key, 'contacts', q], queryFn: () => source.contacts(q), placeholderData: keepPreviousData })
  const start = useMutation({
    mutationFn: () => source.start({ to: to!.kind === 'company' ? { kind: 'company' } : { kind: to!.kind, id: to!.id! } as To, subject: subject.trim() || undefined, text: text.trim(), fileIds: a.files.map((f) => f.id) }),
    onSuccess: (t) => { qc.invalidateQueries({ queryKey: [...source.key, 'list'] }); onStarted(t) },
    onError: fail,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="New conversation" description="You can write to those you work with: the list shows only them."
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={() => start.mutate()} loading={start.isPending} disabled={!to || !text.trim() || a.uploading}>Send</Button>
      </>}>
      <div className="space-y-3">
        {to ? (
          <div className="flex items-center gap-2 rounded-xl border border-line px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-bold">{to.name}</span>
            <Badge>{to.kind === 'company' ? 'Company' : to.kind === 'customer' ? 'Customer' : KIND_LABEL[(to.partnerKind as PartyKind) || 'partner']}</Badge>
            <button type="button" onClick={() => setTo(null)} className="text-[12px] font-bold text-accent">Change</button>
          </div>
        ) : (
          <Field label="To">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" autoFocus />
            <ul className="mt-2 max-h-56 overflow-y-auto rounded-xl border border-line">
              {contacts.isLoading ? <li className="p-3"><SkeletonRows rows={3} /></li>
                : !contacts.data?.length ? <li className="p-3 text-[12.5px] text-dim">{q ? 'No one by that name you can write to.' : 'No one to write to yet.'}</li>
                : contacts.data.map((c) => (
                  <li key={`${c.kind}:${c.id}`}>
                    <button type="button" onClick={() => setTo(c)} className="flex w-full items-center gap-2 border-b border-line px-3 py-2 text-left last:border-0 hover:bg-hover">
                      <span className="min-w-0 flex-1 truncate text-[13px] font-bold">{c.name}</span>
                      <span className="text-[11.5px] text-dim">{c.kind === 'company' ? 'Company' : c.kind === 'customer' ? 'Customer' : KIND_LABEL[(c.partnerKind as PartyKind) || 'partner']}</span>
                    </button>
                  </li>
                ))}
            </ul>
          </Field>
        )}
        <Field label="Subject" hint="Optional. One conversation per subject with each party.">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={160} placeholder="General" />
        </Field>
        <Field label="Message">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={4000} />
        </Field>
        <div className="flex items-center gap-2"><AttachButton a={a} /><span className="text-[12px] text-dim">Photos or PDFs, up to 5</span></div>
        <Attachments a={a} />
      </div>
    </Dialog>
  )
}

/**
 * About one record: opens (or starts) the conversation with the other side about it. `report` asks
 * for a shortage or damage report of a shipment the reader bought, with the serial numbers on it.
 */
export function MessageAbout({ source, open, onClose, to, toName, refTo, serials, report, onDone }: {
  source: Source; open: boolean; onClose: () => void; to: To; toName: string
  refTo: { kind: Ref['kind']; id: string; number: string }
  /** The shipment's serial numbers, for a report. */
  serials?: string[]
  report?: boolean
  onDone: (t: Thread) => void
}) {
  const qc = useQueryClient()
  const [text, setText] = useState('')
  const [kind, setKind] = useState<Report['kind']>('shortage')
  const [picked, setPicked] = useState<string[]>([])
  const a = useAttachments(source)
  const start = useMutation({
    mutationFn: () => source.start({ to, ref: { kind: refTo.kind, id: refTo.id }, text: text.trim(), fileIds: a.files.map((f) => f.id), ...(report ? { report: { kind, serials: picked } } : {}) }),
    onSuccess: (t) => { qc.invalidateQueries({ queryKey: source.key }); toast.success(report ? `Sent to ${toName}` : 'Message sent'); onDone(t) },
    onError: fail,
  })
  const toggle = (s: string) => setPicked((x) => (x.includes(s) ? x.filter((y) => y !== s) : [...x, s]))
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={report ? `Report a problem with ${refTo.number}` : `Message ${toName} about ${refTo.number}`}
      description={report ? `It goes to ${toName}, who supplied it, in your conversation about this shipment. Put it right with a return or a credit note once agreed.` : undefined}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={() => start.mutate()} loading={start.isPending} disabled={!text.trim() || a.uploading || (report && serials?.length ? !picked.length : false)}>Send</Button>
      </>}>
      <div className="space-y-3">
        {report && (
          <>
            <Segmented label="What is wrong" value={kind} onChange={setKind} options={[{ value: 'shortage', label: 'Short (missing)' }, { value: 'damage', label: 'Damaged' }]} />
            {serials && serials.length > 0 && (
              <Field label={kind === 'shortage' ? 'Which serial numbers did not arrive?' : 'Which serial numbers are damaged?'}>
                <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto">
                  {serials.map((s) => (
                    <button key={s} type="button" onClick={() => toggle(s)} aria-pressed={picked.includes(s)}
                      className={cn('rounded-lg border px-2 py-1 font-mono text-[12px] font-bold', picked.includes(s) ? 'border-bad bg-bad-d text-bad' : 'border-line text-dim hover:bg-hover')}>{s}</button>
                  ))}
                </div>
              </Field>
            )}
          </>
        )}
        <Field label={report ? 'What you found' : 'Message'}>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={4000} placeholder={report ? (kind === 'shortage' ? 'e.g. The box had 4 cameras, not 5.' : 'e.g. The screen of one camera is cracked.') : undefined} />
        </Field>
        <div className="flex items-center gap-2"><AttachButton a={a} /><span className="text-[12px] text-dim">{report ? 'Photos of the box and the goods help' : 'Photos or PDFs, up to 5'}</span></div>
        <Attachments a={a} />
      </div>
    </Dialog>
  )
}
