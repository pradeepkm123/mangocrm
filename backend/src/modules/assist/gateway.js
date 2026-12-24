import { z } from 'zod';
import { assertPublicUrl } from '../../utils/outbound.js';
import { can } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { localDate } from '../../services/helpers.js';
import { getSecret, getSetting, hasSecret, setSecret, setSetting } from '../../services/settings.service.js';
import { AiAction } from './models.js';

/**
 * Mango's AI gateway: which provider and model a company uses, with an optional fallback, a daily
 * budget, and one call shape for every provider, with tools.
 *
 *  - Company settings (Super Admin only): provider, model, key (stored encrypted, never sent back),
 *    endpoint, a fallback provider, a daily budget in US dollars, and prices per million tokens for a
 *    model whose price MangoFlo does not know. Without company settings the server's AI_* settings apply.
 *  - Every answer's tokens and estimated cost go into Mango's action log; once the day's cost reaches
 *    the budget, AI answers stop until the next day (India time).
 *  - Nothing is faked: with no provider set up, AI answers are off (503), and the app says so.
 */

const KEY = 'ai.settings';
const SECRET = 'ai.key';
const FALLBACK_SECRET = 'ai.fallbackKey';
export const PROVIDERS = ['openai', 'anthropic', 'gemini', 'ollama'];
const DEFAULT_MODEL = { anthropic: 'claude-opus-5-5' };
const DEFAULT_URL = { openai: 'https://api.openai.com/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta', ollama: 'http://localhost:11434' };
// Claude models that accept server-side refusal fallbacks (fallbacks: "default") and the effort setting.
export const CLAUDE_FALLBACKS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
export const CLAUDE_EFFORT = new Set([...CLAUDE_FALLBACKS, 'claude-fable-5', 'claude-sonnet-5', 'claude-haiku-5-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-sonnet-4-6']);

/**
 * The server's own provider settings (environment), used when a company has not set up its own:
 *
 *   AI_PROVIDER    openai | anthropic | gemini | ollama   (empty: AI answers are off)
 *   AI_MODEL       the provider's model id (Anthropic defaults to claude-opus-5-5; the others must be set)
 *   AI_API_KEY     the provider's key (OpenAI and Gemini need one; Anthropic falls back to the SDK's own
 *                  ANTHROPIC_API_KEY / sign-in lookup; Ollama needs none unless it sits behind a proxy)
 *   AI_BASE_URL    another endpoint: Ollama's URL (default http://localhost:11434), an OpenAI-compatible server…
 *   AI_TIMEOUT_MS  how long to wait for an answer (default 30000)
 *
 * Read on every call, so a restart is the only step after a change.
 */
export function aiConfig(e = process.env) {
  const provider = String(e.AI_PROVIDER || '').trim().toLowerCase();
  if (!provider) return { enabled: false, reason: 'AI_PROVIDER is not set' };
  if (!PROVIDERS.includes(provider)) return { enabled: false, provider, reason: `AI_PROVIDER "${provider}" is not one of ${PROVIDERS.join(', ')}` };
  const model = String(e.AI_MODEL || DEFAULT_MODEL[provider] || '').trim();
  if (!model) return { enabled: false, provider, reason: 'AI_MODEL is not set' };
  const key = String(e.AI_API_KEY || '').trim();
  if (['openai', 'gemini'].includes(provider) && !key) return { enabled: false, provider, model, reason: 'AI_API_KEY is not set' };
  const baseUrl = String(e.AI_BASE_URL || DEFAULT_URL[provider] || '').trim().replace(/\/+$/, '');
  const timeoutMs = Math.min(120_000, Math.max(2_000, Number(e.AI_TIMEOUT_MS) || 30_000));
  return { enabled: true, provider, model, key, baseUrl, timeoutMs };
}

/** Anthropic's published prices, US$ per million tokens (input, output), as of November 2026. */
export const KNOWN_PRICES = {
  'claude-fable-5-2': [8, 40], 'claude-fable-5-1': [10, 50], 'claude-fable-5': [10, 50],
  'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25], 'claude-opus-4-7': [5, 25], 'claude-opus-4-6': [5, 25],
  'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10], 'claude-sonnet-4-6': [3, 15],
  'claude-haiku-5-5': [0.1, 0.5], 'claude-haiku-4-5': [1, 5],
};

