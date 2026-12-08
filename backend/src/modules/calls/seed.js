import { Lead, Customer } from '../../models/index.js';
import { CallDevice, CallLog } from './model.js';
import * as S from './service.js';
import * as L from './lists.js';

const IST_MS = 330 * 60_000;
/** A time n days ago at hh:mm IST. */
const at = (n, hh, mm) => {
  const ymd = new Date(Date.now() + IST_MS - n * 864e5).toISOString().slice(0, 10);
  return new Date(Date.parse(`${ymd}T00:00:00Z`) - IST_MS + (hh * 60 + mm) * 60_000);
};

/**
 * Demo call leads: a registered phone for Rahul (its token is discarded, so nobody can upload as
 * it), a batch of captured calls in every review state, a manually logged call and a calling list.
 */
export async function seed({ tenant, users, ctxFor }) {
  const tenantId = tenant._id;
  const [admin, rahul, sneha, manager] = await Promise.all([ctxFor(users.admin), ctxFor(users.sales), ctxFor(users.sales2), ctxFor(users.manager)]);
  await S.updateSettings(admin, { minCallMinutes: 1, reasons: S.DEFAULT_REASONS });

  const registered = await S.registerDevice(rahul, { name: 'Rahul · Redmi Note', deviceModel: 'Redmi Note 12' });
  const device = await CallDevice.findOne({ tenantId, _id: registered.device.id });
  const knownLead = await Lead.findOne({ tenantId, phone: { $exists: true } }).sort({ leadNo: 1 });
  const knownCustomer = await Customer.findOne({ tenantId, phone: { $exists: true } }).sort({ createdAt: 1 });
  const now = Date.now();
  const sim1 = { simSlot: 1, simLabel: 'Jio' }, sim2 = { simSlot: 2, simLabel: 'Airtel' };
  const calls = [
    { number: '+91 98765 43210', direction: 'incoming', startedAt: at(0, 10, 12), durationSec: 260, ...sim1 },
    { number: '9123400011', direction: 'incoming', startedAt: at(0, 11, 40), durationSec: 145, name: 'Shop enquiry', ...sim1 },
    { number: '08041234567', direction: 'incoming', startedAt: at(1, 15, 5), durationSec: 410, ...sim1 },
    { number: '9000012345', direction: 'incoming', startedAt: at(1, 12, 30), durationSec: 95, ...sim2 },
    { number: '9555512345', direction: 'incoming', startedAt: at(2, 16, 45), durationSec: 180, ...sim1 },
    { number: '9444411111', direction: 'incoming', startedAt: at(2, 10, 20), durationSec: 75, ...sim1 },
    { number: '9333322222', direction: 'incoming', startedAt: at(3, 17, 10), durationSec: 320, ...sim1 },
    { number: knownLead.phone, direction: 'incoming', startedAt: at(1, 9, 55), durationSec: 230, ...sim1 },
    { number: knownCustomer.phone, direction: 'incoming', startedAt: at(0, 9, 35), durationSec: 120, ...sim1 },
    { number: knownCustomer.phone, direction: 'outgoing', startedAt: at(2, 11, 0), durationSec: 300, ...sim1 },
    { number: '9876501234', direction: 'outgoing', startedAt: at(0, 12, 15), durationSec: 185, ...sim1 },
    { number: '9845012345', direction: 'missed', startedAt: at(0, 13, 2), durationSec: 0, ...sim1 }, // waits under "Missed — call back"
    { number: '9790055501', direction: 'rejected', startedAt: at(1, 10, 5), durationSec: 0, ...sim2 },
    { number: '9790055501', direction: 'outgoing', startedAt: at(1, 10, 40), durationSec: 70, ...sim2 }, // the call-back clears the rejected call
    { number: '9845012399', direction: 'incoming', startedAt: at(1, 18, 20), durationSec: 25, ...sim1 }, // too short to be a call lead
  ].filter((c) => c.startedAt.getTime() < now);
  await S.ingest({ tenantId, userId: users.sales._id, userName: users.sales.name }, device, calls, { deviceModel: 'Redmi Note 12' });

  const byNumber = async (n) => CallLog.findOne({ tenantId, rawNumber: n });
  // Rahul adds one to leads, asks to ignore another; the admin ignores a spam call directly.
  const a = await byNumber('08041234567');
  if (a) await S.accept(rahul, a._id, { firstName: 'Harish', lastName: 'Babu', company: 'Babu Traders', interest: 'CCTV installation', note: 'Wants 4 cameras for the godown.' });
  const r = await byNumber('9555512345');
  if (r) await S.ignore(rahul, r._id, { reason: 'Vendor or supplier', note: 'Cable supplier following up on payment' });
  const s = await byNumber('9333322222');
  if (s) await S.ignore(admin, s._id, { reason: 'Spam / promotional call' });

  // Sneha logged a call from her personal phone by hand.
  await S.logManual(sneha, { phone: '9600123456', direction: 'incoming', startedAt: at(0, 9, 10), durationSec: 200, contactName: 'Clinic reception', note: 'Asked about door phone prices' });

  // A calling list from the manager for Sneha.
  const open = await Lead.find({ tenantId, stage: { $in: ['New Enquiry', 'Contacted'] }, phone: { $nin: [null, ''] } }).sort({ leadNo: 1 }).limit(6).select('_id');
  if (open.length) {
    const list = await L.create(manager, { name: 'New enquiries – call this week', description: 'Introduce the AMC offer and book site visits.', assigneeId: String(users.sales2._id), leadIds: open.map((l) => String(l._id)) });
    const ids = list.items.map((i) => i.leadId);
    if (ids[0]) await L.setItem(sneha, list.id, ids[0], { status: 'interested', note: 'Site visit on Friday' });
    if (ids[1]) await L.setItem(sneha, list.id, ids[1], { status: 'not_reachable' });
    if (ids[2]) await L.setItem(sneha, list.id, ids[2], { status: 'called', note: 'Will decide next month' });
  }
}
