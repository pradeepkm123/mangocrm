import { User, Role, Task } from '../../models/index.js';
import { Note } from './model.js';
import { localDate } from '../../services/helpers.js';
import { effectivePermissions } from '../../services/access.service.js';

/**
 * Demo data for notes, the to-do list and Roles & features:
 * - no roles of the company's own (the five built-ins are enough until the company adds one);
 * - three one-person feature overrides, one of them a marketing executive on the Sales staff role;
 * - notes for several people (pinned, checklists, a reminder time, notes written for someone else);
 * - to-dos for every person who has a to-do list: overdue, today, upcoming and done, of every type.
 * Voice messages are not seeded: they need real recordings.
 * People are read from the database, so staff added by other seeds are included.
 */
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const pick = (list, i) => list[((i % list.length) + list.length) % list.length];

const TODOS = {
  Call: [
    'Call Mr. Suresh about the AMC renewal', 'Call back Green Leaf Hospital on the camera quotation', 'Confirm the site visit time with Prakash Builders',
    'Remind Krishna Sweets about the pending payment', 'Call Al Noor School about the extra two cameras', 'Ask SN Motors if the NVR is recording again',
  ],
  Meeting: ['Weekly sales review', 'Site walk-through at Reddy Apartments', 'Vendor meeting — NVR and hard disk prices', 'Demo of the video door phone at Menon & Co'],
  'Follow-up': [
    'Follow up on the quotation sent to KS Engineering', 'Check that LN Jewellers received the proforma invoice', 'Follow up with Shankar Clinic on the biometric order',
    'Ask Singh Logistics for the purchase order',
  ],
  Task: [
    'Update the stock count for dome cameras', 'Prepare the installation checklist for Reddy Apartments', 'Submit last week’s travel expenses',
    'Collect the cheque from KS Engineering', 'Send the AMC renewal list to accounts', 'Charge the field tablet and update the app',
  ],
};
const TECH_TODOS = [
  'Carry the ladder and crimping tool for the Reddy Apartments job', 'Return unused cable to the store', 'Check the faulty camera at SN Motors again',
  'Upload photos of yesterday’s installation', 'Collect the signed service report from Green Leaf Hospital', 'Replace the hard disk in the Krishna Sweets DVR',
  'Re-crimp the network cables at Al Noor School', 'Get the gate pass for the Prakash Builders site', 'Test the biometric device at Shankar Clinic',
  'Hand over the cash collected at Menon & Co', 'Clean and refocus the dome cameras at LN Jewellers',
];
const TYPES = ['Call', 'Task', 'Follow-up', 'Meeting'];

/**
 * People first: the custom role, its member and two one-person overrides. Runs before every module's
 * `seed` (see scripts/seed-lib.js), so attendance, payroll and the rest see this person like any other.
 */
export async function seedPeople({ tenant, users = {} }) {
  const tenantId = tenant._id;
  const id = (u) => u?._id;

  // ---- Roles & features: one-person overrides on the built-in roles ----
  const salesStaff = await Role.findOne({ tenantId, key: 'sales_executive' });
  const admin = id(users.admin) && await User.findOne({ tenantId, _id: users.admin._id }).select('passwordHash');
  if (admin?.passwordHash && !(await User.exists({ email: 'marketing@demo.local' }).setOptions({ crossTenant: true }))) {
    await User.create({
      // Sales staff who runs the campaigns: bulk WhatsApp, templates and exports, but no invoices.
      tenantId, name: 'Nisha Fernandes', email: 'marketing@demo.local', phone: '9840000023', title: 'Marketing Executive', roleId: salesStaff._id,
      permGrants: ['customers.export', 'leads.export', 'whatsapp.bulk', 'whatsapp.templates'], permRevokes: ['billing.create'],
      managerId: id(users.manager) || null, branchId: users.branches?.[0]?._id || null, passwordHash: admin.passwordHash, emailVerified: true, status: 'active',
    });
  }
  // A sales executive who also runs bulk WhatsApp campaigns and exports leads; a technician kept off field visits
  // (Field visits is a sales tool here; technicians' site work is on their jobs).
  if (id(users.sales)) await User.updateOne({ tenantId, _id: users.sales._id }, { $set: { permGrants: ['leads.export', 'whatsapp.bulk'], permRevokes: [] } });
  if (id(users.tech2)) await User.updateOne({ tenantId, _id: users.tech2._id }, { $set: { permGrants: [], permRevokes: ['field.use'] } });
}

