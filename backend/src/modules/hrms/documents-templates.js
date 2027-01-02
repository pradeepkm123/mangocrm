import { ApiError } from '../../utils/errors.js';
import { PLACEHOLDER_KEYS, SALARY_PLACEHOLDERS, SALARY_TYPES, EXTRA_NAME, typeLabel } from './documents-catalog.js';

/**
 * Letter templates: plain text with {{placeholders}}. The rules, in one place:
 *  - a placeholder is `{{name}}` (spaces inside are fine) and `name` is on the whitelist (documents-catalog.js
 *    PLACEHOLDERS) or `extra.<name>`; anything else is refused, naming it;
 *  - the salary placeholders only in the types that may print a salary (offer, appointment, salary revision);
 *  - a value is plain text: it is put in as it is, never read as a placeholder again and never as markup.
 * A line starting with "## " is a heading and a line starting with "- " is a bullet; blank lines separate paragraphs.
 */
const TOKEN = /\{\{([^{}]*)\}\}/g;
const SHAPE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/;

/** Every placeholder a text uses (in order, once each), and what is wrong with the others. */
export function parsePlaceholders(text) {
  const keys = [];
  const problems = [];
  const src = String(text || '');
  for (const m of src.matchAll(TOKEN)) {
    const name = m[1].trim();
    if (!SHAPE.test(name)) { problems.push(`{{${m[1].trim() || ' '}}} is not a placeholder`); continue; }
    if (!keys.includes(name)) keys.push(name);
  }
  // A "{{" or "}}" that is not part of a token is a typo.
  const rest = src.replace(TOKEN, '');
  if (/\{\{|\}\}/.test(rest)) problems.push('A {{ or }} is not closed');
  return { keys, problems };
}

/** `extra.<name>` → name. */
export const extraName = (key) => (key.startsWith('extra.') ? key.slice(6) : null);

/** Problems with a template body and subject for a type, as sentences naming each placeholder. */
export function templateProblems(type, { subject = '', body = '' }) {
  const out = [];
  const salaryOk = SALARY_TYPES.includes(type);
  const seen = new Set();
  for (const [where, text] of [['subject', subject], ['body', body]]) {
    const { keys, problems } = parsePlaceholders(text);
    for (const p of problems) out.push(`In the ${where}: ${p}`);
    for (const key of keys) {
      if (seen.has(key)) continue;
      const extra = extraName(key);
      if (extra !== null) {
        if (!EXTRA_NAME.test(extra)) { seen.add(key); out.push(`{{${key}}} is not allowed: a name after "extra." uses lower case letters, digits and underscores (up to 30)`); }
        continue;
      }
      seen.add(key);
      if (!PLACEHOLDER_KEYS.includes(key)) out.push(`Unknown placeholder {{${key}}}`);
      else if (SALARY_PLACEHOLDERS.includes(key) && !salaryOk) out.push(`{{${key}}} is not allowed in ${typeLabel(type).toLowerCase()}: only the offer letter, the appointment letter and the salary revision letter may print salary figures`);
    }
  }
  return out;
}

/** Refuses a template whose text uses a placeholder that is not allowed (422, naming each). */
export function assertTemplateText(type, text) {
  const problems = templateProblems(type, text);
  if (!problems.length) return;
  throw new ApiError(422, 'VALIDATION_ERROR', problems[0], { formErrors: [], fieldErrors: { body: problems } });
}

/** The `extra.` names a text asks HR to fill when a letter is made. */
export const extrasOf = (...texts) => [...new Set(texts.flatMap((t) => parsePlaceholders(t).keys).map(extraName).filter(Boolean))];

/** Puts values in (plain text, one pass: a value is never read as a placeholder). `values` is keyed by placeholder, `extra.x` included. */
export const renderText = (text, values) => String(text || '').replace(TOKEN, (_m, name) => values[name.trim()] ?? '');

// ---------- The standard set ----------

const NOTICE = 'Standard wording supplied with MangoFlo, in plain general terms. Have your own adviser review it before you approve it.';

