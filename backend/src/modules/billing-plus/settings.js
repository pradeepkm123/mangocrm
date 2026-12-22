import { getSetting, setSetting } from '../../services/settings.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';

export const SETTINGS_KEY = 'billing.settings';
export const DEFAULT_EXPENSE_CATEGORIES = ['Rent', 'Electricity', 'Salaries & wages', 'Travel & conveyance', 'Fuel', 'Office supplies', 'Internet & phone', 'Repairs & maintenance', 'Marketing', 'Bank charges', 'Other'];
// 'gst': boxed GST layout — invoices, challans and credit notes as a tax invoice with an HSN tax
// summary; quotations and proformas as a price sheet with the bank details.
export const TEMPLATES = ['classic', 'modern', 'thermal', 'gst'];

export const DEFAULTS = {
  banks: [], // [{ label, holder, bankName, accountNo, ifsc, branch }]; the first one is printed on documents
  upiId: '',
  upiName: '',
  terms: {}, // per document type: invoice, quotation, proforma, challan, credit_note, purchase
  logoId: null,
  signatureId: null,
  sealId: null, // round company seal, printed next to the signature when a document asks for it
  signName: '',
  template: 'classic',
  color: '#1f6f5c',
  jurisdiction: '', // city for "Subject to <city> jurisdiction" at the foot of documents ('' = not printed)
  allowNegativeStock: false,
  credit: { enforceLimit: true, blockOverdue: false, defaultDays: 0, graceDays: 0 },
  expenseCategories: DEFAULT_EXPENSE_CATEGORIES,
};

export async function getBillingSettings(ctx) {
  const s = await getSetting(ctx, SETTINGS_KEY, DEFAULTS);
  return { ...s, credit: { ...DEFAULTS.credit, ...(s.credit || {}) }, terms: s.terms || {} };
}

/** Settings plus signed logo / signature / seal URLs for screens and print views. */
export async function getBillingSettingsPublic(ctx) {
  const s = await getBillingSettings(ctx);
  const [logo] = s.logoId ? await loadFiles(ctx, [s.logoId]) : [];
  const [signature] = s.signatureId ? await loadFiles(ctx, [s.signatureId]) : [];
  const [seal] = s.sealId ? await loadFiles(ctx, [s.sealId]) : [];
  return { ...s, sealId: s.sealId || null, logo: logo || null, signature: signature || null, seal: seal || null };
}

export async function saveBillingSettings(ctx, input) {
  const prev = await getBillingSettings(ctx);
  const next = { ...input };
  for (const [k, purpose] of [['logoId', 'billing.logo'], ['signatureId', 'billing.signature'], ['sealId', 'billing.seal']]) {
    if (input[k] && String(input[k]) !== String(prev[k] || '')) {
      await assertFiles(ctx, [input[k]], { purpose, ownOnly: false });
      await linkFiles(ctx, [input[k]], { kind: 'BillingSettings', id: ctx.tenantId });
    }
  }
  if (input.credit) next.credit = { ...prev.credit, ...input.credit };
  if (input.terms) next.terms = { ...prev.terms, ...input.terms };
  await setSetting(ctx, SETTINGS_KEY, next);
  await audit(ctx, 'billing.settings', { entity: 'Setting', summary: 'Updated billing settings' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return getBillingSettingsPublic(ctx);
}

/** Default terms for a document type: billing settings first, then the organization's invoice terms. */
export function termsFor(settings, type, orgTerms) {
  return settings?.terms?.[type] || (type === 'invoice' ? orgTerms : undefined) || undefined;
}
