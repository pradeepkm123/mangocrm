import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, Bot, CheckCheck, ChevronRight, Copy, LayoutTemplate, MessageCircle, Pencil, Plus, RefreshCw, ShieldAlert, Tags, Webhook, Zap } from 'lucide-react'
import { ApiError, get, patch, post, put } from '@/lib/api'
import { cn, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useBranches } from '../settings/Branches'
import { AutoRepliesDialog, copy, Labels, NumberForm, QuickReplies, TestReport, VIS, webhookUrl, type TestResult } from './Setup'
import type { HookEvent, HookEvents, Visibility, WaNumberFull, WaSettings } from './api'

const metaIdOk = (v: string) => v === '' || /^\d{5,25}$/.test(v)

function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="flex-1 text-[11px] font-bold uppercase tracking-wider text-faint">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  )
}

function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn('relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50', checked ? 'bg-accent' : 'bg-faint/40')}
    >
      <span className={cn('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[left]', checked ? 'left-[22px]' : 'left-0.5')} />
    </button>
  )
}

function CopyField({ label, value, hint }: { label: string; value: string; hint?: ReactNode }) {
  return (
    <Field label={label} hint={hint}>
      <div className="flex gap-2">
        <Input readOnly value={value} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
        <Button variant="secondary" size="icon" onClick={() => copy(value)} aria-label={`Copy ${label.toLowerCase()}`}>
          <Copy className="h-4 w-4" />
        </Button>
      </div>
    </Field>
  )
}

/** First-time connection and adding more numbers, step by step. */
function Guide() {
  return (
    <details className="group rounded-xl bg-s2 px-4 py-3 text-[13px]">
      <summary className="flex cursor-pointer list-none items-center gap-2 font-bold">
        <ChevronRight className="h-4 w-4 transition-transform group-open:rotate-90" aria-hidden />
        How to connect (first time) and add more numbers
      </summary>
      <div className="mt-3 space-y-3 text-dim">
        <div>
          <b className="text-fg">First time</b>
          <ol className="mt-1 list-decimal space-y-1 pl-5">
            <li>In the Meta developer dashboard, create a Business app and add the WhatsApp product to it.</li>
            <li>In Meta Business settings → System users, add a system user, give it the app and your WhatsApp account, and generate a permanent token with <i>whatsapp_business_messaging</i> and <i>whatsapp_business_management</i>. Paste it below as the access token.</li>
            <li>In the app → App settings → Basic, copy the app secret and paste it below. It proves that messages really come from Meta.</li>
            <li>In WhatsApp → API setup, copy the WhatsApp Business Account ID into “Main WhatsApp Business Account ID”.</li>
            <li>In WhatsApp → Configuration, paste the webhook URL and verify token shown here, press Verify and save, then subscribe to <i>messages</i> and <i>message_template_status_update</i>.</li>
            <li>Press Save here, add your number with its Phone number ID (+ Add number), then Test connection. Messages Meta delivers appear under “Last messages from Meta”.</li>
          </ol>
        </div>
        <div>
          <b className="text-fg">More numbers</b>
          <ol className="mt-1 list-decimal space-y-1 pl-5">
            <li>Add and verify the number in Meta (WhatsApp → API setup → Add phone number).</li>
            <li>Here, press + Add number and paste its Phone number ID. Leave the account ID empty when it is in the main account.</li>
            <li>A number in a different WhatsApp Business Account: enter that account’s ID on the number, and subscribe that account to your app in Meta too.</li>
          </ol>
        </div>
      </div>
    </details>
  )
}

const KIND: Record<HookEvent['kind'], { icon: typeof MessageCircle; label: (e: HookEvent) => string }> = {
  message: { icon: MessageCircle, label: (e) => `Message${e.type && e.type !== 'text' ? ` (${e.type})` : ''}${e.from ? ` from ${e.from}` : ''}` },
  status: { icon: CheckCheck, label: (e) => `${e.type ? e.type[0].toUpperCase() + e.type.slice(1) : 'Status'}${e.from ? ` · to ${e.from}` : ''}` },
  template: { icon: LayoutTemplate, label: () => 'Template update' },
  rejected: { icon: ShieldAlert, label: () => 'Refused' },
  other: { icon: Webhook, label: (e) => (e.type ? `Update: ${e.type}` : 'Update') },
}

