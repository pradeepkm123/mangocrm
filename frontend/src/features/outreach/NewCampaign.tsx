import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, Plus } from 'lucide-react'
import { post } from '@/lib/api'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { ChannelIcon, useTemplates } from './kit'
import { TemplateDialog } from './TemplatesTab'
import { CATEGORY_LABEL, CHANNEL_LABEL, PURPOSE_LABEL, SKIP_LABEL, showPhone, type Channel, type Preview } from './types'

export type Audience = { contactIds?: string[]; groupId?: string; filters?: Record<string, unknown>; label: string }

const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)

/**
 * A new campaign for an audience (filters, a group, or people picked by hand): the template, its
 * channels, the event for an invitation, now or later. The preview counts who gets it on each
 * channel and who is left out and why, before anything is sent.
 */
export function NewCampaign({ audience, onClose }: { audience: Audience; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const nav = useNavigate()
  const templates = useTemplates()
  const [templateId, setTemplateId] = useState('')
  const [name, setName] = useState('')
  const [channels, setChannels] = useState<Channel[]>([])
  const [rule, setRule] = useState<'each' | 'first'>('each')
  const [when, setWhen] = useState<'now' | 'later'>('now')
  const [at, setAt] = useState(local(new Date(Date.now() + 60 * 60_000)))
  const [eventAt, setEventAt] = useState('')
  const [place, setPlace] = useState('')
  const [newTpl, setNewTpl] = useState(false)
  const tpl = templates.data?.find((t) => t.id === templateId)
  useEffect(() => { if (tpl) setChannels(tpl.channels) }, [tpl?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const needsEvent = !!tpl && (tpl.category === 'invitation' || tpl.fields.some((f) => f.startsWith('event_')))
  const body = useMemo(() => ({
    templateId, channels, rule, name: name || undefined,
    audience: { ...(audience.contactIds ? { contactIds: audience.contactIds } : { groupId: audience.groupId || undefined, filters: audience.filters || {} }), label: audience.label },
    ...(needsEvent ? { event: { date: eventAt ? new Date(eventAt).toISOString() : undefined, place: place || undefined } } : {}),
    when, ...(when === 'later' ? { scheduledAt: new Date(at).toISOString() } : {}),
  }), [templateId, channels, rule, name, audience, needsEvent, eventAt, place, when, at])
  const previewKey = JSON.stringify({ ...body, when: undefined, scheduledAt: undefined, name: undefined })
  const preview = useQuery({
    queryKey: ['outreach', 'preview', previewKey],
    queryFn: () => post<Preview>('/outreach/campaigns/preview', body),
    enabled: !!templateId && channels.length > 0 && (!needsEvent || !!eventAt),
    retry: false,
    staleTime: 15_000,
  })
  const create = useMutation({
    mutationFn: () => post<{ id: string; status: string }>('/outreach/campaigns', body),
    onSuccess: (c) => {
      toast.success(c.status === 'scheduled' ? 'Campaign scheduled' : 'Campaign started: messages are going out')
      qc.invalidateQueries({ queryKey: ['outreach'] })
      onClose()
      nav(`/outreach?tab=campaigns&campaign=${c.id}`)
    },
    onError: (e) => errMsg(e),
  })
  const p = preview.data
  const blocked = p ? channels.filter((ch) => p.channels[ch] && !p.channels[ch]!.ready) : []

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Send a message" description={`To: ${audience.label}`} className="max-w-3xl"
      footer={<>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={() => create.mutate()} loading={create.isPending} disabled={!p || !p.queued || blocked.length > 0 || preview.isFetching}>
          {when === 'later' ? 'Schedule' : p?.queued ? `Send ${p.queued.toLocaleString('en-IN')} messages` : 'Send'}
        </Button>
      </>}>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Message template">
            <div className="flex gap-2">
              <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                <option value="">Choose…</option>
                {templates.data?.map((t) => <option key={t.id} value={t.id}>{t.name} · {CATEGORY_LABEL[t.category]} ({PURPOSE_LABEL[t.purpose].toLowerCase()})</option>)}
              </Select>
              {can('outreach.send') && <Button variant="secondary" size="icon" aria-label="New template" title="New template" onClick={() => setNewTpl(true)}><Plus className="h-4 w-4" /></Button>}
            </div>
          </Field>
          <Field label="Campaign name" hint="Optional: the template’s name and today’s date otherwise"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={tpl ? `${tpl.name} · ${new Date().toLocaleDateString('en-IN')}` : ''} /></Field>
        </div>
        {templates.data && !templates.data.length && <p className="text-[13px] text-dim">There are no templates yet. Add one with the + button: the text for SMS and email, or an approved WhatsApp template.</p>}

        {tpl && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Channels">
                <div className="flex flex-wrap gap-4">
                  {tpl.channels.map((ch) => <Checkbox key={ch} checked={channels.includes(ch)} onChange={(on) => setChannels((l) => (on ? [...l, ch] : l.filter((x) => x !== ch)))} label={CHANNEL_LABEL[ch]} />)}
                </div>
              </Field>
              {channels.length > 1 && (
                <Field label="Each person gets it">
                  <Segmented value={rule} onChange={setRule} options={[{ value: 'each', label: 'On every channel' }, { value: 'first', label: 'On the first that works' }]} />
                </Field>
              )}
            </div>
            {needsEvent && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Event date and time"><Input type="datetime-local" value={eventAt} onChange={(e) => setEventAt(e.target.value)} /></Field>
                <Field label="Event place"><Input value={place} onChange={(e) => setPlace(e.target.value)} placeholder="Anna Nagar showroom, Chennai" /></Field>
              </div>
            )}
            <div className="flex flex-wrap items-end gap-3">
              <Field label="When"><Segmented value={when} onChange={setWhen} options={[{ value: 'now', label: 'Now' }, { value: 'later', label: 'At a time' }]} /></Field>
              {when === 'later' && <Field label="Send at"><Input type="datetime-local" value={at} min={local(new Date())} onChange={(e) => setAt(e.target.value)} /></Field>}
            </div>
            {tpl.purpose === 'promo' && <p className="text-xs text-faint">Promotional: it goes only to people who agreed on that channel (unless the Super Admin chose otherwise in Settings). Everyone else is left out and counted.</p>}
          </>
        )}

        {preview.error && <p className="flex items-start gap-2 rounded-xl bg-bad-d px-3 py-2 text-[13px] text-bad"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {(preview.error as Error).message}</p>}
        {p && (
          <div className="rounded-2xl border border-line p-3">
            <p className="mb-2 text-[13px]"><b>{p.people.toLocaleString('en-IN')}</b> people in the audience · <b>{p.queued.toLocaleString('en-IN')}</b> messages will go out{preview.isFetching ? ' (counting…)' : ''}</p>
            <div className="grid gap-2 sm:grid-cols-3">
              {channels.map((ch) => {
                const c = p.channels[ch]
                if (!c) return null
                const skipped = Object.entries(c.skipped).filter(([k]) => k !== 'not_ready')
                return (
                  <div key={ch} className="rounded-xl bg-s2 p-2.5 text-[12.5px]">
                    <div className="mb-1 flex items-center gap-1.5 font-bold"><ChannelIcon channel={ch} /> {CHANNEL_LABEL[ch]}</div>
                    {!c.ready ? <p className="text-bad">{c.problem}</p> : (
                      <>
                        <p className="flex items-center gap-1 text-ok"><CheckCircle2 className="h-3.5 w-3.5" /> {c.queued.toLocaleString('en-IN')} will get it</p>
                        {skipped.map(([k, n]) => <p key={k} className="text-dim">{n.toLocaleString('en-IN')} left out: {SKIP_LABEL[k] || k}</p>)}
                      </>
                    )}
                  </div>
                )
              })}
            </div>
            {(['sms', 'email'] as const).filter((ch) => channels.includes(ch)).map((ch) => {
              const u = p.limits[ch]
              const n = p.channels[ch]?.queued || 0
              return u.sent + u.waiting + n > u.limit ? <p key={ch} className="mt-2 text-[12.5px] text-bad">This is more {ch === 'sms' ? 'SMS' : 'email'} than this month’s limit allows ({u.limit.toLocaleString('en-IN')}; {(u.sent + u.waiting).toLocaleString('en-IN')} used or waiting).</p> : null
            })}
            {p.limits.whatsapp && (p.channels.whatsapp?.queued || 0) > p.limits.whatsapp.left && <p className="mt-2 text-[12.5px] text-bad">Only {p.limits.whatsapp.left.toLocaleString('en-IN')} WhatsApp template messages are left this month.</p>}
            {p.sample.length > 0 && (
              <div className="mt-3 space-y-2">
                <p className="text-xs font-bold text-faint">As it will be sent</p>
                {p.sample.map((s) => (
                  <div key={s.channel} className="rounded-xl border border-line px-3 py-2 text-[12.5px]">
                    <div className="mb-1 flex items-center gap-1.5 text-xs text-faint"><ChannelIcon channel={s.channel} /> To {s.name} · {s.channel === 'email' ? s.to : showPhone(s.to)}</div>
                    {s.subject && <p className="font-bold">{s.subject}</p>}
                    <p className="whitespace-pre-line">{s.body}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {tpl && !p && !preview.error && (!needsEvent || eventAt) && <Badge tone="neutral">Counting the audience…</Badge>}
      </div>
      {newTpl && <TemplateDialog onClose={() => setNewTpl(false)} onSaved={(t) => setTemplateId(t.id)} />}
    </Dialog>
  )
}