const providerOne = z.object({
  provider: z.enum(PROVIDERS),
  model: z.string().trim().max(120).optional(),
  baseUrl: z.url().max(300).optional().or(z.literal('')),
  // Write-only: a new key replaces the stored one; '' removes it; absent keeps it.
  key: z.string().max(400).optional(),
}).strict();

export const aiSettingsBody = z.object({
  // null: back to the server's own AI settings.
  primary: providerOne.nullable().optional(),
  fallback: providerOne.nullable().optional(),
  dailyBudgetUsd: z.number().min(0).max(10_000).nullable().optional(),
  prices: z.array(z.object({ model: z.string().trim().min(1).max(120), inUsd: z.number().min(0).max(1000), outUsd: z.number().min(0).max(1000) }).strict()).max(20).optional(),
}).strict();

const onlyOwner = (ctx) => {
  if (!can(ctx, 'settings.manage') || ctx.roleKey !== 'tenant_admin') throw ApiError.forbidden('Only the Super Admin sets up AI.');
};

/** One provider's settings as a call config, or why it is off. */
function configOf(p, key) {
  if (!p?.provider) return null;
  const model = String(p.model || DEFAULT_MODEL[p.provider] || '').trim();
  if (!model) return { enabled: false, provider: p.provider, reason: 'No model is set' };
  // A company's own provider runs on its own key only: never on the server's key or sign-in.
  if (['openai', 'gemini', 'anthropic'].includes(p.provider) && !key) return { enabled: false, provider: p.provider, model, reason: 'No API key is saved' };
  // Ollama's usual address is this server's own machine: a company gives its server's address.
  if (p.provider === 'ollama' && !p.baseUrl) return { enabled: false, provider: p.provider, model, reason: 'Give the https address of your Ollama server' };
  const baseUrl = String(p.baseUrl || DEFAULT_URL[p.provider] || '').trim().replace(/\/+$/, '');
  const timeoutMs = Math.min(120_000, Math.max(2_000, Number(process.env.AI_TIMEOUT_MS) || 60_000));
  return { enabled: true, provider: p.provider, model, key: key || '', baseUrl, timeoutMs, source: 'company' };
}

/**
 * Before calling a company's own provider at an address it typed: https, and not this server or a
 * private network (utils/outbound.js). The server's own AI_* settings are the operator's and are
 * not checked.
 */
export async function guardCompany(c) {
  if (c?.source !== 'company' || !c.baseUrl) return;
  if (c.baseUrl === DEFAULT_URL[c.provider] && c.baseUrl.startsWith('https://')) return;
  await assertPublicUrl(c.baseUrl, 'The AI provider address');
}

/** The company's AI: primary (the company's, else the server's), fallback, budget and prices. */
export async function resolveAi(ctx) {
  const s = await getSetting(ctx, KEY, {});
  const primary = s.primary ? configOf(s.primary, (await getSecret(ctx, SECRET))?.key) : { ...aiConfig(), source: 'server' };
  const fallback = s.fallback ? configOf(s.fallback, (await getSecret(ctx, FALLBACK_SECRET))?.key) : null;
  const prices = { ...Object.fromEntries(Object.entries(KNOWN_PRICES).map(([m, [i, o]]) => [m, { inUsd: i, outUsd: o }])) };
  for (const p of s.prices || []) prices[p.model] = { inUsd: p.inUsd, outUsd: p.outUsd };
  return { primary, fallback: fallback?.enabled ? fallback : null, budgetCents: s.dailyBudgetUsd != null ? Math.round(s.dailyBudgetUsd * 100) : null, prices, saved: s };
}

