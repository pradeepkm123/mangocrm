import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as Pop from '@radix-ui/react-popover'
import { toast } from 'sonner'
import {
  AlertCircle, ArrowLeft, Check, CheckCheck, Clock, Download, FileText, Loader2, Lock, MapPin, Paperclip, RefreshCw, Reply, Send, Tag, UserPlus, Users, X, Zap, LayoutTemplate, Ban,
  MoreHorizontal, Smile, MailWarning, ExternalLink, CircleCheck, RotateCcw, Phone, Wrench, Inbox, Contact, History, ChevronRight,
} from 'lucide-react'
import { ApiError, get, patch, post, qs } from '@/lib/api'
import type { Customer } from '@/lib/types'
import { uploadFile, uploadPhoto, fmtBytes } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { Menu, MenuCheck, MenuContent, MenuItem, MenuLabel, MenuSep, MenuTrigger } from '@/components/ui/menu'
import { Tip } from '@/components/ui/tooltip'
import { VoiceRecorder } from '@/components/media'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { errMsg } from '../shared'
import { useCustomerSheet } from '../customers/customer-sheet-store'
import {
  contactName, dayKey, dayLabel, fillTemplate, fmtPhone, numberName, timeOnly, useLabels, useQuickReplies, withName,
  type Person, type Template, type TemplateList, type Thread, type ThreadPage, type WaMsg, type WaStatus,
} from './api'

const ServiceForm = lazy(() => import('../services/ServiceForm').then((m) => ({ default: m.ServiceForm })))

const MEDIA_ACCEPT = 'image/jpeg,image/png,video/mp4,audio/mpeg,audio/ogg,audio/aac,audio/mp4,application/pdf,.docx,.xlsx,.csv,.txt'
/** Voice-note formats WhatsApp accepts (OGG must be Opus), in order of preference. WebM is not accepted. */
const VOICE_TYPES = ['audio/ogg;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/aac']
const EMOJI = [
  '😀', '😂', '😊', '🙂', '😉', '😍', '🤩', '😎', '🤔', '😅', '😇', '😢', '😮', '🙏', '👍', '👎',
  '👌', '👏', '🙌', '💪', '🤝', '👋', '✌️', '👉', '❤️', '💯', '🔥', '✨', '⭐', '🎉', '🎁', '✅',
  '❌', '⚠️', '📞', '📍', '📅', '⏰', '🚚', '🛠️', '💰', '🧾', '📷', '📄', '🏠', '☕', '🌞', '🌙',
]

/** Re-renders every `ms` so time-based labels (the reply window) stay current. */
function useNow(ms = 60_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(t)
  }, [ms])
  return now
}

/**
 * One WhatsApp chat: header (window, assignment, labels, close), messages and the composer.
 * `embedded` is the compact version inside a lead panel: no back button and no "mark as unread"
 * (which leaves the chat), plus a link to the chat in the inbox.
 */
export function Conversation({ id, status, onBack, onSetup, embedded = false }: { id: string; status: WaStatus; onBack: () => void; onSetup?: () => void; embedded?: boolean }) {
  const qc = useQueryClient()
  const page = useQuery({ queryKey: ['whatsapp', 'thread', id], queryFn: () => get<ThreadPage>(`/whatsapp/threads/${id}`) })
  const [older, setOlder] = useState<WaMsg[]>([])
  const [olderMore, setOlderMore] = useState<boolean | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [replyTo, setReplyTo] = useState<WaMsg | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['whatsapp', 'thread', id] })
    qc.invalidateQueries({ queryKey: ['whatsapp', 'threads'] })
  }

  const thread = page.data?.thread
  const messages = useMemo(() => {
    const seen = new Set<string>()
    return [...older, ...(page.data?.messages || [])].filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)))
  }, [older, page.data?.messages])
  const lastId = messages[messages.length - 1]?.id

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [lastId])

  const unread = thread?.unread || 0
  useEffect(() => {
    if (!unread) return
    post(`/whatsapp/threads/${id}/read`)
      .then(() => qc.invalidateQueries({ queryKey: ['whatsapp', 'threads'] }))
      .catch(() => undefined)
  }, [unread, id, qc])

  const loadOlder = async () => {
    if (!messages.length) return
    setLoadingOlder(true)
    try {
      const r = await get<ThreadPage>(`/whatsapp/threads/${id}${qs({ before: messages[0].id })}`)
      const el = scroller.current
      const before = el ? el.scrollHeight - el.scrollTop : 0
      setOlder((o) => [...r.messages, ...o])
      setOlderMore(r.more)
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - before
      })
    } catch (e) {
      errMsg(e)
    } finally {
      setLoadingOlder(false)
    }
  }

  const retry = useMutation({ mutationFn: (mid: string) => post(`/whatsapp/messages/${mid}/retry`), onSuccess: () => toast.success('Sent'), onError: errMsg, onSettled: refresh })
  const fetchMedia = useMutation({ mutationFn: (mid: string) => post(`/whatsapp/messages/${mid}/fetch-media`), onSuccess: refresh, onError: errMsg })

  if (page.isLoading) return <div className="p-5"><SkeletonRows rows={6} /></div>
  if (page.error) return <div className="p-5"><ErrorState error={page.error} onRetry={() => page.refetch()} /></div>
  if (!thread) return null
  const hasMore = olderMore ?? page.data!.more

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ThreadHeader thread={thread} status={status} onBack={onBack} onChanged={refresh} embedded={embedded} />
      <ThreadBanners thread={thread} status={status} onSetup={onSetup} />
      <div ref={scroller} className="scrollbar-thin min-h-0 flex-1 space-y-2 overflow-y-auto bg-bg/60 px-3 py-4 md:px-5" aria-live="polite">
        {hasMore && (
          <div className="text-center">
            <Button size="sm" variant="secondary" loading={loadingOlder} onClick={loadOlder}>
              Load earlier messages
            </Button>
          </div>
        )}
        {!messages.length && <Empty title="No messages yet">Start the conversation with an approved template.</Empty>}
        {messages.map((m, i) => {
          const at = m.at || m.createdAt
          const prev = messages[i - 1]
          const newDay = !prev || dayKey(prev.at || prev.createdAt) !== dayKey(at)
          return (
            <Fragment key={m.id}>
              {newDay && (
                <div role="separator" aria-label={dayLabel(at)} className="flex items-center gap-3 py-1 text-[11px] font-bold text-faint">
                  <span className="h-px flex-1 bg-line" />
                  {dayLabel(at)}
                  <span className="h-px flex-1 bg-line" />
                </div>
              )}
              <Bubble
                m={m}
                canSend={status.can.send && !thread.sample}
                onReply={() => setReplyTo(m)}
                onRetry={() => retry.mutate(m.id)}
                retrying={retry.isPending && retry.variables === m.id}
                onFetch={() => fetchMedia.mutate(m.id)}
                fetching={fetchMedia.isPending && fetchMedia.variables === m.id}
              />
            </Fragment>
          )
        })}
      </div>
      {status.can.send ? (
        <Composer thread={thread} status={status} replyTo={replyTo} clearReply={() => setReplyTo(null)} onSent={refresh} />
      ) : (
        <p className="border-t border-line px-5 py-3 text-xs text-dim">You can read this chat. Replying needs the “Send WhatsApp messages” permission.</p>
      )}
    </div>
  )
}

