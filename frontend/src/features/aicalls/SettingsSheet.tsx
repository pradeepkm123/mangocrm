import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Copy, Phone, RefreshCw, Trash2 } from 'lucide-react'
import { del, get, post, put, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, PasswordInput, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Sheet, useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { useAiSettings } from './api'
import { DAY_NAMES, LANG_LABEL, PURPOSES, type OptOut, type Purpose, type Settings } from './types'

const copy = async (text: string, what: string) => {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(`${what} copied`)
  } catch {
    toast.error('Could not copy. Select the text and copy it by hand.')
  }
}

type Form = Pick<
  Settings,
  'agentId' | 'fromNumber' | 'agentName' | 'callStart' | 'callEnd' | 'days' | 'maxAttempts' | 'retryGapMin' | 'transferNumber' | 'officeStart' | 'officeEnd'
>
const pick = (s: Settings): Form => ({
  agentId: s.agentId,
  fromNumber: s.fromNumber,
  agentName: s.agentName,
  callStart: s.callStart,
  callEnd: s.callEnd,
  days: s.days,
  maxAttempts: s.maxAttempts,
  retryGapMin: s.retryGapMin,
  transferNumber: s.transferNumber,
  officeStart: s.officeStart,
  officeEnd: s.officeEnd,
})

function CopyBlock({ label, text, rows = 4 }: { label: string; text: string; rows?: number }) {
  return (
    <Field label={label}>
      <div className="relative">
        <Textarea readOnly rows={rows} value={text} className="pr-12 font-mono text-[12px]" onFocus={(e) => e.currentTarget.select()} />
        <Button
          size="icon"
          variant="ghost"
          className="absolute right-1 top-1 h-8 w-8"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={() => copy(text, label)}
        >
          <Copy className="h-4 w-4" />
        </Button>
      </div>
    </Field>
  )
}

/**
 * AI calls settings: the company's Bolna account (key, agent, caller number), when calls may go out,
 * putting callers through to the office, the private report link, the agent script and a test call.
 */
export function SettingsSheet({ onClose }: { onClose: () => void }) {
  const q = useAiSettings()
  if (q.data) return <SettingsForm s={q.data} onClose={onClose} />
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title="AI call settings">
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : <SkeletonRows rows={8} />}
    </Sheet>
  )
}