function EventRow({ e }: { e: HookEvent }) {
  const k = KIND[e.kind] || KIND.other
  const I = k.icon
  return (
    <li className="flex items-start gap-3 py-2 text-[13px]">
      <span className={cn('mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg', e.ok ? 'bg-s2 text-dim' : 'bg-bad-d text-bad')} aria-hidden>
        <I className="h-3.5 w-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <b className="block">{k.label(e)}{e.number && <span className="font-medium text-dim"> · {e.number}</span>}</b>
        {e.detail && <span className={cn('block break-words text-xs', e.ok ? 'text-dim' : 'text-bad')}>{e.detail}</span>}
      </span>
      <span className="shrink-0 text-xs text-faint">{fmtDateTime(e.at)}</span>
    </li>
  )
}

function NumberRow({ n, branchName, onEdit, onBot }: { n: WaNumberFull; branchName: (id: string) => string | undefined; onEdit: () => void; onBot: () => void }) {
  const qc = useQueryClient()
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => patch(`/whatsapp/numbers/${n.id}`, { enabled }),
    onSuccess: (_r, enabled) => {
      toast.success(enabled ? `${n.label} is active` : `${n.label} is paused`)
      qc.invalidateQueries({ queryKey: ['whatsapp'] })
    },
    onError: errMsg,
  })
  const branches = (n.branchIds || []).map(branchName).filter(Boolean) as string[]
  return (
    <li className="rounded-xl border border-line bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[14px]">{n.label}</b>
        {n.displayNumber && <span className="text-xs text-dim">{n.displayNumber}</span>}
        {n.sample && <Badge tone="warn">Demo data</Badge>}
        <span className="flex-1" />
        <Switch checked={n.enabled} disabled={toggle.isPending} onChange={(v) => toggle.mutate(v)} label={`${n.label} active`} />
        <Button size="icon" variant="ghost" onClick={onBot} aria-label={`Automatic replies for ${n.label}`}>
          <Bot className="h-4 w-4" />
        </Button>
        <Button size="icon" variant="ghost" onClick={onEdit} aria-label={`Edit ${n.label}`}>
          <Pencil className="h-4 w-4" />
        </Button>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-dim">
        {!n.sample && <span>ID {n.phoneNumberId || '—'}</span>}
        {branches.map((b) => <Badge key={b}>{b}</Badge>)}
        {!n.sample && n.autoLead && <Badge tone="accent">New numbers → leads</Badge>}
        {!n.sample && n.ownAccount && <Badge tone="info">Own account</Badge>}
        <span>{n.chats ?? 0} {n.chats === 1 ? 'chat' : 'chats'}</span>
        {n.lastTest && <Badge tone={n.lastTest.ok ? 'ok' : 'bad'}>{n.lastTest.ok ? 'Test passed' : 'Test failed'}</Badge>}
      </div>
      {n.lastTest && !n.lastTest.ok && n.lastTest.error && <p className="mt-1 text-xs text-bad">{n.lastTest.error}</p>}
    </li>
  )
}

