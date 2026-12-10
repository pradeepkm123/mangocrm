import { describe, it, expect, vi } from 'vitest';
import { useTestApp, api } from './helpers.js';
import { Service, Payment } from '../src/models/index.js';
import { SERVICE_STATUSES } from '../src/config/permissions.js';
import { MaterialIssue, WarrantyCase, ServicePartner, PartnerPayment, CASE_STATUSES } from '../src/modules/serviceops/model.js';
import { BillingAccount } from '../src/modules/billing-plus/model.js';
import { Advance } from '../src/modules/hr/models.js';
import { getSetting } from '../src/services/settings.service.js';
import { ensureReport } from '../src/modules/serviceops/report.service.js';
import { runWithTenant } from '../src/utils/tenantContext.js';
import { logger } from '../src/utils/logger.js';

useTestApp();

describe('service jobs demo seed', () => {
  it('runs cleanly and leaves jobs, issues, ratings, accounts and warranty cases in every state', async () => {
    const errors = vi.spyOn(logger, 'error');
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    const res = await seedDemo({ email: `seed-${Date.now()}@demo.local` });
    expect(res).toBeTruthy();
    const failed = errors.mock.calls.filter(([o]) => o?.module === 'serviceops');
    expect(failed.map(([o]) => o.err?.message)).toEqual([]);

    const tenantId = (await Service.findOne({ ticketNo: 1 }).setOptions({ crossTenant: true })).tenantId;
    const f = { tenantId };
    const jobs = await Service.find(f);

    // Every ticket status, every visit mode, re-allocations (one handed over mid-work).
    const statuses = new Set(jobs.map((s) => s.status));
    for (const s of SERVICE_STATUSES) expect(statuses.has(s), s).toBe(true);
    expect(new Set(jobs.map((s) => s.visitMode))).toEqual(new Set(['onsite', 'carry_in', 'remote']));
    const moved = jobs.filter((s) => s.allocations?.length);
    expect(moved.length).toBeGreaterThanOrEqual(2);
    expect(moved.some((s) => s.allocations[0].startedAt && s.status === 'In Progress')).toBe(true);
    // One taken back from Billing: the finished work, its billing and quotation kept with the allocation.
    expect(moved.some((s) => s.allocations.some((a) => a.stage === 'billing' && a.resolution && a.billing === 'office' && a.quoteTotal > 0 && a.doneAt))).toBe(true);
    expect(moved.some((s) => s.materials.some((m) => m.note === 'Work form at allocation' && m.status === 'issued'))).toBe(true);
    expect(jobs.some((s) => s.materials.some((m) => m.returned > 0))).toBe(true);
    // An approved discount on finished, paid work.
    expect(jobs.some((s) => s.status === 'Resolved' && s.discount > 0 && s.discountRequest?.status === 'approved')).toBe(true);
    // The timeline tells the money and material story: returns, hand-overs, issues and W&S steps.
    const notes = jobs.flatMap((s) => s.history.map((h) => h.note || ''));
    for (const re of [/^Material received back: .+ \d/, /^Hand-over confirmed: ₹/, /^Material issue closed: /, /^Missing .+ received back: /, /^W&S #\d+: (warranty|service) material received · /, /^W&S #\d+: Back from vendor/]) {
      expect(notes.some((n) => re.test(n)), String(re)).toBe(true);
    }

    // Ratings: some approved for the report, some not; service reports numbered.
    expect(jobs.filter((s) => s.review?.approvedAt).length).toBeGreaterThanOrEqual(3);
    expect(jobs.some((s) => s.review?.rating && !s.review.approvedAt)).toBe(true);
    expect(jobs.filter((s) => s.reportNo).length).toBeGreaterThanOrEqual(5);

    // Customer history: one customer with earlier resolved visits months back.
    const old = jobs.filter((s) => s.status === 'Resolved' && s.createdAt < new Date(Date.now() - 30 * 864e5));
    const perCustomer = old.reduce((m, s) => m.set(String(s.customerId), (m.get(String(s.customerId)) || 0) + 1), new Map());
    expect(Math.max(...perCustomer.values())).toBeGreaterThanOrEqual(3);

    // Material issues: every closing outcome, and an open one with a partial receipt.
    const issues = await MaterialIssue.find(f);
    expect(new Set(issues.filter((i) => i.status === 'closed').map((i) => i.outcome))).toEqual(new Set(['returned', 'written_off', 'deducted']));
    expect(issues.some((i) => i.status !== 'closed' && i.receipts.length)).toBe(true);
    expect(issues.some((i) => i.status === 'open')).toBe(true);
    const cuts = await Advance.find({ ...f, 'ref.kind': 'issue' });
    expect(cuts.length).toBe(2);
    expect(cuts[0].ref.label).toMatch(/^Ticket #\d+ · .+ missing$/);

    // Bank & cash accounts, used on service payments.
    const accounts = await BillingAccount.find({ ...f, active: true });
    const upi = accounts.find((a) => a.name === 'UPI collections');
    expect(upi).toBeTruthy();
    expect(accounts.some((a) => a.kind === 'cash')).toBe(true);
    expect(await Payment.exists({ ...f, accountId: upi._id, serviceId: { $ne: null } })).toBeTruthy();

    // Report settings with a valid review link.
    const report = await getSetting({ tenantId }, 'service.report', null);
    expect(report.all.reviewUrl).toMatch(/^https:\/\//);
    expect(report.all.message).toBeTruthy();

    // Warranty: cases in every state, and an inactive vendor.
    const caseStates = new Set((await WarrantyCase.find(f)).map((c) => c.status));
    for (const s of CASE_STATUSES) expect(caseStates.has(s), s).toBe(true);
    const cases = await WarrantyCase.find(f);
    expect(new Set(cases.filter((c) => c.handling === 'onsite').map((c) => c.workStatus))).toEqual(new Set(['not_started', 'started', 'done']));
    expect(cases.some((c) => c.transport.some((t) => t.vehicle && t.courier && t.docket))).toBe(true);
    expect((await PartnerPayment.find(f)).some((p) => p.accountId && p.entryId)).toBe(true);
    const partners = await ServicePartner.find(f);
    expect(partners.some((p) => p.active === false)).toBe(true);
    expect(partners.some((p) => p.active !== false)).toBe(true);

    // A seeded report opens without login, with the review button for an approved rating.
    const rated = jobs.find((s) => s.review?.approvedAt && s.status === 'Resolved');
    const link = await runWithTenant(tenantId, () => ensureReport({ tenantId }, rated));
    const page = await api.get(`/api/v1${link.path.replace('/r/service/', '/public/service-report/')}`);
    expect(page.status).toBe(200);
    expect(page.body.data.review.url).toBe(report.all.reviewUrl);
    errors.mockRestore();
  }, 180_000);
});
