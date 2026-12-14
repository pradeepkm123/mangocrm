import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BarChart3, ChevronRight, Filter, LayoutTemplate, MessageCircle, Plus, Search, Settings2 } from 'lucide-react'
import { api, post, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, PageHeader, Pagination, ScrollRow, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { Menu, MenuCheck, MenuContent, MenuLabel, MenuSep, MenuTrigger } from '@/components/ui/menu'
import { errMsg, usePeople } from '../shared'
import { chatTime, fmtPhone, numberName, useLabels, useWaStatus, type Thread, type ThreadList, type WaStatus } from './api'
import { Conversation } from './Conversation'
import { SetupSheet } from './Setup'
import { UsageDialog, useUsage } from './Usage'

const TABS = [
  { key: 'new', label: 'New' },
  { key: 'open', label: 'Open' },
  { key: 'mine', label: 'Mine' },
  { key: 'unassigned', label: 'Unassigned' },
  { key: 'closed', label: 'Closed' },
  { key: 'all', label: 'All' },
]

export default function InboxPage() {
  const [sp, setSp] = useSearchParams()
  const status = useWaStatus()
  const [setup, setSetup] = useState(false)
  const [usage, setUsage] = useState(false)
  const [startOpen, setStartOpen] = useState(false)
  const set = (patch: Record<string, string | undefined>) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(patch)) v ? n.set(k, v) : n.delete(k)
    if (!('page' in patch)) n.delete('page')
    setSp(n, { replace: !('t' in patch) })
  }
  const t = sp.get('t') || ''
  const s = status.data

  return (
    <div className="page-in">
      {/* On phones an open chat uses the whole screen. */}
      <div className={cn(t && 'hidden md:block')}>
        <PageHeader
          kicker="WhatsApp"
          title="WhatsApp Inbox"
          subtitle={s ? (s.configured ? `${s.numbers.filter((n) => n.ready).length} number(s) connected` : 'Not connected to the WhatsApp Cloud API yet') : undefined}
          actions={
            s && (
              <>
                <Button variant="secondary" size="sm" onClick={() => setUsage(true)}>
                  <BarChart3 className="h-4 w-4" /> Usage
                </Button>
                {s.can.manage && (
                  <Button variant="secondary" size="sm" onClick={() => setSetup(true)}>
                    <Settings2 className="h-4 w-4" /> Setup
                  </Button>
                )}
                <Link to="/whatsapp/templates" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                  <LayoutTemplate className="h-4 w-4" /> Templates
                </Link>
                {s.can.send && s.numbers.some((n) => n.ready) && (
                  <Button size="sm" onClick={() => setStartOpen(true)}>
                    <Plus className="h-4 w-4" /> Chat
                  </Button>
                )}
              </>
            )
          }
        />
      </div>
      {status.error ? (
        <ErrorState error={status.error} onRetry={() => status.refetch()} />
      ) : !s ? (
        <SkeletonRows rows={6} />
      ) : (
        <>
          {!s.configured && (
            <div className={cn('mb-3 flex-wrap items-center gap-3 rounded-panel border border-warn/30 bg-warn-d px-4 py-3 text-[13px]', t ? 'hidden md:flex' : 'flex')}>
              <span className="min-w-0 flex-1 text-warn">
                <b>WhatsApp is not connected.</b> Nothing can be sent or received until {s.can.manage ? 'you add' : 'an administrator adds'} the Meta access token, app secret and a number.
              </span>
              {s.can.manage && (
                <Button size="sm" onClick={() => setSetup(true)}>
                  Connect WhatsApp
                </Button>
              )}
            </div>
          )}
          {s.configured && !s.canReceive && s.can.manage && (
            <div className={cn('mb-3 rounded-panel border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn', t && 'hidden md:block')}>Add the app secret in Setup — incoming messages are refused until webhooks can be verified.</div>
          )}
          <div
            className={cn(
              'grid min-h-[480px] grid-cols-1 overflow-hidden rounded-panel border border-card-line bg-surface shadow-panel md:mt-0 md:h-[calc(100dvh-200px)] md:grid-cols-[minmax(280px,360px)_1fr]',
              t ? 'mt-2 h-[calc(100dvh-160px)]' : 'h-[calc(100dvh-230px)]',
            )}
          >
            <aside className={cn('min-h-0 flex-col border-line md:flex md:border-r', t ? 'hidden' : 'flex')}>
              <ThreadListPane status={s} active={t} sp={sp} set={set} onUsage={() => setUsage(true)} />
            </aside>
            <section className={cn('min-h-0 flex-col md:flex', t ? 'flex' : 'hidden')}>
              {t ? (
                <Conversation key={t} id={t} status={s} onBack={() => set({ t: undefined })} onSetup={() => setSetup(true)} />
              ) : (
                <div className="grid flex-1 place-items-center">
                  <Empty title="Pick a chat" icon={<MessageCircle className="h-6 w-6" />}>
                    Messages from your WhatsApp numbers appear here as they arrive.
                  </Empty>
                </div>
              )}
            </section>
          </div>
        </>
      )}
      {setup && <SetupSheet open onOpenChange={setSetup} />}
      {usage && <UsageDialog onClose={() => setUsage(false)} />}
      {startOpen && s && <StartChat status={s} onClose={() => setStartOpen(false)} onStarted={(id) => set({ t: id })} />}
    </div>
  )
}