function ThreadHeader({ thread, status, onBack, onChanged, embedded }: { thread: Thread; status: WaStatus; onBack: () => void; onChanged: () => void; embedded?: boolean }) {
  const me = useAuth((s) => s.profile?.user.id)
  // "New service ticket for this number": services.create on a plan with the service desk.
  const canTicket = useAuth((s) => allowed(s.profile, { perm: 'services.create', feature: 'service' }))
  const [ticket, setTicket] = useState(false)
  const [ticketCustomer, setTicketCustomer] = useState<Customer | null>(null)
  const openTicket = async () => {
    // A chat linked to a customer opens the form with that customer; otherwise with a new customer for this number.
    if (thread.customer) {
      try {
        setTicketCustomer(await get<Customer>(`/customers/${thread.customer.id}`))
      } catch {
        setTicketCustomer(null)
      }
    } else setTicketCustomer(null)
    setTicket(true)
  }
  const labels = useLabels()
  const [peopleOn, setPeopleOn] = useState(false)
  const people = useQuery({
    queryKey: ['whatsapp', 'people', thread.numberId],
    queryFn: () => get<Person[]>(`/whatsapp/people${qs({ numberId: thread.numberId })}`),
    enabled: peopleOn && status.can.manage,
    staleTime: 60_000,
  })
  const [leadOpen, setLeadOpen] = useState(false)
  const [contact, setContact] = useState(false)
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) => patch<Thread>(`/whatsapp/threads/${thread.id}`, body),
    onSuccess: onChanged,
    onError: errMsg,
  })
  const navigate = useNavigate()
  const markUnread = useMutation({
    mutationFn: () => post(`/whatsapp/threads/${thread.id}/unread`),
    onSuccess: () => {
      toast.success('Marked as unread')
      onBack() // leave the chat, otherwise opening it marks it read again
      onChanged()
    },
    onError: errMsg,
  })
  const mine = thread.assignee?.id === me
  const tLabels = (labels.data || []).filter((l) => thread.labelIds.includes(l.id))
  const toggleStatus = () => update.mutate({ status: thread.status === 'open' ? 'closed' : 'open' })

  return (
    <div className="border-b border-line px-3 py-3 md:px-5">
      <div className="flex items-center gap-3">
        {!embedded && (
          <Button variant="ghost" size="icon" className="md:hidden" onClick={onBack} aria-label="Back to chats">
            <ArrowLeft className="h-5 w-5" />
          </Button>
        )}
        {/* Tap the contact for its details and actions. */}
        <button type="button" onClick={() => setContact(true)} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left hover:bg-hover">
          <Avatar name={thread.title} />
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[15px]">{thread.title}</b>
            <span className="block truncate text-xs text-dim">
              {fmtPhone(thread.phone)} · {numberName(thread.number)}
            </span>
          </span>
        </button>
        <WindowPill thread={thread} />
        {status.can.send && (
          <Button size="sm" variant={thread.status === 'open' ? 'secondary' : 'soft'} loading={update.isPending && 'status' in (update.variables || {})} onClick={toggleStatus}>
            {thread.status === 'open' ? 'Close chat' : 'Reopen'}
          </Button>
        )}
        <Menu>
          <MenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="More chat actions">
              <MoreHorizontal className="h-5 w-5" />
            </Button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem onSelect={() => setContact(true)}>
              <Contact className="h-4 w-4 text-faint" /> Contact details
            </MenuItem>
            {embedded ? (
              <MenuItem onSelect={() => navigate(`/whatsapp?t=${thread.id}`)}>
                <Inbox className="h-4 w-4 text-faint" /> Open in WhatsApp inbox
              </MenuItem>
            ) : (
              <MenuItem onSelect={() => markUnread.mutate()} disabled={markUnread.isPending}>
                <MailWarning className="h-4 w-4 text-faint" /> Mark as unread
              </MenuItem>
            )}
            <MenuItem onSelect={() => { window.location.href = `tel:+${thread.phone}` }}>
              <Phone className="h-4 w-4 text-faint" /> Call {fmtPhone(thread.phone)}
            </MenuItem>
            {canTicket && (
              <MenuItem onSelect={openTicket}>
                <Wrench className="h-4 w-4 text-faint" /> New service ticket for this number
              </MenuItem>
            )}
            {status.can.send && (
              <MenuItem onSelect={toggleStatus}>
                {thread.status === 'open' ? <CircleCheck className="h-4 w-4 text-faint" /> : <RotateCcw className="h-4 w-4 text-faint" />}
                {thread.status === 'open' ? 'Close chat' : 'Reopen chat'}
              </MenuItem>
            )}
            {(thread.lead || thread.customer) && <MenuSep />}
            {thread.lead && (
              <MenuItem onSelect={() => navigate(`/leads/${thread.lead!.id}`)}>
                <ExternalLink className="h-4 w-4 text-faint" /> Open lead{thread.lead.leadNo ? ` #${thread.lead.leadNo}` : ''}
              </MenuItem>
            )}
            {thread.customer && (
              <MenuItem onSelect={() => navigate(`/customers/${thread.customer!.id}`)}>
                <ExternalLink className="h-4 w-4 text-faint" /> Open customer{thread.customer.name ? ` ${thread.customer.name}` : ''}
              </MenuItem>
            )}
          </MenuContent>
        </Menu>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {thread.status === 'closed' && <Badge>Closed</Badge>}
        {thread.lead && (
          <Link to={`/leads/${thread.lead.id}`} className="rounded-lg bg-tint px-2 py-0.5 text-[11.5px] font-extrabold text-accent hover:underline">
            Lead {thread.lead.leadNo ? `#${thread.lead.leadNo}` : ''} {thread.lead.stage ? `· ${thread.lead.stage}` : ''}
          </Link>
        )}
        {thread.customer && (
          <Link to={`/customers/${thread.customer.id}`} className="rounded-lg bg-info-d px-2 py-0.5 text-[11.5px] font-extrabold text-info hover:underline">
            Customer{thread.customer.name ? `: ${thread.customer.name}` : ''}
          </Link>
        )}
        {tLabels.map((l) => (
          <Badge key={l.id} color={l.color}>
            {l.name}
          </Badge>
        ))}
        <span className="flex-1" />
        {status.can.send && (
          <Menu onOpenChange={(o) => o && setPeopleOn(true)}>
            <MenuTrigger asChild>
              <Button size="sm" variant="ghost">
                <Users className="h-4 w-4" /> {thread.assignee ? (mine ? 'You' : thread.assignee.name || 'Assigned') : 'Unassigned'}
              </Button>
            </MenuTrigger>
            <MenuContent>
              <MenuLabel>Assign chat</MenuLabel>
              {!mine && <MenuItem onSelect={() => update.mutate({ assigneeId: me })}>Assign to me</MenuItem>}
              {thread.assignee && (status.can.manage || mine) && <MenuItem onSelect={() => update.mutate({ assigneeId: null })}>Unassign</MenuItem>}
              {status.can.manage && (
                <>
                  <MenuSep />
                  {people.isLoading && <p className="px-3 py-2 text-xs text-faint">Loading people…</p>}
                  {people.data
                    ?.filter((p) => p.id !== me)
                    .map((p) => (
                      <MenuItem key={p.id} onSelect={() => update.mutate({ assigneeId: p.id })} disabled={p.id === thread.assignee?.id}>
                        {p.name}
                        {p.role && <span className="text-xs text-faint">{p.role}</span>}
                      </MenuItem>
                    ))}
                  {people.data && people.data.filter((p) => p.id !== me).length === 0 && <p className="px-3 py-2 text-xs text-faint">Nobody else can see this number.</p>}
                </>
              )}
            </MenuContent>
          </Menu>
        )}
        {status.can.send && (
          <Menu>
            <MenuTrigger asChild>
              <Button size="sm" variant="ghost">
                <Tag className="h-4 w-4" /> Labels
              </Button>
            </MenuTrigger>
            <MenuContent>
              {(labels.data || []).length === 0 && <p className="px-3 py-2 text-xs text-faint">No labels yet{status.can.manage ? ' — add them in WhatsApp settings.' : '.'}</p>}
              {(labels.data || []).map((l) => (
                <MenuCheck
                  key={l.id}
                  checked={thread.labelIds.includes(l.id)}
                  onChange={(on) => update.mutate({ labelIds: on ? [...thread.labelIds, l.id] : thread.labelIds.filter((x) => x !== l.id) })}
                >
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: l.color || 'var(--accent)' }} />
                  {l.name}
                </MenuCheck>
              ))}
            </MenuContent>
          </Menu>
        )}
        {status.can.leads && !thread.lead && (
          <Button size="sm" variant="soft" onClick={() => setLeadOpen(true)}>
            <UserPlus className="h-4 w-4" /> Create lead
          </Button>
        )}
      </div>
      <ContactDialog
        thread={thread}
        open={contact}
        onOpenChange={setContact}
        onLead={status.can.leads && !thread.lead ? () => setLeadOpen(true) : undefined}
        onTicket={canTicket ? openTicket : undefined}
      />
      {leadOpen && <LeadFromChat thread={thread} onClose={() => setLeadOpen(false)} onDone={onChanged} />}
      {ticket && (
        <Suspense fallback={null}>
          <ServiceForm open={ticket} onOpenChange={setTicket} customer={ticketCustomer} draft={{ name: contactName(thread) || undefined, phone: `+${thread.phone}` }} />
        </Suspense>
      )}
    </div>
  )
}

