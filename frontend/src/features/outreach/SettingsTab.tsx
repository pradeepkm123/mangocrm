import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, KeyRound, Plus, Send, Trash2, XCircle } from 'lucide-react'
import { get, post, put } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Switch } from '@/components/ui/form'
import { Badge, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg, usePeople } from '../shared'
import { ChannelIcon, useSettings, useTemplates } from './kit'
import { CHANNELS, CHANNEL_LABEL, type Automations, type Channel, type Rule, type Settings } from './types'

/**
 * Customer CRM › Settings: whether each channel can send, the SMS gateway, the consent rule for
 * promotional messages, monthly limits, and the follow-up automations. Only the Super Admin
 * (outreach.manage) changes them; others with the customer list see them read-only.
 */
export default function SettingsTab() {
  const s = useSettings()
  if (s.error) return <ErrorState error={s.error} onRetry={() => s.refetch()} />
  if (!s.data) return <SkeletonRows />
  return (
    <div className="grid gap-4">
      <ChannelsPanel s={s.data} />
      <SmsPanel s={s.data} />
      <RulesPanel s={s.data} />
      <AutomationsPanel canEdit={s.data.canEdit} />
    </div>
  )
}

function ChannelsPanel({ s }: { s: Settings }) {
  const can = useCan()
  const where: Record<Channel, ReactNode> = {
    whatsapp: can('settings.manage') ? <Link className="font-bold text-accent" to="/settings">Settings › WhatsApp numbers</Link> : 'Settings › WhatsApp numbers (an administrator)',
    email: can('mail.manage') ? <Link className="font-bold text-accent" to="/mail?tab=settings">Mail › Settings › Organisation relay</Link> : 'Mail › Settings (an administrator)',
    sms: 'The SMS gateway below',
  }
  const detail: Record<Channel, string> = {
    whatsapp: s.whatsapp.connected ? `${s.whatsapp.numbers.filter((n) => n.sendable).length} number(s) can send · ${s.whatsapp.templates.length} approved template(s) usable` : '',
    email: s.status.email.from ? `From ${s.status.email.from}` : '',
    sms: s.sms.senderId ? `Sender ID ${s.sms.senderId}` : '',
  }
  return (
    <Panel title="Channels">
      <ul className="divide-y divide-line">
        {CHANNELS.map((ch) => {
          const st = s.status[ch]
          return (
            <li key={ch} className="flex flex-wrap items-start gap-3 py-3 first:pt-0 last:pb-0">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-s2"><ChannelIcon channel={ch} className="h-4 w-4" /></span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <b className="text-[14px]">{CHANNEL_LABEL[ch]}</b>
                  {st.ready ? <Badge tone="ok"><CheckCircle2 className="h-3 w-3" /> Ready</Badge> : <Badge tone="warn"><XCircle className="h-3 w-3" /> Not ready</Badge>}
                </div>
                <p className="text-xs text-dim">{st.ready ? detail[ch] || 'Can send' : st.problem}</p>
                <p className="text-xs text-faint">Set up in: {where[ch]}</p>
              </div>
            </li>
          )
        })}
      </ul>
      <p className="mt-3 text-xs text-faint">
        Email and SMS show “Sent” once the mail server or gateway accepts the message; they do not report delivery. WhatsApp also shows delivered, read and replied.
      </p>
      {s.canEdit && <TestSend s={s} />}
    </Panel>
  )
}

