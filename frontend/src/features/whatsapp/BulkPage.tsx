import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Ban, Download, Megaphone, MessageCircle, Play, Plus, Settings2, Square, Trash2, Upload, Users, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { api, del, download, get, post, qs } from '@/lib/api'
import { uploadFile } from '@/lib/files'
import { LEAD_STAGES, type FileRef, type Page } from '@/lib/types'
import { cn, fmtDate, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, KV, PageHeader, Pagination, Panel, SkeletonRows, StatTabs } from '@/components/ui/misc'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { errMsg, useOrgSettings, usePeople } from '../shared'
import { asCsv, fmtPhone, numberName, shortDay, useLimits, useWaStatus, withName, type LimitPart, type Template, type TemplateList } from './api'
import { PhotoField, TemplatePreview } from './TemplateSend'
import { ResultsChart } from './CampaignResults'
import { TemplateEditor } from './TemplatesPage'
import { SetupSheet } from './Setup'

type Stats = {
  total: number; queued: number; sent: number; delivered: number; read: number; replied: number; noReply: number; readNoReply: number
  /** With replied and readNoReply: the sent messages split without overlap (results chart). */
  deliveredNoRead: number; sentNoReceipt: number
  failed: number; skipped: number; addedToLeads: number; alreadyLeads: number
}
type Mapping = { kind: 'field' | 'text'; field?: string; text?: string; fallback?: string }
type Source = 'leads' | 'customers' | 'csv' | 'paste' | 'campaign'
type Audience = {
  source: Source
  stages?: string[]
  priorities?: string[]
  sources?: string[]
  assigneeId?: string
  tag?: string
  city?: string
  pasted?: string
  pastedLines?: number
  csvFileId?: string
  csvName?: string
  campaignId?: string
  who?: string
}
type CampaignStatus = 'scheduled' | 'sending' | 'sent' | 'stopped' | 'cancelled'
type Campaign = {
  id: string
  name: string
  numberId: string
  number: { id: string; label: string; displayNumber?: string } | null
  kind?: 'template' | 'text'
  text?: string
  templateId?: string
  template?: { name: string; language: string; category: string; body: string; header?: string; footer?: string; paramCount: number; headerParamCount: number }
  mapping: Mapping[]
  audience: Audience
  status: CampaignStatus
  ratePerMinute: number
  total: number
  createdByName?: string
  createdAt: string
  scheduledAt?: string
  startedAt?: string
  finishedAt?: string
  stoppedAt?: string
  cancelledAt?: string
  lastError?: string
  stats: Stats
}
type CampaignList = { items: Campaign[]; counts: { all: number; scheduled: number; sending: number; sent: number; stopped: number; month: number }; totals: Stats; optOuts: number }
type Recipient = {
  id: string; phone: string; name?: string; status: string; msgStatus?: string; error?: string; sentAt?: string; deliveredAt?: string; readAt?: string; repliedAt?: string
  wasLead?: boolean; addedLeadId?: string
  /** Their chat on the campaign's number, when this user may open it. */
  threadId?: string | null
}
type Detail = { campaign: Campaign & { headerFile?: FileRef | null }; stats: Stats; recipients: Page<Recipient> }
type Preview = {
  total: number
  duplicates: number
  invalid: number
  optedOut: number
  missing: number
  windowClosed: number
  count: number
  names: string[]
  more: number
  sample: { phone: string; name?: string; vars: string[]; text: string | null }[]
  skipped: { phone?: string; name?: string; reason: string }[]
  fields: string[]
  limits: { bulk: LimitPart; template: LimitPart; resetsOn: string }
}

const STATUS_TONE = { scheduled: 'accent', sending: 'info', sent: 'ok', stopped: 'warn', cancelled: 'neutral' } as const
const STATUS_LABEL: Record<CampaignStatus, string> = { scheduled: 'Scheduled', sending: 'Sending', sent: 'Done', stopped: 'Stopped', cancelled: 'Cancelled' }
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—')
const fmtN = (n: number) => n.toLocaleString('en-IN')
const messageName = (c: Campaign) => (c.kind === 'text' ? 'Free text' : c.template?.name || 'Template')
const whenText = (c: Campaign) =>
  c.status === 'scheduled' ? `Scheduled for ${fmtDateTime(c.scheduledAt)}` : c.status === 'cancelled' ? `Cancelled ${fmtDateTime(c.cancelledAt)}` : `Started ${fmtDateTime(c.startedAt || c.createdAt)}`

