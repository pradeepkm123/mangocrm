import { Lead, Customer, Service, BillingDoc } from '../../models/index.js';
import { recordChat } from '../chat/service.js';
import { Chat, ChatMessage } from '../chat/model.js';
import { writeHistory } from '../chat/seed.js';
import { Project, ProjectTask } from './model.js';
import * as S from './service.js';
import { ago, ymd, timeline, backdate, inBranch, settleRecordChats } from '../../scripts/demo-kit.js';

const MIN = 60_000;
const DAY_MIN = 24 * 60;

/**
 * Demo projects: [key, spec]. `from` is where the project starts (a won lead of the branch, a
 * ticket waiting for work, or nothing), `created` and the status steps are days ago, task
 * transitions are [status, daysAgo] done by the task's assignee, dates are days from today.
 */
const PROJECTS = [
  {
    key: 'ks', code: 'CHN', from: 'lead', company: 'KS Engineering', by: 'admin', created: 8, steps: [['In progress', 6]],
    name: (b) => `${b} – factory CCTV and door phones`, start: -6, end: 14, members: ['manager', 'sales', 'tech', 'tech2'],
    mapUrl: 'https://www.google.com/maps?q=11.6643,78.1460',
    scopeNotes: 'Supply and install 16 IP cameras with a 16-channel NVR across the factory floor and office, plus video door phones at both gates. Remote viewing on the owner’s phone, 30 days of recording.',
    tasks: [
      ['Site survey and camera positions', 'tech', -4, [['doing', 6], ['done', 4]]],
      ['Cable laying – factory floor', 'tech', 2, [['doing', 2]]],
      ['Mount cameras – office block', 'tech2', 5, []],
      ['Install NVR and set up remote viewing', 'tech2', 8, []],
      ['Customer handover and training', 'sales', 13, []],
    ],
    chat: [['admin', 4300, 'Project kicked off. Murugan, please share the survey photos here once done.'], ['tech', 4000, 'Survey finished. 16 positions marked; the office block needs two extra junction boxes.'], ['manager', 3900, 'Approved. I will add them to the material list.'], ['tech', 200, 'Cable laying is 60% done on the factory floor. Should finish tomorrow.']],
    unread: { sales: 4000 },
  },
  {
    key: 'green', code: 'CBE', from: 'scratch', customer: 'Green Leaf Hospital', by: 'admin', created: 3, steps: [],
    name: () => 'Green Leaf Hospital – CCTV upgrade', start: 3, end: 30, value: 450000, members: ['manager', 'tech'],
    scopeNotes: 'Replace 12 analogue cameras with IP cameras, add 4 cameras in the new wing and an AMC for two years.',
    tasks: [['Confirm camera count with the facilities team', 'manager', 2, []], ['Prepare material list', 'tech', 4, []]],
  },
  {
    key: 'cbe', code: 'CBE', from: 'lead', by: 'suresh', owner: 'suresh', created: 12, steps: [['In progress', 10]],
    start: -10, end: 6, members: ['divya', 'prakash', 'senthil', 'bala'],
    scopeNotes: 'Cameras for the shop floor, stores and parking with an 8-channel recorder; remote viewing for the owner.',
    tasks: [
      ['Site survey', 'senthil', -9, [['done', 9]]],
      ['Cabling and conduits', 'bala', -5, [['doing', 8], ['done', 5]]],
      ['Mount cameras', 'senthil', 1, [['doing', 3]]],
      ['Recorder set-up and mobile viewing', 'senthil', 4, []],
      ['Collect balance payment', 'divya', 6, []],
    ],
    chat: [['suresh', 3 * DAY_MIN, 'Cabling done. Senthil starts mounting cameras tomorrow.'], ['senthil', 2 * DAY_MIN, '5 of 8 cameras mounted. Parking pole needs a longer bracket.'], ['suresh', 2 * DAY_MIN - 30, '@Divya Bharathi please tell the customer the parking camera will be done on Friday.', ['divya']]],
    unread: { divya: 3 * DAY_MIN },
  },
  {
    key: 'mdu', code: 'MDU', from: 'lead', by: 'meenakshi', owner: 'meenakshi', created: 35, steps: [['In progress', 33], ['Completed', 12]],
    start: -33, end: -12, members: ['ganesh', 'karuppasamy'],
    scopeNotes: 'Biometric attendance and access control for the main entrance and staff room.',
    tasks: [
      ['Site survey and device positions', 'karuppasamy', -31, [['done', 31]]],
      ['Install devices and door locks', 'karuppasamy', -20, [['doing', 24], ['done', 19]]],
      ['Enrol staff fingerprints', 'karuppasamy', -15, [['doing', 16], ['done', 14]]],
      ['Handover and payment follow-up', 'ganesh', -12, [['done', 12]]],
    ],
    chat: [['meenakshi', 14 * DAY_MIN, 'All 46 staff enrolled. Customer signed the handover sheet.'], ['ganesh', 12 * DAY_MIN + 60, 'Payment received. Closing the project.']],
  },
  {
    key: 'chn-done', code: 'CHN', from: 'lead', by: 'admin', owner: 'manager', created: 50, steps: [['In progress', 48], ['Completed', 25]],
    start: -48, end: -25, members: ['karthik', 'anand', 'vignesh'],
    scopeNotes: 'Video door phones and cameras for the entrance, lobby and lift lobbies.',
    tasks: [
      ['Survey and quotation sign-off', 'karthik', -46, [['done', 46]]],
      ['Install door phones', 'anand', -35, [['doing', 40], ['done', 34]]],
      ['Install cameras and recorder', 'vignesh', -28, [['doing', 33], ['done', 27]]],
      ['Handover', 'karthik', -25, [['done', 25]]],
    ],
  },
  {
    key: 'hold', code: 'CHN', from: 'service', by: 'support', owner: 'leader', created: 9, steps: [['In progress', 8], ['On hold', 4]],
    start: -8, end: 10, members: [],
    scopeNotes: 'On hold: the customer’s electrician has to finish the new power points before the cameras can be shifted.',
    tasks: [['Site inspection', null, -7, [['done', 7]]], ['Shift cameras to the new wall', null, 6, [['doing', 5]]], ['Test recording and handover', 'leader', 10, []]],
  },
  {
    key: 'cancel', code: 'CHN', from: 'scratch', business: true, by: 'manager', owner: 'sales2', created: 30, steps: [['Cancelled', 18]],
    name: (b) => `${b} – warehouse expansion, 24 cameras`, start: -25, end: 5, value: 320000, members: ['sales2', 'anand'],
    scopeNotes: 'Cancelled: the customer postponed the warehouse expansion to next year.',
    tasks: [['Site survey of the new warehouse', 'anand', -26, [['done', 27]]], ['Final quotation', 'sales2', -20, []]],
  },
  {
    key: 'amc', code: 'MDU', from: 'scratch', business: true, by: 'meenakshi', created: 2, steps: [],
    name: (b) => `${b} – AMC roll-out`, start: 5, end: 40, value: 85000, members: ['ganesh', 'karuppasamy'],
    scopeNotes: 'Annual maintenance for all cameras and biometric devices: preventive visit, cleaning, firmware updates and a health report.',
    tasks: [['List all devices with serial numbers', 'karuppasamy', 6, []], ['Schedule the first preventive visit', 'ganesh', 10, []], ['Send the AMC agreement for signature', 'ganesh', 4, []]],
  },
];

