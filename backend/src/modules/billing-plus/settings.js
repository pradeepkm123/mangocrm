import { getSetting, setSetting } from '../../services/settings.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { asCompany } from '../../utils/tenantContext.js';
import { clampCreditDays } from '../../utils/creditDays.js';
import { assertPictureFile } from './pictures.js';

export const SETTINGS_KEY = 'billing.settings';
export const DEFAULT_EXPENSE_CATEGORIES = ['Rent', 'Electricity', 'Salaries & wages', 'Travel & conveyance', 'Fuel', 'Office supplies', 'Internet & phone', 'Repairs & maintenance', 'Marketing', 'Bank charges', 'Other'];
// 'gst': boxed GST layout — invoices, challans and credit notes as a tax invoice with an HSN tax
// summary; quotations and proformas as a price sheet with the bank details.
// 'supplier': the supplier's tax invoice (supplier-format paper, pdf-supplier.js) for invoices, challans and credit notes; a quotation or
// proforma under it prints as the same price sheet as 'gst', and a purchase bill as Classic.
export const TEMPLATES = ['classic', 'modern', 'thermal', 'gst', 'supplier'];
/** The credit limit a vendor starts with when it has none of its own: Rs 5,00,000, in paise (changed in Billing settings). */
export const DEFAULT_VENDOR_CREDIT_LIMIT = 50_000_000;

export const DEFAULTS = {
  banks: [], // [{ label, holder, bankName, accountNo, ifsc, branch }]; the first one is printed on documents
  upiId: '',
  upiName: '',
  terms: {}, // per document type: invoice, quotation, proforma, challan, credit_note, purchase
  logoId: null,
  signatureId: null,
  sealId: null, // round company seal, printed next to the signature when a document asks for it
  signName: '',
  template: 'gst', // the print format: the tax invoice (GST) unless the company chose Classic, Modern or Thermal
  color: '#1f6f5c',
  jurisdiction: '', // city for "Subject to <city> jurisdiction" at the foot of documents ('' = not printed)
  declaration: '', // the "Declaration" printed on quotations and proformas, as typed ('' = the standard sentence)
  termsOfDelivery: '', // the usual "Terms of Delivery" of the tax invoice: a new invoice starts with it ('' = none)
  allowNegativeStock: false,
  credit: { enforceLimit: true, blockOverdue: false, defaultDays: 0, graceDays: 0 },
  // The credit a vendor gives the company (procure/credit.js): the limit a vendor starts with. 0 = no limit.
  vendorCredit: { defaultLimit: DEFAULT_VENDOR_CREDIT_LIMIT },
  expenseCategories: DEFAULT_EXPENSE_CATEGORIES,
};

export async function getBillingSettings(ctx) {
  const s = await getSetting(ctx, SETTINGS_KEY, DEFAULTS);
  return { ...s, credit: { ...DEFAULTS.credit, ...(s.credit || {}) }, vendorCredit: { ...DEFAULTS.vendorCredit, ...(s.vendorCredit || {}) }, terms: s.terms || {} };
}

/**
 * "Default credit limit with a new vendor" in paise: what a vendor with no limit of its own is given (0: none). Read as the
 * company: the vendor's own portal sees its limit too, but never the rest of the company's settings.
 */
export async function defaultVendorLimit(ctx) {
  const n = (await asCompany(() => getBillingSettings(ctx))).vendorCredit.defaultLimit;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * The days to pay a customer gets when none is set on its billing terms ("Credit days: 0 = organization default"): what every new
 * invoice to it is dated with (credit.js creditDaysFor). Read as the company, for a partner's own portal too. 0: none; at most 30.
 */
export async function defaultCreditDays(ctx) {
  return clampCreditDays((await asCompany(() => getBillingSettings(ctx))).credit.defaultDays);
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
      const [file] = await assertFiles(ctx, [input[k]], { purpose, ownOnly: false });
      assertPictureFile(file); // the printed documents hold a PNG or a JPEG, nothing else
      await linkFiles(ctx, [input[k]], { kind: 'BillingSettings', id: ctx.tenantId });
    }
  }
  if (input.credit) next.credit = { ...prev.credit, ...input.credit };
  if (input.vendorCredit) next.vendorCredit = { ...prev.vendorCredit, ...input.vendorCredit };
  if (input.terms) next.terms = { ...prev.terms, ...input.terms };
  await setSetting(ctx, SETTINGS_KEY, next);
  await audit(ctx, 'billing.settings', { entity: 'Setting', summary: 'Updated billing settings' });
  // The limit a new vendor starts with decides how much credit every vendor without a limit of its own gives: its own audit line, with the amounts.
  const was = prev.vendorCredit.defaultLimit;
  const now = next.vendorCredit?.defaultLimit ?? was;
  if (now !== was) {
    const rs = (p) => (p > 0 ? `₹${(p / 100).toLocaleString('en-IN')}` : 'no limit');
    await audit(ctx, 'vendor.credit.default', { entity: 'Setting', summary: `Changed the default credit limit with a new vendor from ${rs(was)} to ${rs(now)}` });
  }
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return getBillingSettingsPublic(ctx);
}

/** Default terms for a document type: billing settings first, then the organization's invoice terms. */
export function termsFor(settings, type, orgTerms) {
  return settings?.terms?.[type] || (type === 'invoice' ? orgTerms : undefined) || undefined;
}