/**
 * The standard templates "install standard templates" adds: generic, plain wording with placeholders, one per
 * letter type. They state no legal position. They are added as drafts and make no letter until HR approves them.
 */
export const DEFAULT_TEMPLATES = [
  {
    type: 'offer_letter', name: 'Standard offer letter', subject: 'Offer of employment',
    body: [
      'Dear {{employee_name}},',
      'We are pleased to offer you the position of {{job_title}} at {{company_name}}.',
      'Your date of joining will be {{join_date}}. Your gross salary will be {{salary_monthly}} a month, as set out in your appointment letter.',
      'This offer depends on the papers you give us for verification when you join. Please sign and return a copy of this letter to confirm that you accept it.',
      'We look forward to working with you.',
    ].join('\n\n'),
  },
  {
    type: 'appointment_letter', name: 'Standard appointment letter', subject: 'Appointment as {{job_title}}',
    body: [
      'Dear {{employee_name}},',
      'With reference to your acceptance of our offer, we are happy to appoint you as {{job_title}} in the {{department}} department of {{company_name}}, with effect from {{join_date}}. Your employee code is {{employee_code}}.',
      '## Salary',
      'Your gross salary will be {{salary_monthly}} a month. Deductions, where they apply, are made as the company payroll rules and the applicable rules say.',
      '## Working together',
      '- You will follow the company working hours, holiday and leave rules as they are set from time to time.',
      '- You will keep the company information and property safe and follow its policies.',
      'Please sign and return a copy of this letter to confirm your acceptance.',
    ].join('\n\n'),
  },
  {
    type: 'nda', name: 'Standard non-disclosure agreement', subject: 'Non-disclosure agreement',
    body: [
      'This agreement is between {{company_name}} (the company) and {{employee_name}} (the employee, code {{employee_code}}), dated {{today}}.',
      '## What is confidential',
      'Information about the customers, prices, products, plans, accounts and systems of the company that is not public is confidential.',
      '## What the employee agrees',
      '- To use confidential information only for the work of the company.',
      '- Not to share it with anyone outside the company without written permission.',
      '- To return or delete it when asked, and when the employment ends.',
      'This duty continues after the employment ends. Signed for the company by {{signatory_name}}, {{signatory_title}}.',
    ].join('\n\n'),
  },
  {
    type: 'employment_agreement', name: 'Standard employment agreement', subject: 'Employment agreement',
    body: [
      'This agreement is between {{company_name}} and {{employee_name}}, dated {{today}}.',
      '## The role',
      '{{employee_name}} is employed as {{job_title}} in the {{department}} department, from {{join_date}}.',
      '## The terms',
      'Pay, hours, leave and notice are as set out in the appointment letter and the company policies, as they are in force from time to time. Both sides will deal with each other honestly and in good faith.',
      'Signed for the company by {{signatory_name}}, {{signatory_title}}.',
    ].join('\n\n'),
  },
  {
    type: 'salary_revision', name: 'Standard salary revision letter', subject: 'Revision of salary',
    body: [
      'Dear {{employee_name}},',
      'We are pleased to tell you that your salary is revised with effect from {{extra.effective_from}}.',
      'Your gross salary will be {{salary_monthly}} a month. All other terms of your employment stay as they are.',
      'Thank you for your work.',
    ].join('\n\n'),
  },
  {
    type: 'relieving_letter', name: 'Standard relieving letter', subject: 'Relieving letter',
    body: [
      'To whom it may concern,',
      'This is to confirm that {{employee_name}} (employee code {{employee_code}}) worked with {{company_name}} as {{job_title}} from {{join_date}} and is relieved of the duties on {{extra.last_working_day}}.',
      'We thank {{employee_name}} for the work and wish the best for the future.',
    ].join('\n\n'),
  },
  {
    type: 'experience_certificate', name: 'Standard experience certificate', subject: 'Experience certificate',
    body: [
      'To whom it may concern,',
      'This is to certify that {{employee_name}} worked with {{company_name}} as {{job_title}} from {{join_date}} to {{extra.last_working_day}}.',
      'We wish {{employee_name}} well.',
    ].join('\n\n'),
  },
].map((t) => ({ ...t, notice: NOTICE }));
