/**
 * Bolna (https://www.bolna.ai/docs) — the voice AI service that places the calls:
 *   POST /call                  start an outbound call with the company's agent → { execution_id }
 *   GET  /executions/{id}       the call's full record: status, transcript, recording, duration, cost
 * Auth: `Authorization: Bearer <API key>`. Bolna also posts the execution to the agent's webhook on every
 * status change; MangoFlo treats that post only as a nudge and reads the record back from this API.
 */
export const BASE_URL = process.env.BOLNA_BASE_URL || 'https://api.bolna.ai';
const TIMEOUT_MS = 20_000;

export class BolnaError extends Error {
  constructor(message, status, body, { timedOut = false } = {}) { super(message); this.status = status; this.body = body; this.timedOut = timedOut; }
}

async function request(apiKey, method, path, body) {
  let res;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    // A timeout leaves it unknown whether Bolna took the request; "could not be reached" means it did not.
    const timedOut = e?.name === 'TimeoutError';
    throw new BolnaError(timedOut ? 'Bolna did not answer in time' : 'Bolna could not be reached', 0, null, { timedOut });
  }
  let data = null;
  try { data = await res.json(); } catch { /* some errors have no JSON body */ }
  if (!res.ok) {
    const msg = typeof data?.message === 'string' ? data.message : typeof data?.detail === 'string' ? data.detail : `HTTP ${res.status}`;
    throw new BolnaError(`Bolna: ${msg}`.slice(0, 300), res.status, data);
  }
  return data;
}

/**
 * Starts one call. `userData` fills the agent prompt's variables; `language` (en, ta, hi) picks the
 * agent's language when the agent is multilingual — an agent with one language refuses it, so the
 * call is then placed again without it.
 */
export async function startCall({ apiKey, agentId, to, from, userData, language }) {
  const body = { agent_id: agentId, recipient_phone_number: to, user_data: userData, ...(from ? { from_phone_number: from } : {}) };
  try {
    const d = await request(apiKey, 'POST', '/call', language ? { ...body, agent_data: { language } } : body);
    return { executionId: d?.execution_id, status: d?.status };
  } catch (e) {
    if (language && e.status === 400 && /language|multilingual/i.test(e.message)) {
      const d = await request(apiKey, 'POST', '/call', body);
      return { executionId: d?.execution_id, status: d?.status, languageIgnored: true };
    }
    throw e;
  }
}

export const getExecution = (apiKey, id) => request(apiKey, 'GET', `/executions/${encodeURIComponent(id)}`);

/** Statuses after which nothing more happens to the call. `call-disconnected` is not one: results follow. */
export const FINAL = new Set(['completed', 'no-answer', 'busy', 'failed', 'canceled', 'stopped', 'error', 'balance-low']);
