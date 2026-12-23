/**
 * A lead's score: its chance of being won, 0–100, worked out by MangoFlo from the lead's own
 * stage and priority (never typed in). The dashboard's "Expected revenue" weighs each open lead's
 * value by it. Closed Won is 100 and Closed Lost 0; an open lead is its stage's base plus the
 * priority's step, kept between 5 and 95.
 */
export const STAGE_SCORE = {
  'New Enquiry': 10,
  Contacted: 25,
  'Site Visit': 40,
  Quotation: 55,
  Negotiation: 70,
  'Closed Won': 100,
  'Closed Lost': 0,
};
export const PRIORITY_STEP = { Hot: 15, Warm: 0, Cold: -10 };
const MIN_OPEN = 5;
const MAX_OPEN = 95;

const isClosed = (stage) => stage === 'Closed Won' || stage === 'Closed Lost';

export function leadScore({ stage = 'New Enquiry', priority = 'Warm' } = {}) {
  const base = STAGE_SCORE[stage] ?? STAGE_SCORE['New Enquiry'];
  if (isClosed(stage)) return base;
  return Math.min(MAX_OPEN, Math.max(MIN_OPEN, base + (PRIORITY_STEP[priority] ?? 0)));
}

/** The same rule as an aggregation expression, for sums over many leads (e.g. expected revenue). */
export function leadScoreExpr() {
  const pick = (field, table, fallback) => ({
    $switch: { branches: Object.entries(table).map(([k, v]) => ({ case: { $eq: [field, k] }, then: v })), default: fallback },
  });
  const stage = { $ifNull: ['$stage', 'New Enquiry'] };
  const base = pick(stage, STAGE_SCORE, STAGE_SCORE['New Enquiry']);
  const open = { $min: [MAX_OPEN, { $max: [MIN_OPEN, { $add: [base, pick({ $ifNull: ['$priority', 'Warm'] }, PRIORITY_STEP, 0)] }] }] };
  return { $cond: [{ $in: [stage, ['Closed Won', 'Closed Lost']] }, base, open] };
}
