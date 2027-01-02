import { AuditLog } from '../../models/index.js';
import { peopleNamed } from './common.js';
import { auditFirst } from './policies.js';
import { ACTIONS } from './policies-catalog.js';
import { getExitSettings } from './exit-settings.js';
import { CLEARANCE_ITEMS, DEFAULT_SETTINGS as EXIT_DEFAULTS } from './exit-catalog.js';
import { getSettlementSettings } from './settlement-settings.js';
import { getLettersSettings } from './documents-settings.js';
import { DOC_TYPES, typeLabel } from './documents-catalog.js';
import { getAssetSettings } from './assets-settings.js';
import { CATEGORIES as ASSET_CATEGORIES } from './assets-catalog.js';
import { escalationUserId } from './grievance-access.js';

/**
 * The company's HR settings in one place (docs/HRMS_PLAN.md H7), read only: gathered from the areas that own them, changed only
 * where they are changed (each entry says where). Nothing new is stored. Each entry carries who last changed it, read from the
 * audit log when the audit has it. Reading it is recorded first (`hrms.policy.view`, 503 if the entry cannot be written).
 * HR and the Super Admin only (hrms.manage).
 */

/** Where each setting is changed in the app, and the audit action its change is recorded under. */
const SOURCES = {
  exit: { where: '/hrms/exits', action: 'hrms.exit.settings' },
  settlement: { where: '/hrms/settlements', action: 'hrms.settlement.settings' },
  letters: { where: '/hrms/templates?tab=settings', action: 'hrms.letters.settings' },
  assets: { where: '/hrms/assets?tab=settings', action: 'hrms.assets.settings' },
  grievance: { where: '/hrms/grievances', action: 'hrms.grievance.settings' },
};

/** The latest change of each setting, from the audit log: `{ at, by }` or null. */
async function lastChanges(ctx) {
  // One look per setting, its own latest row: a single read of the newest rows of every setting together would lose a setting changed once
  // long ago ("never changed" when it was) as soon as enough newer rows of the others pushed it past the end of that read.
  const actions = [...new Set(Object.values(SOURCES).map((s) => s.action))];
  const rows = await Promise.all(actions.map((action) => AuditLog.findOne({ tenantId: ctx.tenantId, action }).sort({ createdAt: -1, _id: -1 }).select('action userId userName createdAt').lean()));
  const out = {};
  for (const a of rows) if (a) out[a.action] = { at: a.createdAt, by: a.userName || null, userId: a.userId ? String(a.userId) : null };
  return out;
}

const entry = (key, title, source, changes, values, extra = {}) => ({
  key, title, where: source.where, lastChanged: changes[source.action] ? { at: changes[source.action].at, by: changes[source.action].by } : null, ...extra, values,
});

export async function settingsOverview(ctx) {
  await auditFirst(ctx, ACTIONS.view, { summary: 'Opened the HR settings overview', changes: { what: 'settings' } });
  const [exit, settlement, letters, assets, escalation, changes] = await Promise.all([
    getExitSettings(ctx), getSettlementSettings(ctx), getLettersSettings(ctx), getAssetSettings(ctx), escalationUserId(ctx), lastChanges(ctx),
  ]);
  const people = await peopleNamed(ctx.tenantId, [...Object.values(exit.approvers), escalation]);
  const name = (id) => (id ? people.get(String(id))?.name || 'Former employee' : null);
  const year = new Date().getFullYear();
  const sections = [
    entry('exit_notice', 'Exit: notice period and responsible approvers', SOURCES.exit, changes, {
      noticeDays: exit.noticeDays, noticeDaysIsDefault: !exit.own.noticeDays, defaultNoticeDays: EXIT_DEFAULTS.noticeDays,
      approvers: CLEARANCE_ITEMS.map((i) => ({ key: i.key, label: i.label, approver: name(exit.approvers[i.key]) })),
    }),
    entry('settlement', 'Settlement: leave encashment, daily rate and notice recovery', SOURCES.settlement, changes, {
      encashableLeaveTypes: settlement.encashableLeaveTypes, dailyRateDays: settlement.dailyRateDays, encashCapDays: settlement.encashCapDays, recoverShortNotice: settlement.recoverShortNotice,
      setByCompany: settlement.own,
    }),
    entry('letters', 'Letters: who signs', SOURCES.letters, changes, {
      signatoryName: letters.signatoryName || null, signatoryTitle: letters.signatoryTitle || null, placeSignature: letters.placeSignature, expiryWarnDays: letters.expiryWarnDays,
    }),
    entry('reference_series', 'Reference numbers of letters', SOURCES.letters, changes, {
      formats: DOC_TYPES.filter((t) => t.prefix).map((t) => ({ type: t.key, label: t.label, format: letters.referenceFormats[t.key] || null })),
      fixedSeries: [
        { label: 'Resignation case', format: `EXT-${year}-0001`, changeable: false }, { label: 'Settlement', format: `SET-${year}-0001`, changeable: false },
        { label: 'Complaint ticket', format: `GRV-${year}-0001`, changeable: false }, { label: 'Asset tag', format: 'AST-LAP-001 (by category)', changeable: false },
      ],
    }),
    entry('required_documents', 'Documents every employee must have', SOURCES.letters, changes, { requiredTypes: letters.requiredTypes.map((t) => ({ type: t, label: typeLabel(t) })) }),
    entry('assets', 'Assets: useful life, salvage, warranty alerts and the repair rule', SOURCES.assets, changes, {
      usefulLifeYears: ASSET_CATEGORIES.map((c) => ({ category: c.key, label: c.label, years: assets.usefulLifeYears[c.key] ?? null })).filter((c) => c.years !== null),
      salvagePercent: assets.salvagePercent, warrantyAlertDays: assets.warrantyAlertDays, repairCostPercent: assets.repairCostPercent, repeatRepairCount: assets.repeatRepairCount,
      hasOwnHandoverTerms: Boolean(assets.handoverTerms),
    }),
    entry('grievance_escalation', 'Complaints: the escalation contact', SOURCES.grievance, changes, { escalationContact: name(escalation), named: Boolean(escalation) }),
  ];
  return {
    readOnly: true,
    note: 'These are the company\'s HR settings, gathered from the pages that own them. Change one where it says, not here. Nothing on this page is stored separately.',
    sections,
  };
}
