import { ApiError } from '../../utils/errors.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { audit } from '../../services/audit.service.js';
import { attSettings } from '../hr/calendar.js';
import { SETTINGS_KEY, DEFAULT_SETTINGS, LIMITS } from './settlement-catalog.js';
import { refreshHr } from './exit-common.js';

/**
 * The company's choices for settlements (settings key `hrms.settlement`): which leave types are paid out, what the daily
 * rate is divided by, a cap on the days, and whether a short notice is recovered. Until the company sets them,
 * DEFAULT_SETTINGS (settlement-catalog.js, shown on the settings page as the defaults) applies. HR and the Super Admin set
 * them (hrms.manage); each change is audited (the setting names and the values, which are policy numbers, never an amount of a person).
 */

/** The effective settings, and which values the company set itself. */
export async function getSettlementSettings(ctx) {
  const s = await getSetting(ctx, SETTINGS_KEY, {});
  const own = {
    encashableLeaveTypes: Array.isArray(s.encashableLeaveTypes),
    dailyRateDays: Number.isInteger(s.dailyRateDays) && s.dailyRateDays >= LIMITS.dailyRateMin && s.dailyRateDays <= LIMITS.dailyRateMax,
    encashCapDays: s.encashCapDays === null || (typeof s.encashCapDays === 'number' && s.encashCapDays >= 0),
    recoverShortNotice: typeof s.recoverShortNotice === 'boolean',
  };
  return {
    encashableLeaveTypes: own.encashableLeaveTypes ? s.encashableLeaveTypes.map(String) : [...DEFAULT_SETTINGS.encashableLeaveTypes],
    dailyRateDays: own.dailyRateDays ? s.dailyRateDays : DEFAULT_SETTINGS.dailyRateDays,
    encashCapDays: typeof s.encashCapDays === 'number' && s.encashCapDays >= 0 ? s.encashCapDays : DEFAULT_SETTINGS.encashCapDays,
    recoverShortNotice: own.recoverShortNotice ? s.recoverShortNotice : DEFAULT_SETTINGS.recoverShortNotice,
    own,
  };
}

export async function settlementSettingsView(ctx) {
  const [s, att] = await Promise.all([getSettlementSettings(ctx), attSettings(ctx)]);
  const types = (att.leaveTypes || []).map((t) => ({ name: t.name, paid: t.paid !== false, perYear: t.perYear > 0 ? t.perYear : null }));
  return {
    ...s,
    defaults: { ...DEFAULT_SETTINGS },
    leaveTypes: types,
    notes: [
      'Leave encashment is computed only for the leave types listed here: MangoFlo does not decide who is eligible. Until you list one, no encashment is computed.',
      `The daily rate is the monthly salary divided by ${s.dailyRateDays} (the payroll calculation values a day of leave the same way by default). It is used for leave encashment and for a notice recovery.`,
      'A notice recovery is computed only when "recover short notice" is on, and never where the Super Admin waived the notice.',
      'Deductions and benefits must be checked against the contract, the applicable law and the company policy: this is not legal advice.',
    ],
  };
}

export async function saveSettlementSettings(ctx, input) {
  const before = await getSettlementSettings(ctx);
  const next = {};
  if (input.encashableLeaveTypes !== undefined) {
    const att = await attSettings(ctx);
    const known = new Map((att.leaveTypes || []).map((t) => [t.name.toLowerCase(), t]));
    const names = [];
    for (const raw of input.encashableLeaveTypes || []) {
      const t = known.get(String(raw).trim().toLowerCase());
      if (!t) throw ApiError.badRequest(`"${raw}" is not one of the leave types of your company. Add it in the attendance settings first.`);
      if (t.paid === false) throw ApiError.badRequest(`${t.name} is unpaid leave: there is nothing to pay out for it.`);
      if (!names.includes(t.name)) names.push(t.name);
    }
    next.encashableLeaveTypes = names;
  }
  if (input.dailyRateDays !== undefined) next.dailyRateDays = input.dailyRateDays === null ? null : input.dailyRateDays; // null puts the default back
  if (input.encashCapDays !== undefined) next.encashCapDays = input.encashCapDays; // null: no cap
  if (input.recoverShortNotice !== undefined) next.recoverShortNotice = input.recoverShortNotice === null ? null : input.recoverShortNotice;
  const stored = await getSetting(ctx, SETTINGS_KEY, {});
  const value = { ...stored, ...next };
  // null puts a default back (dailyRateDays, recoverShortNotice); encashCapDays null is a real choice (no cap), so it stays stored.
  for (const k of ['dailyRateDays', 'recoverShortNotice']) if (value[k] === null) delete value[k];
  const changed = Object.keys(next).some((k) => JSON.stringify(value[k] ?? null) !== JSON.stringify(stored[k] ?? null));
  if (changed) {
    await setSetting(ctx, SETTINGS_KEY, value, { merge: false });
    const after = await getSettlementSettings(ctx);
    const changes = {};
    for (const k of ['encashableLeaveTypes', 'dailyRateDays', 'encashCapDays', 'recoverShortNotice']) {
      if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) changes[k] = { from: before[k], to: after[k] };
    }
    await audit(ctx, 'hrms.settlement.settings', { entity: 'Setting', summary: 'Changed the settlement settings', changes });
    await refreshHr(ctx);
  }
  return settlementSettingsView(ctx);
}
