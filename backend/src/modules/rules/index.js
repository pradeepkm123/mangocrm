import { validate } from '../../middleware/common.js';
import { requirePerm } from '../../middleware/auth.js';
import { ok } from '../../utils/errors.js';
import { onEvent } from '../../jobs/events.js';
import { withLease, leaseFor } from '../../jobs/lease.js';
import { logger } from '../../utils/logger.js';
import { RULES } from './catalog.js';
import { runRule } from './engine.js';
import { centre } from './centre.js';
import { checkNow, listRules, listRuns, ruleBody, ruleParam, runsQuery, saveRule } from './service.js';
import { WorkflowRule } from './models.js';

// A rule that listens to an event runs when the event is handed out (jobs/events.js: saved first,
// tried again when it fails). It does nothing unless the company switched the rule on.
for (const rule of RULES.filter((r) => r.on)) {
  onEvent(rule.on, async (event) => {
    const wf = await WorkflowRule.findOne({ tenantId: event.tenantId, key: rule.key, on: true });
    if (!wf) return;
    const r = await runRule(rule, wf, { tenantId: wf.tenantId, event });
    // Thrown so the event is tried again; the findings already handled are not done twice.
    if (r.failed) throw new Error(`${rule.key}: ${r.failed} could not be done`);
  }, `rules:${rule.key}`);
}

/** The regular check, every 30 minutes: each rule that is on and has a check, one at a time per company. */
const scanJob = {
  name: 'rules.scan',
  everyMs: 30 * 60_000,
  async run({ tenantId, now }) {
    const on = await WorkflowRule.find({ tenantId, on: true });
    for (const wf of on) {
      const rule = RULES.find((r) => r.key === wf.key && r.scan);
      if (!rule) continue;
      try {
        const r = await withLease(`rules.scan:${tenantId}:${rule.key}`, leaseFor(5 * 60_000), () => runRule(rule, wf, { tenantId, now }));
        if (r.ran) await WorkflowRule.updateOne({ tenantId, _id: wf._id }, { $set: { lastScanAt: now } });
      } catch (err) {
        logger.error({ err, rule: rule.key, tenantId: String(tenantId) }, 'rule check failed');
      }
    }
  },
};

/**
 * Mango's workflow rules and the AI Command Centre. People who manage settings switch the built-in
 * rules on and off, set their numbers and see what they did; the Command Centre shows Mango's state,
 * today's activity, what waits for approval and the business figures the rules watch.
 */
export default {
  key: 'rules',
  paths: ['/rules'],
  jobs: [scanJob],
  routes(r) {
    const manage = requirePerm('settings.manage');
    r.get('/rules', manage, async (req, res) => ok(res, await listRules(req.ctx)));
    r.get('/rules/runs', manage, validate({ query: runsQuery }), async (req, res) => ok(res, await listRuns(req.ctx, req.valid.query)));
    r.get('/rules/centre', manage, async (req, res) => ok(res, await centre(req.ctx)));
    r.put('/rules/:key', manage, validate({ params: ruleParam, body: ruleBody }), async (req, res) => ok(res, await saveRule(req.ctx, req.params.key, req.body)));
    r.post('/rules/:key/check', manage, validate({ params: ruleParam }), async (req, res) => ok(res, await checkNow(req.ctx, req.params.key)));
  },
};

export { scanJob };