/** What the settings screen shows: never a key, only whether one is saved. */
export async function aiSettings(ctx) {
  onlyOwner(ctx);
  const ai = await resolveAi(ctx);
  const s = ai.saved;
  const side = async (p, secret) => (p ? { provider: p.provider, model: p.model || DEFAULT_MODEL[p.provider] || '', baseUrl: p.baseUrl || '', keySaved: await hasSecret(ctx, secret) } : null);
  const env = aiConfig();
  return {
    primary: await side(s.primary, SECRET),
    fallback: await side(s.fallback, FALLBACK_SECRET),
    dailyBudgetUsd: s.dailyBudgetUsd ?? null,
    prices: s.prices || [],
    knownPrices: Object.entries(KNOWN_PRICES).map(([model, [inUsd, outUsd]]) => ({ model, inUsd, outUsd })),
    server: env.enabled ? { enabled: true, provider: env.provider, model: env.model } : { enabled: false, reason: env.reason },
    active: ai.primary?.enabled ? { provider: ai.primary.provider, model: ai.primary.model, source: ai.primary.source } : { enabled: false, reason: ai.primary?.reason || 'AI is not set up' },
    providers: PROVIDERS,
  };
}

export async function saveAiSettings(ctx, body) {
  onlyOwner(ctx);
  const before = await getSetting(ctx, KEY, {});
  const next = { ...before };
  const changed = [];
  for (const [side, secret] of [['primary', SECRET], ['fallback', FALLBACK_SECRET]]) {
    if (body[side] === undefined) continue;
    changed.push(side);
    if (body[side] === null) {
      delete next[side];
      await setSecret(ctx, secret, null);
      continue;
    }
    const { key, ...p } = body[side];
    if (p.baseUrl) await assertPublicUrl(p.baseUrl, `The ${side} AI provider address`);
    if (p.provider === 'ollama' && !p.baseUrl) throw new ApiError(400, 'UNSAFE_ADDRESS', 'Give the https address of your Ollama server.');
    next[side] = p;
    if (key === '') await setSecret(ctx, secret, null);
    else if (key) await setSecret(ctx, secret, { key });
  }
  if (body.dailyBudgetUsd !== undefined) { next.dailyBudgetUsd = body.dailyBudgetUsd; changed.push('daily budget'); }
  if (body.prices) { next.prices = body.prices; changed.push('prices'); }
  await setSetting(ctx, KEY, next, { merge: false });
  if (changed.length) await audit(ctx, 'ai.settings', { entity: 'Setting', summary: `Changed AI settings: ${changed.join(', ')}` });
  return aiSettings(ctx);
}

// ------------------------------------------------------------------ cost and budget

/** Estimated cost in US cents, or null when the model's price is not known. */
export function costCents(model, usage, prices) {
  const p = prices[model];
  if (!p || !usage) return null;
  return Math.round((((usage.in || 0) * p.inUsd + (usage.out || 0) * p.outUsd) / 1e6) * 100 * 1000) / 1000;
}

const dayStart = (now = new Date()) => new Date(Date.parse(`${localDate('Asia/Kolkata', now)}T00:00:00+05:30`));

/** Today's AI cost so far, in US cents (India day). */
export async function spentToday(ctx) {
  const [r] = await AiAction.aggregate([
    { $match: { tenantId: ctx.tenantId, createdAt: { $gte: dayStart() }, costCents: { $gt: 0 } } },
    { $group: { _id: null, cents: { $sum: '$costCents' } } },
  ]);
  return r?.cents || 0;
}

export async function checkBudget(ctx, ai) {
  if (ai.budgetCents == null) return;
  const spent = await spentToday(ctx);
  if (spent >= ai.budgetCents) throw new ApiError(429, 'AI_BUDGET', 'Today’s AI budget is used up. Mango still answers from your data without AI, and AI answers start again tomorrow.');
}

// ------------------------------------------------------------------ one call, every provider

export class ProviderError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function postJson(url, headers, body, timeoutMs) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  } catch (e) {
    throw new ProviderError(e?.name === 'TimeoutError' ? 'timed out' : 'could not be reached');
  }
  if (!res.ok) throw new ProviderError(`answered HTTP ${res.status}`, res.status);
  try { return await res.json(); } catch { throw new ProviderError('sent a reply that is not JSON'); }
}

