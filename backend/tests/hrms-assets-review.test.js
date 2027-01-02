import { describe, it, expect, beforeAll } from 'vitest';
import zlib from 'node:zlib';
import { unzipSync, strFromU8 } from 'fflate';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { FileObject, Notification } from '../src/models/index.js';
import { Asset, AssetAssignment } from '../src/modules/hrms/assets-models.js';
import { claimFiles } from '../src/modules/hrms/assets-common.js';
import { runWarrantyAlerts } from '../src/modules/hrms/assets-jobs.js';
import { unreturnedOrDamagedForUser, lostForUser } from '../src/modules/hrms/assets-api.js';
import { buildContext } from '../src/middleware/auth.js';
import { tenantStore } from '../src/utils/tenantContext.js';

useTestApp();

/**
 * Phase H6 (company assets), adversarial review. Each test was written first and failed on the code as it was
 * handed over; the fix is in the file named in the comment above it.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const runId = Date.now().toString(36).toUpperCase();
let sn = 0;
const serial = (p = 'RV') => `${p}-${runId}-${(sn += 1)}`;
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});
const upload = (who, { purpose = 'hr.asset', type = 'image/png', name = 'pic.png', data = PNG } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });
const binary = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };

/** The shown strings of every page of a pdfkit PDF, one per line. */
function pdfText(buf) {
  const s = buf.toString('latin1');
  const out = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    let body;
    try { body = zlib.inflateSync(buf.subarray(start, end)).toString('latin1'); } catch { continue; }
    for (const t of body.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      let line = '';
      for (const h of t[1].matchAll(/<([0-9a-fA-F]*)>/g)) line += Buffer.from(h[1], 'hex').toString('latin1');
      out.push(line);
    }
  }
  return out.join('\n');
}

async function company(name, people = 3) {
  const o = await newOrg(name);
  await setOrgPlan(o, 'enterprise');
  const c = { org: o, admin: { ...o, id: o.user.id }, tenantId: o.user.tenantId, emps: [] };
  c.hr = await addMember(o, 'hr');
  c.hr2 = await addMember(o, 'hr');
  for (let i = 0; i < people; i += 1) c.emps.push(await addMember(o, i % 2 ? 'technician' : 'sales_executive'));
  return c;
}
const mk = async (who, extra = {}) => ok(await post(who, '/hrms/assets', { category: 'laptop', brand: 'Dell', model: 'Latitude', serial: serial('LT'), ...extra }), 201);
const holds = async (who, asset, user, body = {}) => ok(await post(who, `/hrms/assets/${asset.id}/assign`, { userId: user.id, ...body }), 201);
const getAsset = async (who, id) => ok(await get(who, `/hrms/assets/${id}`));

let C;
beforeAll(async () => { C = await company('AssetReview', 4); });

// =====================================================================================================
// A physical audit closed days later must not act on what it saw before things moved (assets-audits.js)
// =====================================================================================================

