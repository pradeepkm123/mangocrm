import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Trash2, Zap } from 'lucide-react'
import { get, post, put } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Badge, Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'

type Side = { provider: string; model: string; baseUrl: string; keySaved: boolean } | null
type Price = { model: string; inUsd: number; outUsd: number }
type AiSettings = {
  primary: Side
  fallback: Side
  dailyBudgetUsd: number | null
  prices: Price[]
  knownPrices: Price[]
  server: { enabled: boolean; provider?: string; model?: string; reason?: string }
  active: { provider?: string; model?: string; source?: 'company' | 'server'; enabled?: false; reason?: string }
  providers: string[]
}
type Draft = { provider: string; model: string; baseUrl: string; key: string; keySaved: boolean }

const PROVIDER_LABEL: Record<string, string> = { anthropic: 'Anthropic (Claude)', openai: 'OpenAI or compatible', gemini: 'Google Gemini', ollama: 'Ollama (own server)' }
const MODEL_HINT: Record<string, string> = { anthropic: 'claude-opus-5-5', openai: 'the model id', gemini: 'the model id', ollama: 'the model name' }
const draftOf = (s: Side): Draft | null => (s ? { provider: s.provider, model: s.model, baseUrl: s.baseUrl, key: '', keySaved: s.keySaved } : null)