function TestSend({ s }: { s: Settings }) {
  const [channel, setChannel] = useState<'sms' | 'email'>(s.status.sms.ready || !s.status.email.ready ? 'sms' : 'email')
  const [to, setTo] = useState('')
  const m = useMutation({
    mutationFn: () => post<{ status: string; ref: string | null }>('/outreach/settings/test', { channel, to }),
    onSuccess: (r) => toast.success(`Test ${channel === 'sms' ? 'SMS' : 'email'} accepted${r.ref ? ` (ref ${r.ref})` : ''}. Check that it arrived.`),
    onError: (e) => errMsg(e),
  })
  return (
    <div className="mt-4 rounded-2xl border border-line bg-s2/50 p-3">
      <p className="mb-2 text-[13px] font-bold">Send a test</p>
      <div className="flex flex-wrap items-end gap-2">
        <Segmented value={channel} onChange={(c) => { setChannel(c); setTo('') }} label="Test channel" options={[{ value: 'sms', label: 'SMS' }, { value: 'email', label: 'Email' }]} />
        <Input className="w-64" aria-label={channel === 'sms' ? 'Mobile number' : 'Email address'} value={to} onChange={(e) => setTo(e.target.value)} placeholder={channel === 'sms' ? '98400 70001' : 'you@example.com'} inputMode={channel === 'sms' ? 'tel' : 'email'} />
        <Button variant="secondary" onClick={() => m.mutate()} loading={m.isPending} disabled={to.trim().length < 3 || !s.status[channel].ready}><Send className="h-4 w-4" /> Send test</Button>
      </div>
      {!s.status[channel].ready && <p className="mt-1.5 text-xs text-warn">{s.status[channel].problem}</p>}
    </div>
  )
}

type Pair = { name: string; value: string }
/** A common layout for Indian DLT gateways; each provider names its parameters a little differently. */
const TYPICAL: Pair[] = [
  { name: 'apikey', value: '{api_key}' },
  { name: 'sender', value: '{sender}' },
  { name: 'numbers', value: '{to10}' },
  { name: 'message', value: '{message}' },
  { name: 'template_id', value: '{template_id}' },
  { name: 'entity_id', value: '{entity_id}' },
]