/**
 * The contact's details (their WhatsApp number, which of our numbers the chat is on, the name on
 * their WhatsApp profile, the reply window) and what can be done from here: make a lead, the
 * customer's history (quick view), a service ticket for the number, or a call.
 */
function ContactDialog({ thread, open, onOpenChange, onLead, onTicket }: { thread: Thread; open: boolean; onOpenChange: (o: boolean) => void; onLead?: () => void; onTicket?: () => void }) {
  const navigate = useNavigate()
  const seeCustomer = useAuth((s) => allowed(s.profile, { perm: 'customers.view' }))
  const now = useNow()
  const windowLeft = thread.windowOpen && thread.windowEndsAt ? new Date(thread.windowEndsAt).getTime() - now : 0
  const reply = thread.sample
    ? 'Sample number (demo data): nothing is sent'
    : windowLeft > 0
      ? `Open until ${fmtDateTime(thread.windowEndsAt!)}`
      : 'Closed: templates only'
  // Each action closes the details first, so what it opens is on top.
  const go = (fn: () => void) => () => {
    onOpenChange(false)
    fn()
  }
  const row = 'flex w-full items-center gap-3 rounded-2xl bg-s2 px-4 py-3 text-left text-[13.5px] font-semibold hover:bg-hover'
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={thread.title} description="WhatsApp contact">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Fact k="WhatsApp" v={fmtPhone(thread.phone)} />
        <Fact k="Our number" v={numberName(thread.number)} />
        <Fact k="Profile name" v={thread.name || 'Not shared'} />
        <Fact k="Reply window" v={reply} />
        <Fact k="Last message from them" v={thread.lastInboundAt ? fmtDateTime(thread.lastInboundAt) : 'None yet'} />
        <Fact k="Assigned to" v={thread.assignee?.name || 'Nobody'} />
      </dl>
      <div className="mt-5 space-y-2">
        {onLead && (
          <button type="button" className={row} onClick={go(onLead)}>
            <UserPlus className="h-4 w-4 text-accent" /> <span className="flex-1">Make a lead from this chat</span> <ChevronRight className="h-4 w-4 text-faint" />
          </button>
        )}
        {thread.lead && (
          <button type="button" className={row} onClick={go(() => navigate(`/leads/${thread.lead!.id}`))}>
            <ExternalLink className="h-4 w-4 text-accent" /> <span className="flex-1">Open lead{thread.lead.leadNo ? ` #${thread.lead.leadNo}` : ''}{thread.lead.stage ? ` · ${thread.lead.stage}` : ''}</span> <ChevronRight className="h-4 w-4 text-faint" />
          </button>
        )}
        {thread.customer && seeCustomer && (
          <button type="button" className={row} onClick={go(() => useCustomerSheet.getState().open(thread.customer!.id))}>
            <History className="h-4 w-4 text-accent" /> <span className="flex-1">Customer history{thread.customer.name ? ` · ${thread.customer.name}` : ''}</span> <ChevronRight className="h-4 w-4 text-faint" />
          </button>
        )}
        {onTicket && (
          <button type="button" className={row} onClick={go(onTicket)}>
            <Wrench className="h-4 w-4 text-accent" /> <span className="flex-1">New service ticket for this number</span> <ChevronRight className="h-4 w-4 text-faint" />
          </button>
        )}
        <a href={`tel:+${thread.phone}`} className={row}>
          <Phone className="h-4 w-4 text-accent" /> <span className="flex-1">Call {fmtPhone(thread.phone)}</span> <ChevronRight className="h-4 w-4 text-faint" />
        </a>
      </div>
    </Dialog>
  )
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">{k}</dt>
      <dd className="mt-0.5 break-words text-[13.5px] font-semibold">{v}</dd>
    </div>
  )
}

