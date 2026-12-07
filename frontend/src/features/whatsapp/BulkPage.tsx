import { useMemo, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Ban, Download, Megaphone, Play, Plus, Square, Trash2, Upload } from 'lucide-react'
import { api, del, download, get, post, qs } from '@/lib/api'
import { uploadFile } from '@/lib/files'
import { LEAD_STAGES, type Page } from '@/lib/types'
import { cn, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, KV, PageHeader, Pagination, Panel, SkeletonRows, StatTabs } from '@/components/ui/misc'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { errMsg, useOrgSettings, usePeople } from '../shared'
import { asCsv, fillTemplate, fmtPhone, numberName, useWaStatus, type Template, type TemplateList } from './api'
import { TemplatePreview } from './Conversation'

type Stats = { total: number; queued: number; sent: number; delivered: number; read: number; replied: number; noReply: number; readNoReply: number; failed: number; skipped: number; addedToLeads: number; alreadyLeads: number }
type Mapping = { kind: 'field' | 'text'; field?: string; text?: string; fallback?: string }
type Audience = { source: 'leads' | 'customers' | 'csv' | 'campaign'; stages?: string[]; priorities?: string[]; sources?: string[]; assigneeId?: string; tag?: string; csvFileId?: string; csvName?: string; campaignId?: string; who?: string }
type Campaign = {
  id: string
  name: string
  numberId: string
  number: { id: string; label: string; displayNumber?: string } | null
  templateId: string
  template: { name: string; language: string; category: string; body: string; header?: string; footer?: string; paramCount: number; headerParamCount: number }
  mapping: Mapping[]
  audience: Audience
  status: 'sending' | 'sent' | 'stopped'
  ratePerMinute: number
  total: number
  createdByName?: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  stoppedAt?: string
  lastError?: string
  stats: Stats
}
type CampaignList = { items: Campaign[]; counts: { all: number; sending: number; sent: number; stopped: number; month: number }; totals: Stats; optOuts: number }
type Recipient = { id: string; phone: string; name?: string; status: string; msgStatus?: string; error?: string; sentAt?: string; deliveredAt?: string; readAt?: string; repliedAt?: string; wasLead?: boolean; addedLeadId?: string }
type Detail = { campaign: Campaign; stats: Stats; recipients: Page<Recipient> }
type Preview = { total: number; duplicates: number; invalid: number; optedOut: number; missing: number; count: number; sample: { phone: string; name?: string; vars: string[]; text: string }[]; skipped: { phone?: string; name?: string; reason: string }[]; fields: string[] }

const STATUS_TONE = { sending: 'info', sent: 'ok', stopped: 'warn' } as const
const STATUS_LABEL = { sending: 'Sending', sent: 'Finished', stopped: 'Stopped' }
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—')

