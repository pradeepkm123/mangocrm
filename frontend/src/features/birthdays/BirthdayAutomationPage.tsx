import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Cake, Mail, MessageCircle, RotateCw } from 'lucide-react'
import { api, get, post, put, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { allowed, type Access } from '@/components/layout/nav'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Switch, Textarea } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows, StatTabs } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { dayLabel, t12, useServerErrors } from '../hr/ui'

type Channel = 'whatsapp' | 'email'
type Settings = {
  enabled: boolean
  time: string
  timezone: string
  channels: Record<Channel, boolean>
  subject: string
  message: string
  whatsapp: { numberId: string | null; templateId: string | null }
}
type Person = { id: string; name: string; title: string | null; email: string | null; phone: string | null; invited: boolean }
type Wish = { id: string; userId: string; name: string; date: string; channel: Channel; to: string | null; status: 'sending' | 'sent' | 'failed'; error?: string; preview?: string; attempts: number; sentAt?: string; sample: boolean }
type Overview = {
  settings: Settings
  today: string
  company: string
  tiles: { today: number; upcoming: number; sent: number; failed: number; samples: number }
  todayList: { user: Person; date: string; wished: boolean; deliveries: Wish[] }[]
  upcoming: { user: Person; date: string; inDays: number }[]
  missingDob: Person[]
  channels: { email: { ready: boolean; from: string | null; problem: string | null }; whatsapp: { ready: boolean; problem: string | null } }
  whatsapp: {
    connected: boolean
    numbers: { id: string; label: string; display: string | null; wabaId: string; sample: boolean; sendable: boolean }[]
    templates: { id: string; name: string; language: string; wabaId: string; body: string; paramCount: number }[]
  }
}
type Tab = 'today' | 'upcoming' | 'sent' | 'failed'

const CHANNEL: Record<Channel, { label: string; icon: typeof Mail }> = {
  whatsapp: { label: 'WhatsApp', icon: MessageCircle },
  email: { label: 'Email', icon: Mail },
}
const KEY = ['birthdays', 'automation']
const firstName = (name: string) => name.trim().replace(/^(mr|ms|mrs|miss|dr)\.?\s+/i, '').split(/\s+/)[0] || name
const fill = (text: string, name: string, company: string) =>
  text.replace(/\{name\}/g, name).replace(/\{first_name\}/g, firstName(name)).replace(/\{company\}/g, company)