function SmsPanel({ s }: { s: Settings }) {
  const qc = useQueryClient()
  const [f, setF] = useState(() => ({
    enabled: s.sms.enabled,
    url: s.sms.url || '',
    method: s.sms.method || 'GET',
    format: s.sms.format || 'form',
    params: (s.sms.params || []) as Pair[],
    headers: (s.sms.headers || []) as Pair[],
    senderId: s.sms.senderId || '',
    entityId: s.sms.entityId || '',
    successText: s.sms.successText || '',
    apiKey: '',
  }))
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const save = useMutation({
    mutationFn: (apiKey?: string | null) => put<Settings>('/outreach/settings', {
      sms: {
        enabled: f.enabled, url: f.url.trim(), method: f.method, format: f.format,
        params: f.params.filter((p) => p.name.trim()), headers: f.headers.filter((p) => p.name.trim()),
        senderId: f.senderId, entityId: f.entityId, successText: f.successText,
        ...(apiKey === null ? { apiKey: null } : f.apiKey.trim() ? { apiKey: f.apiKey.trim() } : {}),
      },
    }),
    onSuccess: (r, apiKey) => { qc.setQueryData(['outreach', 'settings'], r); set({ apiKey: '' }); toast.success(apiKey === null ? 'API key removed' : 'SMS gateway saved') },
    onError: (e) => errMsg(e),
  })
  if (!s.canEdit) {
    return (
      <Panel title="SMS gateway">
        <p className="text-[13px] text-dim">{s.sms.enabled ? `On${s.sms.senderId ? `, sender ID ${s.sms.senderId}` : ''}.` : 'Off.'} The Super Admin sets the gateway up.</p>
      </Panel>
    )
  }
  const usesKey = JSON.stringify([f.params, f.headers]).includes('{api_key}')
  const rows = (key: 'params' | 'headers', label: string) => (
    <div className="space-y-2">
      {f[key].map((p, i) => (
        <div key={i} className="flex gap-2">
          <Input aria-label={`${label} ${i + 1} name`} className="w-40" value={p.name} onChange={(e) => set({ [key]: f[key].map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} placeholder="name" />
          <Input aria-label={`${label} ${i + 1} value`} className="flex-1 font-mono text-[12.5px]" value={p.value} onChange={(e) => set({ [key]: f[key].map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} placeholder="{message}" />
          <Button variant="ghost" size="icon" aria-label={`Remove ${label} ${i + 1}`} onClick={() => set({ [key]: f[key].filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
        </div>
      ))}
      <Button size="sm" variant="secondary" onClick={() => set({ [key]: [...f[key], { name: '', value: '' }] })} disabled={f[key].length >= (key === 'params' ? 20 : 10)}><Plus className="h-3.5 w-3.5" /> Add {label}</Button>
    </div>
  )
  return (
    <Panel title="SMS gateway" actions={<Badge tone={s.status.sms.ready ? 'ok' : 'neutral'}>{s.status.sms.ready ? 'Ready' : f.enabled ? 'Not ready' : 'Off'}</Badge>}>
      <p className="mb-4 text-[13px] text-dim">
        Any SMS provider with an HTTPS API (MSG91, Textlocal, Fast2SMS, a telecom’s own gateway…). Promotional and service SMS in India need the
        sender ID and each message’s template registered on DLT; put the DLT template ID on each SMS template.
      </p>
      <div className="grid gap-4">
        <Switch checked={f.enabled} onChange={(v) => set({ enabled: v })} label="Send SMS through this gateway" />
        <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
          <Field label="Gateway address (https)"><Input value={f.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://api.provider.example/send" inputMode="url" /></Field>
          <Field label="Method"><Segmented value={f.method} onChange={(v) => set({ method: v })} options={[{ value: 'GET', label: 'GET' }, { value: 'POST', label: 'POST' }]} /></Field>
          {f.method === 'POST' && <Field label="Body"><Segmented value={f.format} onChange={(v) => set({ format: v })} options={[{ value: 'form', label: 'Form' }, { value: 'json', label: 'JSON' }]} /></Field>}
        </div>
        <Field label="Parameters" hint={<>Placeholders: {s.placeholders.map((p) => <code key={p} className="mr-1 rounded bg-s2 px-1">{`{${p}}`}</code>)}. One must carry <code>{'{message}'}</code> and one <code>{'{to}'}</code> (with 91) or <code>{'{to10}'}</code> (10 digits).</>}>
          {rows('params', 'parameter')}
        </Field>
        {!f.params.length && <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => set({ params: TYPICAL })}>Start from a typical layout</Button>}
        <Field label="Headers" hint="Some providers want the key in a header, such as authkey: {api_key}">{rows('headers', 'header')}</Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Sender ID" hint="6 letters, as on DLT"><Input value={f.senderId} maxLength={20} onChange={(e) => set({ senderId: e.target.value })} placeholder="MANGOF" /></Field>
          <Field label="DLT entity ID"><Input value={f.entityId} maxLength={40} onChange={(e) => set({ entityId: e.target.value })} /></Field>
          <Field label="Success text" hint="Optional: words the gateway’s answer contains when it accepted the SMS"><Input value={f.successText} maxLength={60} onChange={(e) => set({ successText: e.target.value })} placeholder="success" /></Field>
        </div>
        <Field label="API key" hint={s.sms.apiKeySet ? 'Saved, stored encrypted and never shown. Type a new one to replace it.' : usesKey ? 'Needed: a parameter or header uses {api_key}.' : 'Only if a parameter or header uses {api_key}.'}>
          <div className="flex gap-2">
            <Input type="password" autoComplete="off" className="flex-1" value={f.apiKey} onChange={(e) => set({ apiKey: e.target.value })} placeholder={s.sms.apiKeySet ? '••••••••  (saved)' : 'Paste the key'} />
            {s.sms.apiKeySet && <Button variant="ghost" onClick={() => save.mutate(null)} disabled={save.isPending}><KeyRound className="h-4 w-4" /> Remove key</Button>}
          </div>
        </Field>
        <div className="flex justify-end"><Button onClick={() => save.mutate(undefined)} loading={save.isPending}>Save gateway</Button></div>
      </div>
    </Panel>
  )
}

function RulesPanel({ s }: { s: Settings }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ promoDefault: s.promoDefault, smsMonthlyLimit: String(s.smsMonthlyLimit), emailMonthlyLimit: String(s.emailMonthlyLimit), ratePerMinute: String(s.ratePerMinute), contactPhone: s.contactPhone || '' })
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const save = useMutation({
    mutationFn: () => put<Settings>('/outreach/settings', { promoDefault: f.promoDefault, smsMonthlyLimit: Number(f.smsMonthlyLimit), emailMonthlyLimit: Number(f.emailMonthlyLimit), ratePerMinute: Number(f.ratePerMinute), contactPhone: f.contactPhone }),
    onSuccess: (r) => { qc.setQueryData(['outreach', 'settings'], r); toast.success('Saved') },
    onError: (e) => errMsg(e),
  })
  const ro = !s.canEdit
  const use = (ch: 'sms' | 'email') => {
    const u = s.usage[ch]
    const pct = u.limit ? Math.min(100, Math.round(((u.sent + u.waiting) / u.limit) * 100)) : 100
    return (
      <div>
        <div className="flex justify-between text-xs"><b>{CHANNEL_LABEL[ch]}</b><span className="text-dim">{u.sent} sent{u.waiting ? ` + ${u.waiting} waiting` : ''} of {u.limit}</span></div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-s2" role="meter" aria-label={`${CHANNEL_LABEL[ch]} this month`} aria-valuemin={0} aria-valuemax={u.limit} aria-valuenow={u.sent + u.waiting}>
          <div className={`h-full rounded-full ${pct >= 90 ? 'bg-bad' : pct >= 70 ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
        </div>
      </div>
    )
  }
  return (
    <Panel title="Consent and limits">
      <div className="grid gap-4">
        <Field label="Promotional messages (new products, festivals, invitations) go to">
          <Segmented value={f.promoDefault} onChange={(v) => !ro && set({ promoDefault: v })} className="flex-wrap" options={[
            { value: 'ask', label: 'Only customers who said yes', disabled: ro },
            { value: 'send', label: 'Everyone who has not said no', disabled: ro },
          ]} />
        </Field>
        {f.promoDefault === 'send' && (
          <p className="flex gap-2 rounded-2xl border border-warn/30 bg-warn-d p-3 text-xs">
            <AlertTriangle className="h-4 w-4 shrink-0 text-warn" />
            <span>WhatsApp’s rules require that customers agreed to hear from you, and TRAI’s rules require consent for promotional SMS.
              Choose this only if customers agree when they buy (for example on the invoice or warranty card), and record it. Service messages
              (follow-ups, maintenance, warranty) go to everyone who has not said no either way.</span>
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="SMS a month"><Input type="number" min={0} disabled={ro} value={f.smsMonthlyLimit} onChange={(e) => set({ smsMonthlyLimit: e.target.value })} /></Field>
          <Field label="Emails a month"><Input type="number" min={0} disabled={ro} value={f.emailMonthlyLimit} onChange={(e) => set({ emailMonthlyLimit: e.target.value })} /></Field>
          <Field label="Messages a minute" hint="Per channel"><Input type="number" min={1} max={300} disabled={ro} value={f.ratePerMinute} onChange={(e) => set({ ratePerMinute: e.target.value })} /></Field>
          <Field label="Contact number in messages" hint="{contact}; the company phone when empty"><Input disabled={ro} value={f.contactPhone} onChange={(e) => set({ contactPhone: e.target.value })} placeholder="1800 123 4567" /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">{use('sms')}{use('email')}</div>
        <p className="-mt-2 text-xs text-faint">This month; counts start again on {fmtDate(s.usage.resetsOn)}. WhatsApp uses its own monthly template limit (WhatsApp › Settings).</p>
        {!ro && <div className="flex justify-end"><Button onClick={() => save.mutate()} loading={save.isPending}>Save</Button></div>}
      </div>
    </Panel>
  )
}

const KINDS: { key: keyof Automations; title: string; timing: 'days' | 'months'; text: (n: number) => string; range: [number, number] }[] = [
  { key: 'installation', title: 'Installation check', timing: 'days', text: (n) => `${n} day(s) after a unit with a serial number is sold`, range: [0, 90] },
  { key: 'maintenance', title: 'Maintenance visit', timing: 'months', text: (n) => `Every ${n} month(s) after the sale`, range: [1, 36] },
  { key: 'feedback', title: 'Feedback after service', timing: 'days', text: (n) => `${n} day(s) after a service job is resolved`, range: [0, 60] },
  { key: 'warranty_end', title: 'Warranty ending', timing: 'days', text: (n) => `When a warranty ends within ${n} day(s)`, range: [1, 180] },
]

function AutomationsPanel({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['outreach', 'automations'], queryFn: () => get<Automations>('/outreach/automations') })
  const [draft, setDraft] = useState<Automations | null>(null)
  const templates = useTemplates()
  const people = usePeople()
  const a = draft || q.data
  const save = useMutation({
    mutationFn: () => put<Automations>('/outreach/automations', a),
    onSuccess: (r) => { qc.setQueryData(['outreach', 'automations'], r); setDraft(null); toast.success('Automations saved') },
    onError: (e) => errMsg(e),
  })
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!a) return <Panel title="Follow-up automations"><SkeletonRows rows={3} /></Panel>
  const service = (templates.data || []).filter((t) => t.purpose === 'service')
  const set = (k: keyof Automations, p: Partial<Rule>) => setDraft({ ...a, [k]: { ...a[k], ...p } })
  return (
    <Panel title="Follow-up automations" actions={draft && <Badge tone="warn">Not saved</Badge>}>
      <p className="mb-4 text-[13px] text-dim">
        Each rule makes a follow-up once per unit or job, checked every hour, and can send a service message (from a service template) at the same time.
        The person chosen gets a notification.
      </p>
      <ul className="grid gap-3">
        {KINDS.map((k) => {
          const r = a[k.key]
          const n = (k.timing === 'days' ? r.days : r.months) ?? 0
          const tpl = service.find((t) => t.id === r.templateId)
          return (
            <li key={k.key} className={`rounded-2xl border p-4 ${r.enabled ? 'border-accent/40 bg-tint/40' : 'border-line'}`}>
              <Switch checked={r.enabled} disabled={!canEdit} onChange={(v) => set(k.key, { enabled: v })} label={k.title} hint={k.text(n)} />
              {r.enabled && (
                <div className="mt-3 grid gap-3 sm:grid-cols-[8rem_1fr_1fr]">
                  <Field label={k.timing === 'days' ? 'Days' : 'Months'}>
                    <Input type="number" min={k.range[0]} max={k.range[1]} disabled={!canEdit} value={String(n)} onChange={(e) => set(k.key, { [k.timing]: Number(e.target.value) })} />
                  </Field>
                  <Field label="Give to">
                    <Select disabled={!canEdit} value={r.assigneeId || ''} onChange={(e) => set(k.key, { assigneeId: e.target.value || null })}>
                      <option value="">Nobody (shows in Due for everyone)</option>
                      {people.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </Select>
                  </Field>
                  <Field label="Message (optional)">
                    <Select disabled={!canEdit} value={r.templateId || ''} onChange={(e) => {
                      const t = service.find((x) => x.id === e.target.value)
                      set(k.key, { templateId: t?.id || null, channels: t ? t.channels.slice(0, 1) : [] })
                    }}>
                      <option value="">No message, the follow-up only</option>
                      {service.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </Select>
                  </Field>
                  {tpl && (
                    <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
                      <span className="text-xs text-dim">Send by (the first one that reaches them):</span>
                      {tpl.channels.map((ch) => (
                        <Checkbox key={ch} checked={r.channels.includes(ch)} onChange={(v) => canEdit && set(k.key, { channels: v ? [...r.channels, ch] : r.channels.filter((x) => x !== ch) })} label={CHANNEL_LABEL[ch]} />
                      ))}
                    </div>
                  )}
                  {r.templateId && !tpl && templates.data && <p className="text-xs text-warn sm:col-span-3">The chosen template was removed or is promotional; choose another.</p>}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {!service.length && templates.data && <p className="mt-3 text-xs text-faint">No service templates yet: make one in the Templates tab to send a message with a rule.</p>}
      {canEdit && (
        <div className="mt-4 flex justify-end gap-2">
          {draft && <Button variant="ghost" onClick={() => setDraft(null)}>Undo changes</Button>}
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!draft}>Save automations</Button>
        </div>
      )}
    </Panel>
  )
}