export default function BulkPage() {
  const status = useWaStatus()
  const [filter, setFilter] = useState('all')
  const [creating, setCreating] = useState<Partial<Audience> | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [optOpen, setOptOpen] = useState(false)
  const params = { status: filter === 'all' ? undefined : filter }
  const list = useQuery({
    queryKey: ['whatsapp', 'campaigns', params],
    queryFn: () => get<CampaignList>(`/whatsapp/campaigns${qs(params)}`),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.counts.sending ? 15_000 : false),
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
        <p className="mb-3 rounded-panel border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">WhatsApp is not connected. You can prepare and preview a campaign, but it can only be started after an administrator connects WhatsApp.</p>
      )}
      <StatTabs
        active={filter}
        onSelect={setFilter}
        items={[
          { key: 'all', label: 'All campaigns', value: d?.counts.all ?? '—' },
          { key: 'sending', label: 'Sending', value: d?.counts.sending ?? '—' },
          { key: 'sent', label: 'Finished', value: d?.counts.sent ?? '—' },
          { key: 'stopped', label: 'Stopped', value: d?.counts.stopped ?? '—' },
        ]}
      />
      {t && t.total > 0 && (
        <Panel className="mb-4" title="All campaigns together">
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <KV k="Sent" v={t.sent} />
            <KV k="Delivered" v={`${t.delivered} · ${pct(t.delivered, t.sent)}`} />
            <KV k="Read" v={`${t.read} · ${pct(t.read, t.sent)}`} />
            <KV k="Replied" v={`${t.replied} · ${pct(t.replied, t.sent)}`} />
            <KV k="Failed" v={t.failed} />
            <KV k="Added to leads" v={t.addedToLeads} />
          </dl>
        </Panel>
      )}
      {list.isLoading ? (
        <SkeletonRows rows={5} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !d?.items.length ? (
        <Panel>
          <Empty title="No campaigns yet" icon={<Megaphone className="h-6 w-6" />} action={<Button onClick={() => setCreating({})}>New campaign</Button>}>
            Pick an approved template and an audience from your leads, customers or a CSV file.
          </Empty>
        </Panel>
      ) : (
        <Panel pad={false} className="overflow-hidden">
          <ul>
            {d.items.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => setOpenId(c.id)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-3 text-left hover:bg-hover">
                  <div className="min-w-0 flex-1 basis-56">
                    <b className="block truncate text-[14px]">{c.name}</b>
                    <span className="block truncate text-xs text-dim">
                      {c.template.name} · {numberName(c.number)} · {fmtDateTime(c.createdAt)} · {c.createdByName}
                    </span>
                  </div>
                  <Badge tone={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge>
                  <div className="grid grid-cols-4 gap-3 text-center text-xs sm:gap-5">
                    <span>
                      <b className="block text-[14px]">
                        {c.stats.sent}/{c.stats.total - c.stats.skipped}
                      </b>
                      sent
                    </span>
                    <span>
                      <b className="block text-[14px]">{c.stats.read}</b>read
                    </span>
                    <span>
                      <b className="block text-[14px]">{c.stats.replied}</b>replied
                    </span>
                    <span className={cn(c.stats.failed > 0 && 'text-bad')}>
                      <b className="block text-[14px]">{c.stats.failed}</b>failed
                    </span>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </Panel>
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
    </div>
  )
}

const RESULTS = [
  { key: 'all', label: 'Everyone', stat: 'total' },
  { key: 'delivered', label: 'Delivered', stat: 'delivered' },
  { key: 'read', label: 'Read', stat: 'read' },
  { key: 'replied', label: 'Replied', stat: 'replied' },
  { key: 'noreply', label: 'Did not reply', stat: 'noReply' },
  { key: 'readnoreply', label: 'Read, no reply', stat: 'readNoReply' },
  { key: 'failed', label: 'Failed', stat: 'failed' },
  { key: 'skipped', label: 'Skipped', stat: 'skipped' },
  { key: 'queued', label: 'Waiting', stat: 'queued' },
  { key: 'added', label: 'Added to leads', stat: 'addedToLeads' },
] as const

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
    mutationFn: (a: 'stop' | 'resume') => post(`/whatsapp/campaigns/${id}/${a}`),
    onSuccess: (_r, a) => {
      toast.success(a === 'stop' ? 'Campaign stopped' : 'Campaign resumed')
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
      description={c ? `${c.template.name} · ${numberName(c.number)} · ${c.ratePerMinute} per minute` : undefined}
      footer={
        c && (
          <>
            <Button variant="secondary" loading={exporting} onClick={exportCsv}>
              <Download className="h-4 w-4" /> Export CSV
            </Button>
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
              Started {fmtDateTime(c.startedAt)} by {c.createdByName}
              {c.finishedAt && ` · finished ${fmtDateTime(c.finishedAt)}`}
              {c.stoppedAt && c.status === 'stopped' && ` · stopped ${fmtDateTime(c.stoppedAt)}`}
            </span>
          </div>
          {c.lastError && <p className="rounded-xl bg-bad-d px-3 py-2 text-xs text-bad">Stopped automatically: {c.lastError}</p>}
          <Panel>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <KV k="Sent" v={`${s.sent} of ${s.total - s.skipped}`} />
              <KV k="Delivered" v={`${s.delivered} · ${pct(s.delivered, s.sent)}`} />
              <KV k="Read" v={`${s.read} · ${pct(s.read, s.sent)}`} />
              <KV k="Replied" v={`${s.replied} · ${pct(s.replied, s.sent)}`} />
              <KV k="Did not reply" v={s.noReply} />
              <KV k="Read, no reply" v={s.readNoReply} />
              <KV k="Failed" v={s.failed} />
              <KV k="Skipped" v={s.skipped} />
              <KV k="Added to leads" v={s.addedToLeads} />
              <KV k="Already leads" v={s.alreadyLeads} />
              <KV k="Waiting" v={s.queued} />
            </dl>
            <p className="mt-3 text-[11.5px] text-faint">Delivered and read come from WhatsApp’s receipts; people who turned off read receipts never show as read.</p>
          </Panel>
          {c.status !== 'sending' && (s.noReply > 0 || s.failed > 0) && (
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
          <Field label="Show" className="max-w-xs">
            <Select
              value={result}
              onChange={(e) => {
                setResult(e.target.value)
                setPage(1)
              }}
            >
              {RESULTS.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.label} ({s[r.stat]})
                </option>
              ))}
            </Select>
          </Field>
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead className="bg-s2 text-left text-[11px] uppercase tracking-wider text-faint">
                <tr>
                  <th className="px-3 py-2">Person</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Read</th>
                  <th className="px-3 py-2">Replied</th>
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
                  </tr>
                ))}
              </tbody>
            </table>
            {!q.data!.recipients.data.length && <Empty title="Nobody in this group" />}
          </div>
          <Pagination page={q.data!.recipients.meta.page} pages={q.data!.recipients.meta.pages} total={q.data!.recipients.meta.total} onPage={setPage} />
        </div>
      ) : null}
    </Sheet>
  )
}