describe('closing a physical audit acts only on assets that are still as the check found them', () => {
  const startRun = async (category = 'laptop') => ok(await post(C.hr, '/hrms/assets/audits', { scope: 'category', category, title: `Review run ${(sn += 1)}` }), 201);

  it('leaves a laptop that was returned and given to someone else alone: the new holder is not made to lose it', async () => {
    const [alice, bob] = C.emps;
    const laptop = await mk(C.hr, { category: 'vehicle', name: 'Stale van', serial: serial('VAN') });
    const first = await holds(C.hr, laptop, alice);
    const run = await startRun('vehicle');
    // The auditor looked while Alice was on leave and did not find it.
    ok(await put(C.hr, `/hrms/assets/audits/${run.id}/lines`, { marks: [{ assetId: laptop.id, result: 'missing' }] }));
    // The next day Alice gave it back, a second person approved, and it was handed to Bob.
    ok(await post(C.hr, `/hrms/assets/assignments/${first.id}/return`, { conditionIn: 'good', outcome: 'available', serialVerified: true }), 201);
    ok(await post(C.hr2, `/hrms/assets/assignments/${first.id}/approve-return`));
    const second = await holds(C.hr, laptop, bob);
    // Days later the run is closed, and HR asks for the missing ones to be applied.
    const closed = ok(await post(C.hr, `/hrms/assets/audits/${run.id}/close`, { applyMissing: true }));
    const after = await getAsset(C.hr, laptop.id);
    expect(after.status).toBe('assigned');
    expect(after.assignedTo.id).toBe(bob.id);
    expect((await AssetAssignment.findById(second.id).setOptions(X).lean())).toMatchObject({ open: true, status: 'active', closedReason: null });
    expect(closed.applied.missing).toEqual([]);
    expect(closed.applied.skipped.map((s) => s.tag)).toEqual([laptop.tag]);
    expect(closed.applied.skipped[0].reason).toMatch(/another holder/i);
  });

  it('still applies a missing mark when nothing has moved since the run began', async () => {
    const alice = C.emps[0];
    const bike = await mk(C.hr, { category: 'vehicle', name: 'Untouched van', serial: serial('VAN') });
    const loan = await holds(C.hr, bike, alice);
    const run = await startRun('vehicle');
    ok(await put(C.hr, `/hrms/assets/audits/${run.id}/lines`, { marks: [{ assetId: bike.id, result: 'missing' }] }));
    const closed = ok(await post(C.hr, `/hrms/assets/audits/${run.id}/close`, { applyMissing: true }));
    expect(closed.applied.missing).toContain(bike.tag);
    expect((await getAsset(C.hr, bike.id)).status).toBe('missing');
    expect((await AssetAssignment.findById(loan.id).setOptions(X).lean()).closedReason).toBe('missing');
  });

  it('does not bring back an asset that was reported lost after the check had found it', async () => {
    const carol = C.emps[2];
    const phone = await mk(C.hr, { category: 'mobile', brand: 'Redmi', model: 'Note', serial: serial('PH') });
    await holds(C.hr, phone, carol);
    const run = await startRun('mobile');
    ok(await put(C.hr, `/hrms/assets/audits/${run.id}/lines`, { marks: [{ assetId: phone.id, result: 'found' }] }));
    // Afterwards the employee tells HR it was stolen.
    ok(await post(C.hr, `/hrms/assets/${phone.id}/status`, { to: 'missing', note: 'Stolen on the way home' }));
    const closed = ok(await post(C.hr, `/hrms/assets/audits/${run.id}/close`, { applyFound: true }));
    expect((await getAsset(C.hr, phone.id)).status).toBe('missing');
    expect(closed.applied.found).toEqual([]);
    expect(closed.applied.skipped.map((s) => s.tag)).toEqual([phone.tag]);
  });

  it('still brings back an asset that was missing and that the check then found', async () => {
    const lost = await mk(C.hr, { category: 'tool', name: 'Lost drill' });
    ok(await post(C.hr, `/hrms/assets/${lost.id}/status`, { to: 'missing', note: 'Not on its shelf' }));
    const run = await startRun('tool');
    ok(await put(C.hr, `/hrms/assets/audits/${run.id}/lines`, { marks: [{ assetId: lost.id, result: 'found' }] }));
    const closed = ok(await post(C.hr, `/hrms/assets/audits/${run.id}/close`, { applyFound: true }));
    expect(closed.applied.found).toContain(lost.tag);
    expect((await getAsset(C.hr, lost.id)).status).toBe('available');
  });

  it('brings back an asset that went missing during the run and was found afterwards', async () => {
    const drill = await mk(C.hr, { category: 'furniture', name: 'Chair that walked' });
    const run = await startRun('furniture');
    ok(await post(C.hr, `/hrms/assets/${drill.id}/status`, { to: 'missing', note: 'Reported lost on Monday' }));
    ok(await put(C.hr, `/hrms/assets/audits/${run.id}/lines`, { marks: [{ assetId: drill.id, result: 'found' }] }));
    const closed = ok(await post(C.hr, `/hrms/assets/audits/${run.id}/close`, { applyFound: true }));
    expect(closed.applied.found).toContain(drill.tag);
    expect((await getAsset(C.hr, drill.id)).status).toBe('available');
  });
});

// =====================================================================================================
// The approver rule (assets-assign.js)
// =====================================================================================================

describe('the person who returns an asset does not approve their own return', () => {
  it('refuses an HR person who holds the asset, approving the return another person recorded for them', async () => {
    const a = await mk(C.hr, { category: 'tool', name: 'Held by HR', serial: serial('HT') });
    const loan = await holds(C.hr2, a, C.hr); // the HR person is the holder
    ok(await post(C.hr2, `/hrms/assets/assignments/${loan.id}/return`, { conditionIn: 'good', outcome: 'available', serialVerified: true }), 201);
    const own = await post(C.hr, `/hrms/assets/assignments/${loan.id}/approve-return`);
    expect(own.status).toBe(403);
    expect(own.body.error.message).toMatch(/hold/i);
    expect((await getAsset(C.hr, a.id)).status).toBe('assigned');
    // A third person, or the Super Admin, still can.
    ok(await post(C.admin, `/hrms/assets/assignments/${loan.id}/approve-return`));
    expect((await getAsset(C.hr, a.id)).status).toBe('available');
  });
});

