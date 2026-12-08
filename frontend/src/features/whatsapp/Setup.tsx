import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckCircle2, Copy, Pencil, Plus, RefreshCw, Trash2, XCircle } from 'lucide-react'
import { del, get, patch, post, put } from '@/lib/api'
import { cn, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { errMsg, usePeople } from '../shared'
import { useBranches } from '../settings/Branches'
import { shortDay, useLabels, useLimits, useQuickReplies, type AutoReplies, type Label, type QuickReply, type Visibility, type WaNumberFull, type WaSettings } from './api'

export type TestResult = {
  ok: boolean
  appSecret: boolean
  numbers: { id: string; label: string; ok: boolean; error?: string; displayNumber?: string; verifiedName?: string; qualityRating?: string }[]
  accounts: { wabaId: string; ok: boolean; error?: string; subscribedApps?: number }[]
}

export const copy = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text)
    toast.success('Copied')
  } catch {
    toast.error('Copy failed — select the text and copy it manually')
  }
}

/** Callback URL for Meta: the server's public address when it knows it, else this browser's API origin. */
export const webhookUrl = (s: Pick<WaSettings, 'webhookUrl' | 'webhookPath'>) => s.webhookUrl || (import.meta.env.VITE_API_URL || window.location.origin) + s.webhookPath

export const VIS: { value: Visibility; label: string; hint: string }[] = [
  { value: 'mine_new', label: 'Own chats + unassigned', hint: 'People see chats assigned to them (and their team, by role scope) plus new, unassigned chats.' },
  { value: 'mine', label: 'Own chats only', hint: 'People see only chats assigned to them or their team. Managers assign new chats.' },
  { value: 'all', label: 'Every chat', hint: 'Everyone who can use a number sees all of its chats.' },
]

export type SetupTab = 'connection' | 'numbers' | 'limits' | 'labels' | 'quick'

/** Admin settings: Cloud API connection, webhook, numbers with auto-replies, monthly limits, labels and quick replies. */
export function SetupSheet({ open, onOpenChange, initialTab = 'connection' }: { open: boolean; onOpenChange: (o: boolean) => void; initialTab?: SetupTab }) {
  const [tab, setTab] = useState<SetupTab>(initialTab)
  const settings = useQuery({ queryKey: ['whatsapp', 'settings'], queryFn: () => get<WaSettings>('/whatsapp/settings'), enabled: open })
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="WhatsApp settings" description="WhatsApp Business Cloud API (Meta). Changes apply to the whole organisation.">
      <Segmented
        className="mb-4 flex-wrap"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'connection', label: 'Connection' },
          { value: 'numbers', label: 'Numbers' },
          { value: 'limits', label: 'Limits' },
          { value: 'labels', label: 'Labels' },
          { value: 'quick', label: 'Quick replies' },
        ]}
      />
      {settings.isLoading ? (
        <SkeletonRows rows={5} />
      ) : settings.error ? (
        <ErrorState error={settings.error} onRetry={() => settings.refetch()} />
      ) : settings.data ? (
        tab === 'connection' ? (
          <Connection s={settings.data} />
        ) : tab === 'numbers' ? (
          <Numbers s={settings.data} />
        ) : tab === 'limits' ? (
          <Limits s={settings.data} />
        ) : tab === 'labels' ? (
          <Labels />
        ) : (
          <QuickReplies />
        )
      ) : null}
    </Sheet>
  )
}