export default function BirthdayAutomationPage() {
  const q = useQuery({ queryKey: KEY, queryFn: () => get<Overview>('/birthday-automation') })
  const [tab, setTab] = useState<Tab>('today')
  const d = q.data
  return (
    <div>
      <PageHeader
        kicker="HR"
        title="Birthday Automation"
        subtitle="Every employee gets a personal wish on their birthday — in the app, on WhatsApp and by email."
        actions={d && <Badge tone={d.settings.enabled ? 'ok' : 'neutral'} className="px-3 py-1 text-[12.5px]">{d.settings.enabled ? 'Enabled' : 'Off'}</Badge>}
      />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows rows={8} /> : (
        <>
          <StatTabs
            active={tab}
            onSelect={(k) => setTab(k as Tab)}
            items={[
              { key: 'today', label: 'Today’s birthdays', value: d.tiles.today, color: '#7c4dff' },
              { key: 'upcoming', label: 'Upcoming (30 days)', value: d.tiles.upcoming, color: '#2f6fe4' },
              { key: 'sent', label: 'Messages sent', value: d.tiles.sent, color: '#16a34a' },
              { key: 'failed', label: 'Failed messages', value: d.tiles.failed, color: '#dc2626' },
            ]}
          />
          {d.tiles.samples > 0 && (
            <p className="-mt-2 mb-4 text-xs text-dim">Includes {d.tiles.samples} sample messages from the demo data, marked <b>Sample</b>: nothing was sent for those.</p>
          )}
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 space-y-5">
              {tab === 'today' && <TodayPanel d={d} />}
              {tab === 'upcoming' && <UpcomingPanel d={d} />}
              {(tab === 'sent' || tab === 'failed') && <HistoryPanel status={tab} />}
              {d.missingDob.length > 0 && (
                <Panel title="No date of birth yet" actions={<Link to="/team" className="text-xs font-bold text-accent hover:underline">Open Team</Link>}>
                  <p className="mb-2 text-[13px] text-dim">These people get no wishes until a date of birth is saved (Team → Edit member, or Holidays → My birthday).</p>
                  <div className="flex flex-wrap gap-1.5">{d.missingDob.map((p) => <Badge key={p.id}>{p.name}</Badge>)}</div>
                </Panel>
              )}
            </div>
            <div className="space-y-5">
              <SettingsPanel key={JSON.stringify(d.settings)} d={d} />
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/** Status of one channel for one person today. */
function DeliveryChip({ w, channel, d }: { w?: Wish; channel: Channel; d: Overview }) {
  const Icon = CHANNEL[channel].icon
  const label = CHANNEL[channel].label
  if (w) {
    return (
      <Badge tone={w.status === 'sent' ? 'ok' : w.status === 'failed' ? 'bad' : 'info'} className="gap-1.5">
        <Icon className="h-3.5 w-3.5" />{label} {w.status === 'sent' ? 'sent' : w.status === 'failed' ? 'failed' : 'sending'}{w.sample && ' · Sample'}
      </Badge>
    )
  }
  const off = !d.settings.enabled || !d.settings.channels[channel]
  return <Badge className="gap-1.5"><Icon className="h-3.5 w-3.5" />{label} {off ? 'off' : `at ${t12(d.settings.time)}`}</Badge>
}

function TodayPanel({ d }: { d: Overview }) {
  return (
    <Panel title={<span className="inline-flex items-center gap-2"><Cake className="h-4 w-4 text-accent" /> Today’s birthdays · {dayLabel(d.today, { weekday: 'long', day: 'numeric', month: 'long' })}</span>}>
      {!d.todayList.length ? <Empty title="No birthdays today">Upcoming birthdays are on the next tile.</Empty> : (
        <ul className="space-y-3">
          {d.todayList.map((b) => (
            <li key={b.user.id} className="rounded-2xl bg-tint p-3.5">
              <div className="flex items-center gap-3">
                <Avatar name={b.user.name} />
                <div className="min-w-0 flex-1">
                  <b className="block truncate">{b.user.name}</b>
                  <span className="block truncate text-xs text-dim">{[b.user.title, b.user.phone, b.user.email].filter(Boolean).join(' · ')}</span>
                </div>
                <Badge tone={b.wished ? 'accent' : 'neutral'}>{b.wished ? 'Wished in the app' : d.settings.enabled ? `App at ${t12(d.settings.time)}` : 'Automation off'}</Badge>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {(['whatsapp', 'email'] as Channel[]).map((c) => <DeliveryChip key={c} channel={c} d={d} w={b.deliveries.find((w) => w.channel === c)} />)}
              </div>
              {b.deliveries.filter((w) => w.status === 'failed').map((w) => (
                <div key={w.id} className="mt-2 flex items-start gap-2 text-xs">
                  <span className="min-w-0 flex-1 text-bad">{CHANNEL[w.channel].label}: {w.error}</span>
                  {!w.sample && <RetryButton id={w.id} />}
                </div>
              ))}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function UpcomingPanel({ d }: { d: Overview }) {
  return (
    <Panel title="Upcoming birthdays · next 30 days">
      {!d.upcoming.length ? <Empty title="No birthdays in the next 30 days" /> : (
        <ul className="divide-y divide-line">
          {d.upcoming.map((b) => (
            <li key={b.user.id} className="flex items-center gap-3 py-2.5 text-[13px]">
              <Avatar name={b.user.name} size="sm" />
              <div className="min-w-0 flex-1">
                <b className="block truncate">{b.user.name}</b>
                <span className="block truncate text-xs text-dim">
                  {[b.user.title, !b.user.phone && 'no mobile number', !b.user.email && 'no email'].filter(Boolean).join(' · ')}
                </span>
              </div>
              <span className="text-dim">{dayLabel(b.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
              <Badge>{b.inDays === 1 ? 'Tomorrow' : `in ${b.inDays} days`}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function RetryButton({ id }: { id: string }) {
  const qc = useQueryClient()
  const m = useMutation({
    mutationFn: () => post<Wish>(`/birthday-automation/history/${id}/retry`),
    onSuccess: (w) => {
      if (w.status === 'sent') toast.success('Sent')
      else toast.error(`Not sent: ${w.error}`)
      qc.invalidateQueries({ queryKey: ['birthdays'] })
    },
    onError: errMsg,
  })
  return <Button size="sm" variant="soft" loading={m.isPending} onClick={() => m.mutate()}><RotateCw className="h-3.5 w-3.5" /> Send again</Button>
}

function HistoryPanel({ status }: { status: 'sent' | 'failed' }) {
  const [channel, setChannel] = useState<'all' | Channel>('all')
  const [page, setPage] = useState(1)
  const q = useQuery({
    queryKey: ['birthdays', 'history', status, channel, page],
    queryFn: () => api<{ data: Wish[]; meta: { page: number; pages: number; total: number } }>(`/birthday-automation/history${qs({ status, channel: channel === 'all' ? undefined : channel, page })}`),
  })
  return (
    <Panel
      title={status === 'sent' ? 'Delivery history · sent' : 'Delivery history · failed'}
      actions={<Segmented label="Channel" value={channel} onChange={(v) => { setChannel(v); setPage(1) }} options={[{ value: 'all', label: 'All' }, { value: 'whatsapp', label: 'WhatsApp' }, { value: 'email', label: 'Email' }]} />}
      pad={false}
    >
      {q.error ? <div className="p-5"><ErrorState error={q.error} onRetry={q.refetch} /></div> : !q.data ? <div className="p-5"><SkeletonRows rows={5} /></div> : !q.data.data.length ? (
        <div className="p-5"><Empty title={status === 'sent' ? 'Nothing sent yet' : 'No failed messages'} /></div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-left text-xs text-faint">
                <tr className="border-b border-line">
                  <th className="px-4 py-2.5 font-bold">Birthday</th>
                  <th className="px-4 py-2.5 font-bold">Person</th>
                  <th className="px-4 py-2.5 font-bold">Channel</th>
                  <th className="px-4 py-2.5 font-bold">Sent to</th>
                  <th className="px-4 py-2.5 font-bold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {q.data.data.map((w) => {
                  const Icon = CHANNEL[w.channel].icon
                  return (
                    <tr key={w.id} className="align-top">
                      <td className="whitespace-nowrap px-4 py-2.5">{dayLabel(w.date, { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                      <td className="px-4 py-2.5 font-bold">{w.name}</td>
                      <td className="whitespace-nowrap px-4 py-2.5"><span className="inline-flex items-center gap-1.5"><Icon className="h-3.5 w-3.5 text-dim" />{CHANNEL[w.channel].label}</span></td>
                      <td className="max-w-[200px] truncate px-4 py-2.5 text-dim" title={w.to || ''}>{w.to || '—'}</td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={w.status === 'sent' ? 'ok' : w.status === 'failed' ? 'bad' : 'info'}>{w.status === 'sent' ? 'Sent' : w.status === 'failed' ? 'Failed' : 'Sending'}</Badge>
                          {w.sample && <Badge>Sample</Badge>}
                          {w.attempts > 1 && <span className="text-xs text-faint">{w.attempts} tries</span>}
                        </div>
                        {w.error && <p className="mt-1 max-w-[320px] text-xs text-bad">{w.error}</p>}
                        {w.status === 'failed' && !w.sample && <div className="mt-1.5"><RetryButton id={w.id} /></div>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="px-4 pb-3"><Pagination page={q.data.meta.page} pages={q.data.meta.pages} total={q.data.meta.total} onPage={setPage} /></div>
        </>
      )}
    </Panel>
  )
}

const zones = (current: string) => {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  return all.includes(current) ? all : [current, ...all]
}

function SettingsPanel({ d }: { d: Overview }) {
  const qc = useQueryClient()
  const [f, setF] = useState<Settings>(d.settings)
  const { errors, onError } = useServerErrors()
  const tzs = useMemo(() => zones(d.settings.timezone), [d.settings.timezone])
  const number = d.whatsapp.numbers.find((n) => n.id === f.whatsapp.numberId)
  const templates = d.whatsapp.templates.filter((t) => number && t.wabaId === number.wabaId)
  const template = templates.find((t) => t.id === f.whatsapp.templateId)
  const dirty = JSON.stringify(f) !== JSON.stringify(d.settings)
  const save = useMutation({
    mutationFn: () => put<Settings>('/birthday-automation/settings', f),
    onSuccess: () => { toast.success('Birthday Automation saved'); qc.invalidateQueries({ queryKey: KEY }) },
    onError,
  })
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setF({ ...f, [k]: v })
  const sample = d.todayList[0]?.user.name || d.upcoming[0]?.user.name || 'Priya Sharma'
  return (
    <>
      <Panel title="Automation settings">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
          <Switch checked={f.enabled} onChange={(v) => set('enabled', v)} label="Enable automatic birthday wishes" hint="Every day at the sending time, today’s birthdays are wished on the channels below and in the app." />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Sending time" error={errors.time}><Input type="time" value={f.time} onChange={(e) => set('time', e.target.value)} required /></Field>
            <Field label="Time zone" error={errors.timezone}>
              <Select value={f.timezone} onChange={(e) => set('timezone', e.target.value)}>{tzs.map((z) => <option key={z} value={z}>{z}</option>)}</Select>
            </Field>
          </div>
          <fieldset className="space-y-3">
            <legend className="mb-1.5 text-[13px] font-extrabold">Delivery channels</legend>
            <div>
              <Checkbox checked={f.channels.whatsapp} onChange={(c) => set('channels', { ...f.channels, whatsapp: c })} label="WhatsApp" />
              <ChannelNote ready={d.channels.whatsapp.ready} problem={d.channels.whatsapp.problem} ok="Ready: sent with the template below." fix={d.whatsapp.connected ? { to: '/whatsapp/templates', label: 'WhatsApp Templates', access: { perm: ['whatsapp.templates', 'whatsapp.view'], feature: 'whatsapp' } } : { to: '/whatsapp', label: 'WhatsApp', access: { perm: 'whatsapp.view', feature: 'whatsapp' } }} />
            </div>
            {f.channels.whatsapp && (
              <div className="grid gap-3 rounded-2xl border border-line p-3">
                <Field label="Send from" error={errors['whatsapp.numberId']}>
                  <Select value={f.whatsapp.numberId || ''} onChange={(e) => set('whatsapp', { numberId: e.target.value || null, templateId: null })}>
                    <option value="">{d.whatsapp.numbers.length ? 'Choose a number' : 'No WhatsApp number yet'}</option>
                    {d.whatsapp.numbers.map((n) => <option key={n.id} value={n.id} disabled={!n.sendable}>{n.label}{n.display ? ` · ${n.display}` : ''}{n.sample ? ' (sample)' : !n.sendable ? ' (cannot send)' : ''}</option>)}
                  </Select>
                </Field>
                <Field label="Approved template" error={errors['whatsapp.templateId']} hint="WhatsApp only allows Meta-approved templates. Blanks: {{1}} = first name, {{2}} = company name.">
                  <Select value={f.whatsapp.templateId || ''} onChange={(e) => set('whatsapp', { ...f.whatsapp, templateId: e.target.value || null })} disabled={!number}>
                    <option value="">{!number ? 'Choose the number first' : templates.length ? 'Choose a template' : 'No approved template with up to two blanks'}</option>
                    {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}
                  </Select>
                </Field>
                {template && <p className="whitespace-pre-line rounded-xl bg-s2 p-2.5 text-xs text-dim">{template.body}</p>}
              </div>
            )}
            <div>
              <Checkbox checked={f.channels.email} onChange={(c) => set('channels', { ...f.channels, email: c })} label="Email" />
              <ChannelNote ready={d.channels.email.ready} problem={d.channels.email.problem} ok={`Ready: sent from ${d.channels.email.from} through the organisation mail relay.`} fix={{ to: '/mail', label: 'Mail', access: { perm: 'mail.use', feature: 'whatsapp' } }} />
            </div>
          </fieldset>
          <Field label="Email subject" error={errors.subject}><Input value={f.subject} onChange={(e) => set('subject', e.target.value)} maxLength={150} /></Field>
          <Field label="Birthday message" error={errors.message} hint="{name}, {first_name} and {company} are filled in for each person. Used for the email.">
            <Textarea rows={8} value={f.message} onChange={(e) => set('message', e.target.value)} maxLength={2000} />
          </Field>
          <div className="flex items-center gap-2">
            <Button type="submit" loading={save.isPending} disabled={!dirty}>Save</Button>
            {dirty && <Button variant="ghost" onClick={() => setF(d.settings)}>Undo changes</Button>}
          </div>
        </form>
      </Panel>
      <Panel title="Greeting preview">
        <div className="overflow-hidden rounded-[20px] border border-line">
          <div className="px-5 py-6 text-center text-white" style={{ background: 'var(--accent)' }}>
            <div className="text-[40px] leading-none" aria-hidden>🎂</div>
            <h3 className="mt-2 text-[22px] font-extrabold">Happy Birthday!</h3>
          </div>
          <p className="whitespace-pre-line px-5 py-4 text-[14px] leading-relaxed">{fill(f.message, sample, d.company)}</p>
        </div>
        <p className="mt-2 text-xs text-faint">Subject: {fill(f.subject, sample, d.company)} · shown for {sample}</p>
      </Panel>
    </>
  )
}

/** `fix.access`: that page's own rule, so a login without it (HR and WhatsApp) is told the problem but offered no link. */
function ChannelNote({ ready, problem, ok, fix }: { ready: boolean; problem: string | null; ok: string; fix: { to: string; label: string; access: Access } }) {
  const may = useAuth((s) => allowed(s.profile, fix.access))
  return (
    <p className={cn('ml-7 mt-0.5 text-xs', ready ? 'text-ok' : 'text-warn')}>
      {ready ? ok : <>{problem}{may && <> <Link to={fix.to} className="font-bold underline">Open {fix.label}</Link></>}</>}
    </p>
  )
}