/**
 * `only` (a user id) builds the to-dos and notes of that one person, for someone who joins after the
 * demo was made (the platform owner, scripts/demo-owner.js). `startAt` starts their lists further on,
 * so they do not repeat the first person's. The full run leaves the platform owner out.
 */
export async function seed({ tenant, users = {}, only = null, startAt = 0 }) {
  const tenantId = tenant._id;
  const today = localDate();
  const now = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  const id = (u) => u?._id;

  const people = await User.find({ tenantId, status: 'active', ...(only ? { _id: only } : { platformRole: null }) }).select('name roleId permGrants permRevokes').sort({ createdAt: 1 });
  const roleById = new Map((await Role.find({ tenantId })).map((r) => [String(r._id), r]));
  const perms = (u) => effectivePermissions(roleById.get(String(u.roleId)), u);
  const boss = id(users.admin) || people[0]?._id;
  const lead = id(users.leader) || boss;

  // ---- To-dos: overdue, today, upcoming and done for everyone with a to-do list ----
  const rows = [];
  people.filter((u) => perms(u).has('tasks.view')).forEach((u, n) => {
    const i = n + startAt;
    const tech = roleById.get(String(u.roleId))?.key === 'technician';
    // Each list is walked in turn for this person (starting at a different place per person), so nobody
    // gets the same to-do twice and neighbours' lists differ.
    const nth = {};
    const title = (type) => {
      const own = tech && type !== 'Meeting' ? 'tech' : type;
      nth[own] = (nth[own] ?? -1) + 1;
      return pick(own === 'tech' ? TECH_TODOS : TODOS[type], i + nth[own]);
    };
    const fromBoss = String(u._id) !== String(boss) ? boss : lead;
    const add = (offset, time, k, extra = {}) => {
      const type = extra.type || pick(TYPES, i + k);
      const date = addDays(today, offset);
      const past = date < today || (date === today && time && time <= now);
      rows.push({
        tenantId, title: extra.title || title(type), date, time: time || undefined, type, priority: pick(['Normal', 'High', 'Normal', 'Low'], i + k),
        assigneeId: u._id, createdBy: extra.createdBy || u._id, recurrence: extra.recurrence || 'none',
        done: !!extra.done, doneAt: extra.done ? new Date(Date.parse(`${date}T12:00:00Z`)) : undefined,
        // Already reminded when the time has passed, so the demo does not start with a burst of reminders.
        remindedAt: past || extra.done ? new Date() : null,
        description: extra.description,
      });
    };
    add(-3, '11:00', 0, { createdBy: fromBoss, description: 'Customer asked for a call before noon.' });
    add(-1, '16:30', 1);
    add(0, '09:30', 2, { done: true });
    add(0, pick(['11:00', '12:30'], i), 3, { createdBy: fromBoss });
    add(0, pick(['15:00', '17:00', '18:30'], i), 4);
    add(0, null, 5, { type: 'Task' });
    add(1, '10:00', 6, { createdBy: fromBoss });
    add(2, pick(['14:00', '16:00'], i), 7, { type: 'Meeting' });
    add(5, '11:30', 8);
    add(-2, '10:00', 9, { done: true });
    add(-5, '15:00', 10, { done: true, type: 'Call' });
    if (i % 3 === 0) add(0, '18:00', 11, { type: 'Task', recurrence: 'daily', title: 'Close the day', description: 'Update job status and tomorrow’s to-dos before leaving.' });
  });
  if (rows.length) await Task.insertMany(rows);

  // ---- Notes ----
  const notes = [];
  // Each note was written some hours ago (a day's note on or before that day), so cards show
  // "Edited 3h ago" or "2d ago" rather than all being edited at the moment the demo was loaded.
  const HOUR = 3600e3;
  const note = (owner, author, offset, title, body, extra = {}) => {
    if (!owner || (only && String(owner) !== String(only))) return;
    const at = new Date(Date.now() - ((offset < 0 ? -offset * 24 : 0) + 2 + (notes.length % 5) * 3) * HOUR);
    notes.push({ tenantId, userId: owner, createdBy: author || owner, day: addDays(today, offset), title, body, pinned: !!extra.pinned, time: extra.time || null, remindedAt: extra.time && offset < 0 ? new Date() : null, createdAt: at, updatedAt: at });
  };
  note(id(users.admin), null, 0, 'Monthly targets', '☐ Close 4 AMC renewals\n☑ Review technician workload\n☐ Follow up on pending invoices\n☐ Approve December payroll', { pinned: true });
  note(id(users.admin), null, 0, 'Vendor call', 'Ask about the new 4MP dome camera price and stock. Need 40 units before the 20th.');
  note(id(users.admin), null, 1, 'GST filing', 'Send the sales register to the auditor and confirm the GSTR-1 date.', { time: '11:00' });
  // The platform owner's, when they join the demo (users.owner is set only then).
  note(id(users.owner), null, 0, 'This month', '☐ Review branch targets with Arjun\n☑ Approve the new price list\n☐ Sign the camera vendor contract\n☐ Visit the Guindy branch', { pinned: true });
  note(id(users.owner), id(users.admin), 0, 'Payroll to approve', 'Last month’s payroll is ready — check the salary advances before approving.', { time: '16:00' });
  note(id(users.owner), null, -1, 'Ideas for next year', 'A branch in Tambaram. AMC bundles for schools. Two more technicians for Guindy.');
  note(id(users.sales), id(users.admin), 0, 'Priority this week', 'Visit Green Leaf Hospital before Friday and share the revised quotation.');
  note(id(users.manager), null, 0, 'Quarter plan', '☑ Fix targets per person\n☐ Plan the school campaign\n☐ Review lost leads with the team', { pinned: true });
  note(id(users.leader), id(users.manager), -1, 'Team review agenda', '1. Overdue follow-ups\n2. Site visits next week\n3. Leads from the website form');
  note(id(users.leader), null, 0, 'Field visits this week', '☐ Reddy Apartments — site survey\n☐ St. Thomas College — demo\n☑ Shankar Clinic — handover');
  note(id(users.sales2), id(users.leader), 0, 'Demo at Menon & Co', 'Carry the video door phone demo kit. Their office opens at 10.', { time: '09:00' });
  note(id(users.sales), null, -2, 'Referral offer idea', 'One free AMC visit for every customer who refers a new installation.');
  note(id(users.sales), null, 0, 'Demo kit', '☐ Dome camera\n☐ 8-channel NVR\n☑ Biometric device\n☐ Brochures', { pinned: true });
  note(id(users.tech), null, 0, 'Tools to carry', '☐ Crimping tool\n☐ RJ45 connectors\n☐ 20 m cable\n☑ Ladder', { pinned: true });
  note(id(users.tech), id(users.support), -1, 'Gate pass', 'Reddy Apartments needs the gate pass from the security office before 9:30.');
  note(id(users.support), null, 0, 'AMC renewals to chase', '☐ Sri Lakshmi Textiles\n☐ Krishna Sweets\n☑ Al Noor School', { pinned: true });
  note(id(users.staff), null, 0, 'Fuel and parking', 'Keep the fuel bills for the Coimbatore trip; submit them on Monday.');
  const nisha = only ? null : await User.findOne({ tenantId, email: 'marketing@demo.local' }).select('_id');
  note(nisha?._id, null, 0, 'Campaign ideas', '☐ School safety week offer\n☐ Diwali AMC discount\n☑ Customer video testimonials', { pinned: true });
  note(nisha?._id, id(users.manager), 1, 'WhatsApp campaign', 'Send the AMC offer to last year’s customers using the bulk WhatsApp template.', { time: '10:30' });
  if (notes.length) await Note.insertMany(notes, { timestamps: false });
  return { tasks: rows.length, notes: notes.length };
}