/** CRM safety limits for paid messages per calendar month. The server refuses sends beyond them. */
function Limits({ s }: { s: WaSettings }) {
  const qc = useQueryClient()
  const usage = useLimits()
  const [f, setF] = useState({ bulkMonthlyLimit: String(s.bulkMonthlyLimit), templateMonthlyLimit: String(s.templateMonthlyLimit) })
  const valid = (v: string) => /^\d{1,7}$/.test(v)
  const save = useMutation({
    mutationFn: () => put<WaSettings>('/whatsapp/settings', { bulkMonthlyLimit: Number(f.bulkMonthlyLimit), templateMonthlyLimit: Number(f.templateMonthlyLimit) }),
    onSuccess: () => {
      toast.success('Limits saved')
      qc.invalidateQueries({ queryKey: ['whatsapp'] })
    },
    onError: errMsg,
  })
  const u = usage.data
  return (
    <Panel title="Monthly limits for paid messages">
      <p className="mb-4 text-[13px] text-dim">
        Meta charges for every template message, and bulk campaigns can send many at once. These limits stop the CRM from sending more than you planned in a calendar month. Free replies inside the 24-hour window are not limited.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Bulk messages a month" hint={u ? `${u.bulk.sent} sent this month${u.bulk.reserved ? `, ${u.bulk.reserved} waiting in campaigns` : ''}` : undefined} error={valid(f.bulkMonthlyLimit) ? undefined : 'Use a whole number'}>
          <Input inputMode="numeric" value={f.bulkMonthlyLimit} onChange={(e) => setF({ ...f, bulkMonthlyLimit: e.target.value.replace(/\D/g, '') })} />
        </Field>
        <Field label="Template messages a month" hint={u ? `${u.template.sent} sent this month (chats, tests and campaigns)` : undefined} error={valid(f.templateMonthlyLimit) ? undefined : 'Use a whole number'}>
          <Input inputMode="numeric" value={f.templateMonthlyLimit} onChange={(e) => setF({ ...f, templateMonthlyLimit: e.target.value.replace(/\D/g, '') })} />
        </Field>
      </div>
      {u && <p className="mt-3 text-xs text-faint">Counts again from {shortDay(u.resetsOn)}.</p>}
      <Button className="mt-4" loading={save.isPending} disabled={!valid(f.bulkMonthlyLimit) || !valid(f.templateMonthlyLimit)} onClick={() => save.mutate()}>
        Save limits
      </Button>
    </Panel>
  )
}