function SetupForm({ s, onClose }: { s: WaSettings; onClose: () => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const branches = useBranches()
  const [f, setF] = useState({ accessToken: '', appSecret: '', wabaId: s.wabaId || '', chatVisibility: s.chatVisibility })
  const [edit, setEdit] = useState<WaNumberFull | 'new' | null>(null)
  const [bot, setBot] = useState<WaNumberFull | null>(null)
  const [extra, setExtra] = useState<'labels' | 'quick' | null>(null)
  const [test, setTest] = useState<TestResult | { error: string } | null>(null)
  const events = useQuery({ queryKey: ['whatsapp', 'events'], queryFn: () => get<HookEvents>('/whatsapp/settings/events') })
  const dirty = !!f.accessToken || !!f.appSecret || f.wabaId !== (s.wabaId || '') || f.chatVisibility !== s.chatVisibility
  const wabaOk = metaIdOk(f.wabaId.trim())
  const save = useMutation({
    mutationFn: () =>
      put<WaSettings>('/whatsapp/settings', {
        ...(f.accessToken.trim() ? { accessToken: f.accessToken.trim() } : {}),
        ...(f.appSecret.trim() ? { appSecret: f.appSecret.trim() } : {}),
        wabaId: f.wabaId.trim(),
        chatVisibility: f.chatVisibility,
      }),
    onSuccess: (r) => {
      toast.success('WhatsApp settings saved')
      setF({ accessToken: '', appSecret: '', wabaId: r.wabaId || '', chatVisibility: r.chatVisibility })
      qc.invalidateQueries({ queryKey: ['whatsapp'] })
    },
    onError: errMsg,
  })
  const runTest = useMutation({
    mutationFn: () => post<TestResult>('/whatsapp/settings/test'),
    onSuccess: (r) => {
      setTest(r)
      qc.invalidateQueries({ queryKey: ['whatsapp'] })
    },
    // "Not connected" (409) and Meta's own errors are shown in place, not as a success.
    onError: (e) => (e instanceof ApiError ? setTest({ error: e.message }) : errMsg(e)),
  })
  const branchName = (id: string) => branches.data?.find((b) => b.id === id)?.name
  const url = webhookUrl(s)

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-3xl"
      title="WhatsApp setup"
      description="Connect your WhatsApp Business numbers through Meta’s Cloud API. Changes apply to the whole company."
      footer={
        <>
          {dirty && <span className="mr-auto self-center text-xs text-faint">Save to test the new details.</span>}
          <Button variant="secondary" loading={runTest.isPending} disabled={dirty} onClick={() => runTest.mutate()}>
            <Zap className="h-4 w-4" /> Test connection
          </Button>
          <Button loading={save.isPending} disabled={!dirty || !wabaOk} onClick={() => save.mutate()}>Save</Button>
        </>
      }
    >
      <div className="space-y-5">
        <Guide />

        <Section title="Connection" actions={<Badge tone={s.hasAccessToken ? 'ok' : 'warn'}>{s.hasAccessToken ? 'Token saved' : 'Not connected'}</Badge>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <CopyField
              label="Webhook URL"
              value={url}
              hint={!s.webhookUrl ? 'Built from this browser’s address because the server’s public address (PUBLIC_API_URL) is not set. Meta must reach it over HTTPS.' : 'Paste in Meta → WhatsApp → Configuration.'}
            />
            <CopyField label="Verify token" value={s.verifyToken} />
            <Field label="Access token" hint={s.accessTokenHint ? 'Saved and encrypted. Leave empty to keep it.' : 'Permanent token of a system user.'}>
              <Input type="password" autoComplete="off" value={f.accessToken} onChange={(e) => setF({ ...f, accessToken: e.target.value })} placeholder={s.accessTokenHint || 'Paste the token'} />
            </Field>
            <Field label="App secret" hint={s.appSecretHint ? 'Saved and encrypted. Leave empty to keep it.' : 'Needed to receive messages.'}>
              <Input type="password" autoComplete="off" value={f.appSecret} onChange={(e) => setF({ ...f, appSecret: e.target.value })} placeholder={s.appSecretHint || 'Paste the app secret'} />
            </Field>
            <Field label="Main WhatsApp Business Account ID" hint="Numbers use this account unless they have their own." error={wabaOk ? undefined : 'Meta IDs are numbers (5 to 25 digits)'} className="sm:col-span-2">
              <Input inputMode="numeric" value={f.wabaId} onChange={(e) => setF({ ...f, wabaId: e.target.value.trim() })} placeholder="e.g. 102345678901234" />
            </Field>
          </div>
          {s.lastSignatureFailAt && (
            <p className="mt-3 flex gap-2 rounded-xl bg-bad-d px-3 py-2 text-xs text-bad">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              A webhook was refused on {fmtDateTime(s.lastSignatureFailAt)}: {s.lastSignatureFailReason || 'signature did not match'}. Check that the app secret belongs to the app sending the webhooks.
            </p>
          )}
          {test && (
            <div className="mt-3">
              {'error' in test ? (
                <p role="alert" className="rounded-xl border border-bad/30 bg-bad-d px-3 py-2 text-[13px] text-bad">{test.error}</p>
              ) : (
                <TestReport r={test} />
              )}
            </div>
          )}
        </Section>

        <Section title="Numbers" actions={<Button size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Add number</Button>}>
          {s.numbers.length === 0 ? (
            <Empty title="No numbers yet">Add the WhatsApp number you connected in Meta.</Empty>
          ) : (
            <ul className="space-y-2">
              {s.numbers.map((n) => <NumberRow key={n.id} n={n} branchName={branchName} onEdit={() => setEdit(n)} onBot={() => setBot(n)} />)}
            </ul>
          )}
        </Section>

        <Section title="Team inbox">
          <div className="grid gap-3 sm:grid-cols-[auto_1fr] sm:items-end">
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setExtra('labels')}><Tags className="h-4 w-4" /> Labels</Button>
              <Button variant="secondary" onClick={() => setExtra('quick')}><MessageCircle className="h-4 w-4" /> Quick replies</Button>
            </div>
            <Field label="Which chats do staff see?" hint={VIS.find((v) => v.value === f.chatVisibility)?.hint}>
              <Select value={f.chatVisibility} onChange={(e) => setF({ ...f, chatVisibility: e.target.value as Visibility })}>
                {VIS.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
              </Select>
            </Field>
          </div>
        </Section>

        {(can('whatsapp.templates') || can('whatsapp.view')) && (
          <Section title="Templates">
            <Link to="/whatsapp/templates" onClick={onClose} className="inline-flex items-center gap-1.5 text-[13px] font-bold text-accent hover:underline">
              <LayoutTemplate className="h-4 w-4" /> See & create templates
            </Link>
          </Section>
        )}

        <Section
          title="Last messages from Meta"
          actions={
            <Button size="sm" variant="ghost" loading={events.isFetching} onClick={() => events.refetch()}>
              {!events.isFetching && <RefreshCw className="h-3.5 w-3.5" />} Refresh
            </Button>
          }
        >
          {events.error ? (
            <ErrorState error={events.error} onRetry={() => events.refetch()} />
          ) : !events.data ? (
            <SkeletonRows rows={3} />
          ) : events.data.items.length === 0 ? (
            <p className="rounded-xl bg-s2 px-3 py-4 text-center text-[13px] text-dim">
              Nothing received yet. When Meta delivers a message or a status update to the webhook URL, it shows here.
            </p>
          ) : (
            <>
              <ul className="max-h-72 divide-y divide-line overflow-y-auto pr-1">
                {events.data.items.map((e) => <EventRow key={e.id} e={e} />)}
              </ul>
              <p className="mt-2 text-xs text-faint">The latest {events.data.keep} deliveries are kept. Phone numbers show only their last digits.</p>
            </>
          )}
        </Section>
      </div>

      {edit && <NumberForm n={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {bot && <AutoRepliesDialog n={bot} onClose={() => setBot(null)} />}
      {extra && (
        <Dialog open onOpenChange={(o) => !o && setExtra(null)} title={extra === 'labels' ? 'Chat labels' : 'Quick replies'} className="max-w-xl">
          {extra === 'labels' ? <Labels /> : <QuickReplies />}
        </Dialog>
      )}
    </Dialog>
  )
}

/** Settings → WhatsApp numbers → Set up. Needs whatsapp.manage (the API checks it too). */
export function WhatsAppSetupDialog({ onClose }: { onClose: () => void }) {
  const settings = useQuery({ queryKey: ['whatsapp', 'settings'], queryFn: () => get<WaSettings>('/whatsapp/settings') })
  if (settings.data) return <SetupForm s={settings.data} onClose={onClose} />
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="WhatsApp setup" className="max-w-3xl">
      {settings.error ? <ErrorState error={settings.error} onRetry={() => settings.refetch()} /> : <SkeletonRows rows={6} />}
    </Dialog>
  )
}
