import { logger } from '../../utils/logger.js';

/**
 * Providers: how a LATER phase plugs its state into an exit case without the exit phase importing it.
 *
 * The full and final settlement (phase H5) registers a 'settlement' provider:
 *
 *   import { registerExitProvider } from './exit-registry.js';
 *   registerExitProvider('settlement', async (ctx, resignation) => ({ state: 'draft', label: 'Draft, waiting for verification' }));
 *
 * `fn(ctx, resignation)` is called on every read of a case (tracker step 9), before a letter is made and before
 * the exit is completed. `ctx` is the request context; `resignation` is a plain object (id, caseNo, userId,
 * lastDay, status, resignationDate). It must answer `{ state, label }`:
 *   state  `not_started` | `draft` | `approved` | `paid`
 *   label  a short sentence for the page ("Approved, waiting for payment")
 * and it must read only; it must not change anything. Until a provider is registered the tracker says
 * "Not set up yet" (state `not_set_up`) and the settlement is not a condition of a letter or of closing the case.
 * Once one is registered, a settlement that is not `paid` holds back the letters and the completion (only the
 * Super Admin may force a completion, with a reason). A provider that throws, or answers something else, counts as
 * "not paid": the case is never closed on a guess.
 */

export const SETTLEMENT_STATES = ['not_started', 'draft', 'approved', 'paid'];
export const PROVIDER_KINDS = ['settlement'];

const providers = new Map();

export function registerExitProvider(kind, fn) {
  if (!PROVIDER_KINDS.includes(kind)) throw new Error(`Unknown exit provider "${kind}" (known: ${PROVIDER_KINDS.join(', ')})`);
  if (typeof fn !== 'function') throw new Error('An exit provider is a function (ctx, resignation) => { state, label }');
  providers.set(kind, fn);
}

/** For tests and for a phase that is switched off again. */
export const unregisterExitProvider = (kind) => providers.delete(kind);
export const getExitProvider = (kind) => providers.get(kind) || null;

/** What a provider sees of a case: plain values only. */
export const providerView = (r) => Object.freeze({
  id: String(r._id), caseNo: r.caseNo, userId: String(r.userId), status: r.status, resignationDate: r.resignationDate, lastDay: r.lastDay, confirmedLastDay: r.confirmedLastDay || null,
});

/**
 * The settlement of a case as the tracker and the closing rules read it:
 * `{ registered, state, label, paid }`. With no provider: `registered: false`, `state: 'not_set_up'`, `paid: false`
 * (and the rules do not ask for it).
 */
export async function readSettlement(ctx, r) {
  const fn = providers.get('settlement');
  if (!fn) return { registered: false, state: 'not_set_up', label: 'Not set up yet', paid: false };
  try {
    const out = await fn(ctx, providerView(r));
    if (!out || !SETTLEMENT_STATES.includes(out.state)) throw new Error(`the provider answered ${JSON.stringify(out?.state)}`);
    return { registered: true, state: out.state, label: String(out.label || out.state).slice(0, 120), paid: out.state === 'paid' };
  } catch (err) {
    logger.error({ err, case: r.caseNo }, 'the settlement provider failed');
    return { registered: true, state: 'unknown', label: 'The settlement could not be read', paid: false };
  }
}