function Connection({ s }: { s: WaSettings }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [f, setF] = useState({ accessToken: '', appSecret: '', graphVersion: s.graphVersion, defaultCountryCode: s.defaultCountryCode, chatVisibility: s.chatVisibility })
  const [test, setTest] = useState<TestResult | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['whatsapp'] })
  const save = useMutation({
    mutationFn: () => put<WaSettings>('/whatsapp/settings', f),
    onSuccess: () => {
      toast.success('Settings saved')
      setF((x) => ({ ...x, accessToken: '', appSecret: '' }))
      refresh()
    },
    onError: errMsg,
  })
  const runTest = useMutation({ mutationFn: () => post<TestResult>('/whatsapp/settings/test'), onSuccess: (r) => { setTest(r); refresh() }, onError: errMsg })
  const rotate = useMutation({ mutationFn: () => post('/whatsapp/settings/rotate-webhook'), onSuccess: () => { toast.success('New webhook URL generated — update it in the Meta app'); refresh() }, onError: errMsg })
  const clear = useMutation({ mutationFn: () => del('/whatsapp/settings/credentials'), onSuccess: () => { toast.success('Credentials removed'); setTest(null); refresh() }, onError: errMsg })
  const url = webhookUrl(s)

  return (
    <div className="space-y-4">
      <Panel title="Meta credentials" actions={<Badge tone={s.hasAccessToken ? 'ok' : 'warn'}>{s.hasAccessToken ? 'Token saved' : 'Not connected'}</Badge>}>
        <div className="space-y-3">
          <Field label="Permanent access token" hint={s.hasAccessToken ? 'A token is saved (encrypted). Leave empty to keep it.' : 'From Meta Business settings → System users → Generate token (whatsapp_business_messaging, whatsapp_business_management).'}>
            <Input type="password" autoComplete="off" value={f.accessToken} onChange={(e) => setF({ ...f, accessToken: e.target.value })} placeholder={s.accessTokenHint ? `${s.accessTokenHint} saved` : 'EAAG…'} />
          </Field>
          <Field label="App secret" hint={s.hasAppSecret ? 'Saved (encrypted). Used to check that webhooks really come from Meta.' : 'Meta app → App settings → Basic → App secret. Needed to receive messages.'}>
            <Input type="password" autoComplete="off" value={f.appSecret} onChange={(e) => setF({ ...f, appSecret: e.target.value })} placeholder={s.appSecretHint ? `${s.appSecretHint} saved` : ''} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Graph API version">
              <Input value={f.graphVersion} onChange={(e) => setF({ ...f, graphVersion: e.target.value })} placeholder="v21.0" />
            </Field>
            <Field label="Default country code" hint="Used for numbers typed without one">
              <Input inputMode="numeric" value={f.defaultCountryCode} onChange={(e) => setF({ ...f, defaultCountryCode: e.target.value.replace(/\D/g, '') })} placeholder="91" />
            </Field>
          </div>
          <Field label="Who sees which chats" hint={VIS.find((v) => v.value === f.chatVisibility)?.hint}>
            <Select value={f.chatVisibility} onChange={(e) => setF({ ...f, chatVisibility: e.target.value as Visibility })}>
              {VIS.map((v) => (
                <option key={v.value} value={v.value}>
                  {v.label}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button loading={save.isPending} onClick={() => save.mutate()}>
              Save
            </Button>
            <Button variant="secondary" loading={runTest.isPending} disabled={!s.hasAccessToken} onClick={() => runTest.mutate()}>
              Test connection
            </Button>
            {(s.hasAccessToken || s.hasAppSecret) && (
              <Button
                variant="ghost"
                className="text-bad"
                loading={clear.isPending}
                onClick={async () => (await confirm({ title: 'Remove the access token and app secret?', body: 'Sending and receiving stop until new credentials are saved.', confirm: 'Remove', danger: true })).ok && clear.mutate()}
              >
                Remove credentials
              </Button>
            )}
          </div>
          {test && <TestReport r={test} />}
        </div>
      </Panel>

      <Panel title="Webhook" actions={<Badge tone={s.lastEventAt ? 'ok' : 'neutral'}>{s.lastEventAt ? `Last event ${fmtDateTime(s.lastEventAt)}` : 'No events yet'}</Badge>}>
        <p className="mb-3 text-[13px] text-dim">
          In your Meta app → WhatsApp → Configuration, set this callback URL and verify token, then subscribe to the <b>messages</b> and <b>message_template_status_update</b> fields. The URL must be reachable over HTTPS from the internet.
        </p>
        <div className="space-y-3">
          <Field label="Callback URL">
            <div className="flex gap-2">
              <Input readOnly value={url} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
              <Button variant="secondary" size="icon" onClick={() => copy(url)} aria-label="Copy callback URL">
                <Copy className="h-4 w-4" />
              </Button>
            </div>
          </Field>
          <Field label="Verify token">
            <div className="flex gap-2">
              <Input readOnly value={s.verifyToken} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
              <Button variant="secondary" size="icon" onClick={() => copy(s.verifyToken)} aria-label="Copy verify token">
                <Copy className="h-4 w-4" />
              </Button>
            </div>
          </Field>
          {s.lastSignatureFailAt && (
            <p className="rounded-xl bg-bad-d px-3 py-2 text-xs text-bad">
              A webhook was refused on {fmtDateTime(s.lastSignatureFailAt)}: {s.lastSignatureFailReason || 'signature did not match'}. Check that the app secret above belongs to the app sending the webhooks.
            </p>
          )}
          <Button
            variant="ghost"
            size="sm"
            loading={rotate.isPending}
            onClick={async () => (await confirm({ title: 'Generate a new webhook URL?', body: 'The current URL stops working immediately. Update the Meta app with the new URL and token.', confirm: 'Generate' })).ok && rotate.mutate()}
          >
            <RefreshCw className="h-4 w-4" /> New URL and token
          </Button>
        </div>
      </Panel>
    </div>
  )
}

export function TestReport({ r }: { r: TestResult }) {
  const Row = ({ ok, title, detail }: { ok: boolean; title: string; detail?: string }) => (
    <li className="flex items-start gap-2">
      {ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-ok" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-bad" />}
      <span className="min-w-0">
        <b>{title}</b>
        {detail && <span className="block break-words text-xs text-dim">{detail}</span>}
      </span>
    </li>
  )
  return (
    <div className={cn('rounded-xl border px-3 py-3 text-[13px]', r.ok ? 'border-ok/30 bg-ok-d' : 'border-bad/30 bg-bad-d')}>
      <p className="mb-2 font-extrabold">{r.ok ? 'Meta accepted the connection' : 'Meta reported problems'}</p>
      <ul className="space-y-1.5">
        {r.numbers.length === 0 && <Row ok={false} title="No numbers" detail="Add your number under Numbers." />}
        {r.numbers.map((n) => (
          <Row key={n.id} ok={n.ok} title={n.label} detail={n.ok ? [n.displayNumber, n.verifiedName, n.qualityRating && `quality ${n.qualityRating}`].filter(Boolean).join(' · ') : n.error} />
        ))}
        {r.accounts.map((a) => (
          <Row key={a.wabaId} ok={a.ok} title={`WhatsApp account ${a.wabaId}`} detail={a.ok ? `${a.subscribedApps} app(s) subscribed to webhooks` : a.error} />
        ))}
        <Row ok={r.appSecret} title="App secret" detail={r.appSecret ? 'Saved — incoming webhooks are verified' : 'Missing — incoming messages will be refused'} />
      </ul>
    </div>
  )
}

function Numbers({ s }: { s: WaSettings }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [edit, setEdit] = useState<WaNumberFull | 'new' | null>(null)
  const remove = useMutation({
    mutationFn: (id: string) => del(`/whatsapp/numbers/${id}`),
    onSuccess: () => {
      toast.success('Number removed')
      qc.invalidateQueries({ queryKey: ['whatsapp'] })
    },
    onError: errMsg,
  })
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] text-dim">Each number needs its Phone number ID and WhatsApp Business Account ID from the Meta app (WhatsApp → API setup).</p>
        <Button size="sm" onClick={() => setEdit('new')}>
          <Plus className="h-4 w-4" /> Add number
        </Button>
      </div>
      {s.numbers.length === 0 && <Empty title="No numbers yet">Add the WhatsApp number you connected in Meta.</Empty>}
      {s.numbers.map((n) => (
        <div key={n.id} className="rounded-xl border border-line bg-surface px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <b className="text-[14px]">{n.label}</b>
            {n.displayNumber && <span className="text-xs text-dim">{n.displayNumber}</span>}
            {n.sample && <Badge tone="warn">Demo data</Badge>}
            {!n.enabled && <Badge>Disabled</Badge>}
            {n.lastTest && <Badge tone={n.lastTest.ok ? 'ok' : 'bad'}>{n.lastTest.ok ? 'Test passed' : 'Test failed'}</Badge>}
            <span className="flex-1" />
            <Button size="icon" variant="ghost" onClick={() => setEdit(n)} aria-label={`Edit ${n.label}`}>
              <Pencil className="h-4 w-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="text-bad"
              onClick={async () => (await confirm({ title: `Remove ${n.label}?`, body: 'Its chats stay in the CRM but disappear from the inbox.', confirm: 'Remove', danger: true })).ok && remove.mutate(n.id)}
              aria-label={`Remove ${n.label}`}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
          <p className="mt-1 text-xs text-dim">
            {n.sample ? 'Holds the demo chats. It cannot send; add your own number to go live.' : `Phone number ID ${n.phoneNumberId || '—'} · Account ${n.wabaId || '—'} · ${n.access === 'everyone' ? 'Everyone with WhatsApp access' : `${n.memberIds.length} selected people`}`}
            {!n.sample && ` · ${n.autoLead ? 'Creates leads for new numbers' : 'No automatic leads'}`}
          </p>
          {n.lastTest && !n.lastTest.ok && n.lastTest.error && <p className="mt-1 text-xs text-bad">{n.lastTest.error}</p>}
        </div>
      ))}
      {edit && <NumberForm n={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  )
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const defaultAuto = (a?: AutoReplies): Required<AutoReplies> => ({
  welcome: { enabled: a?.welcome?.enabled ?? false, text: a?.welcome?.text || '' },
  away: { enabled: a?.away?.enabled ?? false, text: a?.away?.text || '', days: a?.away?.days || [1, 2, 3, 4, 5, 6], from: a?.away?.from || '09:30', to: a?.away?.to || '18:30' },
  keywords: a?.keywords || [],
})

/** Welcome, away and keyword replies for one number (used in the number form and the auto-reply dialog). */
export function AutoRepliesEditor({ auto, setAuto }: { auto: Required<AutoReplies>; setAuto: (a: Required<AutoReplies>) => void }) {
  return (
    <div className="rounded-xl border border-line p-3">
      <p className="mb-2 text-[13px] font-extrabold">Automatic replies</p>
      <p className="mb-3 text-xs text-dim">Sent only inside the 24-hour window and only while WhatsApp is connected. A keyword match wins over the welcome and away messages.</p>
      <Checkbox checked={auto.welcome.enabled} onChange={(v) => setAuto({ ...auto, welcome: { ...auto.welcome, enabled: v } })} label="Welcome message (a customer’s first message, or the first after 24 hours of silence)" />
      {auto.welcome.enabled && (
        <Field label="Welcome message" className="mt-2">
          <Textarea value={auto.welcome.text} onChange={(e) => setAuto({ ...auto, welcome: { ...auto.welcome, text: e.target.value } })} maxLength={1000} />
        </Field>
      )}
      <div className="mt-3" />
      <Checkbox checked={auto.away.enabled} onChange={(v) => setAuto({ ...auto, away: { ...auto.away, enabled: v } })} label="Away message outside working hours (IST)" />
      {auto.away.enabled && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-2">
            {DAYS.map((d, i) => (
              <Checkbox
                key={d}
                checked={auto.away.days.includes(i)}
                onChange={(v) => setAuto({ ...auto, away: { ...auto.away, days: v ? [...auto.away.days, i].sort() : auto.away.days.filter((x) => x !== i) } })}
                label={d}
              />
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Working from">
              <Input type="time" value={auto.away.from} onChange={(e) => setAuto({ ...auto, away: { ...auto.away, from: e.target.value } })} />
            </Field>
            <Field label="Working until">
              <Input type="time" value={auto.away.to} onChange={(e) => setAuto({ ...auto, away: { ...auto.away, to: e.target.value } })} />
            </Field>
          </div>
          <Field label="Away message">
            <Textarea value={auto.away.text} onChange={(e) => setAuto({ ...auto, away: { ...auto.away, text: e.target.value } })} maxLength={1000} />
          </Field>
        </div>
      )}
      <p className="mb-2 mt-4 text-[13px] font-bold">Keyword replies</p>
      <div className="space-y-2">
        {auto.keywords.map((k, i) => (
          <div key={i} className="grid gap-2 rounded-xl bg-s2 p-2 sm:grid-cols-[140px_1fr_auto]">
            <Field label="Keyword">
              <Input value={k.keyword} maxLength={40} onChange={(e) => setAuto({ ...auto, keywords: auto.keywords.map((x, j) => (j === i ? { ...x, keyword: e.target.value } : x)) })} placeholder="price" />
            </Field>
            <Field label="Reply">
              <Input value={k.reply} maxLength={1000} onChange={(e) => setAuto({ ...auto, keywords: auto.keywords.map((x, j) => (j === i ? { ...x, reply: e.target.value } : x)) })} />
            </Field>
            <Button variant="ghost" size="icon" className="self-end text-bad" onClick={() => setAuto({ ...auto, keywords: auto.keywords.filter((_, j) => j !== i) })} aria-label={`Remove keyword ${k.keyword || i + 1}`}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
        <Button size="sm" variant="secondary" disabled={auto.keywords.length >= 30} onClick={() => setAuto({ ...auto, keywords: [...auto.keywords, { keyword: '', reply: '' }] })}>
          <Plus className="h-4 w-4" /> Add keyword
        </Button>
      </div>
    </div>
  )
}

export function NumberForm({ n, onClose }: { n: WaNumberFull | null; onClose: () => void }) {
  const qc = useQueryClient()
  const people = usePeople()
  const branches = useBranches()
  const activeBranches = (branches.data || []).filter((b) => b.active)
  const [f, setF] = useState({
    label: n?.label || '',
    phoneNumberId: n?.phoneNumberId || '',
    wabaId: n?.wabaId || '',
    displayNumber: n?.displayNumber || '',
    enabled: n?.enabled ?? true,
    access: n?.access || ('everyone' as 'everyone' | 'selected'),
    memberIds: n?.memberIds || [],
    autoLead: n?.autoLead ?? true, // on by default for new numbers
    defaultAssigneeId: n?.defaultAssigneeId || '',
    branchIds: n?.branchIds || [],
  })
  const [auto, setAuto] = useState(defaultAuto(n?.auto))
  const save = useMutation({
    mutationFn: () => {
      const { branchIds, ...rest } = f
      const body = {
        ...rest,
        // Only active branches can be saved; send the list once branches have loaded so nothing is wiped by accident.
        ...(branches.data ? { branchIds: branchIds.filter((id) => activeBranches.some((b) => b.id === id)) } : {}),
        defaultAssigneeId: f.defaultAssigneeId || null,
        ...(n?.sample ? { phoneNumberId: undefined, wabaId: undefined } : {}),
        auto: { ...auto, keywords: auto.keywords.filter((k) => k.keyword.trim() && k.reply.trim()) },
      }
      return n ? patch(`/whatsapp/numbers/${n.id}`, body) : post('/whatsapp/numbers', body)
    },
    onSuccess: () => {
      toast.success(n ? 'Number saved' : 'Number added')
      qc.invalidateQueries({ queryKey: ['whatsapp'] })
      onClose()
    },
    onError: errMsg,
  })
  const toggleMember = (id: string, on: boolean) => setF((x) => ({ ...x, memberIds: on ? [...x.memberIds, id] : x.memberIds.filter((m) => m !== id) }))
  const toggleBranch = (id: string, on: boolean) => setF((x) => ({ ...x, branchIds: on ? [...x.branchIds, id] : x.branchIds.filter((m) => m !== id) }))
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={n ? `Edit ${n.label}` : 'Add a WhatsApp number'}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!f.label.trim()} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" hint="Shown to your team, e.g. Sales or Service">
            <Input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} maxLength={60} autoFocus />
          </Field>
          <Field label="Display number">
            <Input value={f.displayNumber} onChange={(e) => setF({ ...f, displayNumber: e.target.value })} placeholder="+91 98400 00000" maxLength={30} />
          </Field>
          {!n?.sample && (
            <>
              <Field label="Phone number ID">
                <Input inputMode="numeric" value={f.phoneNumberId} onChange={(e) => setF({ ...f, phoneNumberId: e.target.value.trim() })} />
              </Field>
              <Field label="WhatsApp Business Account ID" hint="Leave empty to use the main account from setup">
                <Input inputMode="numeric" value={f.wabaId} onChange={(e) => setF({ ...f, wabaId: e.target.value.trim() })} />
              </Field>
            </>
          )}
        </div>
        <Checkbox checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label="Enabled (shown in the inbox and can send)" />
        {!n?.sample && (
          <div className="rounded-xl border border-line p-3">
            <Checkbox checked={f.autoLead} onChange={(v) => setF({ ...f, autoLead: v })} label="Create a lead for new numbers" />
            <p className="mt-1 text-xs text-dim">A message from a number that matches no lead or customer creates a lead in the first stage, with source “WhatsApp” and the WhatsApp profile name, linked to the chat.</p>
            {f.autoLead && (
              <Field label="Default person for these leads" hint="Gets the new lead and its chat. Empty: your lead assignment rule decides." className="mt-3">
                <Select value={f.defaultAssigneeId} onChange={(e) => setF({ ...f, defaultAssigneeId: e.target.value })}>
                  <option value="">Nobody in particular</option>
                  {(people.data || []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>
        )}
        <Field label="Who can use this number" hint="WhatsApp managers always see every number.">
          <Select value={f.access} onChange={(e) => setF({ ...f, access: e.target.value as 'everyone' | 'selected' })}>
            <option value="everyone">Everyone with WhatsApp access</option>
            <option value="selected">Only selected people</option>
          </Select>
        </Field>
        {f.access === 'selected' && (
          <div className="grid max-h-48 gap-1.5 overflow-y-auto rounded-xl border border-line p-3 sm:grid-cols-2">
            {(people.data || []).map((p) => (
              <Checkbox key={p.id} checked={f.memberIds.includes(p.id)} onChange={(v) => toggleMember(p.id, v)} label={p.name} />
            ))}
          </div>
        )}

        {activeBranches.length > 0 && (
          <Field label="Branches" hint="Which branches this number serves. A lead from a new number gets the branch when exactly one is ticked.">
            <div className="grid gap-1.5 rounded-xl border border-line p-3 sm:grid-cols-2">
              {activeBranches.map((b) => (
                <Checkbox key={b.id} checked={f.branchIds.includes(b.id)} onChange={(v) => toggleBranch(b.id, v)} label={b.name} />
              ))}
            </div>
          </Field>
        )}

        <AutoRepliesEditor auto={auto} setAuto={setAuto} />
      </div>
    </Dialog>
  )
}

/** The bot button on a number: edit only its automatic replies. */
export function AutoRepliesDialog({ n, onClose }: { n: WaNumberFull; onClose: () => void }) {
  const qc = useQueryClient()
  const [auto, setAuto] = useState(defaultAuto(n.auto))
  const save = useMutation({
    mutationFn: () => patch(`/whatsapp/numbers/${n.id}`, { auto: { ...auto, keywords: auto.keywords.filter((k) => k.keyword.trim() && k.reply.trim()) } }),
    onSuccess: () => {
      toast.success('Automatic replies saved')
      qc.invalidateQueries({ queryKey: ['whatsapp'] })
      onClose()
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Automatic replies · ${n.label}`}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
        </>
      }
    >
      <AutoRepliesEditor auto={auto} setAuto={setAuto} />
    </Dialog>
  )
}

const COLORS = ['#2fa38a', '#2f6fe4', '#e07b2e', '#d9363e', '#8a63d2', '#b07d0e', '#6d4aff']

export function Labels() {
  const qc = useQueryClient()
  const labels = useLabels()
  const [name, setName] = useState('')
  const [color, setColor] = useState(COLORS[0])
  const done = () => qc.invalidateQueries({ queryKey: ['whatsapp'] })
  const add = useMutation({ mutationFn: () => post('/whatsapp/labels', { name, color }), onSuccess: () => { setName(''); done() }, onError: errMsg })
  const upd = useMutation({ mutationFn: (l: Label) => patch(`/whatsapp/labels/${l.id}`, { name: l.name, color: l.color }), onSuccess: done, onError: errMsg })
  const rm = useMutation({ mutationFn: (id: string) => del(`/whatsapp/labels/${id}`), onSuccess: done, onError: errMsg })
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-[1fr_120px_auto]">
        <Field label="New label">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="e.g. Quotation sent" />
        </Field>
        <Field label="Colour">
          <Select value={color} onChange={(e) => setColor(e.target.value)} style={{ color }}>
            {COLORS.map((c) => (
              <option key={c} value={c} style={{ color: c }}>
                ● {c}
              </option>
            ))}
          </Select>
        </Field>
        <Button className="self-end" disabled={!name.trim()} loading={add.isPending} onClick={() => add.mutate()}>
          Add
        </Button>
      </div>
      {labels.data?.length === 0 && <Empty title="No labels yet">Labels help you sort chats, e.g. “Hot”, “Quotation sent”.</Empty>}
      {labels.data?.map((l) => <LabelRow key={l.id} l={l} onSave={(x) => upd.mutate(x)} onRemove={() => rm.mutate(l.id)} />)}
    </div>
  )
}

function LabelRow({ l, onSave, onRemove }: { l: Label; onSave: (l: Label) => void; onRemove: () => void }) {
  const [name, setName] = useState(l.name)
  const [color, setColor] = useState(l.color || COLORS[0])
  const dirty = name !== l.name || color !== (l.color || COLORS[0])
  return (
    <div className="grid items-end gap-2 rounded-xl border border-line px-3 py-2 sm:grid-cols-[1fr_120px_auto_auto]">
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
      </Field>
      <Field label="Colour">
        <Select value={color} onChange={(e) => setColor(e.target.value)} style={{ color }}>
          {COLORS.map((c) => (
            <option key={c} value={c} style={{ color: c }}>
              ● {c}
            </option>
          ))}
        </Select>
      </Field>
      <Button size="sm" variant="secondary" disabled={!dirty || !name.trim()} onClick={() => onSave({ ...l, name, color })}>
        Save
      </Button>
      <Button size="icon" variant="ghost" className="text-bad" onClick={onRemove} aria-label={`Delete label ${l.name}`}>
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  )
}

export function QuickReplies() {
  const qc = useQueryClient()
  const list = useQuickReplies()
  const [edit, setEdit] = useState<QuickReply | { id?: undefined; title: string; body: string } | null>(null)
  const done = () => qc.invalidateQueries({ queryKey: ['whatsapp'] })
  const save = useMutation({
    mutationFn: (q: { id?: string; title: string; body: string }) => (q.id ? patch(`/whatsapp/quick-replies/${q.id}`, { title: q.title, body: q.body }) : post('/whatsapp/quick-replies', { title: q.title, body: q.body })),
    onSuccess: () => {
      setEdit(null)
      done()
    },
    onError: errMsg,
  })
  const rm = useMutation({ mutationFn: (id: string) => del(`/whatsapp/quick-replies/${id}`), onSuccess: done, onError: errMsg })
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button size="sm" onClick={() => setEdit({ title: '', body: '' })}>
          <Plus className="h-4 w-4" /> New quick reply
        </Button>
      </div>
      {list.data?.length === 0 && <Empty title="No quick replies yet">Save answers you type often, like your address or working hours.</Empty>}
      {list.data?.map((q) => (
        <div key={q.id} className="flex items-start gap-2 rounded-xl border border-line px-3 py-2">
          <div className="min-w-0 flex-1">
            <b className="text-[13.5px]">{q.title}</b>
            <p className="whitespace-pre-wrap text-xs text-dim">{q.body}</p>
          </div>
          <Button size="icon" variant="ghost" onClick={() => setEdit(q)} aria-label={`Edit ${q.title}`}>
            <Pencil className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="ghost" className="text-bad" onClick={() => rm.mutate(q.id)} aria-label={`Delete ${q.title}`}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
      {edit && (
        <Dialog
          open
          onOpenChange={(o) => !o && setEdit(null)}
          title={edit.id ? 'Edit quick reply' : 'New quick reply'}
          footer={
            <>
              <Button variant="secondary" onClick={() => setEdit(null)}>
                Cancel
              </Button>
              <Button disabled={!edit.title.trim() || !edit.body.trim()} loading={save.isPending} onClick={() => save.mutate(edit)}>
                Save
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Short name">
              <Input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} maxLength={40} autoFocus />
            </Field>
            <Field label="Reply text">
              <Textarea value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} maxLength={2000} className="min-h-28" />
            </Field>
          </div>
        </Dialog>
      )}
    </div>
  )
}