// =====================================================================================================
// Two requests that claim the same file must not undo each other (assets-common.js)
// =====================================================================================================

describe('claiming an uploaded file twice at once', () => {
  it('leaves the file on the record the winning request gave it', async () => {
    const asset = await mk(C.hr, { category: 'tool', name: 'Photographed twice' });
    const f = ok(await upload(C.hr), 201);
    const [one, two] = await Promise.all([
      post(C.hr, `/hrms/assets/${asset.id}/photos`, { fileIds: [f.id] }),
      post(C.hr, `/hrms/assets/${asset.id}/photos`, { fileIds: [f.id] }),
    ]);
    expect([one.status, two.status].sort()).toEqual([201, 400]);
    const row = await FileObject.findById(f.id).setOptions(X).lean();
    expect(String(row.ref?.id)).toBe(asset.id);
    expect((await Asset.findById(asset.id).setOptions(X).lean()).photos.map(String)).toEqual([f.id]);
  });

  it('claimFiles itself puts back only what it took', async () => {
    const f = ok(await upload(C.hr), 201);
    const ctx = await buildContext(C.hr.token);
    const ref = { kind: 'Asset', id: (await mk(C.hr, { category: 'tool', name: 'Claim target' })).id };
    const results = await tenantStore.run({ tenantId: ctx.tenantId }, () => Promise.allSettled([claimFiles(ctx, [f.id], ref), claimFiles(ctx, [f.id], ref)]));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const row = await FileObject.findById(f.id).setOptions(X).lean();
    expect(String(row.ref?.id)).toBe(ref.id);
  });
});

// =====================================================================================================
// A clearing '' is a clearing, not a zero (assets-validators.js)
// =====================================================================================================

describe('an empty value clears an optional figure instead of becoming zero', () => {
  it('turns "" into no purchase value and no salvage override', async () => {
    const a = await mk(C.hr, { category: 'tool', name: 'Priced', purchaseValue: 500, purchaseDate: '2024-01-01', salvagePercent: 10 });
    expect(a.purchaseValuePaise).toBe(50000);
    expect(a.salvagePercent).toBe(10);
    const cleared = ok(await patch(C.hr, `/hrms/assets/${a.id}`, { purchaseValue: '', salvagePercent: '', usefulLifeYears: '' }));
    expect(cleared.purchaseValuePaise).toBeNull();
    expect(cleared.salvagePercent).toBeNull();
    expect(cleared.usefulLifeYears).toBeNull();
    const made = ok(await post(C.hr, '/hrms/assets', { category: 'tool', name: 'Unpriced', purchaseValue: '' }), 201);
    expect(made.purchaseValuePaise).toBeNull();
  });
});

// =====================================================================================================
// The backup (assets-backup.js)
// =====================================================================================================

describe('a backup does not say how many assets of each kind the company has bought', () => {
  it('leaves the asset tag series out for a downloader who does not hold hrms.manage', async () => {
    const T = await company('AssetCounters', 1);
    const keeper = await addMember(T.org, 'sales_executive');
    const base = ok(await get(T.org, `/users/${keeper.id}/features`));
    ok(await put(T.org, `/users/${keeper.id}/features`, { permissions: [...base.effective, 'settings.manage'] }));
    await mk(T.hr);
    await mk(T.hr);
    const dl = async (who) => {
      const r = await api.get(`${V}/backup/download`).set(who.auth).buffer(true).parse(binary);
      expect(r.status).toBe(200);
      const z = unzipSync(new Uint8Array(r.body));
      return Object.keys(z).filter((k) => k.startsWith('data/')).map((k) => strFromU8(z[k])).join('\n');
    };
    expect(await dl(keeper)).not.toMatch(/asset:LAP/);
    expect(await dl(T.admin)).toMatch(/asset:LAP/);
  });
});

// =====================================================================================================
// The PDF forms (assets-pdf.js)
// =====================================================================================================

describe('a line break typed into a one-line field cannot start a line of its own on the form', () => {
  it('prints a brand, a model and an accessory with a line break on one line', async () => {
    const e = C.emps[0];
    const a = await mk(C.hr, { category: 'tool', name: 'Injected', brand: 'Acme\nSerial number or service tag\nX1', serial: serial('IN') });
    const loan = await holds(C.hr, a, e, { accessories: ['Case\nHR signature (issued by)'] });
    const url = ok(await get(C.hr, `/hrms/assets/assignments/${loan.id}/handover`)).url;
    const buf = (await api.get(url.replace(/^https?:\/\/[^/]+/, '')).buffer(true).parse(binary)).body;
    const lines = pdfText(buf).split('\n');
    expect(lines.filter((l) => l === 'Serial number or service tag')).toHaveLength(1);
    expect(lines.filter((l) => /^HR signature \(issued by\)$/.test(l))).toHaveLength(1);
    expect(lines).toContain('Acme Serial number or service tag X1');
  });
});