const FIELD_LABEL: Record<string, string> = { name: 'Full name', firstName: 'First name', company: 'Company', location: 'Location', interest: 'Interested in', stage: 'Stage', source: 'Source', phone: 'Phone', city: 'City' }

function NewCampaign({ initial, configured, onClose, onCreated }: { initial: Partial<Audience>; configured: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const can = useCan()
  const status = useWaStatus()
  const people = usePeople()
  const org = useOrgSettings()
  const numbers = (status.data?.numbers || []).filter((n) => !n.sample)
  const [numberId, setNumberId] = useState(numbers[0]?.id || '')
  const [templateId, setTemplateId] = useState('')
  const [audience, setAudience] = useState<Audience>({ source: can('leads.view') ? 'leads' : 'customers', stages: [], priorities: [], ...initial } as Audience)
  const [mapping, setMapping] = useState<Mapping[]>([])
  const [name, setName] = useState('')
  const [rate, setRate] = useState(20)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [testPhone, setTestPhone] = useState('')
  const [uploading, setUploading] = useState(false)
  const campaigns = useQuery({ queryKey: ['whatsapp', 'campaigns', {}], queryFn: () => get<CampaignList>('/whatsapp/campaigns'), enabled: audience.source === 'campaign' })
  const tpls = useQuery({
    queryKey: ['whatsapp', 'templates', { numberId, status: 'approved' }],
    queryFn: () => get<TemplateList>(`/whatsapp/templates${qs({ numberId, status: 'approved' })}`),
    enabled: !!numberId,
  })
  const tpl: Template | undefined = tpls.data?.items.find((t) => t.id === templateId)
  const blanks = tpl ? tpl.headerParamCount + tpl.paramCount : 0
  const changed = () => setPreview(null)
  const chooseTpl = (id: string) => {
    const t = tpls.data?.items.find((x) => x.id === id)
    setTemplateId(id)
    const n = t ? t.headerParamCount + t.paramCount : 0
    setMapping(Array.from({ length: n }, (_, i) => (i === (t?.headerParamCount || 0) ? { kind: 'field', field: 'firstName', fallback: 'there' } : { kind: 'text', text: '' })))
    changed()
  }
  const setAud = (p: Partial<Audience>) => {
    setAudience((a) => ({ ...a, ...p }))
    changed()
  }
  const body = useMemo(() => ({ numberId, templateId, mapping, audience }), [numberId, templateId, mapping, audience])
  const mediaHeader = !!tpl?.header?.format && tpl.header.format !== 'TEXT'
  const mappingOk = mapping.length === blanks && mapping.every((m) => (m.kind === 'text' ? !!m.text?.trim() : !!m.field))
  const ready = !!numberId && !!tpl && !mediaHeader && mappingOk && (audience.source !== 'csv' || !!audience.csvFileId) && (audience.source !== 'campaign' || !!audience.campaignId)

  const runPreview = useMutation({ mutationFn: () => post<Preview>('/whatsapp/campaigns/preview', body), onSuccess: setPreview, onError: errMsg })
  const test = useMutation({
    mutationFn: () => post<{ status: string }>('/whatsapp/campaigns/test', { numberId, templateId, phone: testPhone, params: preview!.sample[0].vars }),
    onSuccess: () => toast.success('Test accepted by WhatsApp — check the phone'),
    onError: errMsg,
  })
  const create = useMutation({
    mutationFn: () => post<Campaign>('/whatsapp/campaigns', { ...body, name: name || undefined, ratePerMinute: rate }),
    onSuccess: (c) => {
      toast.success('Campaign started')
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
  const fieldOptions = preview?.fields?.length ? preview.fields : audience.source === 'customers' ? ['name', 'firstName', 'company', 'city', 'phone'] : audience.source === 'leads' ? ['name', 'firstName', 'company', 'location', 'interest', 'stage', 'source', 'phone'] : ['name', 'firstName', 'phone']
  const sources = org?.leadSources || []

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="New bulk campaign"
      description="Only approved templates can be sent in bulk. People who replied STOP are skipped automatically."
      className="max-w-3xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="secondary" disabled={!ready} loading={runPreview.isPending} onClick={() => runPreview.mutate()}>
            Preview audience
          </Button>
          <Button
            disabled={!preview || !preview.count || !configured}
            loading={create.isPending}
            title={configured ? undefined : 'Connect WhatsApp first'}
            onClick={async () => (await confirm({ title: `Send to ${preview!.count} people?`, body: `About ${Math.ceil(preview!.count / rate)} minute(s) at ${rate} per minute. You can stop it at any time.`, confirm: 'Start sending' })).ok && create.mutate()}
          >
            Start campaign
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <section className="grid gap-3 sm:grid-cols-2">
          <Field label="From number">
            <Select
              value={numberId}
              onChange={(e) => {
                setNumberId(e.target.value)
                setTemplateId('')
                setMapping([])
                changed()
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
          <Field label="Template" hint={tpls.data && !tpls.data.items.length ? 'No approved templates for this number’s account yet.' : undefined}>
            <Select value={templateId} onChange={(e) => chooseTpl(e.target.value)} disabled={!numberId}>
              <option value="">Choose an approved template…</option>
              {tpls.data?.items.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.language})
                </option>
              ))}
            </Select>
          </Field>
        </section>
        {mediaHeader && <p className="rounded-xl bg-warn-d px-3 py-2 text-xs text-warn">This template has a photo, video or document header, which cannot be sent from the CRM yet. Choose another template.</p>}

        <section className="space-y-3 rounded-xl border border-line p-3">
          <p className="text-[13px] font-extrabold">Who gets it</p>
          <Segmented
            className="flex-wrap"
            value={audience.source}
            onChange={(v) => setAud({ source: v })}
            options={[
              ...(can('leads.view') ? [{ value: 'leads' as const, label: 'Leads' }] : []),
              ...(can('customers.view') ? [{ value: 'customers' as const, label: 'Customers' }] : []),
              { value: 'csv' as const, label: 'CSV file' },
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
                  {['Hot', 'Warm', 'Cold'].map((p) => (
                    <Checkbox key={p} checked={!!audience.priorities?.includes(p)} onChange={(v) => setAud({ priorities: v ? [...(audience.priorities || []), p] : (audience.priorities || []).filter((x) => x !== p) })} label={p} />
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
                    {(people.data || []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            </div>
          )}
          {audience.source === 'customers' && (
            <Field label="Customer tag (optional)" hint="Leave empty for every customer with a phone number">
              <Input value={audience.tag || ''} onChange={(e) => setAud({ tag: e.target.value || undefined })} maxLength={40} />
            </Field>
          )}
          {audience.source === 'csv' && (
            <Field label="CSV file" hint="First row = column names. Needs a Phone (or Mobile / WhatsApp) column; Name and any other columns can fill blanks. Up to 5,000 rows.">
              <div className="flex flex-wrap items-center gap-2">
                <label className={cn('inline-flex h-9 cursor-pointer items-center gap-2 rounded-xl border border-line bg-surface px-3 text-xs font-bold hover:bg-hover', uploading && 'pointer-events-none opacity-60')}>
                  <Upload className="h-4 w-4" /> {uploading ? 'Uploading…' : audience.csvFileId ? 'Replace file' : 'Upload CSV'}
                  <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => pickCsv(e.target.files?.[0])} />
                </label>
                {audience.csvName && <span className="text-xs text-dim">{audience.csvName}</span>}
              </div>
            </Field>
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
        </section>

        {tpl && !mediaHeader && (
          <section className="space-y-3 rounded-xl border border-line p-3">
            <p className="text-[13px] font-extrabold">Fill the blanks</p>
            {mapping.map((m, i) => {
              const header = i < tpl.headerParamCount
              const n = header ? i + 1 : i - tpl.headerParamCount + 1
              const setM = (p: Partial<Mapping>) => {
                setMapping((all) => all.map((x, j) => (j === i ? { ...x, ...p } : x)))
                changed()
              }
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
                      {audience.source === 'csv' ? (
                        <Field label="Column" hint="CSV column name, e.g. name or city">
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
            {mapping.length === 0 && <p className="text-xs text-dim">This template has no blanks.</p>}
            <TemplatePreview tpl={tpl} head={tpl.header?.example ? [tpl.header.example] : []} body={tpl.examples} />
          </section>
        )}

        <section className="grid gap-3 sm:grid-cols-2">
          <Field label="Campaign name (optional)">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder={tpl ? `${tpl.name} · today` : ''} />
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
        </section>

        {preview && (
          <section className="space-y-3 rounded-xl border border-accent/30 bg-tint/40 p-3">
            <p className="text-[13px] font-extrabold">
              {preview.count} of {preview.total} will get the message
            </p>
            <div className="flex flex-wrap gap-1.5 text-xs">
              {preview.duplicates > 0 && <Badge>{preview.duplicates} duplicate numbers</Badge>}
              {preview.invalid > 0 && <Badge tone="warn">{preview.invalid} invalid or missing numbers</Badge>}
              {preview.optedOut > 0 && <Badge tone="bad">{preview.optedOut} opted out</Badge>}
              {preview.missing > 0 && <Badge tone="warn">{preview.missing} without a value for a blank</Badge>}
            </div>
            {preview.sample.map((x) => (
              <div key={x.phone} className="rounded-xl border border-line bg-surface px-3 py-2 text-[13px]">
                <div className="mb-0.5 text-[11px] font-bold text-faint">
                  {x.name || ''} {fmtPhone(x.phone)}
                </div>
                <p className="whitespace-pre-wrap">{x.text}</p>
              </div>
            ))}
            {preview.skipped.length > 0 && (
              <p className="text-xs text-dim">
                Skipped, for example: {preview.skipped.map((x) => `${x.name || fmtPhone(x.phone)} (${x.reason})`).join('; ')}
              </p>
            )}
            {preview.sample.length > 0 && (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Send one test to" hint={`Uses the first person’s values: ${fillTemplate('{{1}}', preview.sample[0].vars) || '—'}…`} className="flex-1">
                  <Input type="tel" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} placeholder="Your mobile number" />
                </Field>
                <Button variant="secondary" disabled={!configured || testPhone.replace(/\D/g, '').length < 6} loading={test.isPending} onClick={() => test.mutate()}>
                  Send test
                </Button>
              </div>
            )}
          </section>
        )}
      </div>
    </Dialog>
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