/** Unread-message count pill (same look as the chat rows). */
const UnreadPill = ({ n }: { n?: number }) =>
  n ? (
    <span className="shrink-0 rounded-full bg-accent px-1.5 text-[10.5px] font-extrabold text-accent-fg" aria-label={`${n} unread messages`}>
      {n}
    </span>
  ) : null

function ThreadListPane({ status, active, sp, set, onUsage }: { status: WaStatus; active: string; sp: URLSearchParams; set: (p: Record<string, string | undefined>) => void; onUsage: () => void }) {
  const labels = useLabels()
  const people = usePeople()
  const f = { numberId: sp.get('n') || '', tab: sp.get('tab') || 'open', labelId: sp.get('label') || '', assigneeId: sp.get('who') || '', unread: sp.get('unread') || '', q: sp.get('q') || '', page: Number(sp.get('page') || 1) }
  const [q, setQ] = useState(f.q)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const params = { numberId: f.numberId, tab: f.tab, labelId: f.labelId, assigneeId: f.assigneeId, unread: f.unread, q: f.q, page: f.page, limit: 40 }
  const list = useQuery({ queryKey: ['whatsapp', 'threads', params], queryFn: () => api<ThreadList>(`/whatsapp/threads${qs(params)}`), placeholderData: keepPreviousData })
  const meta = list.data?.meta
  const filters = [f.labelId, f.assigneeId, f.unread].filter(Boolean).length
  const labelById = new Map((labels.data || []).map((l) => [l.id, l]))
  const unreadOf = (id: string) => meta?.unreadMessages?.[id] || 0
  const unreadAll = status.numbers.reduce((a, n) => a + unreadOf(n.id), 0)
  const numTab = (on: boolean) => cn('flex shrink-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-bold text-dim hover:bg-hover', on && 'bg-tint text-accent')

  return (
    <>
      <div className="space-y-2 border-b border-line p-3">
        {status.numbers.length > 0 && (
          <ScrollRow innerClassName="flex gap-1 pb-0.5">
            <div className="flex gap-1" role="tablist" aria-label="Business numbers">
              <button type="button" role="tab" aria-selected={!f.numberId} onClick={() => set({ n: undefined })} className={numTab(!f.numberId)}>
                <span>
                  All chats
                  <span className="block text-[10.5px] font-semibold text-faint">
                    {status.numbers.length} number{status.numbers.length === 1 ? '' : 's'}
                  </span>
                </span>
                <UnreadPill n={unreadAll} />
              </button>
              {status.numbers.map((n) => (
                <button key={n.id} type="button" role="tab" aria-selected={f.numberId === n.id} onClick={() => set({ n: n.id })} className={numTab(f.numberId === n.id)}>
                  <span className="max-w-[10rem]">
                    <span className="block truncate">{n.label}</span>
                    {n.displayNumber && <span className="block truncate text-[10.5px] font-semibold text-faint">{n.displayNumber}</span>}
                  </span>
                  <UnreadPill n={unreadOf(n.id)} />
                </button>
              ))}
            </div>
          </ScrollRow>
        )}
        <div className="flex items-end gap-2">
          <Field label="Search chats" className="flex-1">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input
                value={q}
                onChange={(e) => {
                  setQ(e.target.value)
                  clearTimeout(timer.current)
                  const v = e.target.value
                  timer.current = setTimeout(() => set({ q: v || undefined }), 300)
                }}
                placeholder="Name or number"
                className="pl-9"
              />
            </div>
          </Field>
          <Menu>
            <MenuTrigger asChild>
              <Button variant={filters ? 'soft' : 'secondary'} size="icon" aria-label={filters ? `Filters (${filters} on)` : 'Filters'}>
                <Filter className="h-4 w-4" />
              </Button>
            </MenuTrigger>
            <MenuContent className="max-h-96 overflow-y-auto">
              <MenuCheck checked={!!f.unread} onChange={(v) => set({ unread: v ? '1' : undefined })}>
                Unread only
              </MenuCheck>
              <MenuSep />
              <MenuLabel>Label</MenuLabel>
              {(labels.data || []).length === 0 && <p className="px-3 py-1 text-xs text-faint">No labels</p>}
              {(labels.data || []).map((l) => (
                <MenuCheck key={l.id} checked={f.labelId === l.id} onChange={(v) => set({ label: v ? l.id : undefined })}>
                  {l.name}
                </MenuCheck>
              ))}
              {status.can.manage && (
                <>
                  <MenuSep />
                  <MenuLabel>Assigned to</MenuLabel>
                  <MenuCheck checked={f.assigneeId === 'none'} onChange={(v) => set({ who: v ? 'none' : undefined })}>
                    Nobody
                  </MenuCheck>
                  {(people.data || []).map((p) => (
                    <MenuCheck key={p.id} checked={f.assigneeId === p.id} onChange={(v) => set({ who: v ? p.id : undefined })}>
                      {p.name}
                    </MenuCheck>
                  ))}
                </>
              )}
            </MenuContent>
          </Menu>
        </div>
        <ScrollRow>
          <div className="flex gap-1" role="tablist" aria-label="Chat lists">
            {TABS.map((x) => (
              <button
                key={x.key}
                type="button"
                role="tab"
                aria-selected={f.tab === x.key}
                onClick={() => set({ tab: x.key === 'open' ? undefined : x.key })}
                className={cn('shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-bold text-dim hover:bg-hover', f.tab === x.key && 'bg-tint text-accent')}
              >
                {x.label}
                {meta?.tabs[x.key] != null && <span className="ml-1 text-faint">{meta.tabs[x.key]}</span>}
              </button>
            ))}
          </div>
        </ScrollRow>
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        {list.isLoading ? (
          <div className="p-3">
            <SkeletonRows rows={6} />
          </div>
        ) : list.error ? (
          <div className="p-3">
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          </div>
        ) : !list.data?.data.length ? (
          <Empty title="No chats here">{f.q || filters ? 'Try other filters.' : 'New WhatsApp messages will show up in this list.'}</Empty>
        ) : (
          <ul>
            {list.data.data.map((th) => (
              <li key={th.id}>
                <ThreadRow th={th} active={th.id === active} showNumber={!f.numberId && status.numbers.length > 1} labels={th.labelIds.map((id) => labelById.get(id)).filter((l) => !!l)} onOpen={() => set({ t: th.id })} />
              </li>
            ))}
          </ul>
        )}
        {meta && meta.pages > 1 && (
          <div className="px-3 pb-3">
            <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={(p) => set({ page: String(p) })} />
          </div>
        )}
      </div>
      {status.numbers.length > 0 && <UsageFooter status={status} numberId={f.numberId} onUsage={onUsage} />}
    </>
  )
}

