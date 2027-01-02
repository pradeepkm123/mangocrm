import { customer as customerRules, lead as leadRules, service as serviceRules } from '../../validators/index.js';
import { LEAD_PRIORITIES } from '../../config/permissions.js';
import { can, hasFeature } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { Customer } from '../../models/index.js';
import { findDuplicates } from '../../services/lead.service.js';
import { openableIds } from '../../services/openable.js';
import { findCustomers, sameName, customerLine } from './agents/common.js';

/**
 * The forms Mango fills in by conversation ("add a new customer"). Each field's rules are the create
 * form's own validator (the same one the create endpoint runs): whether a field is required, and every
 * check of a value, come from it, so a rule changed there changes here too. Mango never saves anything
 * itself: the app sends the finished form to the existing create endpoint, with the person's own
 * permissions, after they say yes.
 *
 * `ask`: asked one by one in this order (a required one cannot be skipped); `extra`: never asked, but
 * taken when the person says it ("her email is …") and offered before saving.
 */
const FORMS = {
  customer: {
    title: 'customer',
    perm: 'customers.create',
    rules: customerRules.create,
    post: '/customers',
    open: '/customers/:id',
    named: ['name'],
    fields: [
      { name: 'name', label: 'name', kind: 'name', ask: true },
      { name: 'phone', label: 'mobile number', kind: 'phone', ask: true },
      { name: 'company', label: 'company name', kind: 'text', ask: true },
      { name: 'email', label: 'email', kind: 'email' },
      { name: 'address', label: 'billing address', kind: 'text' },
      { name: 'city', label: 'city', kind: 'text' },
      { name: 'state', label: 'state', kind: 'text' },
      { name: 'pincode', label: 'pincode', kind: 'pincode' },
      { name: 'gstin', label: 'GSTIN', kind: 'gstin' },
    ],
  },
  lead: {
    title: 'lead',
    perm: 'leads.create',
    feature: 'leads',
    rules: leadRules.create,
    post: '/leads',
    open: '/leads/:id',
    named: ['firstName', 'lastName'],
    fields: [
      { name: 'firstName', label: 'first name', kind: 'name', ask: true },
      { name: 'lastName', label: 'last name', kind: 'name', ask: true },
      { name: 'phone', label: 'mobile number', kind: 'phone', ask: true },
      { name: 'interest', label: 'requirement', kind: 'text', ask: true },
      { name: 'priority', label: 'priority', kind: 'choice', options: LEAD_PRIORITIES, ask: true },
      { name: 'company', label: 'company name', kind: 'text' },
      { name: 'email', label: 'email', kind: 'email' },
      { name: 'location', label: 'location', kind: 'text' },
      { name: 'source', label: 'source', kind: 'text' },
      { name: 'value', label: 'expected value', kind: 'amount' },
    ],
  },
  // "Create a service ticket for this customer": the customer of the page open, or one named.
  service: {
    title: 'service ticket',
    perm: 'services.create',
    feature: 'service',
    rules: serviceRules.create,
    post: '/services',
    open: '/services/:id',
    named: ['customerId'],
    fields: [
      // The validator wants a customer (picked, or new on the ticket form), so it is required here.
      { name: 'customerId', label: 'customer', kind: 'customer', ask: true, need: true },
      { name: 'issueType', label: 'problem', kind: 'text', ask: true },
      { name: 'product', label: 'product', kind: 'text', ask: true },
      { name: 'priority', label: 'priority', kind: 'choice', options: ['Low', 'Normal', 'High', 'Urgent'], ask: true },
      { name: 'description', label: 'details', kind: 'text' },
      { name: 'address', label: 'site address', kind: 'text' },
    ],
  },
};

const usable = (ctx, f) => can(ctx, f.perm) && (!f.feature || hasFeature(ctx, f.feature));

/** The forms this person may fill in, with each field's rules from the form's own validator. */
export function forms(ctx) {
  return Object.entries(FORMS)
    .filter(([, f]) => usable(ctx, f))
    .map(([key, f]) => ({
      key,
      title: f.title,
      post: f.post,
      open: f.open,
      named: f.named,
      fields: f.fields.map(({ name, label, kind, options, ask, need }) => ({
        name,
        label,
        kind,
        ...(options && { options }),
        ask: Boolean(ask),
        // Required: the validator refuses the field left out.
        required: Boolean(need) || !f.rules.shape[name].safeParse(undefined).success,
      })),
    }));
}

const formOf = (ctx, key) => {
  const f = FORMS[key];
  if (!f || !usable(ctx, f)) throw ApiError.forbidden('You cannot add this here');
  return f;
};

const firstMessage = (r) => r.error?.issues?.[0]?.message || 'This does not look right';

/**
 * One answer checked with the form's own rule for that field, and, for a phone number or email, the
 * records that already have it (as the create endpoint would refuse them; named only for those who
 * may open them).
 */
export async function checkField(ctx, key, { field, value }) {
  const f = formOf(ctx, key);
  const def = f.fields.find((x) => x.name === field);
  if (!def) throw ApiError.badRequest('Unknown field');
  if (def.kind === 'customer') return customerAnswer(ctx, value);
  const r = f.rules.shape[field].safeParse(value);
  if (!r.success) return { ok: false, error: firstMessage(r) };
  if (def.options && !def.options.includes(value)) return { ok: false, error: `Choose ${def.options.join(', ')}` };
  const v = r.data;
  if (key === 'customer' && field === 'phone' && v) {
    const dup = await Customer.findOne({ tenantId: ctx.tenantId, phone: v }).select('name');
    if (dup) return { ok: true, duplicate: can(ctx, 'customers.view') ? { id: String(dup._id), name: dup.name, to: `/customers/${dup._id}` } : { name: null } };
  }
  if (key === 'lead' && (field === 'phone' || field === 'email') && v) {
    const [dup] = await findDuplicates(ctx, { [field]: v });
    if (dup) {
      const name = [dup.firstName, dup.lastName].filter(Boolean).join(' ');
      // Another person's lead is only said to exist: this login could not open it.
      const mine = (await openableIds(ctx, 'lead', [dup._id])).has(String(dup._id));
      return { ok: true, duplicate: mine ? { id: String(dup._id), name, to: `/leads/${dup._id}` } : { name: null } };
    }
  }
  return { ok: true };
}

/**
 * A customer said for a form: the customer page's id, or a name or phone number. One match is taken
 * (`value` is its id, `display` its name); several are offered as `choices`. Customers are looked
 * up only for people who may see them.
 */
async function customerAnswer(ctx, value) {
  if (!can(ctx, 'customers.view')) return { ok: false, error: 'You cannot look up customers' };
  const said = String(value || '').trim();
  if (/^[a-f0-9]{24}$/i.test(said)) {
    const c = await Customer.findOne({ tenantId: ctx.tenantId, _id: said }).select('name').lean();
    return c ? { ok: true, value: String(c._id), display: c.name } : { ok: false, error: 'That customer was not found' };
  }
  const found = await findCustomers(ctx, said, 6);
  const exact = found.filter((c) => sameName(c.name, said));
  const one = exact.length === 1 ? exact[0] : found.length === 1 ? found[0] : null;
  if (one) return { ok: true, value: String(one._id), display: one.name };
  if (!found.length) return { ok: false, error: `there is no customer called ${said}` };
  return { ok: false, error: `more than one customer matches ${said}`, choices: found.map((c) => ({ label: c.name, sub: customerLine(c) || undefined, value: String(c._id) })) };
}