/**
 * Eight demo projects in every status across the three branches: from won leads (linked to their
 * customer and bills), from a ticket waiting for work, and from scratch, with teams, tasks moved by
 * the people doing them, status history and team chats.
 */
export async function seed({ tenant, users, ctxFor }) {
  const tenantId = tenant._id;
  if (await Project.exists({ tenantId })) return;
  const team = users.team?.length ? users.team : Object.values(users);
  const person = (k) => users[k] || team.find((u) => u.email.split('@')[0] === k) || null;
  const ctxs = new Map();
  const ctxOf = async (k) => {
    if (!ctxs.has(k)) ctxs.set(k, await ctxFor(person(k)));
    return ctxs.get(k);
  };
  const branchId = (code) => (users.branches || []).find((b) => b.code === code)?._id || null;
  const inB = (code) => ({ tenantId, ...(branchId(code) ? { branchId: branchId(code) } : {}) });
  const tl = timeline(tenantId, [[Project, 'createdAt'], [ProjectTask, 'createdAt'], [Chat, 'createdAt'], [ChatMessage, 'createdAt']]);
  const now = Date.now();
  const at = (days, plusMin = 0) => new Date(Math.min(ago(days, 10, 0).getTime() + plusMin * MIN, now - 2 * MIN));
  const usedLeads = new Set();
  const usedCustomers = new Set(['Green Leaf Hospital']);
  const projectRows = [];
  const doneAt = [];
  const chats = [];

  for (const spec of PROJECTS) {
    const ctx = await ctxOf(spec.by);
    const t0 = at(spec.created);
    let bid = branchId(spec.code);
    const run = (when, fn) => inBranch(tenantId, bid, () => tl.at(when, fn));
    const ownerId = spec.owner ? String(person(spec.owner)?._id) : undefined;
    let pid, customerId = null;

    if (spec.from === 'lead') {
      const won = { ...inB(spec.code), stage: 'Closed Won' };
      const lead = (spec.company && await Lead.findOne({ tenantId, stage: 'Closed Won', company: spec.company }))
        || (await Lead.find(won).sort({ stageChangedAt: -1 })).find((l) => !usedLeads.has(String(l._id)));
      if (!lead) continue;
      usedLeads.add(String(lead._id));
      bid = lead.branchId || bid;
      customerId = lead.customerId || null;
      const base = lead.company || [lead.firstName, lead.lastName].filter(Boolean).join(' ');
      const { project } = await run(t0, () => S.createFromRecord(ctx, 'lead', lead._id, { ...(spec.name ? { name: spec.name(base) } : {}), ...(ownerId ? { ownerId } : {}) }));
      pid = project.id;
    } else if (spec.from === 'service') {
      const svc = await Service.findOne({ ...inB(spec.code), status: { $in: ['Work Pending', 'In Progress'] }, technicianId: { $ne: null } }).sort({ createdAt: -1 });
      if (!svc) continue;
      customerId = svc.customerId;
      bid = svc.branchId || bid;
      const { project } = await run(t0, () => S.createFromRecord(ctx, 'service', svc._id, { ...(ownerId ? { ownerId } : {}) }));
      pid = project.id;
    } else {
      const cust = spec.customer
        ? await Customer.findOne({ tenantId, company: spec.customer })
        : (await Customer.find({ ...inB(spec.code), company: { $nin: [null, ''] } }).sort({ createdAt: 1 })).find((c) => !usedCustomers.has(c.company));
      if (!cust) continue;
      usedCustomers.add(cust.company);
      customerId = cust._id;
      const p = await run(t0, () => S.create(ctx, {
        name: spec.name(cust.company || cust.name), status: 'Planning', customerId: String(cust._id),
        contact: { name: cust.name, phone: cust.phone, email: cust.email, company: cust.company }, siteAddress: cust.address,
        value: (spec.value || 0) * 100, ...(ownerId ? { ownerId } : {}),
      }));
      pid = String(p._id);
    }

    // Dates, scope and the team.
    await run(new Date(t0.getTime() + 5 * MIN), () => S.update(ctx, pid, {
      startDate: ymd(spec.start), endDate: ymd(spec.end), ...(spec.scopeNotes ? { scopeNotes: spec.scopeNotes } : {}), ...(spec.mapUrl ? { mapUrl: spec.mapUrl } : {}),
      ...(customerId ? { customerId: String(customerId) } : {}),
    }));
    const add = spec.members.map(person).filter(Boolean).map((u) => String(u._id));
    if (add.length) await run(new Date(t0.getTime() + 8 * MIN), () => S.setMembers(ctx, pid, { add }));
    const proj = await Project.findOne({ tenantId, _id: pid });

    // Tasks, then their progress (moved by the person doing them) and the project's status steps.
    const events = [];
    for (const [k, [title, who, due, moves]] of spec.tasks.entries()) {
      const assignee = who ? person(who) : await (async () => { const s = await Service.findOne({ tenantId, _id: proj.fromServiceId }); return s?.technicianId ? team.find((u) => String(u._id) === String(s.technicianId)) : null; })();
      const task = await run(new Date(t0.getTime() + (12 + k) * MIN), () => S.createTask(ctx, pid, { title, assigneeId: assignee ? String(assignee._id) : undefined, dueDate: ymd(due) }));
      const actx = assignee ? await ctxFor(assignee) : ctx;
      for (const [status, d] of moves) events.push({ when: at(d, 60 + k * 37), fn: () => S.updateTask(actx, String(task._id), { status }), task: task._id, status });
    }
    for (const [status, d] of spec.steps) events.push({ when: at(d, status === 'In progress' ? 30 : 480), fn: () => S.update(ctx, pid, { status }), project: status });
    events.sort((a, b) => a.when - b.when);
    let last = t0, completedAt = null;
    for (const e of events) {
      await run(e.when, e.fn);
      last = e.when;
      if (e.status === 'done') doneAt.push([e.task, { doneAt: e.when, updatedAt: e.when }]);
      if (e.project === 'Completed') completedAt = e.when;
    }

    // Linked tickets and bills of the customer.
    if (customerId) {
      const linkAt = new Date(Math.min(t0.getTime() + 20 * MIN, now - 2 * MIN));
      const svc = await Service.findOne({ tenantId, customerId, _id: { $nin: proj.serviceIds } }).sort({ createdAt: -1 });
      if (svc && spec.key !== 'cancel') await run(linkAt, () => S.linkService(ctx, pid, String(svc._id)));
      if (['green', 'mdu', 'chn-done', 'cbe'].includes(spec.key)) {
        const docs = await BillingDoc.find({ tenantId, customerId, type: { $in: ['quotation', 'invoice'] }, status: { $ne: 'Cancelled' } }).select('_id').limit(3);
        for (const d of docs) await run(linkAt, () => S.linkDoc(ctx, pid, String(d._id)));
      }
    }
    projectRows.push([proj._id, { updatedAt: last, ...(completedAt ? { completedAt } : {}) }]);
    if (spec.chat) chats.push([pid, spec]);
  }

  await tl.apply();
  await backdate(Project, tenantId, projectRows);
  await backdate(ProjectTask, tenantId, doneAt);
  await settleRecordChats(tenantId);

  // Team chat history on some projects.
  for (const [pid, spec] of chats) {
    const ctx = await ctxOf(spec.by);
    await recordChat(ctx, { kind: 'project', id: pid });
    const chat = await Chat.findOne({ tenantId, 'ref.kind': 'project', 'ref.id': pid });
    if (!chat) continue;
    const lines = spec.chat.map(([who, min, text, mentions = []]) => [person(who), min, text, 'text', mentions.map(person)]).filter(([u]) => u);
    const unread = Object.fromEntries(Object.entries(spec.unread || {}).map(([k, v]) => [String(person(k)?._id), v]));
    await writeHistory(tenantId, chat, lines, unread);
  }
}
