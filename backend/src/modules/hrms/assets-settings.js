import { ApiError } from '../../utils/errors.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { audit, diff } from '../../services/audit.service.js';
import { refreshHr } from './common.js';
import { unsupportedChars } from './documents-pdf.js';
import {
  CATEGORIES, CATEGORY_KEYS, CONDITIONS, STATUSES, OUTCOMES, AUDIT_RESULTS, DEFAULT_SETTINGS, STANDARD_TERMS, LIMITS, ASSET_PURPOSE,
} from './assets-catalog.js';

/**
 * The company's choices for its assets (settings key `hrms.assets`): the useful life of each category (for the
 * straight-line book value ESTIMATE), the salvage percent, the warranty alert windows, the repair rule of the
 * replacement plan and the company's own handover terms. Where a company has set nothing, DEFAULT_SETTINGS
 * (assets-catalog.js) is where it starts, and the settings page says which values are defaults.
 */
export const SETTINGS_KEY = 'hrms.assets';

const numberOr = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const intOr = (v, fallback) => (Number.isInteger(v) ? v : fallback);

/** The effective settings: what the company set, else the default. `own` is what the company itself set (for the page). */
export async function getAssetSettings(ctx) {
  const s = await getSetting(ctx, SETTINGS_KEY, {});
  const ownLife = {};
  for (const k of CATEGORY_KEYS) if (Number.isInteger(s.usefulLifeYears?.[k]) && s.usefulLifeYears[k] >= 1) ownLife[k] = s.usefulLifeYears[k];
  const windows = Array.isArray(s.warrantyAlertDays) && s.warrantyAlertDays.length
    ? [...new Set(s.warrantyAlertDays.filter((d) => Number.isInteger(d) && d >= 1 && d <= LIMITS.maxAlertDays))].sort((a, b) => b - a)
    : [];
  return {
    usefulLifeYears: Object.fromEntries(CATEGORY_KEYS.map((k) => [k, ownLife[k] ?? DEFAULT_SETTINGS.usefulLifeYears[k] ?? null])),
    salvagePercent: numberOr(s.salvagePercent, DEFAULT_SETTINGS.salvagePercent),
    warrantyAlertDays: windows.length ? windows : [...DEFAULT_SETTINGS.warrantyAlertDays],
    repairCostPercent: intOr(s.repairCostPercent, DEFAULT_SETTINGS.repairCostPercent),
    repeatRepairCount: intOr(s.repeatRepairCount, DEFAULT_SETTINGS.repeatRepairCount),
    handoverTerms: typeof s.handoverTerms === 'string' ? s.handoverTerms : '',
    own: {
      usefulLifeYears: ownLife,
      salvagePercent: typeof s.salvagePercent === 'number',
      warrantyAlertDays: windows.length > 0,
      repairCostPercent: Number.isInteger(s.repairCostPercent),
      repeatRepairCount: Number.isInteger(s.repeatRepairCount),
    },
  };
}

/** What the options of the forms are: the lists the pages need, so no page hardcodes them. */
export const formOptions = () => ({
  categories: CATEGORIES.map((c) => ({ key: c.key, label: c.label, code: c.code, needsSerial: Boolean(c.needsSerial) })),
  conditions: CONDITIONS.map((c) => ({ key: c.key, label: c.label })),
  statuses: STATUSES.map((s) => ({ key: s.key, label: s.label })),
  outcomes: OUTCOMES.map((o) => ({ key: o.key, label: o.label })),
  auditResults: AUDIT_RESULTS,
  filePurpose: ASSET_PURPOSE,
  limits: { accessories: LIMITS.accessories, photos: LIMITS.photos, marks: LIMITS.marks, auditLines: LIMITS.auditLines, approvalNoteChanged: LIMITS.approvalNoteChanged, approvalNoteMismatch: LIMITS.approvalNoteMismatch },
});

export async function assetSettingsView(ctx) {
  const s = await getAssetSettings(ctx);
  const { own, ...effective } = s;
  return {
    ...effective,
    own,
    defaults: { ...DEFAULT_SETTINGS, usefulLifeYears: { ...DEFAULT_SETTINGS.usefulLifeYears } },
    standardTerms: STANDARD_TERMS,
    ...formOptions(),
  };
}

/** The useful life and salvage percent that apply to one asset: its own override, else the category's, else the company's. */
export const lifeFor = (asset, settings) => asset.usefulLifeYears ?? settings.usefulLifeYears[asset.category] ?? null;
export const salvageFor = (asset, settings) => asset.salvagePercent ?? settings.salvagePercent;

export async function saveAssetSettings(ctx, input) {
  const before = await getAssetSettings(ctx);
  const own = { ...before.own.usefulLifeYears };
  for (const [k, v] of Object.entries(input.usefulLifeYears || {})) {
    if (v === null) delete own[k]; else own[k] = v;
  }
  if (input.handoverTerms !== undefined && input.handoverTerms !== '') {
    const bad = unsupportedChars(input.handoverTerms);
    if (bad.length) {
      const msg = `The handover terms have letters the printed form cannot show (${bad.slice(0, 6).join(' ')}). Write them in English letters.`;
      throw new ApiError(422, 'VALIDATION_ERROR', msg, { formErrors: [], fieldErrors: { handoverTerms: [msg] } });
    }
  }
  const next = {
    usefulLifeYears: own,
    ...(input.salvagePercent !== undefined ? { salvagePercent: input.salvagePercent } : before.own.salvagePercent ? { salvagePercent: before.salvagePercent } : {}),
    ...(input.warrantyAlertDays ? { warrantyAlertDays: [...new Set(input.warrantyAlertDays)].sort((a, b) => b - a) } : before.own.warrantyAlertDays ? { warrantyAlertDays: before.warrantyAlertDays } : {}),
    ...(input.repairCostPercent !== undefined ? { repairCostPercent: input.repairCostPercent } : before.own.repairCostPercent ? { repairCostPercent: before.repairCostPercent } : {}),
    ...(input.repeatRepairCount !== undefined ? { repeatRepairCount: input.repeatRepairCount } : before.own.repeatRepairCount ? { repeatRepairCount: before.repeatRepairCount } : {}),
    handoverTerms: input.handoverTerms !== undefined ? input.handoverTerms : before.handoverTerms,
  };
  await setSetting(ctx, SETTINGS_KEY, next, { merge: false });
  const after = await getAssetSettings(ctx);
  const flat = (s) => ({ ...s, usefulLifeYears: JSON.stringify(s.usefulLifeYears), warrantyAlertDays: s.warrantyAlertDays.join(','), handoverTerms: s.handoverTerms ? 'custom' : 'standard' });
  const changes = diff(flat(before), flat(after), ['usefulLifeYears', 'salvagePercent', 'warrantyAlertDays', 'repairCostPercent', 'repeatRepairCount', 'handoverTerms']);
  await audit(ctx, 'hrms.assets.settings', { entity: 'Setting', summary: 'Changed the asset settings (useful life, warranty alerts, repair rule, handover terms)', changes });
  await refreshHr(ctx);
  return assetSettingsView(ctx);
}