/**
 * "This month: free replies N (number) · N paid templates · N bulk · Usage ›", counted by the
 * server from stored messages, for the selected number tab or all numbers together.
 */
function UsageFooter({ status, numberId, onUsage }: { status: WaStatus; numberId: string; onUsage: () => void }) {
  const usage = useUsage('')
  const rows = (usage.data?.numbers || []).filter((r) => !numberId || r.number.id === numberId)
  const sum = (k: 'free' | 'chatTemplates' | 'bulk') => rows.reduce((a, r) => a + (r[k] || 0), 0)
  const n = status.numbers.find((x) => x.id === numberId)
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 border-t border-line px-3 py-2 text-[11.5px] text-dim">
      {usage.error ? (
        <span className="text-bad">Usage could not be loaded</span>
      ) : !usage.data ? (
        <span className="text-faint">Counting this month’s messages…</span>
      ) : (
        <span className="min-w-0">
          This month: free replies <b className="text-fg">{sum('free')}</b> ({n ? n.label : 'all numbers'}) · <b className="text-fg">{sum('chatTemplates')}</b> paid templates · <b className="text-fg">{sum('bulk')}</b> bulk
        </span>
      )}
      <button type="button" onClick={onUsage} className="ml-auto inline-flex items-center font-bold text-accent hover:underline">
        Usage <ChevronRight className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

function ThreadRow({ th, active, showNumber, labels, onOpen }: { th: Thread; active: boolean; showNumber: boolean; labels: { id: string; name: string; color?: string }[]; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className={cn('flex w-full items-start gap-3 border-b border-line px-3 py-3 text-left transition hover:bg-hover', active && 'bg-tint')} aria-current={active || undefined}>
      <Avatar name={th.title} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <b className={cn('truncate text-[13.5px]', th.unread > 0 && 'text-fg')}>{th.title}</b>
          {th.lead ? <Badge tone="accent">Lead</Badge> : th.customer ? <Badge tone="info">Customer</Badge> : null}
          <time dateTime={th.lastMessageAt} className="ml-auto shrink-0 text-[11px] text-faint">
            {chatTime(th.lastMessageAt)}
          </time>
        </div>
        <div className="flex items-center gap-2">
          <span className={cn('min-w-0 flex-1 truncate text-xs', th.unread > 0 ? 'font-bold text-fg' : 'text-dim')}>
            {th.lastDirection === 'out' ? 'You: ' : th.lastDirection === 'note' ? 'Note: ' : ''}
            {th.lastPreview || fmtPhone(th.phone)}
          </span>
          {th.unread > 0 && (
            <span className="shrink-0 rounded-full bg-accent px-1.5 text-[10.5px] font-extrabold text-accent-fg" aria-label={`${th.unread} unread`}>
              {th.unread}
            </span>
          )}
        </div>
        {(labels.length > 0 || showNumber || th.sample || th.assignee || th.status === 'closed') && (
          <div className="mt-1 flex flex-wrap gap-1">
            {th.sample && <Badge tone="warn">Demo</Badge>}
            {th.status === 'closed' && <Badge>Closed</Badge>}
            {showNumber && th.number && <Badge tone="info">{th.number.label}</Badge>}
            {th.assignee?.name && <Badge>{th.assignee.name}</Badge>}
            {labels.map((l) => (
              <Badge key={l.id} color={l.color}>
                {l.name}
              </Badge>
            ))}
          </div>
        )}
      </div>
    </button>
  )
}

function StartChat({ status, onClose, onStarted }: { status: WaStatus; onClose: () => void; onStarted: (id: string) => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const ready = status.numbers.filter((n) => n.ready)
  const [f, setF] = useState({ numberId: ready[0]?.id || '', phone: '', name: '' })
  const start = useMutation({
    mutationFn: () => post<Thread>('/whatsapp/threads', { numberId: f.numberId, phone: f.phone, name: f.name || undefined }),
    onSuccess: (th) => {
      qc.invalidateQueries({ queryKey: ['whatsapp', 'threads'] })
      onClose()
      onStarted(th.id)
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Start a WhatsApp chat"
      description="The customer has not written to you, so the first message must be an approved template."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!f.numberId || f.phone.replace(/\D/g, '').length < 6} loading={start.isPending} onClick={() => start.mutate()}>
            Open chat
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="From number">
          <Select value={f.numberId} onChange={(e) => setF({ ...f, numberId: e.target.value })}>
            {ready.map((n) => (
              <option key={n.id} value={n.id}>
                {numberName(n)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Customer’s mobile number" hint={`Without a country code, +${status.defaultCountryCode} is used.`}>
          <Input type="tel" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="98400 12345" autoFocus />
        </Field>
        <Field label="Name (optional)">
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} />
        </Field>
        <button type="button" className="text-xs font-bold text-accent hover:underline" onClick={() => navigate('/whatsapp/templates')}>
          Manage templates
        </button>
      </div>
    </Dialog>
  )
}