function SettingsForm({ s, onClose }: { s: Settings; onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const myPhone = useAuth((st) => st.profile?.user.phone) || ''
  const [form, setForm] = useState<Form>(() => pick(s))
  const [apiKey, setApiKey] = useState('')
  const [testPhone, setTestPhone] = useState(myPhone)
  const [testPurpose, setTestPurpose] = useState<Purpose>('qualify')
  const [testLang, setTestLang] = useState<'en' | 'ta' | 'hi'>('en')
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))
  const done = (s: Settings) => {
    qc.setQueryData(['aicalls', 'settings'], (old: Settings | undefined) => ({ ...old, ...s }))
    qc.invalidateQueries({ queryKey: ['aicalls'] })
  }
  const save = useMutation({
    mutationFn: () => put<Settings>('/ai-calls/settings', { ...form, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }),
    onSuccess: (s) => {
      toast.success('AI call settings saved')
      setApiKey('')
      setForm(pick(s))
      done(s)
    },
    onError: errMsg,
  })
  const removeKey = useMutation({
    mutationFn: () => put<Settings>('/ai-calls/settings', { apiKey: null }),
    onSuccess: (s) => {
      toast.success('Bolna API key removed')
      done(s)
    },
    onError: errMsg,
  })
  const newLink = useMutation({
    mutationFn: () => post<Settings>('/ai-calls/settings/new-link'),
    onSuccess: (s) => {
      toast.success('New report link made. Paste it into your Bolna agent.')
      done(s)
    },
    onError: errMsg,
  })
  const test = useMutation({
    mutationFn: () =>
      post<{ executionId: string | null; status: string; languageIgnored: boolean }>('/ai-calls/test-call', {
        phone: testPhone,
        purpose: testPurpose,
        language: testLang,
      }),
    onSuccess: (r) => toast.success(`Bolna is calling ${testPhone} now.${r.languageIgnored ? ' Your agent speaks one language, so it used that.' : ''}`),
    onError: errMsg,
  })
  const toggleDay = (d: number) => set('days', form.days.includes(d) ? form.days.filter((x) => x !== d) : [...form.days, d].sort())
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title="AI call settings"
      description="Calls are placed by your company's own Bolna account (bolna.ai), with your voice agent and your phone number."
      footer={
        <Button loading={save.isPending} onClick={() => save.mutate()}>
          Save settings
        </Button>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={s.configured ? 'ok' : 'warn'}>{s.configured ? 'Bolna connected' : `Missing: ${s.missing.join(', ')}`}</Badge>
          <Badge tone={s.aiReady ? 'ok' : 'neutral'}>{s.aiReady ? 'AI reads calls into the CRM' : 'AI reading of calls is off (AI_PROVIDER)'}</Badge>
        </div>

        <Panel title="Bolna connection">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="API key"
              htmlFor="ai-key"
              hint={
                s.hasApiKey ? `Saved (${s.apiKeyHint}). Type a new key to replace it.` : 'From Bolna: Developers › API keys. Kept encrypted; never shown again.'
              }
            >
              <PasswordInput
                id="ai-key"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={s.hasApiKey ? 'Leave empty to keep the saved key' : 'bn-…'}
              />
            </Field>
            <Field label="Agent ID" htmlFor="ai-agent" hint="The voice agent's ID, from its page in Bolna.">
              <Input id="ai-agent" value={form.agentId} onChange={(e) => set('agentId', e.target.value.trim())} placeholder="e.g. 3c1a…" />
            </Field>
            <Field
              label="Caller number (optional)"
              htmlFor="ai-from"
              hint="Your number bought or linked in Bolna (Exotel, Plivo…). Empty uses the agent's default."
            >
              <Input id="ai-from" value={form.fromNumber} onChange={(e) => set('fromNumber', e.target.value.trim())} placeholder="+91…" />
            </Field>
            <Field label="Assistant's name" htmlFor="ai-agentname" hint="It introduces itself with this name, as an AI assistant.">
              <Input id="ai-agentname" maxLength={40} value={form.agentName} onChange={(e) => set('agentName', e.target.value)} />
            </Field>
          </div>
          {s.hasApiKey && (
            <Button
              size="sm"
              variant="ghost"
              className="mt-3"
              loading={removeKey.isPending}
              onClick={async () =>
                (
                  await confirm({
                    title: 'Remove the Bolna API key?',
                    body: 'Running campaigns stop calling until a key is saved again.',
                    confirm: 'Remove key',
                    danger: true,
                  })
                ).ok && removeKey.mutate()
              }
            >
              <Trash2 className="h-4 w-4" /> Remove the saved key
            </Button>
          )}
        </Panel>

        <Panel title="When calls go out">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Calling hours (India time)" hint="Between 09:00 and 21:00.">
              <div className="flex items-center gap-2">
                <Input type="time" aria-label="Calls start" value={form.callStart} onChange={(e) => set('callStart', e.target.value)} />
                <span className="text-dim">to</span>
                <Input type="time" aria-label="Calls end" value={form.callEnd} onChange={(e) => set('callEnd', e.target.value)} />
              </div>
            </Field>
            <Field label="Calling days">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Calling days">
                {DAY_NAMES.map((d, i) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={form.days.includes(i)}
                    onClick={() => toggleDay(i)}
                    className={cn(
                      'h-9 min-w-11 rounded-full px-3 text-xs font-bold ring-1 ring-inset ring-edge',
                      form.days.includes(i) ? 'bg-tint text-accent ring-accent' : 'text-dim hover:bg-hover',
                    )}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Tries per person" htmlFor="ai-tries" hint="When nobody answers or the line is busy.">
              <Select id="ai-tries" value={form.maxAttempts} onChange={(e) => set('maxAttempts', Number(e.target.value))}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? 'try' : 'tries'}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Gap between tries" htmlFor="ai-gap">
              <Select id="ai-gap" value={form.retryGapMin} onChange={(e) => set('retryGapMin', Number(e.target.value))}>
                {[30, 60, 120, 180, 240, 1440].map((n) => (
                  <option key={n} value={n}>
                    {n < 60 ? `${n} minutes` : n === 1440 ? 'Next day' : `${n / 60} hour${n === 60 ? '' : 's'}`}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <p className="mt-3 text-xs text-faint">One call at a time for the whole company. Nobody on the do-not-call list is ever called.</p>
        </Panel>

        <Panel title="Talking to a person">
          <p className="-mt-2 mb-3 text-[13px] text-dim">
            In office hours the assistant puts the caller through to this number when they ask for a person; outside them it agrees a call-back time and
            MangoFlo adds a call-back to-do.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Office number" htmlFor="ai-transfer" hint="Also set it as the transfer number in your Bolna agent.">
              <Input id="ai-transfer" value={form.transferNumber} onChange={(e) => set('transferNumber', e.target.value.trim())} placeholder="+91…" />
            </Field>
            <Field label="Office hours (India time)">
              <div className="flex items-center gap-2">
                <Input type="time" aria-label="Office opens" value={form.officeStart} onChange={(e) => set('officeStart', e.target.value)} />
                <span className="text-dim">to</span>
                <Input type="time" aria-label="Office closes" value={form.officeEnd} onChange={(e) => set('officeEnd', e.target.value)} />
              </div>
            </Field>
          </div>
        </Panel>

        <Panel title="Set up your Bolna agent">
          <ol className="mb-4 list-decimal space-y-1 pl-5 text-[13px] text-dim">
            <li>In Bolna, open your agent and paste the prompt and the welcome message below.</li>
            <li>
              So the assistant follows the person between English, Tamil and Hindi without anyone picking a language, make the agent multilingual: add the three
              languages, start in English, let it switch automatically, and give each language its own prompt and welcome message (below).
            </li>
            <li>Under the agent's analytics, set the webhook URL to the report link, so each call's result comes back to MangoFlo.</li>
            <li>Link your phone number (Exotel or Plivo) and, for transfers, add the office number to the agent's transfer tool.</li>
            <li>Save the API key and agent ID above, then make a test call to your own phone.</li>
          </ol>
          <div className="space-y-4">
            {s.webhookUrl ? (
              <div>
                <CopyBlock label="Report link (webhook URL)" text={s.webhookUrl} rows={2} />
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-1"
                  loading={newLink.isPending}
                  onClick={async () =>
                    (
                      await confirm({
                        title: 'Make a new report link?',
                        body: 'The current link stops working at once. Paste the new one into your Bolna agent, or call results will not come back.',
                        confirm: 'Make new link',
                        danger: true,
                      })
                    ).ok && newLink.mutate()
                  }
                >
                  <RefreshCw className="h-4 w-4" /> Make a new link
                </Button>
              </div>
            ) : (
              <p className="rounded-xl bg-s2 px-3 py-2 text-xs text-dim">Save the settings once to get your private report link.</p>
            )}
            <CopyBlock label="Agent prompt" text={s.agentPrompt} rows={8} />
            <CopyBlock label="Welcome message" text={s.welcomeMessage} rows={2} />
            {s.languages && (
              <details className="rounded-xl border border-line px-3 py-2 text-[13px] text-dim">
                <summary className="cursor-pointer text-xs font-bold text-fg">Multilingual agent: prompt and welcome message for each language</summary>
                <div className="mt-3 space-y-4">
                  {(['en', 'ta', 'hi'] as const).map((l) => (
                    <div key={l} className="space-y-3">
                      <CopyBlock label={`${LANG_LABEL[l]} prompt`} text={s.languages![l].prompt} rows={5} />
                      <CopyBlock label={`${LANG_LABEL[l]} welcome message`} text={s.languages![l].welcome} rows={2} />
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        </Panel>

        <Panel title="Test call">
          <p className="-mt-2 mb-3 text-[13px] text-dim">
            Hear the assistant before a campaign: it calls this number with a sample brief. Uses your Bolna credit.
          </p>
          <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end">
            <Field label="Your phone" htmlFor="ai-test">
              <Input id="ai-test" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} placeholder="98765 43210" />
            </Field>
            <Field label="Purpose" htmlFor="ai-test-purpose">
              <Select id="ai-test-purpose" value={testPurpose} onChange={(e) => setTestPurpose(e.target.value as Purpose)}>
                {PURPOSES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Language" htmlFor="ai-test-lang">
              <Select id="ai-test-lang" value={testLang} onChange={(e) => setTestLang(e.target.value as 'en' | 'ta' | 'hi')}>
                <option value="en">English</option>
                <option value="ta">Tamil</option>
                <option value="hi">Hindi</option>
              </Select>
            </Field>
            <Button
              variant="secondary"
              disabled={!s.configured || !testPhone.trim()}
              loading={test.isPending}
              onClick={() => test.mutate()}
              title={s.configured ? undefined : 'Save the Bolna key and agent first'}
            >
              <Phone className="h-4 w-4" /> Call me
            </Button>
          </div>
        </Panel>
      </div>
    </Sheet>
  )
}

/** People who must never get AI calls: asked on a call, or added by hand. */
export function DoNotCallSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [search, setSearch] = useState('')
  const [phone, setPhone] = useState('')
  const [name, setName] = useState('')
  const list = useQuery({ queryKey: ['aicalls', 'dnc', search], queryFn: () => get<OptOut[]>(`/ai-calls/do-not-call${qs({ q: search.trim() || undefined })}`) })
  const add = useMutation({
    mutationFn: () => post<OptOut>('/ai-calls/do-not-call', { phone, name: name.trim() || undefined }),
    onSuccess: () => {
      toast.success('Added to the do-not-call list')
      setPhone('')
      setName('')
      qc.invalidateQueries({ queryKey: ['aicalls'] })
    },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/ai-calls/do-not-call/${id}`),
    onSuccess: () => {
      toast.success('Removed from the list')
      qc.invalidateQueries({ queryKey: ['aicalls'] })
    },
    onError: errMsg,
  })
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title="Do-not-call list"
      description="Nobody on this list gets an AI call, in any campaign. People who ask on a call are added automatically."
    >
      <div className="space-y-4">
        <Panel title="Add a number">
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Field label="Phone" htmlFor="dnc-phone">
              <Input id="dnc-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" />
            </Field>
            <Field label="Name (optional)" htmlFor="dnc-name">
              <Input id="dnc-name" value={name} maxLength={140} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Button disabled={!phone.trim()} loading={add.isPending} onClick={() => add.mutate()}>
              Add
            </Button>
          </div>
        </Panel>
        <Input aria-label="Search the list" placeholder="Search name or number" value={search} onChange={(e) => setSearch(e.target.value)} />
        {list.isLoading ? (
          <SkeletonRows rows={4} />
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !list.data?.length ? (
          <Empty title={search ? 'No match' : 'Nobody on the list'}>
            {search ? 'Try another name or number.' : 'People who ask not to be called are added here automatically.'}
          </Empty>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
            {list.data.map((o) => (
              <li key={o.id} className="flex items-start gap-3 px-3 py-2.5 text-[13px]">
                <div className="min-w-0 flex-1">
                  <b className="block">{o.name || o.phone || o.phoneKey}</b>
                  <span className="block text-xs text-dim">
                    {o.phone || o.phoneKey} · {o.source === 'call' ? 'asked on an AI call' : `added by ${o.by?.name || 'hand'}`} · {fmtDate(o.createdAt)}
                  </span>
                  {o.reason && o.source === 'manual' && o.reason !== 'Added by hand' && <span className="block text-xs text-faint">{o.reason}</span>}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${o.name || o.phone} from the list`}
                  onClick={async () =>
                    (
                      await confirm({
                        title: 'Take this number off the list?',
                        body:
                          o.source === 'call'
                            ? 'This person asked on a call not to be called again. Remove only if they have since agreed to calls.'
                            : 'AI calls can reach this number again.',
                        confirm: 'Remove',
                        danger: true,
                      })
                    ).ok && remove.mutate(o.id)
                  }
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  )
}