/** Hours left in the 24-hour customer-service window ("23h left"), or "Window closed". */
function WindowPill({ thread }: { thread: Thread }) {
  const now = useNow()
  if (thread.sample) return null
  const left = thread.windowEndsAt ? new Date(thread.windowEndsAt).getTime() - now : 0
  if (!thread.windowOpen || left <= 0)
    return (
      <Tip side="bottom" label="Only approved templates can be sent until the customer writes again">
        <span className="shrink-0" tabIndex={0}>
          <Badge>
            <Lock className="h-3 w-3" /> Window closed
          </Badge>
        </span>
      </Tip>
    )
  const h = Math.floor(left / 3600e3)
  return (
    <Tip side="bottom" label={`Free replies until ${fmtDateTime(thread.windowEndsAt)}`}>
      <span className="shrink-0" tabIndex={0}>
        <Badge tone="ok">
          <Clock className="h-3 w-3" /> {h >= 1 ? `${h}h left` : `${Math.max(1, Math.ceil(left / 60e3))}m left`}
        </Badge>
      </span>
    </Tip>
  )
}

function ThreadBanners({ thread, status, onSetup }: { thread: Thread; status: WaStatus; onSetup?: () => void }) {
  return (
    <>
      {thread.sample && (
        <div className="flex items-start gap-2 border-b border-line bg-warn-d px-5 py-2 text-xs text-warn">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Demo chat on the sample number. It shows how the inbox works; nothing can be sent from it.
            {status.can.manage && onSetup && (
              <button type="button" className="ml-1 font-bold underline" onClick={onSetup}>
                Connect your WhatsApp number
              </button>
            )}
          </span>
        </div>
      )}
      {thread.optedOut && (
        <div className="flex items-center gap-2 border-b border-line bg-bad-d px-5 py-2 text-xs text-bad">
          <Ban className="h-4 w-4 shrink-0" /> This customer replied STOP. Bulk campaigns skip them.
        </div>
      )}
      {!thread.sample && !thread.windowOpen && (
        <div className="flex items-center gap-2 border-b border-line bg-s2 px-5 py-2 text-xs text-dim">
          <Lock className="h-4 w-4 shrink-0" />
          {thread.lastInboundAt
            ? `The 24-hour reply window closed (customer last wrote ${fmtDateTime(thread.lastInboundAt)}). Only approved templates can be sent until they write again.`
            : 'The customer has not written yet. Start with an approved template.'}
        </div>
      )}
    </>
  )
}