/** A JSON schema the providers accept (no $schema; Gemini also takes no additionalProperties). */
function schemaFor(provider, schema) {
  const strip = (v) => {
    if (Array.isArray(v)) return v.map(strip);
    if (!v || typeof v !== 'object') return v;
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === '$schema') continue;
      if (provider === 'gemini' && ['additionalProperties', 'exclusiveMinimum', 'exclusiveMaximum', 'pattern'].includes(k)) continue;
      out[k] = strip(x);
    }
    return out;
  };
  return strip(schema);
}

/**
 * One model turn. `messages` (neutral form):
 *   { role: 'user', text } | { role: 'assistant', text, calls: [{ id, name, input }], raw } | { role: 'tool', results: [{ id, name, content, error }] }
 * `tools`: [{ name, description, schema }]; `final`: no more tool use this turn.
 * Returns { text, calls, usage: { in, out }, stop, refused, raw }.
 */
export async function turn(cfg, { system, messages, tools = [], final = false, onText, effort = 'medium', maxTokens = 4000 }) {
  await guardCompany(cfg);
  if (cfg.provider === 'anthropic') return anthropicTurn(cfg, { system, messages, tools, final, onText, effort, maxTokens });
  if (cfg.provider === 'gemini') return geminiTurn(cfg, { system, messages, tools, final });
  return openaiLikeTurn(cfg, { system, messages, tools, final });
}

async function anthropicTurn(c, { system, messages, tools, final, onText, effort, maxTokens }) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  if (c.source === 'company' && !c.key) throw new ProviderError('has no key saved');
  // Redirects are refused: a provider address cannot send the request on somewhere else.
  const client = new Anthropic({ ...(c.key ? { apiKey: c.key } : {}), ...(c.baseUrl ? { baseURL: c.baseUrl } : {}), timeout: c.timeoutMs, maxRetries: 1, fetchOptions: { redirect: 'error' } });
  const msgs = messages.map((m) => {
    if (m.role === 'user') return { role: 'user', content: m.text };
    if (m.role === 'assistant') return { role: 'assistant', content: m.raw || m.text };
    return { role: 'user', content: m.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, ...(r.error ? { is_error: true } : {}) })) };
  });
  const params = {
    model: c.model, max_tokens: maxTokens, system, messages: msgs,
    ...(CLAUDE_EFFORT.has(c.model) ? { output_config: { effort } } : {}),
    // Streamed: each tool's input streams as it is written; it is checked (zod) before the skill runs.
    ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: schemaFor('anthropic', t.schema), eager_input_streaming: true })), tool_choice: final ? { type: 'none' } : { type: 'auto' } } : {}),
  };
  let msg;
  try {
    const stream = CLAUDE_FALLBACKS.has(c.model)
      // On a safety decline the API retries the same request on a fallback model it picks.
      ? client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
      : client.messages.stream(params);
    if (onText) stream.on('text', (delta) => onText(delta));
    msg = await stream.finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.APIConnectionTimeoutError) throw new ProviderError('timed out');
    if (e instanceof Anthropic.APIConnectionError) throw new ProviderError('could not be reached');
    if (e instanceof Anthropic.APIError) throw new ProviderError(`answered HTTP ${e.status ?? 'error'}`, e.status);
    if (Anthropic.AnthropicError && e instanceof Anthropic.AnthropicError && /JSON/i.test(e.message)) throw new ProviderError('sent a tool request that is not valid JSON');
    throw new ProviderError('could not be reached');
  }
  const usage = { in: msg.usage?.input_tokens || 0, out: msg.usage?.output_tokens || 0 };
  if (msg.stop_reason === 'refusal') return { text: '', calls: [], usage, stop: 'refusal', refused: true, model: msg.model };
  const text = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  // A reply cut off by its length is not acted on: a half-written tool request is dropped.
  const calls = msg.stop_reason === 'tool_use' ? msg.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input })) : [];
  return { text, calls, usage, stop: msg.stop_reason, refused: false, raw: msg.content, model: msg.model };
}