/** One provider: which, which model, its endpoint and its key (write-only: only "saved" shows). */
function ProviderFields({ d, set, label }: { d: Draft; set: (d: Draft) => void; label: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label={`${label}: provider`}>
        <Select value={d.provider} onChange={(e) => set({ ...d, provider: e.target.value })}>
          {Object.entries(PROVIDER_LABEL).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={`${label}: model`} hint={d.provider === 'anthropic' ? 'Empty: claude-opus-5-5' : undefined}>
        <Input value={d.model} placeholder={MODEL_HINT[d.provider]} onChange={(e) => set({ ...d, model: e.target.value })} />
      </Field>
      <Field label={`${label}: API key`} hint={d.keySaved ? 'A key is saved. Type a new one to replace it.' : d.provider === 'ollama' ? 'Usually none.' : d.provider === 'anthropic' ? 'Empty: the server’s own Anthropic sign-in or key.' : 'Needed.'}>
        <Input type="password" autoComplete="off" value={d.key} placeholder={d.keySaved ? '•••••••• saved' : ''} onChange={(e) => set({ ...d, key: e.target.value })} />
      </Field>
      <Field label={`${label}: address`} hint="Only for another endpoint (an Ollama server, an OpenAI-compatible service).">
        <Input value={d.baseUrl} placeholder="https://…" onChange={(e) => set({ ...d, baseUrl: e.target.value })} />
      </Field>
    </div>
  )
}

/**
 * Settings → AI provider (the Super Admin only): the AI model Mango's chat and questions use for this
 * company, a backup provider, a daily budget, and prices for a model MangoFlo does not know. Keys are
 * kept encrypted on the server and never shown again.
 */
export function AiProviderPanel() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['assist', 'ai-settings'], queryFn: () => get<AiSettings>('/assist/ai/settings') })
  const [primary, setPrimary] = useState<Draft | null | undefined>(undefined)
  const [fallback, setFallback] = useState<Draft | null | undefined>(undefined)
  const [budget, setBudget] = useState<string | undefined>(undefined)
  const [prices, setPrices] = useState<Price[] | undefined>(undefined)
  const s = q.data
  const p = primary === undefined ? draftOf(s?.primary ?? null) : primary
  const f = fallback === undefined ? draftOf(s?.fallback ?? null) : fallback
  const b = budget ?? (s?.dailyBudgetUsd != null ? String(s.dailyBudgetUsd) : '')
  const pr = prices ?? s?.prices ?? []
  const reset = () => {
    setPrimary(undefined)
    setFallback(undefined)
    setBudget(undefined)
    setPrices(undefined)
  }
  const side = (d: Draft | null) => (d ? { provider: d.provider, ...(d.model.trim() ? { model: d.model.trim() } : {}), baseUrl: d.baseUrl.trim(), ...(d.key ? { key: d.key } : {}) } : null)
  const save = useMutation({
    mutationFn: () => put<AiSettings>('/assist/ai/settings', {
      primary: side(p),
      fallback: side(f),
      dailyBudgetUsd: b.trim() === '' ? null : Number(b),
      prices: pr.filter((x) => x.model.trim()).map((x) => ({ model: x.model.trim(), inUsd: Number(x.inUsd) || 0, outUsd: Number(x.outUsd) || 0 })),
    }),
    onSuccess: (d) => {
      qc.setQueryData(['assist', 'ai-settings'], d)
      reset()
      void qc.invalidateQueries({ queryKey: ['guide', 'ai'] })
      toast.success('AI settings saved')
    },
    onError: errMsg,
  })
  const test = useMutation({
    mutationFn: () => post<{ ok: boolean; provider: string; model: string; ms: number; usedFallback: boolean }>('/assist/ai/test'),
    onSuccess: (r) => (r.ok ? toast.success(`${PROVIDER_LABEL[r.provider] || r.provider} answered in ${(r.ms / 1000).toFixed(1)} s${r.usedFallback ? ' (the backup provider)' : ''}`) : toast.error('The AI declined the test question')),
    onError: errMsg,
  })
  const dirty = primary !== undefined || fallback !== undefined || budget !== undefined || prices !== undefined
  const fresh = (): Draft => ({ provider: 'anthropic', model: '', baseUrl: '', key: '', keySaved: false })
  return (
    <Panel
      title="AI provider"
      actions={
        s && (
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" loading={test.isPending} disabled={dirty || !s.active.provider} onClick={() => test.mutate()}>
              <Zap className="h-4 w-4" /> Test
            </Button>
            <Button size="sm" loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>
              Save
            </Button>
          </div>
        )
      }
    >
      {!s ? (
        <p className="text-[13px] text-dim">Loading…</p>
      ) : (
        <div className="grid gap-4">
          <p className="text-[13px]">
            In use now:{' '}
            {s.active.provider ? (
              <>
                <b>{PROVIDER_LABEL[s.active.provider] || s.active.provider}</b> · {s.active.model} <Badge tone={s.active.source === 'company' ? 'accent' : 'neutral'}>{s.active.source === 'company' ? 'this company’s' : 'the server’s'}</Badge>
              </>
            ) : (
              <>
                <b>none</b> <span className="text-dim">({s.active.reason || 'not set up'}). Mango still answers from its own skills and the Help articles.</span>
              </>
            )}
          </p>
          {p ? (
            <div className="grid gap-2">
              <ProviderFields d={p} set={setPrimary} label="Main" />
              <div>
                <Button size="sm" variant="ghost" onClick={() => setPrimary(null)}>
                  <Trash2 className="h-4 w-4" /> Use the server’s settings instead
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-[12.5px] text-dim">{s.server.enabled ? `Using the server’s AI (${s.server.provider}, ${s.server.model}).` : 'No company AI is set up.'} Set this company’s own provider and key here.</p>
              <Button size="sm" variant="secondary" onClick={() => setPrimary(fresh())}>
                <Plus className="h-4 w-4" /> Set up a provider
              </Button>
            </div>
          )}
          {f ? (
            <div className="grid gap-2 rounded-xl border border-line p-3">
              <p className="text-[12.5px] text-dim">Used when the main provider cannot be reached or fails.</p>
              <ProviderFields d={f} set={setFallback} label="Backup" />
              <div>
                <Button size="sm" variant="ghost" onClick={() => setFallback(null)}>
                  <Trash2 className="h-4 w-4" /> Remove the backup
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button size="sm" variant="secondary" onClick={() => setFallback({ ...fresh(), provider: 'ollama' })}>
                <Plus className="h-4 w-4" /> Add a backup provider
              </Button>
            </div>
          )}
          <Field label="Daily budget (US$)" hint="Once today’s estimated AI cost reaches it, AI answers stop until tomorrow (India time). Empty: no budget.">
            <Input inputMode="decimal" value={b} placeholder="e.g. 5" onChange={(e) => setBudget(e.target.value.replace(/[^\d.]/g, ''))} />
          </Field>
          <details className="rounded-xl border border-line px-3 py-2">
            <summary className="cursor-pointer text-[13px] font-bold">Prices per million tokens</summary>
            <p className="mt-2 text-[12px] text-dim">Claude models are priced from Anthropic’s published prices. For any other model, enter its price to see its cost; without one the cost shows as “—”.</p>
            <div className="mt-2 grid gap-2">
              {pr.map((x, i) => (
                <div key={i} className="grid grid-cols-[1fr_88px_88px_auto] items-end gap-2">
                  <Field label="Model">
                    <Input value={x.model} onChange={(e) => setPrices(pr.map((y, j) => (j === i ? { ...y, model: e.target.value } : y)))} />
                  </Field>
                  <Field label="In $">
                    <Input inputMode="decimal" value={String(x.inUsd)} onChange={(e) => setPrices(pr.map((y, j) => (j === i ? { ...y, inUsd: Number(e.target.value.replace(/[^\d.]/g, '')) || 0 } : y)))} />
                  </Field>
                  <Field label="Out $">
                    <Input inputMode="decimal" value={String(x.outUsd)} onChange={(e) => setPrices(pr.map((y, j) => (j === i ? { ...y, outUsd: Number(e.target.value.replace(/[^\d.]/g, '')) || 0 } : y)))} />
                  </Field>
                  <Button size="sm" variant="ghost" aria-label={`Remove the price for ${x.model || 'this model'}`} onClick={() => setPrices(pr.filter((_, j) => j !== i))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <div>
                <Button size="sm" variant="secondary" onClick={() => setPrices([...pr, { model: '', inUsd: 0, outUsd: 0 }])}>
                  <Plus className="h-4 w-4" /> Add a price
                </Button>
              </div>
            </div>
          </details>
          <p className="-mt-1 text-xs text-faint">
            What it is used for, by whom, and what it cost: <Link to="/mango?tab=usage" className="font-bold text-accent hover:underline">Mango AI → Usage &amp; cost</Link>.
          </p>
        </div>
      )}
    </Panel>
  )
}