function StatusTick({ m }: { m: WaMsg }) {
  const map = {
    sending: { icon: Clock, cls: 'text-faint', label: 'Sending' },
    sent: { icon: Check, cls: 'text-faint', label: 'Sent' },
    delivered: { icon: CheckCheck, cls: 'text-faint', label: 'Delivered' },
    read: { icon: CheckCheck, cls: 'text-info', label: 'Read' },
    failed: { icon: AlertCircle, cls: 'text-bad', label: 'Failed' },
  } as const
  const s = map[m.status as keyof typeof map]
  if (!s) return null
  return <s.icon className={cn('h-3.5 w-3.5', s.cls)} aria-label={s.label} role="img" />
}

function MediaBody({ m, onFetch, fetching }: { m: WaMsg; onFetch: () => void; fetching: boolean }) {
  const f = m.file
  if (m.type === 'location' && m.location?.lat != null)
    return (
      <a className="flex items-center gap-2 font-semibold text-accent hover:underline" href={`https://www.google.com/maps?q=${m.location.lat},${m.location.lng}`} target="_blank" rel="noreferrer">
        <MapPin className="h-4 w-4" /> {m.location.name || m.location.address || 'Shared location'}
      </a>
    )
  if (!['image', 'video', 'audio', 'document', 'sticker'].includes(m.type)) return null
  if (!f) {
    if (m.direction !== 'in') return null
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-dim">
        <FileText className="h-4 w-4" /> {m.media?.name || `${m.type} attachment`}
        {m.media?.error && <span className="text-bad">— could not download: {m.media.error}</span>}
        {m.media?.waMediaId && (
          <Button size="sm" variant="secondary" loading={fetching} onClick={onFetch}>
            <Download className="h-3.5 w-3.5" /> Download again
          </Button>
        )}
      </div>
    )
  }
  if (m.type === 'image' || m.type === 'sticker')
    return (
      <a href={f.url} target="_blank" rel="noreferrer">
        <img src={f.url} alt={f.name} loading="lazy" className={cn('rounded-xl object-cover', m.type === 'sticker' ? 'h-28 w-28' : 'max-h-72 w-full max-w-xs')} />
      </a>
    )
  if (m.type === 'video') return <video src={f.url} controls preload="metadata" className="max-h-72 w-full max-w-xs rounded-xl" />
  if (m.type === 'audio') return <audio src={f.url} controls preload="none" className="h-10 w-64 max-w-full" />
  return (
    <a href={f.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold hover:text-accent">
      <FileText className="h-4 w-4 text-faint" /> <span className="max-w-[12rem] truncate">{f.name}</span> <span className="text-faint">{fmtBytes(f.size)}</span>
    </a>
  )
}