async function openaiLikeTurn(c, { system, messages, tools, final }) {
  const ollama = c.provider === 'ollama';
  const msgs = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') msgs.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') {
      msgs.push({
        role: 'assistant', content: m.text || '',
        ...(m.calls?.length ? { tool_calls: m.calls.map((t) => ({ ...(ollama ? {} : { id: t.id, type: 'function' }), function: { name: t.name, arguments: ollama ? t.input : JSON.stringify(t.input) } })) } : {}),
      });
    } else for (const r of m.results) msgs.push({ role: 'tool', content: r.content, ...(ollama ? {} : { tool_call_id: r.id }) });
  }
  const fns = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: schemaFor(c.provider, t.schema) } }));
  const body = ollama
    ? { model: c.model, stream: false, messages: msgs, ...(fns.length && !final ? { tools: fns } : {}) }
    : { model: c.model, messages: msgs, ...(fns.length ? { tools: fns, tool_choice: final ? 'none' : 'auto' } : {}) };
  const url = ollama ? `${c.baseUrl}/api/chat` : `${c.baseUrl}/chat/completions`;
  const d = await postJson(url, c.key ? { Authorization: `Bearer ${c.key}` } : {}, body, c.timeoutMs);
  const m = ollama ? d?.message : d?.choices?.[0]?.message;
  const usage = ollama ? { in: d?.prompt_eval_count || 0, out: d?.eval_count || 0 } : { in: d?.usage?.prompt_tokens || 0, out: d?.usage?.completion_tokens || 0 };
  if (m?.refusal) return { text: '', calls: [], usage, stop: 'refusal', refused: true };
  const calls = [];
  for (const [i, t] of (m?.tool_calls || []).entries()) {
    let input = t.function?.arguments;
    if (typeof input === 'string') {
      try { input = JSON.parse(input || '{}'); } catch { input = { __invalid: true }; }
    }
    calls.push({ id: t.id || `call_${i}`, name: t.function?.name, input: input && typeof input === 'object' ? input : {} });
  }
  return { text: typeof m?.content === 'string' ? m.content : '', calls: final ? [] : calls, usage, stop: calls.length ? 'tool_use' : 'end_turn', refused: false };
}

