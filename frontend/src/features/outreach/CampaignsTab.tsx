import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Ban, Pause, Play, Plus, Users } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Segmented, Select } from '@/components/ui/form'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Pagination, Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { SearchBox } from '../billing/kit'
import { ChannelIcon, useGroups } from './kit'
import { NewCampaign, type Audience } from './NewCampaign'
import {
  CAMPAIGN_LABEL, CAMPAIGN_TONE, CATEGORY_LABEL, CHANNELS, CHANNEL_LABEL, MSG_LABEL, MSG_TONE, PURPOSE_LABEL, SKIP_LABEL, showPhone,
  type Campaign, type Channel, type MsgStatus, type Stats,
} from './types'

type ListResp = { items: Campaign[]; counts: Record<string, number> }
type Analytics = { byChannel: Record<Channel, Stats>; replies: { rsvp: number; enquiries: number; unsubscribes: number; chats: number } }
const n = (x: number) => x.toLocaleString('en-IN')

/** Customer CRM › Campaigns: every campaign with its results, and what was sent in a period. */
export default function CampaignsTab() {
  const can = useCan()
  const [params, setParams] = useSearchParams()
  const [status, setStatus] = useState('all')
  const [range, setRange] = useState<'month' | 'quarter' | 'year'>('month')
  const [pick, setPick] = useState(false)
  const [send, setSend] = useState<Audience | null>(null)
  const openId = params.get('campaign')
  const list = useQuery({ queryKey: ['outreach', 'campaigns', status], queryFn: () => get<ListResp>(`/outreach/campaigns${qs({ status: status === 'all' ? undefined : status })}`), placeholderData: keepPreviousData })
  const stats = useQuery({ queryKey: ['outreach', 'analytics', range], queryFn: () => get<Analytics>(`/outreach/analytics?range=${range}`) })
  const setOpen = (id: string | null) => setParams((p) => { if (id) p.set('campaign', id); else p.delete('campaign'); return p })

  const columns: Column<Campaign>[] = useMemo(() => [
    { key: 'name', header: 'Campaign', fixed: true, cell: (c) => <div className="min-w-0"><div className="truncate font-semibold">{c.name}</div><div className="truncate text-xs text-faint">{CATEGORY_LABEL[c.category]} · {PURPOSE_LABEL[c.purpose].toLowerCase()} · {c.audience.label || `${n(c.people)} people`}</div></div> },
    { key: 'ch', header: 'Channels', cell: (c) => <span className="inline-flex gap-1.5 text-dim">{c.channels.map((ch) => <ChannelIcon key={ch} channel={ch} />)}</span> },
    { key: 'status', header: 'Status', cell: (c) => <Badge tone={CAMPAIGN_TONE[c.status]}>{CAMPAIGN_LABEL[c.status]}{c.status === 'scheduled' && c.scheduledAt ? ` · ${fmtDateTime(c.scheduledAt)}` : ''}</Badge> },
    { key: 'sent', header: 'Sent', cell: (c) => `${n(c.stats.sent)} of ${n(c.stats.total - c.stats.skipped)}` },
    { key: 'failed', header: 'Failed', cell: (c) => (c.stats.failed ? <span className="text-bad">{n(c.stats.failed)}</span> : '0') },
    { key: 'skipped', header: 'Left out', cell: (c) => n(c.stats.skipped) },
    { key: 'read', header: 'Delivered · read', cell: (c) => (c.channels.includes('whatsapp') ? `${n(c.stats.delivered)} · ${n(c.stats.read)}` : '—') },
    { key: 'replies', header: 'Replies', cell: (c) => n(c.stats.replied + c.replies.attending + c.replies.notAttending + c.replies.interested + c.replies.enquiries) },
    { key: 'at', header: 'Made', cell: (c) => <span className="text-xs">{fmtDateTime(c.createdAt)}<br /><span className="text-faint">{c.createdByName}</span></span>, hidden: true },
  ], [])

  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />
  const a = stats.data
  return (
    <div>
      <Panel className="mb-4" title="Messages in this period" actions={<Segmented value={range} onChange={setRange} options={[{ value: 'month', label: 'This month' }, { value: 'quarter', label: 'Quarter' }, { value: 'year', label: 'Year' }]} />}>
        {a ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead><tr className="text-left text-xs text-faint"><th className="pb-1.5 font-bold">Channel</th>{['Targeted', 'Sent', 'Delivered', 'Read', 'Failed', 'Left out', 'Chat replies'].map((h) => <th key={h} className="pb-1.5 text-right font-bold">{h}</th>)}</tr></thead>
              <tbody>
                {CHANNELS.map((ch) => {
                  const s = a.byChannel[ch]
                  const wa = ch === 'whatsapp'
                  return (
                    <tr key={ch} className="border-t border-line">
                      <td className="py-1.5"><span className="inline-flex items-center gap-1.5"><ChannelIcon channel={ch} /> {CHANNEL_LABEL[ch]}</span></td>
                      <td className="text-right tabular-nums">{n(s.total)}</td><td className="text-right tabular-nums">{n(s.sent)}</td>
                      <td className="text-right tabular-nums" title={wa ? '' : 'Email servers and SMS gateways do not report delivery'}>{wa ? n(s.delivered) : '—'}</td>
                      <td className="text-right tabular-nums">{wa ? n(s.read) : '—'}</td>
                      <td className="text-right tabular-nums">{n(s.failed)}</td><td className="text-right tabular-nums">{n(s.skipped)}</td><td className="text-right tabular-nums">{wa ? n(s.replied) : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-dim">{n(a.replies.rsvp)} invitation answers · {n(a.replies.enquiries)} enquiries (each became a lead) · {n(a.replies.unsubscribes)} stopped messages. Delivered and read are shown only for WhatsApp, as Meta reports them.</p>
          </div>
        ) : <p className="text-[13px] text-faint">Counting…</p>}
      </Panel>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented value={status} onChange={setStatus} options={[
          { value: 'all', label: `All ${list.data ? `(${list.data.counts.all})` : ''}` },
          { value: 'scheduled', label: `Scheduled (${list.data?.counts.scheduled ?? 0})` },
          { value: 'sending', label: `Sending (${list.data?.counts.sending ?? 0})` },
          { value: 'sent', label: `Sent (${list.data?.counts.sent ?? 0})` },
          { value: 'stopped', label: `Stopped (${list.data?.counts.stopped ?? 0})` },
        ]} />
        {can('outreach.send') && <Button className="ml-auto" onClick={() => setPick(true)}><Plus className="h-4 w-4" /> New campaign</Button>}
      </div>
      <DataTable id="outreach-campaigns" rows={list.data?.items} loading={list.isLoading} columns={columns} onRowClick={(c) => setOpen(c.id)}
        empty={<Empty title="No campaigns yet">Pick customers in the Customers tab (or a saved group) and send them a message.</Empty>} />
      {openId && <CampaignSheet id={openId} onClose={() => setOpen(null)} />}
      {pick && <PickAudience onClose={() => setPick(false)} onPick={(a) => { setPick(false); setSend(a) }} />}
      {send && <NewCampaign audience={send} onClose={() => setSend(null)} />}
    </div>
  )
}

function PickAudience({ onClose, onPick }: { onClose: () => void; onPick: (a: Audience) => void }) {
  const groups = useGroups()
  const [g, setG] = useState('')
  const group = groups.data?.find((x) => x.id === g)
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Who gets it?" description="To filter or pick people one by one, use the Customers tab and press Message."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => onPick(group ? { groupId: group.id, filters: {}, label: `Group: ${group.name}` } : { filters: {}, label: 'Everyone in the list' })}><Users className="h-4 w-4" /> Continue</Button></>}>
      <Field label="Audience">
        <Select value={g} onChange={(e) => setG(e.target.value)}>
          <option value="">Everyone in the customer list</option>
          {groups.data?.map((x) => <option key={x.id} value={x.id}>{x.name} ({n(x.people)} people)</option>)}
        </Select>
      </Field>
    </Dialog>
  )
}

type Detail = {
  campaign: Campaign & { content: { sms?: { text?: string }; email?: { subject?: string; body?: string }; whatsapp?: { name?: string; body?: string } } }
  skipped: { channel: Channel; reason: string; text: string; n: number }[]
  messages: { data: { id: string; name: string; channel: Channel; to: string | null; status: MsgStatus; skip: string | null; error: string | null; delivery: string | null; sentAt: string | null; repliedAt: string | null; replies: { kind: string; answer?: string; guests?: number }[] }[]; meta: { page: number; pages: number; total: number } }
}

function CampaignSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [result, setResult] = useState('')
  const [channel, setChannel] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const d = useQuery({ queryKey: ['outreach', 'campaign', id, result, channel, q, page], queryFn: () => get<Detail>(`/outreach/campaigns/${id}${qs({ result: result || undefined, channel: channel || undefined, q: q || undefined, page })}`), placeholderData: keepPreviousData })
  const act = useMutation({
    mutationFn: (what: 'stop' | 'resume' | 'cancel') => post(`/outreach/campaigns/${id}/${what}`),
    onSuccess: (_r, what) => { toast.success(what === 'stop' ? 'Campaign stopped' : what === 'resume' ? 'Campaign resumed' : 'Campaign cancelled'); qc.invalidateQueries({ queryKey: ['outreach'] }) },
    onError: (e) => errMsg(e),
  })
  const c = d.data?.campaign
  return (
    <Sheet open onOpenChange={(v) => !v && onClose()} title={c?.name || 'Campaign'} description={c ? `${CATEGORY_LABEL[c.category]} · ${PURPOSE_LABEL[c.purpose].toLowerCase()} · ${c.audience.label || `${n(c.people)} people`}` : undefined}
      footer={c && can('outreach.send') && (
        <div className="flex gap-2">
          {c.status === 'sending' && <Button variant="secondary" onClick={() => act.mutate('stop')} loading={act.isPending}><Pause className="h-4 w-4" /> Stop</Button>}
          {c.status === 'stopped' && <Button onClick={() => act.mutate('resume')} loading={act.isPending}><Play className="h-4 w-4" /> Resume</Button>}
          {c.status === 'scheduled' && <Button variant="danger" onClick={async () => { if ((await confirm({ title: 'Cancel this campaign?', body: 'Nothing has been sent yet; nothing will be.', confirm: 'Cancel campaign', danger: true })).ok) act.mutate('cancel') }}><Ban className="h-4 w-4" /> Cancel</Button>}
        </div>
      )}>
      {d.error && <ErrorState error={d.error} />}
      {c && d.data && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <Badge tone={CAMPAIGN_TONE[c.status]}>{CAMPAIGN_LABEL[c.status]}</Badge>
            {c.scheduledAt && <span>Scheduled for {fmtDateTime(c.scheduledAt)}</span>}
            {c.startedAt && <span className="text-dim">Started {fmtDateTime(c.startedAt)}</span>}
            {c.finishedAt && <span className="text-dim">· finished {fmtDateTime(c.finishedAt)}</span>}
            <span className="text-faint">· by {c.createdByName}</span>
          </div>
          {c.lastError && <p className="rounded-xl bg-warn-d px-3 py-2 text-[13px] text-warn">Stopped: {c.lastError}</p>}
          {c.event && <p className="text-[13px]">Event: <b>{c.event.date ? fmtDateTime(c.event.date) : '—'}</b>{c.event.place ? ` at ${c.event.place}` : ''}</p>}

          <div className="grid gap-2 sm:grid-cols-3">
            {c.channels.map((ch) => {
              const s = c.byChannel[ch]
              if (!s) return null
              return (
                <div key={ch} className="rounded-xl border border-line p-3 text-[12.5px]">
                  <div className="mb-1 flex items-center gap-1.5 font-bold"><ChannelIcon channel={ch} /> {CHANNEL_LABEL[ch]}</div>
                  <p>{n(s.sent)} sent{s.queued ? ` · ${n(s.queued)} waiting` : ''}</p>
                  {ch === 'whatsapp' ? <p>{n(s.delivered)} delivered · {n(s.read)} read · {n(s.replied)} replied</p> : <p className="text-faint">Accepted by the {ch === 'sms' ? 'gateway' : 'mail server'}</p>}
                  {s.failed > 0 && <p className="text-bad">{n(s.failed)} failed</p>}
                  {d.data.skipped.filter((x) => x.channel === ch).map((x) => <p key={x.reason} className="text-dim">{n(x.n)} left out: {SKIP_LABEL[x.reason] || x.text}</p>)}
                </div>
              )
            })}
          </div>
          {(c.category === 'invitation' || c.replies.enquiries > 0 || c.replies.unsubscribes > 0) && (
            <p className="text-[13px]">
              {c.category === 'invitation' && <>Invitation: <b>{n(c.replies.attending)}</b> attending ({n(c.replies.guests)} people) · {n(c.replies.interested)} interested · {n(c.replies.notAttending)} not attending · </>}
              {n(c.replies.enquiries)} enquiries · {n(c.replies.unsubscribes)} stopped messages
            </p>
          )}
          <details className="text-[12.5px]">
            <summary className="cursor-pointer font-bold text-dim">The message</summary>
            <div className="mt-2 space-y-2">
              {c.content.sms?.text && <p className="whitespace-pre-line rounded-xl bg-s2 px-3 py-2"><b>SMS:</b> {c.content.sms.text}</p>}
              {c.content.email?.subject && <p className="whitespace-pre-line rounded-xl bg-s2 px-3 py-2"><b>Email: {c.content.email.subject}</b>{'\n'}{c.content.email.body}</p>}
              {c.content.whatsapp?.body && <p className="whitespace-pre-line rounded-xl bg-s2 px-3 py-2"><b>WhatsApp ({c.content.whatsapp.name}):</b> {c.content.whatsapp.body}</p>}
            </div>
          </details>

          <div className="flex flex-wrap items-center gap-2">
            <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1) }} placeholder="Name or number…" className="min-w-40" />
            <Select aria-label="Channel" className="w-36" value={channel} onChange={(e) => { setChannel(e.target.value); setPage(1) }}><option value="">All channels</option>{c.channels.map((ch) => <option key={ch} value={ch}>{CHANNEL_LABEL[ch]}</option>)}</Select>
            <Select aria-label="Result" className="w-40" value={result} onChange={(e) => { setResult(e.target.value); setPage(1) }}>
              <option value="">Every message</option><option value="sent">Sent</option><option value="queued">Waiting</option><option value="failed">Failed</option><option value="skipped">Left out</option><option value="delivered">Delivered</option><option value="read">Read</option><option value="replied">Replied</option>
            </Select>
          </div>
          <ul className="divide-y divide-line rounded-xl border border-line text-[13px]">
            {d.data.messages.data.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <ChannelIcon channel={m.channel} />
                <span className="font-semibold">{m.name}</span>
                <span className="text-xs text-faint">{m.to ? (m.channel === 'email' ? m.to : showPhone(m.to)) : ''}</span>
                <span className="ml-auto flex flex-wrap items-center gap-1.5">
                  {m.replies.map((r, i) => <Badge key={i} tone="accent">{r.kind === 'rsvp' ? r.answer?.replace('_', ' ') : r.kind}</Badge>)}
                  {m.repliedAt && <Badge tone="accent">Replied</Badge>}
                  <Badge tone={MSG_TONE[m.status]}>{m.delivery === 'read' ? 'Read' : m.delivery === 'delivered' ? 'Delivered' : MSG_LABEL[m.status]}</Badge>
                </span>
                {(m.skip || m.error) && <p className="w-full text-xs text-dim">{m.skip ? SKIP_LABEL[m.skip] : ''}{m.error ? ` ${m.error}` : ''}</p>}
              </li>
            ))}
            {!d.data.messages.data.length && <li className="px-3 py-4 text-center text-faint">No messages here</li>}
          </ul>
          {d.data.messages.meta.pages > 1 && <Pagination page={d.data.messages.meta.page} pages={d.data.messages.meta.pages} total={d.data.messages.meta.total} onPage={setPage} />}
        </div>
      )}
    </Sheet>
  )
}