function Bubble({ m, canSend, onReply, onRetry, retrying, onFetch, fetching }: { m: WaMsg; canSend: boolean; onReply: () => void; onRetry: () => void; retrying: boolean; onFetch: () => void; fetching: boolean }) {
  // The day is shown by the separator above; the bubble shows the time (full date on hover).
  const when = timeOnly(m.at || m.createdAt)
  if (m.type === 'system')
    return (
      <p className="mx-auto w-fit max-w-[90%] rounded-full bg-s2 px-3 py-1 text-center text-[11.5px] text-dim">
        {m.body} · {when}
      </p>
    )
  if (m.direction === 'note')
    return (
      <div className="mx-auto max-w-[85%] rounded-xl border border-warn/30 bg-warn-d px-3 py-2 text-[13px]">
        <div className="mb-0.5 text-[11px] font-bold text-warn">Internal note · {m.sentByName || 'Team'} · {when}</div>
        <p className="whitespace-pre-wrap break-words">{m.body}</p>
      </div>
    )
  const out = m.direction === 'out'
  const replyable = canSend && m.status !== 'failed' && m.status !== 'sending'
  return (
    <div className={cn('group flex items-end gap-1', out ? 'justify-end' : 'justify-start')}>
      {out && replyable && (
        <button type="button" onClick={onReply} className="rounded-lg p-1 text-faint opacity-60 hover:bg-hover hover:text-fg group-hover:opacity-100" aria-label="Reply to this message">
          <Reply className="h-4 w-4" />
        </button>
      )}
      <div className={cn('max-w-[85%] rounded-2xl px-3 py-2 text-[13.5px] shadow-panel md:max-w-[70%]', out ? 'rounded-br-md bg-tint' : 'rounded-bl-md border border-line bg-surface', m.status === 'failed' && 'border border-bad/40')}>
        {m.replyTo && <div className="mb-1.5 rounded-lg border-l-4 border-accent bg-s2 px-2 py-1 text-xs text-dim">{m.replyTo.preview}</div>}
        {m.type === 'template' && (
          <div className="mb-1 flex items-center gap-1 text-[11px] font-bold text-accent">
            <LayoutTemplate className="h-3.5 w-3.5" /> Template {m.template?.name}
          </div>
        )}
        <MediaBody m={m} onFetch={onFetch} fetching={fetching} />
        {m.body && <p className={cn('whitespace-pre-wrap break-words', ['image', 'video', 'document', 'audio'].includes(m.type) && 'mt-1.5', ['unsupported', 'reaction', 'button'].includes(m.type) && 'italic text-dim')}>{m.body}</p>}
        <div className="mt-1 flex flex-wrap items-center justify-end gap-1.5 text-[10.5px] text-faint">
          {m.auto && <span className="font-bold">Auto-reply</span>}
          {m.campaignId && <span className="font-bold">Bulk</span>}
          {out && m.sentByName && <span>{m.sentByName}</span>}
          <time dateTime={m.at || m.createdAt} title={fmtDateTime(m.at || m.createdAt)}>{when}</time>
          {out && <StatusTick m={m} />}
        </div>
        {m.status === 'failed' && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 border-t border-bad/20 pt-1.5 text-xs text-bad">
            <span className="min-w-0 flex-1 break-words">Not delivered: {m.error?.message || 'WhatsApp rejected the message'}</span>
            {canSend && (
              <Button size="sm" variant="secondary" loading={retrying} onClick={onRetry}>
                <RefreshCw className="h-3.5 w-3.5" /> Retry
              </Button>
            )}
          </div>
        )}
      </div>
      {!out && replyable && (
        <button type="button" onClick={onReply} className="rounded-lg p-1 text-faint opacity-60 hover:bg-hover hover:text-fg group-hover:opacity-100" aria-label="Reply to this message">
          <Reply className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

function Composer({ thread, status, replyTo, clearReply, onSent }: { thread: Thread; status: WaStatus; replyTo: WaMsg | null; clearReply: () => void; onSent: () => void }) {
  const [mode, setMode] = useState<'reply' | 'note'>(thread.sample ? 'note' : 'reply')
  const [text, setText] = useState('')
  const [file, setFile] = useState<FileRef | null>(null)
  const [uploading, setUploading] = useState(false)
  const [tplOpen, setTplOpen] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const quick = useQuickReplies()
  const name = contactName(thread)
  /** Insert at the cursor (or replace the selection) and put the cursor after the inserted text. */
  const insert = (s: string) => {
    const el = box.current
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? text.length
    setText((t) => t.slice(0, start) + s + t.slice(end))
    requestAnimationFrame(() => el?.setSelectionRange(start + s.length, start + s.length))
  }
  const blockedReason = thread.sample
    ? 'The sample number cannot send messages.'
    : !status.configured
      ? 'WhatsApp is not connected yet, so replies cannot be sent.'
      : !thread.windowOpen
        ? 'Reply window closed — send an approved template.'
        : null
  const replyBlocked = mode === 'reply' && !!blockedReason

  const send = useMutation({
    mutationFn: () =>
      mode === 'note'
        ? post(`/whatsapp/threads/${thread.id}/notes`, { text })
        : post(`/whatsapp/threads/${thread.id}/messages`, { text: text.trim() || undefined, fileId: file?.id, replyToId: replyTo?.id }),
    onSuccess: () => {
      setText('')
      setFile(null)
      clearReply()
    },
    onError: errMsg,
    onSettled: onSent,
  })
  // A recorded voice note goes out at once as an audio message (uploaded to Meta, then sent).
  const sendVoice = useMutation({
    mutationFn: (fileId: string) => post(`/whatsapp/threads/${thread.id}/messages`, { fileId, replyToId: replyTo?.id }),
    onSuccess: () => {
      toast.success('Voice note sent')
      clearReply()
    },
    onError: errMsg,
    onSettled: onSent,
  })

  const pick = async (f?: File) => {
    if (!f) return
    setUploading(true)
    try {
      setFile(/^image\/(jpeg|png)$/.test(f.type) ? await uploadPhoto(f, 'whatsapp.media') : await uploadFile(f, 'whatsapp.media'))
    } catch (e) {
      errMsg(e)
    } finally {
      setUploading(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }
  const canSubmit = !send.isPending && !uploading && (mode === 'note' ? !!text.trim() : !replyBlocked && (!!text.trim() || !!file))
  const submit = () => canSubmit && send.mutate()

  return (
    <div className="border-t border-line bg-surface px-3 py-3 md:px-5">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: 'reply', label: 'Reply' },
            { value: 'note', label: 'Internal note' },
          ]}
        />
        {mode === 'reply' && thread.windowEndsAt && <span className="text-[11px] text-faint">Free replies until {fmtDateTime(thread.windowEndsAt)}</span>}
        {mode === 'reply' && blockedReason && <span className="text-[11px] font-semibold text-warn">{blockedReason}</span>}
      </div>
      {mode === 'reply' && replyTo && (
        <div className="mb-2 flex items-center gap-2 rounded-xl border-l-4 border-accent bg-s2 px-3 py-1.5 text-xs text-dim">
          <Reply className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Replying to: {replyTo.body || replyTo.media?.name || replyTo.type}</span>
          <button type="button" onClick={clearReply} className="rounded p-0.5 hover:bg-hover" aria-label="Cancel reply">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {mode === 'reply' && file && (
        <div className="mb-2 flex w-fit items-center gap-2 rounded-xl border border-line px-3 py-1.5 text-xs font-bold">
          <Paperclip className="h-3.5 w-3.5 text-faint" /> <span className="max-w-[14rem] truncate">{file.name}</span> <span className="text-faint">{fmtBytes(file.size)}</span>
          <button type="button" onClick={() => setFile(null)} className="rounded p-0.5 text-faint hover:text-bad" aria-label={`Remove ${file.name}`}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      <Field label={mode === 'note' ? 'Note for your team (never sent to the customer)' : file ? 'Caption (optional)' : 'Message'}>
        <Textarea
          ref={box}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              submit()
            }
          }}
          maxLength={mode === 'note' ? 4000 : 4096}
          disabled={replyBlocked}
          placeholder={mode === 'note' ? 'Only people in your organisation see notes' : 'Type a reply… (Ctrl+Enter to send)'}
          className={cn('min-h-16', mode === 'note' && 'border-warn/40 bg-warn-d/40')}
        />
      </Field>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {mode === 'reply' && (
          <>
            <Button variant="ghost" size="icon" onClick={() => fileInput.current?.click()} disabled={replyBlocked || uploading} aria-label="Attach a file">
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
            </Button>
            <input ref={fileInput} type="file" hidden accept={MEDIA_ACCEPT} onChange={(e) => pick(e.target.files?.[0])} aria-label="Attach a file" />
            <EmojiPicker disabled={replyBlocked} onPick={insert} onDone={() => box.current?.focus()} />
            <VoiceRecorder
              purpose="whatsapp.media"
              compact
              disabled={replyBlocked || sendVoice.isPending}
              mimeTypes={VOICE_TYPES}
              unsupportedText="This browser cannot record a voice note in a format WhatsApp accepts (OGG/Opus or MP4). Use another browser, or attach an audio file."
              onRecorded={(f) => sendVoice.mutate(f.id)}
            />
            <Menu>
              <MenuTrigger asChild>
                <Button variant="ghost" size="icon" disabled={replyBlocked} aria-label="Insert a quick reply">
                  <Zap className="h-4 w-4" />
                </Button>
              </MenuTrigger>
              <MenuContent align="start" className="max-h-72 w-72 overflow-y-auto">
                <MenuLabel>Quick replies</MenuLabel>
                {(quick.data || []).length === 0 && <p className="px-3 py-2 text-xs text-faint">None yet{status.can.manage ? ' — add them in WhatsApp settings.' : '.'}</p>}
                {(quick.data || []).map((q) => {
                  const body = withName(q.body, name) // {name} → the contact's first name
                  return (
                    <MenuItem key={q.id} onSelect={() => setText((t) => (t ? `${t}\n${body}` : body))}>
                      <span className="min-w-0">
                        <b className="block">{q.title}</b>
                        <span className="block truncate text-xs font-normal text-dim">{body}</span>
                      </span>
                    </MenuItem>
                  )
                })}
              </MenuContent>
            </Menu>
            <Button variant={thread.windowOpen ? 'ghost' : 'soft'} size="sm" onClick={() => setTplOpen(true)} disabled={thread.sample || !status.configured}>
              <LayoutTemplate className="h-4 w-4" /> Template
            </Button>
          </>
        )}
        <span className="flex-1" />
        <Button onClick={submit} disabled={!canSubmit} loading={send.isPending}>
          <Send className="h-4 w-4" /> {mode === 'note' ? 'Add note' : 'Send'}
        </Button>
      </div>
      {tplOpen && <TemplateSend thread={thread} onClose={() => setTplOpen(false)} onSent={onSent} />}
    </div>
  )
}

/** A small built-in grid of common emoji (no extra library). Stays open for several picks. */
function EmojiPicker({ disabled, onPick, onDone }: { disabled?: boolean; onPick: (e: string) => void; onDone: () => void }) {
  return (
    <Pop.Root>
      <Pop.Trigger asChild>
        <Button variant="ghost" size="icon" disabled={disabled} aria-label="Insert an emoji">
          <Smile className="h-4 w-4" />
        </Button>
      </Pop.Trigger>
      <Pop.Portal>
        <Pop.Content
          align="start"
          sideOffset={6}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            onDone()
          }}
          className="z-50 rounded-2xl border border-line bg-surface p-1.5 shadow-pop"
          aria-label="Emoji"
        >
          <div className="grid grid-cols-8 gap-0.5">
            {EMOJI.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => onPick(e)}
                className="grid h-8 w-8 place-items-center rounded-lg text-lg outline-none hover:bg-hover focus-visible:ring-4 focus-visible:ring-[var(--ring)]"
                aria-label={`Insert ${e}`}
              >
                {e}
              </button>
            ))}
          </div>
        </Pop.Content>
      </Pop.Portal>
    </Pop.Root>
  )
}