// =====================================================================================================
// A return that is sent back keeps what was found (assets-assign.js, assets-models.js, assets.js)
// =====================================================================================================

describe('sending a recorded return back does not erase the inspection', () => {
  it('keeps the inspection, its photographs and its signed copy where HR can still read them', async () => {
    const a = await mk(C.hr, { category: 'tool', name: 'Dented tool', serial: serial('DT') });
    const loan = await holds(C.hr, a, C.emps[1]);
    const photo = ok(await upload(C.hr), 201);
    ok(await post(C.hr, `/hrms/assets/assignments/${loan.id}/return`, {
      conditionIn: 'damaged', damaged: ['Handle'], note: 'The handle is cracked', outcome: 'repair', serialVerified: true, photos: [photo.id],
    }), 201);
    const scan = ok(await upload(C.hr, { type: 'image/png', name: 'signed.png' }), 201);
    ok(await post(C.hr, `/hrms/assets/assignments/${loan.id}/acknowledge`, { stage: 'return', fileId: scan.id }));
    ok(await post(C.hr2, `/hrms/assets/assignments/${loan.id}/reject-return`, { reason: 'Record it again with the right outcome' }));

    const back = ok(await get(C.hr, `/hrms/assets/assignments/${loan.id}`));
    expect(back.status).toBe('active');
    expect(back.return).toBeNull();
    expect(back.rejections).toHaveLength(1);
    expect(back.rejections[0].inspection).toMatchObject({ conditionIn: 'damaged', damaged: ['Handle'], note: 'The handle is cracked', outcome: 'repair', photosInCount: 1, acknowledged: true, hasSignedCopy: true });
    expect(back.files.rejected[0].photosIn.map((f) => f.id)).toEqual([photo.id]);
    expect(back.files.rejected[0].signedCopy.id).toBe(scan.id);
    // The files still open, through the audited opener of the asset, and nowhere else.
    for (const f of [photo, scan]) {
      const open = await get(C.hr, `/hrms/assets/${a.id}/files/${f.id}`);
      expect(open.status, f.id).toBe(200);
      expect(open.headers['cache-control']).toMatch(/no-store/);
      expect((await get(C.hr, `/files/${f.id}`)).status).toBe(403);
    }
    const other = await mk(C.hr, { category: 'tool', name: 'Other tool', serial: serial('OT') });
    expect((await get(C.hr, `/hrms/assets/${other.id}/files/${photo.id}`)).status).toBe(404);
  });
});

// =====================================================================================================
// Dates in the wrong order (assets-validators.js)
// =====================================================================================================

describe('a repair cannot be expected back before the day it is raised or started', () => {
  const day = (n) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
  it('refuses an expected-back day in the past, and accepts today and later', async () => {
    const a = await mk(C.hr, { category: 'tool', name: 'Drill to mend', serial: serial('DR') });
    const late = await post(C.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'The chuck is stuck', expectedBack: day(-3) });
    expect(late.status).toBe(422);
    expect(JSON.stringify(late.body.error.details)).toMatch(/expectedBack/);
    const raised = ok(await post(C.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'The chuck is stuck', expectedBack: day(0) }), 201);
    expect(raised.expectedBack).toBe(day(0));
    expect((await post(C.hr, `/hrms/assets/repairs/${raised.id}/start`, { provider: 'Workshop', expectedBack: day(-1) })).status).toBe(422);
    const started = ok(await post(C.hr, `/hrms/assets/repairs/${raised.id}/start`, { provider: 'Workshop', expectedBack: day(5) }));
    expect(started.expectedBack).toBe(day(5));
  });
});

// =====================================================================================================
// The photograph limit (assets.js)
// =====================================================================================================