export default function BulkPage() {
  const status = useWaStatus()
  const [filter, setFilter] = useState('all')
  const [creating, setCreating] = useState<Partial<Audience> | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [optOpen, setOptOpen] = useState(false)
  const [limitsOpen, setLimitsOpen] = useState(false)
  const params = { status: filter === 'all' ? undefined : filter }
  const list = useQuery({
    queryKey: ['whatsapp', 'campaigns', params],
    queryFn: () => get<CampaignList>(`/whatsapp/campaigns${qs(params)}`),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.counts.sending || q.state.data?.counts.scheduled ? 15_000 : false),
  })
  const d = list.data
  const t = d?.totals
  return (
    <div className="page-in">
      <PageHeader
        kicker="WhatsApp"
        title="Bulk WhatsApp"
        subtitle="Send an approved template to many people at a safe pace, then see who received, read and replied."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => setOptOpen(true)}>
              <Ban className="h-4 w-4" /> Do-not-message list{d ? ` (${d.optOuts})` : ''}
            </Button>
            <Button size="sm" onClick={() => setCreating({})}>
              <Plus className="h-4 w-4" /> New campaign
            </Button>
          </>
        }
      />
      {status.data && !status.data.configured && (
        <p className="mb-3 rounded-panel border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">WhatsApp is not connected. You can prepare a campaign and see who it reaches, but it can only be sent after an administrator connects WhatsApp.</p>
      )}
      <div className="mb-4 grid items-start gap-4 lg:grid-cols-2">
        <LimitsCard onEdit={() => setLimitsOpen(true)} />
        {t && d && (
          <Panel title="All campaigns">
            <p className="-mt-2 mb-4 text-[13px] text-dim">
              {d.counts.all} campaign{d.counts.all === 1 ? '' : 's'} · {d.counts.month} this month
            </p>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <KV k="Sent" v={fmtN(t.sent)} />
              <KV k="Delivered" v={`${fmtN(t.delivered)} · ${pct(t.delivered, t.sent)}`} />
              <KV k="Read" v={`${fmtN(t.read)} · ${pct(t.read, t.sent)}`} />
              <KV k="Replied" v={`${fmtN(t.replied)} · ${pct(t.replied, t.sent)}`} />
              <KV k="Failed" v={fmtN(t.failed)} />
              <KV k="Added to leads" v={fmtN(t.addedToLeads)} />
            </dl>
          </Panel>
        )}
      </div>
      <StatTabs
        active={filter}
        onSelect={setFilter}
        items={[
          { key: 'all', label: 'All', value: d?.counts.all ?? '—' },
          { key: 'sending', label: 'Sending', value: d?.counts.sending ?? '—' },
          { key: 'sent', label: 'Done', value: d?.counts.sent ?? '—' },
          { key: 'stopped', label: 'Stopped', value: d?.counts.stopped ?? '—' },
          { key: 'scheduled', label: 'Scheduled', value: d?.counts.scheduled ?? '—' },
        ]}
      />
      {list.isLoading ? (
        <SkeletonRows rows={5} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !d?.items.length ? (
        <Panel>
          <Empty title={filter === 'all' ? 'No campaigns yet' : 'No campaigns here'} icon={<Megaphone className="h-6 w-6" />} action={filter === 'all' && <Button onClick={() => setCreating({})}>New campaign</Button>}>
            {filter === 'all' ? 'Pick an approved template and an audience from your leads, customers or pasted numbers.' : 'Try another filter.'}
          </Empty>
        </Panel>
      ) : (
        <div className="grid items-start gap-3 lg:grid-cols-2">
          {d.items.map((c) => (
            <CampaignCard key={c.id} c={c} onOpen={() => setOpenId(c.id)} />
          ))}
        </div>
      )}
      {creating && <NewCampaign initial={creating} configured={!!status.data?.configured} onClose={() => setCreating(null)} onCreated={(id) => setOpenId(id)} />}
      {openId && (
        <CampaignSheet
          id={openId}
          onClose={() => setOpenId(null)}
          onFollowUp={(campaignId, who) => {
            setOpenId(null)
            setCreating({ source: 'campaign', campaignId, who })
          }}
        />
      )}
      {optOpen && <OptOuts onClose={() => setOptOpen(false)} />}
      {limitsOpen && <SetupSheet open onOpenChange={setLimitsOpen} initialTab="limits" />}
    </div>
  )
}

/** Thin progress bar in the series colour. */
function Bar({ value, label }: { value: number; label: string }) {
  const p = Math.max(0, Math.min(100, Math.round(value)))
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-s2" role="progressbar" aria-label={label} aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${p}%` }} />
    </div>
  )
}

function LimitRow({ title, part }: { title: string; part: LimitPart }) {
  const used = part.sent + part.reserved
  return (
    <div>
      <p className="mb-1.5 text-[13px]">
        <b>{title}</b> — {fmtN(part.left)} left · {fmtN(part.sent)} sent · limit {fmtN(part.limit)} a month
      </p>
      <Bar value={part.limit ? (used / part.limit) * 100 : 100} label={`${title}: ${fmtN(used)} of ${fmtN(part.limit)} used`} />
      {part.reserved > 0 && <p className="mt-1 text-xs text-faint">{fmtN(part.reserved)} waiting in running or scheduled campaigns</p>}
    </div>
  )
}

/** This month's CRM safety limits for paid messages, from the WhatsApp settings and stored messages. */
function LimitsCard({ onEdit }: { onEdit: () => void }) {
  const q = useLimits()
  const u = q.data
  return (
    <Panel
      title="Monthly limits"
      actions={
        u?.canEdit && (
          <Button size="sm" variant="ghost" onClick={onEdit}>
            <Settings2 className="h-4 w-4" /> Change
          </Button>
        )
      }
    >
      {q.isLoading ? (
        <SkeletonRows rows={2} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : u ? (
        <div className="space-y-4">
          <LimitRow title="Bulk messages" part={u.bulk} />
          <LimitRow title="Template messages" part={u.template} />
          <p className="text-xs text-faint">Counts again from {shortDay(u.resetsOn)}. Sends beyond a limit are refused.</p>
        </div>
      ) : null}
    </Panel>
  )
}

function Metric({ label, n, of }: { label: string; n: number; of: number }) {
  const p = of ? (n / of) * 100 : 0
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-1 text-[11px] font-bold uppercase tracking-wider text-faint">
        <span>{label}</span>
        <span>{pct(n, of)}</span>
      </div>
      <b className="mb-1 block text-[15px]">{fmtN(n)}</b>
      <Bar value={p} label={`${label} ${pct(n, of)}`} />
    </div>
  )
}