async function geminiTurn(c, { system, messages, tools, final }) {
  const contents = [];
  for (const m of messages) {
    if (m.role === 'user') contents.push({ role: 'user', parts: [{ text: m.text }] });
    else if (m.role === 'assistant') contents.push({ role: 'model', parts: [...(m.text ? [{ text: m.text }] : []), ...(m.calls || []).map((t) => ({ functionCall: { name: t.name, args: t.input } }))] });
    else contents.push({ role: 'user', parts: m.results.map((r) => ({ functionResponse: { name: r.name, response: { content: r.content } } })) });
  }
  const model = c.model.replace(/^models\//, '');
  const d = await postJson(`${c.baseUrl}/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': c.key }, {
    systemInstruction: { parts: [{ text: system }] }, contents,
    ...(tools.length ? { tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: schemaFor('gemini', t.schema) })) }], toolConfig: { functionCallingConfig: { mode: final ? 'NONE' : 'AUTO' } } } : {}),
  }, c.timeoutMs);
  const cand = d?.candidates?.[0];
  const parts = cand?.content?.parts || [];
  const usage = { in: d?.usageMetadata?.promptTokenCount || 0, out: d?.usageMetadata?.candidatesTokenCount || 0 };
  const text = parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
  if (!text && !parts.some((p) => p.functionCall) && (d?.promptFeedback?.blockReason || cand?.finishReason === 'SAFETY')) return { text: '', calls: [], usage, stop: 'refusal', refused: true };
  const calls = final ? [] : parts.filter((p) => p.functionCall).map((p, i) => ({ id: `call_${i}`, name: p.functionCall.name, input: p.functionCall.args || {} }));
  return { text, calls, usage, stop: calls.length ? 'tool_use' : 'end_turn', refused: false };
}

/**
 * A turn on the company's AI: the primary provider, then the fallback when the primary fails
 * (unreachable, timed out, or a server error). Throws ApiError 503 when AI is off, 502 when both fail.
 */
export async function aiTurn(ai, args) {
  if (!ai.primary?.enabled) throw new ApiError(503, 'AI_DISABLED', 'AI is not set up in MangoFlo. Mango still answers from your data with its own skills.');
  const order = [ai.primary, ...(ai.fallback ? [ai.fallback] : [])];
  let last;
  for (const cfg of order) {
    try {
      const out = await turn(cfg, args);
      return { ...out, provider: cfg.provider, model: out.model || cfg.model, cfg };
    } catch (e) {
      // Refused before any call (an unsafe address): said as it is, not tried on the fallback.
      if (e instanceof ApiError) throw e;
      last = e;
      // A request the provider refused as wrong (4xx, other than rate limits) would fail on the fallback too.
      if (e instanceof ProviderError && e.status && e.status < 500 && e.status !== 429) break;
    }
  }
  throw new ApiError(502, 'AI_FAILED', `The AI service ${last instanceof ProviderError ? last.message : 'failed'}. Try again in a minute.`);
}

/** "Test" on the settings screen: one tiny real request to the saved provider. */
export async function testAi(ctx) {
  onlyOwner(ctx);
  const ai = await resolveAi(ctx);
  const started = Date.now();
  const out = await aiTurn(ai, { system: 'Reply with the single word OK.', messages: [{ role: 'user', text: 'Say OK.' }], effort: 'low', maxTokens: 2000 });
  return { ok: !out.refused, provider: out.provider, model: out.model, ms: Date.now() - started, usedFallback: out.cfg !== ai.primary };
}

// ------------------------------------------------------------------ usage report

export const usageQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) });

/** AI use per day, per person and per kind, with tokens and estimated cost (Super Admins and settings managers). */
export async function aiUsage(ctx, { days }) {
  if (!can(ctx, 'settings.manage')) throw ApiError.forbidden();
  const since = new Date(dayStart().getTime() - (days - 1) * 864e5);
  const match = { tenantId: ctx.tenantId, createdAt: { $gte: since }, model: { $exists: true, $ne: null } };
  const sum = { calls: { $sum: 1 }, tokensIn: { $sum: { $ifNull: ['$tokensIn', 0] } }, tokensOut: { $sum: { $ifNull: ['$tokensOut', 0] } }, costCents: { $sum: { $ifNull: ['$costCents', 0] } }, unpriced: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$costCents', null] }, null] }, 1, 0] } } };
  const [byDay, byPerson, byModel] = await Promise.all([
    AiAction.aggregate([{ $match: match }, { $group: { _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: 'Asia/Kolkata' } }, ...sum } }, { $sort: { _id: 1 } }]),
    AiAction.aggregate([{ $match: match }, { $group: { _id: '$userId', name: { $first: '$userName' }, ...sum } }, { $sort: { costCents: -1, calls: -1 } }, { $limit: 20 }]),
    AiAction.aggregate([{ $match: match }, { $group: { _id: { provider: '$provider', model: '$model' }, ...sum } }, { $sort: { calls: -1 } }]),
  ]);
  const ai = await resolveAi(ctx);
  const spent = await spentToday(ctx);
  const total = byDay.reduce((a, d) => ({ calls: a.calls + d.calls, tokensIn: a.tokensIn + d.tokensIn, tokensOut: a.tokensOut + d.tokensOut, costCents: a.costCents + d.costCents, unpriced: a.unpriced + d.unpriced }), { calls: 0, tokensIn: 0, tokensOut: 0, costCents: 0, unpriced: 0 });
  const row = ({ _id, ...r }) => ({ ...r, costCents: Math.round(r.costCents * 100) / 100 });
  return {
    days,
    total: row({ _id: null, ...total }),
    today: { costCents: Math.round(spent * 100) / 100, budgetCents: ai.budgetCents },
    byDay: byDay.map((d) => ({ date: d._id, ...row(d) })),
    byPerson: byPerson.map((p) => ({ userId: p._id ? String(p._id) : null, name: p._id ? p.name || 'Someone' : 'Mango (on its own)', ...row(p) })),
    byModel: byModel.map((m) => ({ provider: m._id.provider, model: m._id.model, priced: Boolean(ai.prices[m._id.model]), ...row(m) })),
    active: ai.primary?.enabled ? { provider: ai.primary.provider, model: ai.primary.model } : null,
  };
}
