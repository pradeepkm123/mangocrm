import { ApiError } from '../../utils/errors.js';

/**
 * GSTIN helpers: format, check digit and the state from its first two digits. A GSTIN is
 * 2-digit state code + 10-character PAN + entity number + 'Z' (by default) + check character.
 */
export const GST_STATES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana',
  '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland',
  '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha',
  '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '25': 'Dadra and Nagar Haveli and Daman and Diu', '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra', '28': 'Andhra Pradesh', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory',
};
/** State and union territory names (for the State select), alphabetical. */
export const INDIAN_STATES = [...new Set(Object.values(GST_STATES))].sort();

const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const GSTIN_FORMAT = /^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/;

/** The check character for the first 14 characters (GSTN's mod-36 scheme). */
export function gstinCheckChar(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36];
}

/** null when valid, else the reason. */
export function gstinProblem(raw) {
  const g = String(raw || '').trim().toUpperCase();
  if (!GSTIN_FORMAT.test(g)) return 'Enter a valid 15-character GSTIN';
  if (!GST_STATES[g.slice(0, 2)]) return 'The first two digits are not a GST state code';
  if (gstinCheckChar(g) !== g[14]) return 'The GSTIN check digit does not match: check for a typing mistake';
  return null;
}

export const stateOfGstin = (g) => GST_STATES[String(g || '').slice(0, 2)] || null;

/**
 * Legal name and address from a GST data provider, only when one is configured:
 *   GST_LOOKUP_URL      e.g. https://provider.example/gstin/{gstin}  ({gstin} is replaced)
 *   GST_LOOKUP_KEY      API key sent in GST_LOOKUP_KEY_HEADER (default "Authorization")
 * Without GST_LOOKUP_URL nothing is looked up and `provider` is false: never a made-up result.
 */
export async function lookupGstin(raw) {
  const gstin = String(raw || '').trim().toUpperCase();
  const problem = gstinProblem(gstin);
  if (problem) throw ApiError.badRequest(problem, { fieldErrors: { gstin: [problem] } });
  const out = { gstin, state: stateOfGstin(gstin), provider: false };
  const url = process.env.GST_LOOKUP_URL;
  if (!url) return out;
  const headers = { Accept: 'application/json' };
  if (process.env.GST_LOOKUP_KEY) headers[process.env.GST_LOOKUP_KEY_HEADER || 'Authorization'] = process.env.GST_LOOKUP_KEY;
  let body;
  try {
    const res = await fetch(url.replace('{gstin}', encodeURIComponent(gstin)), { headers, signal: AbortSignal.timeout(8000) });
    if (res.status === 404) throw ApiError.notFound('The GST data provider has no record of this GSTIN');
    if (!res.ok) throw ApiError.badRequest(`The GST data provider answered ${res.status}`);
    body = await res.json();
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw ApiError.badRequest('Could not reach the GST data provider. Try again or fill the details by hand.');
  }
  const d = body?.data?.taxpayerInfo || body?.taxpayerInfo || body?.data || body?.result || body || {};
  const a = d.pradr?.addr || d.address || {};
  const address = typeof a === 'string' ? a : [a.bno, a.flno, a.bnm, a.st, a.loc, a.dst].filter(Boolean).join(', ');
  const legalName = d.lgnm || d.legalName || d.legal_name;
  if (!legalName) throw ApiError.badRequest('The GST data provider returned no legal name for this GSTIN');
  return {
    ...out, provider: true, legalName, tradeName: d.tradeNam || d.tradeName || d.trade_name || undefined,
    address: address || undefined, city: (typeof a === 'object' && (a.city || a.dst || a.loc)) || undefined,
    pincode: (typeof a === 'object' && String(a.pncd || a.pincode || '').trim()) || undefined, status: d.sts || d.status || undefined,
  };
}