/** Pick an approved template of this number's account, fill the blanks, preview and send. */
export function TemplateSend({ thread, onClose, onSent }: { thread: Thread; onClose: () => void; onSent: () => void }) {
  const list = useQuery({
    queryKey: ['whatsapp', 'templates', { numberId: thread.numberId, status: 'approved' }],
    queryFn: () => get<TemplateList>(`/whatsapp/templates${qs({ numberId: thread.numberId, status: 'approved' })}`),
  })
  const [tid, setTid] = useState('')
  const [head, setHead] = useState<string[]>([])
  const [body, setBody] = useState<string[]>([])
  const tpl: Template | undefined = list.data?.items.find((t) => t.id === tid)
  const choose = (id: string) => {
    const t = list.data?.items.find((x) => x.id === id)
    setTid(id)
    setHead(Array.from({ length: t?.headerParamCount || 0 }, () => ''))
    setBody(Array.from({ length: t?.paramCount || 0 }, (_, i) => (i === 0 && thread.name ? thread.name.split(' ')[0] : '')))
  }
  const mediaHeader = !!tpl?.header?.format && tpl.header.format !== 'TEXT'
  const ready = tpl && !mediaHeader && head.every((v) => v.trim()) && body.every((v) => v.trim())
  const send = useMutation({
    mutationFn: () => post(`/whatsapp/threads/${thread.id}/messages`, { template: { templateId: tid, params: body, headerParams: head } }),
    onSuccess: () => {
      toast.success('Template sent')
      onClose()
    },
    onError: errMsg,
    onSettled: onSent,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Send a template"
      description="Approved templates can be sent at any time, also outside the 24-hour window."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready} loading={send.isPending} onClick={() => send.mutate()}>
            <Send className="h-4 w-4" /> Send template
          </Button>
        </>
      }
    >
      {list.isLoading ? (
        <SkeletonRows rows={2} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data?.items.length ? (
        <Empty title="No approved templates">Create a template on the WhatsApp Templates page and wait for Meta to approve it.</Empty>
      ) : (
        <div className="space-y-3">
          <Field label="Template">
            <Select value={tid} onChange={(e) => choose(e.target.value)}>
              <option value="">Choose a template…</option>
              {list.data.items.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.language}) · {t.category.toLowerCase()}
                </option>
              ))}
            </Select>
          </Field>
          {mediaHeader && <p className="rounded-xl bg-warn-d px-3 py-2 text-xs text-warn">This template has a photo, video or document header. Sending those from the CRM is not supported yet.</p>}
          {tpl && !mediaHeader && (
            <>
              {head.map((v, i) => (
                <Field key={`h${i}`} label={`Header blank {{${i + 1}}}`} hint={tpl.header?.example ? `Example: ${tpl.header.example}` : undefined}>
                  <Input value={v} maxLength={60} onChange={(e) => setHead((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
                </Field>
              ))}
              {body.map((v, i) => (
                <Field key={`b${i}`} label={`Blank {{${i + 1}}}`} hint={tpl.examples?.[i] ? `Example: ${tpl.examples[i]}` : undefined}>
                  <Input value={v} maxLength={1000} onChange={(e) => setBody((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
                </Field>
              ))}
              <TemplatePreview tpl={tpl} head={head} body={body} />
            </>
          )}
        </div>
      )}
    </Dialog>
  )
}

export function TemplatePreview({ tpl, head = [], body = [], label = 'Preview' }: { tpl: Pick<Template, 'header' | 'body' | 'footer' | 'buttons'>; head?: string[]; body?: string[]; label?: string }) {
  return (
    <div className="rounded-2xl bg-s2 p-3">
      <div className="mb-1 text-[11px] font-bold uppercase tracking-wider text-faint">{label}</div>
      <div className="max-w-sm rounded-2xl rounded-bl-md border border-line bg-surface px-3 py-2 text-[13.5px] shadow-panel">
        {tpl.header?.text && <b className="mb-1 block">{fillTemplate(tpl.header.text, head)}</b>}
        {tpl.header?.format && tpl.header.format !== 'TEXT' && <p className="mb-1 text-xs text-faint">[{tpl.header.format.toLowerCase()} header]</p>}
        <p className="whitespace-pre-wrap break-words">{fillTemplate(tpl.body, body)}</p>
        {tpl.footer && <p className="mt-1 text-[11.5px] text-faint">{tpl.footer}</p>}
        {!!tpl.buttons?.length && (
          <div className="mt-2 space-y-1 border-t border-line pt-2">
            {tpl.buttons.map((b, i) => (
              <div key={i} className="text-center text-xs font-bold text-info">
                {b.text}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

type Dup = { id?: string; _id?: string; leadNo: number; firstName: string; lastName?: string; phone?: string; stage?: string }

function LeadFromChat({ thread, onClose, onDone }: { thread: Thread; onClose: () => void; onDone: () => void }) {
  const [first, ...rest] = (thread.name || '').split(' ')
  const [f, setF] = useState({ firstName: first || '', lastName: rest.join(' '), company: '', email: '', location: '', interest: '', priority: 'Warm', note: '' })
  const [dups, setDups] = useState<Dup[] | null>(null)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }))
  const create = useMutation({
    mutationFn: (allowDuplicate: boolean) =>
      post<{ id: string; leadNo: number }>(`/whatsapp/threads/${thread.id}/lead`, {
        ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '')),
        allowDuplicate,
      }),
    onSuccess: (l) => {
      toast.success(`Lead #${l.leadNo} created`)
      onDone()
      onClose()
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && Array.isArray(e.details?.duplicates)) setDups(e.details.duplicates as Dup[])
      else errMsg(e)
    },
  })
  const link = useMutation({
    mutationFn: (leadId: string) => patch(`/whatsapp/threads/${thread.id}`, { leadId }),
    onSuccess: () => {
      toast.success('Chat linked to the lead')
      onDone()
      onClose()
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Create a lead from this chat"
      description={`Phone ${fmtPhone(thread.phone)} and source “WhatsApp” are filled in for you.`}
      footer={
        dups ? (
          <>
            <Button variant="secondary" onClick={() => setDups(null)}>
              Back
            </Button>
            <Button loading={create.isPending} onClick={() => create.mutate(true)}>
              Create a new lead anyway
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!f.firstName.trim()} loading={create.isPending} onClick={() => create.mutate(false)}>
              Create lead
            </Button>
          </>
        )
      }
    >
      {dups ? (
        <div className="space-y-2">
          <p className="text-[13px] text-dim">A lead with this phone number already exists. Link the chat to it, or create a new lead anyway.</p>
          {dups.map((d) => {
            const did = String(d.id || d._id)
            return (
              <div key={did} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2">
                <div className="min-w-0 flex-1">
                  <Link to={`/leads/${did}`} className="block truncate text-[13.5px] font-bold hover:text-accent">
                    #{d.leadNo} {d.firstName} {d.lastName}
                  </Link>
                  <span className="text-xs text-dim">{[d.phone, d.stage].filter(Boolean).join(' · ')}</span>
                </div>
                <Button size="sm" variant="soft" loading={link.isPending && link.variables === did} onClick={() => link.mutate(did)}>
                  Link to this chat
                </Button>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="First name">
            <Input value={f.firstName} onChange={set('firstName')} maxLength={80} autoFocus />
          </Field>
          <Field label="Last name">
            <Input value={f.lastName} onChange={set('lastName')} maxLength={80} />
          </Field>
          <Field label="Company">
            <Input value={f.company} onChange={set('company')} maxLength={140} />
          </Field>
          <Field label="Email">
            <Input type="email" value={f.email} onChange={set('email')} maxLength={160} />
          </Field>
          <Field label="Location">
            <Input value={f.location} onChange={set('location')} maxLength={200} />
          </Field>
          <Field label="Interested in">
            <Input value={f.interest} onChange={set('interest')} maxLength={140} />
          </Field>
          <Field label="Priority">
            <Select value={f.priority} onChange={set('priority')}>
              <option>Hot</option>
              <option>Warm</option>
              <option>Cold</option>
            </Select>
          </Field>
          <Field label="Note" className="sm:col-span-2">
            <Textarea value={f.note} onChange={set('note')} maxLength={5000} />
          </Field>
        </div>
      )}
    </Dialog>
  )
}