describe('the limit of photographs on an asset holds when two requests arrive together', () => {
  it('keeps the first batch, refuses the second whole, and frees the second batch files', async () => {
    const a = await mk(C.hr, { category: 'tool', name: 'Many photos', serial: serial('MP') });
    const batch = async (n) => { const ids = []; for (let i = 0; i < n; i += 1) ids.push(ok(await upload(C.hr), 201).id); return ids; };
    const one = await batch(6);
    const two = await batch(6);
    const [r1, r2] = await Promise.all([post(C.hr, `/hrms/assets/${a.id}/photos`, { fileIds: one }), post(C.hr, `/hrms/assets/${a.id}/photos`, { fileIds: two })]);
    expect([r1.status, r2.status].sort()).toEqual([201, 400]);
    const row = await Asset.findById(a.id).setOptions(X).lean();
    expect(row.photos).toHaveLength(6);
    const attached = await FileObject.countDocuments({ _id: { $in: [...one, ...two] }, 'ref.id': a.id }).setOptions(X);
    expect(attached).toBe(6);
    // The refused batch can be used again, for another record.
    const spare = await mk(C.hr, { category: 'tool', name: 'Spare', serial: serial('SP') });
    const loser = r1.status === 201 ? two : one;
    expect((await post(C.hr, `/hrms/assets/${spare.id}/photos`, { fileIds: loser })).status).toBe(201);
  });
});

// =====================================================================================================
// Money and days in the movement history (assets-repair.js, assets-assign.js)
// =====================================================================================================

describe('the movement history of an asset says money and days in the words the screens use', () => {
  const day = (n) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
  it('writes a repair cost as ₹1,250.50 and a day as 14 Mar 2027, never as "Rs. 1250.50" or 2027-03-14', async () => {
    const [alice] = C.emps;
    const a = await mk(C.hr, { category: 'tool', name: 'Drill to cost', serial: serial('HW') });
    const due = day(12);
    await holds(C.hr, a, alice, { expectedReturn: due });
    const r = ok(await post(C.hr, `/hrms/assets/${a.id}/repairs`, { issue: 'The chuck is stuck' }), 201);
    ok(await post(C.hr, `/hrms/assets/repairs/${r.id}/start`, { provider: 'Workshop' }));
    ok(await post(C.hr, `/hrms/assets/repairs/${r.id}/complete`, { conditionAfter: 'good', cost: 1250.5 }));
    const lines = ok(await get(C.hr, `/hrms/assets/${a.id}/history`)).items.map((e) => e.summary).filter(Boolean);
    const assigned = lines.find((l) => /^Assigned /.test(l));
    const mended = lines.find((l) => /^Repair of .* completed/.test(l));
    const nice = new Date(`${due}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    expect(assigned).toContain(`(expected back ${nice})`);
    expect(assigned).not.toContain(due);
    expect(mended).toContain('(cost ₹1,250.50)');
    expect(mended).not.toMatch(/Rs\./);
  });

  it('writes the day in the notes the exit clearance shows, and in a warranty notice, the same way', async () => {
    const e = C.emps[2];
    const ctx = await buildContext(C.hr.token);
    const inTenant = (fn) => tenantStore.run({ tenantId: ctx.tenantId }, fn);
    const nice = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const kept = await mk(C.hr, { category: 'tool', name: 'Drill kept', serial: serial('KP') });
    const gone = await mk(C.hr, { category: 'tool', name: 'Drill gone', serial: serial('GN') });
    await holds(C.hr, kept, e);
    const loan = await holds(C.hr, gone, e);
    ok(await post(C.hr, `/hrms/assets/assignments/${loan.id}/return`, { outcome: 'missing', note: 'Lost on a site visit' }), 201);
    ok(await post(C.hr2, `/hrms/assets/assignments/${loan.id}/approve-return`));
    const today = nice(day(0));
    const notes = await inTenant(() => unreturnedOrDamagedForUser(ctx, e.id));
    const still = notes.find((r) => r.tag === kept.tag).note;
    expect(still).toContain(`Still with the employee since ${today}.`);
    expect(notes.find((r) => r.tag === gone.tag).note).toContain(`Marked missing on ${today};`);
    const lost = (await inTenant(() => lostForUser(ctx, e.id))).find((r) => r.tag === gone.tag).note;
    expect(lost).toContain(`Lost while with the employee (${today});`);
    for (const line of [still, lost]) expect(line).not.toMatch(/\d{4}-\d{2}-\d{2}/);

    // The warranty notice HR gets in the bell.
    const soon = await mk(C.hr, { category: 'tool', name: 'Drill under warranty', serial: serial('WR'), warrantyExpiry: day(20) });
    const tenantId = ctx.tenantId;
    await inTenant(() => runWarrantyAlerts({ tenantId, now: new Date() }));
    const told = await Notification.find({ tenantId, userId: C.hr.id, type: 'hrms.asset.warranty', link: `/hrms/assets?asset=${soon.id}` }).setOptions(X).lean();
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain(`the warranty ends on ${nice(day(20))}, in 20 days`);
    expect(told[0].body).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});