function CampaignCard({ c, onOpen }: { c: Campaign; onOpen: () => void }) {
  const s = c.stats
  return (
    <Panel>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[14px]">
            {c.name} · {fmtDate(c.createdAt)}
          </b>
          <span className="block truncate text-xs text-dim">
            {numberName(c.number)} · {messageName(c)} · {whenText(c)}
          </span>
        </div>
        <Badge tone={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-x-5 gap-y-3 sm:grid-cols-4">
        <Metric label="Sent" n={s.sent} of={s.total - s.skipped} />
        <Metric label="Delivered" n={s.delivered} of={s.sent} />
        <Metric label="Read" n={s.read} of={s.sent} />
        <Metric label="Replied" n={s.replied} of={s.sent} />
      </div>
      {c.lastError && c.status === 'stopped' && <p className="mt-3 rounded-xl bg-bad-d px-3 py-2 text-xs text-bad">Stopped automatically: {c.lastError}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-dim">
        <span>
          {fmtN(s.total)} people{s.skipped ? ` · ${fmtN(s.skipped)} skipped` : ''}
          {s.failed ? <span className="text-bad"> · {fmtN(s.failed)} failed</span> : null}
          {s.queued && c.status !== 'cancelled' ? ` · ${fmtN(s.queued)} waiting` : ''}
        </span>
        <span className="flex-1" />
        <Button size="sm" variant="secondary" onClick={onOpen}>
          <Users className="h-4 w-4" /> View people
        </Button>
      </div>
    </Panel>
  )
}

/** People filters in a campaign; `always` ones show even at 0, the others only when someone is in them. */
const RESULTS: { key: string; label: string; n: (s: Stats) => number; always?: boolean }[] = [
  { key: 'all', label: 'All', n: (s) => s.total, always: true },
  { key: 'replied', label: 'Replied', n: (s) => s.replied, always: true },
  { key: 'read', label: 'Read', n: (s) => s.read, always: true },
  { key: 'noreply', label: 'No reply', n: (s) => s.noReply, always: true },
  { key: 'failedskipped', label: 'Failed / skipped', n: (s) => s.failed + s.skipped, always: true },
  { key: 'queued', label: 'Waiting', n: (s) => s.queued },
  { key: 'added', label: 'Added to leads', n: (s) => s.addedToLeads },
]

function CampaignSheet({ id, onClose, onFollowUp }: { id: string; onClose: () => void; onFollowUp: (campaignId: string, who: string) => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [result, setResult] = useState('all')
  const [page, setPage] = useState(1)
  const params = { result, page, limit: 50 }
  const q = useQuery({
    queryKey: ['whatsapp', 'campaign', id, params],
    queryFn: () => get<Detail>(`/whatsapp/campaigns/${id}${qs(params)}`),
    placeholderData: keepPreviousData,
    refetchInterval: (x) => (x.state.data?.campaign.status === 'sending' ? 10_000 : false),
  })
  const act = useMutation({
    mutationFn: (a: 'stop' | 'resume' | 'cancel') => post(`/whatsapp/campaigns/${id}/${a}`),
    onSuccess: (_r, a) => {
      toast.success(a === 'stop' ? 'Campaign stopped' : a === 'cancel' ? 'Scheduled campaign cancelled' : 'Campaign resumed')
      qc.invalidateQueries({ queryKey: ['whatsapp'] })
    },
    onError: errMsg,
  })
  const [exporting, setExporting] = useState(false)
  const exportCsv = async () => {
    setExporting(true)
    try {
      await download(`/whatsapp/campaigns/${id}/export`, `campaign-${id}.csv`)
    } catch (e) {
      errMsg(e)
    } finally {
      setExporting(false)
    }
  }
  const c = q.data?.campaign
  const s = q.data?.stats
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={c?.name || 'Campaign'}
      description={c ? `${messageName(c)} · ${numberName(c.number)} · ${c.ratePerMinute} per minute` : undefined}
      footer={
        c && (
          <>
            <Button variant="secondary" loading={exporting} onClick={exportCsv}>
              <Download className="h-4 w-4" /> Export CSV
            </Button>
            {c.status === 'scheduled' && (
              <Button
                variant="danger"
                loading={act.isPending}
                onClick={async () => (await confirm({ title: 'Cancel this scheduled campaign?', body: 'Nobody gets the message. This cannot be undone; make a new campaign to send it later.', confirm: 'Cancel campaign', danger: true })).ok && act.mutate('cancel')}
              >
                <X className="h-4 w-4" /> Cancel campaign
              </Button>
            )}
            {c.status === 'sending' && (
              <Button variant="danger" loading={act.isPending} onClick={async () => (await confirm({ title: 'Stop this campaign?', body: 'People still waiting will not get the message unless you resume.', confirm: 'Stop', danger: true })).ok && act.mutate('stop')}>
                <Square className="h-4 w-4" /> Stop
              </Button>
            )}
            {c.status === 'stopped' && (
              <Button loading={act.isPending} onClick={() => act.mutate('resume')}>
                <Play className="h-4 w-4" /> Resume
              </Button>
            )}
          </>
        )
      }
    >
      {q.isLoading ? (
        <SkeletonRows rows={6} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : c && s ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge>
            <span className="text-xs text-dim">
              {c.status === 'scheduled' ? `Starts ${fmtDateTime(c.scheduledAt)} · by ${c.createdByName}` : `${whenText(c)} by ${c.createdByName}`}
              {c.finishedAt && ` · finished ${fmtDateTime(c.finishedAt)}`}
              {c.stoppedAt && c.status === 'stopped' && ` · stopped ${fmtDateTime(c.stoppedAt)}`}
            </span>
          </div>
          {c.lastError && c.status === 'stopped' && <p className="rounded-xl bg-bad-d px-3 py-2 text-xs text-bad">Stopped automatically: {c.lastError}</p>}
          <Panel title="Results">
            <ResultsChart stats={s} />
            <dl className="mt-4 grid grid-cols-2 gap-4 border-t border-line pt-4 sm:grid-cols-4">
              <KV k="Sent" v={`${s.sent} of ${s.total - s.skipped}`} />
              <KV k="Delivered" v={`${s.delivered} · ${pct(s.delivered, s.sent)}`} />
              <KV k="Read" v={`${s.read} · ${pct(s.read, s.sent)}`} />
              <KV k="Replied" v={`${s.replied} · ${pct(s.replied, s.sent)}`} />
              <KV k="Added to leads" v={s.addedToLeads} />
              <KV k="Already leads" v={s.alreadyLeads} />
            </dl>
            <p className="mt-3 text-[11.5px] text-faint">Delivered and read come from WhatsApp’s receipts; people who turned off read receipts never show as read.</p>
          </Panel>
          {c.kind === 'text' && c.text && <TemplatePreview tpl={{ body: c.text, buttons: [] }} label="Message ({name} = first name)" />}
          {c.kind !== 'text' && c.template && (
            <TemplatePreview
              tpl={{ header: c.headerFile ? { format: 'IMAGE' } : c.template.header ? { format: 'TEXT', text: c.template.header } : undefined, body: c.template.body, footer: c.template.footer, buttons: [] }}
              photoUrl={c.headerFile?.url}
              label={`Message · ${c.template.name} (blanks filled per person)`}
            />
          )}
          {['sent', 'stopped'].includes(c.status) && (s.noReply > 0 || s.failed > 0) && (
            <div className="flex flex-wrap gap-2">
              {s.noReply > 0 && (
                <Button size="sm" variant="soft" onClick={() => onFollowUp(c.id, 'no_reply')}>
                  Follow up with {s.noReply} who did not reply
                </Button>
              )}
              {s.readNoReply > 0 && (
                <Button size="sm" variant="soft" onClick={() => onFollowUp(c.id, 'read_no_reply')}>
                  Follow up with {s.readNoReply} who read but did not reply
                </Button>
              )}
              {s.failed > 0 && (
                <Button size="sm" variant="secondary" onClick={() => onFollowUp(c.id, 'failed')}>
                  Try the {s.failed} failed again
                </Button>
              )}
            </div>
          )}
          <div className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5" role="tablist" aria-label="Show people">
            {RESULTS.filter((r) => r.always || r.n(s) > 0 || r.key === result).map((r) => (
              <button
                key={r.key}
                type="button"
                role="tab"
                aria-selected={result === r.key}
                onClick={() => {
                  setResult(r.key)
                  setPage(1)
                }}
                className={cn('shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-bold text-dim hover:bg-hover', result === r.key && 'bg-tint text-accent')}
              >
                {r.label}
                <span className="ml-1 text-faint">{r.n(s)}</span>
              </button>
            ))}
          </div>
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead className="bg-s2 text-left text-[11px] uppercase tracking-wider text-faint">
                <tr>
                  <th className="px-3 py-2">Person</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Read</th>
                  <th className="px-3 py-2">Replied</th>
                  <th className="px-3 py-2"><span className="sr-only">Chat</span></th>
                </tr>
              </thead>
              <tbody>
                {q.data!.recipients.data.map((r) => (
                  <tr key={r.id} className="border-t border-line align-top">
                    <td className="px-3 py-2">
                      <b className="block">{r.name || fmtPhone(r.phone)}</b>
                      <span className="text-xs text-dim">
                        {fmtPhone(r.phone)}
                        {r.addedLeadId ? ' · added to leads' : r.wasLead ? ' · already a lead' : ''}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={r.status === 'failed' ? 'bad' : r.status === 'skipped' ? 'warn' : r.status === 'sent' ? 'ok' : 'neutral'}>{r.status === 'sent' ? r.msgStatus || 'sent' : r.status}</Badge>
                      {r.error && <span className="mt-0.5 block max-w-[16rem] text-xs text-bad">{r.error}</span>}
                    </td>
                    <td className="px-3 py-2 text-xs text-dim">{r.readAt ? fmtDateTime(r.readAt) : '—'}</td>
                    <td className="px-3 py-2 text-xs text-dim">{r.repliedAt ? fmtDateTime(r.repliedAt) : '—'}</td>
                    <td className="px-3 py-2 text-right">
                      {r.threadId && (
                        <Link to={`/whatsapp?t=${r.threadId}`} className={buttonClass({ size: 'sm', variant: 'secondary' })} aria-label={`Chat with ${r.name || fmtPhone(r.phone)}`}>
                          <MessageCircle className="h-3.5 w-3.5" /> Chat
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!q.data!.recipients.data.length && <Empty title="Nobody here." />}
          </div>
          <Pagination page={q.data!.recipients.meta.page} pages={q.data!.recipients.meta.pages} total={q.data!.recipients.meta.total} onPage={setPage} />
        </div>
      ) : null}
    </Sheet>
  )
}

const FIELD_LABEL: Record<string, string> = { name: 'Full name', firstName: 'First name', company: 'Company', location: 'Location', interest: 'Interested in', stage: 'Stage', source: 'Source', phone: 'Phone', city: 'City' }
const FIELDS_BY_SOURCE: Record<Source, string[]> = {
  leads: ['name', 'firstName', 'company', 'location', 'interest', 'stage', 'source', 'phone'],
  customers: ['name', 'firstName', 'company', 'city', 'phone'],
  csv: ['name', 'firstName', 'phone'],
  paste: ['name', 'firstName', 'phone'],
  campaign: ['name', 'firstName', 'phone'],
}
/** datetime-local value for a date, in the browser's time zone. */
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
const Step = ({ n, title, children }: { n: number; title: string; children: ReactNode }) => (
  <section className="space-y-3 rounded-xl border border-line p-3">
    <p className="text-[13px] font-extrabold">
      <span className="text-faint">{n} · </span>
      {title}
    </p>
    {children}
  </section>
)

function NewCampaign({ initial, configured, onClose, onCreated }: { initial: Partial<Audience>; configured: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const can = useCan()
  const status = useWaStatus()
  const people = usePeople()
  const org = useOrgSettings()
  const numbers = (status.data?.numbers || []).filter((n) => !n.sample)
  const [numberId, setNumberId] = useState(numbers[0]?.id || '')
  const [kind, setKind] = useState<'template' | 'text'>('template')
  const [templateId, setTemplateId] = useState('')
  const [text, setText] = useState('')
  const [audience, setAudience] = useState<Audience>({ source: can('leads.view') ? 'leads' : can('customers.view') ? 'customers' : 'paste', stages: [], priorities: [], ...initial } as Audience)
  const [mapping, setMapping] = useState<Mapping[]>([])
  const [name, setName] = useState('')
  const [rate, setRate] = useState(20)
  const [when, setWhen] = useState<'now' | 'later'>('now')
  const [at, setAt] = useState(() => localInput(new Date(Date.now() + 3600e3)))
  const [testPhone, setTestPhone] = useState('')
  const [uploading, setUploading] = useState(false)
  const [newTpl, setNewTpl] = useState(false)
  const [photo, setPhoto] = useState<FileRef | null>(null)
  const campaigns = useQuery({ queryKey: ['whatsapp', 'campaigns', {}], queryFn: () => get<CampaignList>('/whatsapp/campaigns'), enabled: audience.source === 'campaign' })
  const tpls = useQuery({
    queryKey: ['whatsapp', 'templates', { numberId, status: 'approved' }],
    queryFn: () => get<TemplateList>(`/whatsapp/templates${qs({ numberId, status: 'approved' })}`),
    enabled: !!numberId,
  })
  const tpl: Template | undefined = kind === 'template' ? tpls.data?.items.find((t) => t.id === templateId) : undefined
  const blanks = tpl ? tpl.headerParamCount + tpl.paramCount : 0
  const chooseTpl = (id: string) => {
    const t = tpls.data?.items.find((x) => x.id === id)
    setTemplateId(id)
    setPhoto(t?.headerFile || null)
    const n = t ? t.headerParamCount + t.paramCount : 0
    setMapping(Array.from({ length: n }, (_, i) => (i === (t?.headerParamCount || 0) ? { kind: 'field', field: 'firstName', fallback: 'there' } : { kind: 'text', text: '' })))
  }
  const setAud = (p: Partial<Audience>) => setAudience((a) => ({ ...a, ...p }))
  const mediaHeader = !!tpl?.header?.format && !['TEXT', 'IMAGE'].includes(tpl.header.format)
  const isPhoto = tpl?.header?.format === 'IMAGE'
  // Another photo than the template's own goes with the campaign.
  const photoPick = isPhoto && photo && photo.id !== tpl?.headerFile?.id ? { headerFileId: photo.id } : {}
  const mappingOk = mapping.length === blanks && mapping.every((m) => (m.kind === 'text' ? !!m.text?.trim() : !!m.field))
  const messageOk = kind === 'text' ? !!text.trim() : !!tpl && !mediaHeader && (!isPhoto || !!photo) && mappingOk
  const audienceOk =
    audience.source === 'paste' ? !!audience.pasted?.trim() || !!audience.csvFileId : audience.source === 'csv' ? !!audience.csvFileId : audience.source === 'campaign' ? !!audience.campaignId : true

  // Live audience summary: recomputed by the server shortly after anything changes (no button).
  const body = useMemo(
    () => ({
      numberId,
      kind,
      // The "People who" select shows "Did not reply" until changed; send what it shows.
      audience: audience.source === 'campaign' ? { ...audience, who: audience.who || 'no_reply' } : audience,
      ...(kind === 'text'
        ? { text: text.trim() || undefined }
        : { templateId: tpl?.id, mapping: tpl && mappingOk ? mapping : [], ...(isPhoto && photo && photo.id !== tpl?.headerFile?.id ? { headerFileId: photo.id } : {}) }),
    }),
    [numberId, kind, audience, text, tpl, mappingOk, mapping, isPhoto, photo],
  )
  const bodyKey = JSON.stringify(body)
  const [debounced, setDebounced] = useState(bodyKey)
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(bodyKey), 400)
    return () => window.clearTimeout(t)
  }, [bodyKey])
  const preview = useQuery({
    queryKey: ['whatsapp', 'campaign-preview', debounced],
    queryFn: () => post<Preview>('/whatsapp/campaigns/preview', JSON.parse(debounced)),
    enabled: !!numberId && audienceOk,
    placeholderData: keepPreviousData,
    retry: false,
  })
  const p = audienceOk ? preview.data : undefined
  const current = debounced === bodyKey && !preview.isFetching
  const count = p?.count || 0
  const bulkLeft = p?.limits.bulk.left ?? 0
  const tplLeft = p?.limits.template.left ?? 0
  const overLimit = !!p && (count > bulkLeft || (kind === 'template' && count > tplLeft))
  const first = p?.sample[0]
  const laterAt = when === 'later' ? new Date(at) : null
  const timeOk = when === 'now' || (!!laterAt && !Number.isNaN(laterAt.getTime()) && laterAt.getTime() > Date.now() + 60_000)
  const canSend = configured && !!numberId && messageOk && count > 0 && current && !overLimit && timeOk

  const test = useMutation({
    mutationFn: () =>
      post<{ status: string }>('/whatsapp/campaigns/test', kind === 'text' ? { numberId, text: text.trim(), phone: testPhone } : { numberId, templateId, phone: testPhone, params: first?.vars || [], ...photoPick }),
    onSuccess: () => toast.success('Test accepted by WhatsApp — check the phone'),
    onError: errMsg,
  })
  const create = useMutation({
    mutationFn: () =>
      post<Campaign>('/whatsapp/campaigns', {
        ...JSON.parse(bodyKey),
        name: name || undefined,
        ratePerMinute: rate,
        when,
        scheduledAt: when === 'later' && laterAt ? laterAt.toISOString() : undefined,
      }),
    onSuccess: (c) => {
      toast.success(c.status === 'scheduled' ? `Scheduled for ${fmtDateTime(c.scheduledAt)}` : 'Campaign started')
      qc.invalidateQueries({ queryKey: ['whatsapp'] })
      onClose()
      onCreated(c.id)
    },
    onError: errMsg,
  })
  const pickCsv = async (f?: File) => {
    if (!f) return
    setUploading(true)
    try {
      const up = await uploadFile(asCsv(f), 'whatsapp.audience')
      setAud({ csvFileId: up.id, csvName: up.name })
    } catch (e) {
      errMsg(e)
    } finally {
      setUploading(false)
    }
  }
  const csvColumns = audience.source === 'csv' || (audience.source === 'paste' && !!audience.csvFileId)
  const fieldOptions = p?.fields?.length ? p.fields : FIELDS_BY_SOURCE[audience.source]
  const sources = org?.leadSources || []
  const firstVars = first && first.vars.length === blanks ? first.vars : null
  const send = async () => {
    const ok = await confirm({
      title: `Send to ${count} people?`,
      body: when === 'later' && laterAt ? `It starts on ${fmtDateTime(laterAt)}. You can cancel it until then.` : `About ${Math.max(1, Math.ceil(count / rate))} minute(s) at ${rate} per minute. You can stop it at any time.`,
      confirm: when === 'later' ? 'Schedule' : 'Start sending',
    })
    if (ok.ok) create.mutate()
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="New bulk campaign"
      description="Approved templates can go to anyone; free text only to people whose 24-hour chat is open. People who replied STOP are skipped automatically."
      className="max-w-3xl"
      footer={
        <>
          <span className={cn('mr-auto self-center text-xs', overLimit ? 'font-semibold text-bad' : 'text-dim')}>
            {!p || !count
              ? 'Nobody selected yet'
              : overLimit
                ? `Needs ${fmtN(count)} messages, but only ${fmtN(Math.min(bulkLeft, kind === 'template' ? tplLeft : bulkLeft))} are left in this month’s limit`
                : `Uses ${fmtN(count)} of the ${fmtN(bulkLeft)} bulk messages left in this month’s limit`}
          </span>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!canSend} loading={create.isPending} title={configured ? undefined : 'Connect WhatsApp first'} onClick={send}>
            Send to {fmtN(count)} people
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Step n={1} title="From number">
          <Field label="WhatsApp number">
            <Select
              value={numberId}
              onChange={(e) => {
                setNumberId(e.target.value)
                setTemplateId('')
                setMapping([])
              }}
            >
              {numbers.length === 0 && <option value="">No WhatsApp number added yet</option>}
              {numbers.map((n) => (
                <option key={n.id} value={n.id}>
                  {numberName(n)}
                </option>
              ))}
            </Select>
          </Field>
        </Step>

        <Step n={2} title="Who gets it?">
          <Segmented
            className="flex-wrap"
            value={audience.source === 'csv' ? 'paste' : audience.source}
            onChange={(v) => setAud({ source: v })}
            options={[
              ...(can('leads.view') ? [{ value: 'leads' as const, label: 'Leads' }] : []),
              ...(can('customers.view') ? [{ value: 'customers' as const, label: 'Customers' }] : []),
              { value: 'paste' as const, label: 'Paste numbers' },
              { value: 'campaign' as const, label: 'Earlier campaign' },
            ]}
          />
          {audience.source === 'leads' && (
            <div className="space-y-3">
              <div>
                <p className="mb-1.5 text-xs font-bold text-dim">Stages (none = all)</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {LEAD_STAGES.map((st) => (
                    <Checkbox key={st} checked={!!audience.stages?.includes(st)} onChange={(v) => setAud({ stages: v ? [...(audience.stages || []), st] : (audience.stages || []).filter((x) => x !== st) })} label={st} />
                  ))}
                </div>
              </div>
              <div>
                <p className="mb-1.5 text-xs font-bold text-dim">Priority (none = all)</p>
                <div className="flex flex-wrap gap-4">
                  {['Hot', 'Warm', 'Cold'].map((pr) => (
                    <Checkbox key={pr} checked={!!audience.priorities?.includes(pr)} onChange={(v) => setAud({ priorities: v ? [...(audience.priorities || []), pr] : (audience.priorities || []).filter((x) => x !== pr) })} label={pr} />
                  ))}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {sources.length > 0 && (
                  <Field label="Source">
                    <Select value={audience.sources?.[0] || ''} onChange={(e) => setAud({ sources: e.target.value ? [e.target.value] : [] })}>
                      <option value="">Any source</option>
                      {sources.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </Select>
                  </Field>
                )}
                <Field label="Assigned to">
                  <Select value={audience.assigneeId || ''} onChange={(e) => setAud({ assigneeId: e.target.value || undefined })}>
                    <option value="">Anyone</option>
                    {(people.data || []).map((pp) => (
                      <option key={pp.id} value={pp.id}>
                        {pp.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            </div>
          )}
          {audience.source === 'customers' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Area / city" hint="Matches the city or the address. Empty = all customers">
                <Input value={audience.city || ''} onChange={(e) => setAud({ city: e.target.value || undefined })} maxLength={80} placeholder="e.g. Anna Nagar" />
              </Field>
              <Field label="Customer tag (optional)" hint="Empty = any tag">
                <Input value={audience.tag || ''} onChange={(e) => setAud({ tag: e.target.value || undefined })} maxLength={40} />
              </Field>
            </div>
          )}
          {(audience.source === 'paste' || audience.source === 'csv') && (
            <div className="space-y-2">
              <Field label="Numbers" hint="One person per line: “Name, number” or just the number. Up to 5,000 lines.">
                <Textarea
                  value={audience.pasted || ''}
                  onChange={(e) => setAud({ source: 'paste', pasted: e.target.value })}
                  maxLength={200_000}
                  className="min-h-28 font-mono text-[12.5px]"
                  placeholder={'Ravi Kumar, 98400 12345\n98400 67890'}
                />
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <label className={cn('inline-flex h-9 cursor-pointer items-center gap-2 rounded-xl border border-line bg-surface px-3 text-xs font-bold hover:bg-hover', uploading && 'pointer-events-none opacity-60')}>
                  <Upload className="h-4 w-4" /> {uploading ? 'Uploading…' : audience.csvFileId ? 'Replace CSV' : 'Upload CSV'}
                  <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => pickCsv(e.target.files?.[0])} />
                </label>
                {audience.csvName && (
                  <span className="inline-flex items-center gap-1 text-xs text-dim">
                    {audience.csvName}
                    <button type="button" className="rounded p-0.5 text-faint hover:text-bad" aria-label={`Remove ${audience.csvName}`} onClick={() => setAud({ source: 'paste', csvFileId: undefined, csvName: undefined })}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </span>
                )}
                <span className="text-xs text-faint">CSV: first row = column names, with a Phone (or Mobile / WhatsApp) column.</span>
              </div>
            </div>
          )}
          {audience.source === 'campaign' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Campaign">
                <Select value={audience.campaignId || ''} onChange={(e) => setAud({ campaignId: e.target.value || undefined })}>
                  <option value="">Choose…</option>
                  {campaigns.data?.items.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="People who">
                <Select value={audience.who || 'no_reply'} onChange={(e) => setAud({ who: e.target.value })}>
                  <option value="no_reply">Did not reply</option>
                  <option value="read_no_reply">Read but did not reply</option>
                  <option value="failed">Failed</option>
                  <option value="all">Everyone</option>
                </Select>
              </Field>
            </div>
          )}
          <AudienceSummary p={p} loading={audienceOk && !!numberId && (preview.isLoading || !current)} error={audienceOk ? preview.error : null} ready={audienceOk && !!numberId} kind={kind} />
        </Step>

        <Step n={3} title="Message">
          {kind === 'template' ? (
            <>
              <Field label="Template" hint={tpls.data && !tpls.data.items.length ? 'No approved templates for this number’s account yet.' : undefined}>
                <Select value={templateId} onChange={(e) => chooseTpl(e.target.value)} disabled={!numberId}>
                  <option value="">Choose an approved template…</option>
                  {tpls.data?.items.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.language}) · {t.category.toLowerCase()}
                    </option>
                  ))}
                </Select>
              </Field>
              {can('whatsapp.templates') && (
                <p className="text-xs text-dim">
                  <button type="button" className="font-bold text-accent hover:underline" onClick={() => setNewTpl(true)}>
                    + Make a new template
                  </button>{' '}
                  — it can be used here once Meta approves it.
                </p>
              )}
              {mediaHeader && <p className="rounded-xl bg-warn-d px-3 py-2 text-xs text-warn">This template has a video, document or location header, which cannot be sent from the CRM yet. Choose another template.</p>}
              {isPhoto && (
                <PhotoField
                  value={photo}
                  onChange={setPhoto}
                  hint={tpl?.headerFile ? 'Everyone gets the template’s own photo unless you change it. It is uploaded to WhatsApp once for the whole campaign.' : 'This template’s photo is not stored in the CRM. Choose the photo everyone gets.'}
                />
              )}
            </>
          ) : (
            <Field label="Message" hint="{name} becomes each person’s first name.">
              <Textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={4096} className="min-h-24" placeholder="Hi {name}, …" />
            </Field>
          )}
          <Checkbox checked={kind === 'text'} onChange={(v) => setKind(v ? 'text' : 'template')} label="Free text instead (24-hour chats only)" />
          {kind === 'text' && p && (
            <p className="rounded-xl bg-s2 px-3 py-2 text-xs text-dim">
              Free text is free, but WhatsApp only allows it within 24 hours of the person’s last message. {fmtN(count)} {count === 1 ? 'person has' : 'people have'} an open chat and will get it; {fmtN(p.windowClosed)} other{p.windowClosed === 1 ? '' : 's'} will be skipped. Chats that close before sending are skipped too.
            </p>
          )}
          {tpl && !mediaHeader && (
            <div className="space-y-3">
              {mapping.length > 0 && <p className="text-xs font-bold text-dim">Fill the blanks</p>}
              {mapping.map((m, i) => {
                const header = i < tpl.headerParamCount
                const n = header ? i + 1 : i - tpl.headerParamCount + 1
                const setM = (x: Partial<Mapping>) => setMapping((all) => all.map((y, j) => (j === i ? { ...y, ...x } : y)))
                return (
                  <div key={i} className="grid gap-2 rounded-xl bg-s2 p-2 sm:grid-cols-[120px_1fr_1fr]">
                    <Field label={`${header ? 'Header ' : ''}{{${n}}}`}>
                      <Select value={m.kind} onChange={(e) => setM({ kind: e.target.value as Mapping['kind'] })}>
                        <option value="field">From data</option>
                        <option value="text">Same text</option>
                      </Select>
                    </Field>
                    {m.kind === 'field' ? (
                      <>
                        {csvColumns ? (
                          <Field label="Column" hint="Column name, e.g. name or city">
                            <Input value={m.field || ''} onChange={(e) => setM({ field: e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '') })} />
                          </Field>
                        ) : (
                          <Field label="Field">
                            <Select value={m.field || ''} onChange={(e) => setM({ field: e.target.value })}>
                              <option value="">Choose…</option>
                              {fieldOptions.map((x) => (
                                <option key={x} value={x}>
                                  {FIELD_LABEL[x] || x}
                                </option>
                              ))}
                            </Select>
                          </Field>
                        )}
                        <Field label="If empty, use" hint="Leave empty to skip people without a value">
                          <Input value={m.fallback || ''} maxLength={200} onChange={(e) => setM({ fallback: e.target.value })} />
                        </Field>
                      </>
                    ) : (
                      <Field label="Text" className="sm:col-span-2">
                        <Input value={m.text || ''} maxLength={header ? 60 : 1000} onChange={(e) => setM({ text: e.target.value })} placeholder={(header ? tpl.header?.example : tpl.examples[n - 1]) || ''} />
                      </Field>
                    )}
                  </div>
                )
              })}
              <TemplatePreview
                tpl={tpl}
                photoUrl={photo?.url}
                label="How the first person sees it"
                head={firstVars ? firstVars.slice(0, tpl.headerParamCount) : tpl.header?.example ? [tpl.header.example] : []}
                body={firstVars ? firstVars.slice(tpl.headerParamCount) : tpl.examples}
              />
            </div>
          )}
          {kind === 'text' && text.trim() && <TemplatePreview tpl={{ body: first?.text || withName(text, ''), buttons: [] }} label="How the first person sees it" />}
        </Step>

        <Step n={4} title="Send">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="When">
              <Segmented
                value={when}
                onChange={setWhen}
                options={[
                  { value: 'now', label: 'Now' },
                  { value: 'later', label: 'Later' },
                ]}
              />
            </Field>
            {when === 'later' && (
              <Field label="Date and time" error={timeOk ? undefined : 'Pick a time in the future'}>
                <Input type="datetime-local" value={at} min={localInput(new Date(Date.now() + 2 * 60_000))} onChange={(e) => setAt(e.target.value)} />
              </Field>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Campaign name (optional)">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder={tpl ? `${tpl.name} · today` : kind === 'text' ? 'Message · today' : ''} />
            </Field>
            <Field label="Messages per minute" hint="A slow pace protects your number’s quality rating">
              <Select value={rate} onChange={(e) => setRate(Number(e.target.value))}>
                {[5, 10, 20, 30, 60, 120].map((r) => (
                  <option key={r} value={r}>
                    {r} per minute
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Field
              label="Send a test to my WhatsApp first"
              hint={kind === 'text' ? 'Free text reaches your phone only if it wrote to this number in the last 24 hours.' : firstVars ? 'Uses the first person’s values.' : 'Choose the template and fill the blanks first.'}
              className="flex-1"
            >
              <Input type="tel" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} placeholder="Your mobile number" />
            </Field>
            <Button
              variant="secondary"
              disabled={!configured || testPhone.replace(/\D/g, '').length < 6 || (kind === 'text' ? !text.trim() : !firstVars)}
              loading={test.isPending}
              onClick={() => test.mutate()}
            >
              Send test
            </Button>
          </div>
        </Step>
      </div>
      {newTpl && <TemplateEditor t={null} numbers={numbers} defaultNumberId={numberId} connected={configured} onClose={() => setNewTpl(false)} onSaved={() => qc.invalidateQueries({ queryKey: ['whatsapp', 'templates'] })} />}
    </Dialog>
  )
}

/** "N people will get it · N duplicate numbers removed · …", then up to six names and "+N more". */
function AudienceSummary({ p, loading, error, ready, kind }: { p?: Preview; loading: boolean; error: unknown; ready: boolean; kind: 'template' | 'text' }) {
  if (!ready) return <p className="text-xs text-faint">Choose who should get it to see how many people it reaches.</p>
  if (error) return <p className="rounded-xl bg-bad-d px-3 py-2 text-xs text-bad">{(error as Error).message}</p>
  if (!p) return <p className="text-xs text-faint">Counting…</p>
  return (
    <div className={cn('space-y-2 rounded-xl bg-tint/40 px-3 py-2.5 transition-opacity', loading && 'opacity-60')} aria-live="polite" aria-busy={loading}>
      <p className="text-[13px]">
        <b>{fmtN(p.count)} {p.count === 1 ? 'person' : 'people'} will get it</b>
        <span className="text-dim">
          {' '}
          · {fmtN(p.duplicates)} duplicate numbers removed · {fmtN(p.invalid)} wrong numbers skipped · {fmtN(p.optedOut)} opted out
          {kind === 'text' && ` · ${fmtN(p.windowClosed)} without an open 24-hour chat`}
          {p.missing > 0 && ` · ${fmtN(p.missing)} without a value for a blank`}
        </span>
      </p>
      {p.names.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {p.names.map((n, i) => (
            <Badge key={`${n}-${i}`}>{n}</Badge>
          ))}
          {p.more > 0 && <Badge tone="accent">+{fmtN(p.more)} more</Badge>}
        </div>
      )}
      {p.skipped.length > 0 && (
        <p className="text-xs text-dim">
          Skipped, for example: {p.skipped.map((x) => `${x.name || fmtPhone(x.phone)} (${x.reason})`).join('; ')}
        </p>
      )}
    </div>
  )
}

type OptOut = { id: string; phone: string; source: 'keyword' | 'manual'; note?: string; createdAt: string }

function OptOuts({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const [page, setPage] = useState(1)
  const [q, setQ] = useState('')
  const [phone, setPhone] = useState('')
  const [note, setNote] = useState('')
  const list = useQuery({ queryKey: ['whatsapp', 'optouts', page, q], queryFn: () => api<Page<OptOut>>(`/whatsapp/optouts${qs({ page, q })}`), placeholderData: keepPreviousData })
  const add = useMutation({
    mutationFn: () => post('/whatsapp/optouts', { phone, note: note || undefined }),
    onSuccess: () => {
      setPhone('')
      setNote('')
      qc.invalidateQueries({ queryKey: ['whatsapp'] })
    },
    onError: errMsg,
  })
  const rm = useMutation({ mutationFn: (id: string) => del(`/whatsapp/optouts/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['whatsapp'] }), onError: errMsg })
  const manage = can('whatsapp.manage')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Do-not-message list" description="People who replied STOP (or were added by hand). Bulk campaigns always skip them; START removes them again." className="max-w-2xl">
      <div className="space-y-3">
        {manage && (
          <div className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Field label="Mobile number">
              <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </Field>
            <Field label="Note (optional)">
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
            </Field>
            <Button disabled={phone.replace(/\D/g, '').length < 6} loading={add.isPending} onClick={() => add.mutate()}>
              Add
            </Button>
          </div>
        )}
        <Field label="Search by number">
          <Input
            value={q}
            onChange={(e) => {
              setQ(e.target.value.replace(/\D/g, ''))
              setPage(1)
            }}
            inputMode="numeric"
          />
        </Field>
        {list.isLoading ? (
          <SkeletonRows rows={3} />
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !list.data?.data.length ? (
          <Empty title="Nobody on the list" />
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {list.data.data.map((o) => (
              <li key={o.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                <div className="min-w-0 flex-1">
                  <b>{fmtPhone(o.phone)}</b>
                  <span className="block text-xs text-dim">
                    {o.source === 'keyword' ? 'Replied STOP' : 'Added by hand'} · {fmtDateTime(o.createdAt)}
                    {o.note ? ` · ${o.note}` : ''}
                  </span>
                </div>
                {manage && (
                  <Button
                    size="icon"
                    variant="ghost"
                    className="text-bad"
                    aria-label={`Remove ${fmtPhone(o.phone)} from the list`}
                    onClick={async () => (await confirm({ title: `Allow messages to ${fmtPhone(o.phone)} again?`, body: 'Only do this if the person asked to receive messages again.', confirm: 'Remove from list' })).ok && rm.mutate(o.id)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={setPage} />}
      </div>
    </Dialog>
  )
}
