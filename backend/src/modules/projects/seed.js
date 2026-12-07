import { Lead, Customer, Service, BillingDoc } from '../../models/index.js';
import { localDate } from '../../services/helpers.js';
import { recordChat } from '../chat/service.js';
import { Chat } from '../chat/model.js';
import { writeHistory } from '../chat/seed.js';
import { Project } from './model.js';
import * as S from './service.js';

const day = (n) => localDate('Asia/Kolkata', new Date(Date.now() + n * 864e5));
const ids = (...users) => users.map((u) => String(u._id));

/** Two demo projects: one started from the won lead, one from scratch for an existing customer. */
export async function seed({ tenant, users, ctxFor }) {
  const { admin, manager, sales, tech, tech2 } = users;
  if (await Project.exists({ tenantId: tenant._id })) return;
  const ctx = await ctxFor(admin);

  // 1. From the won lead (KS Engineering), linked to the matching customer.
  const won = await Lead.findOne({ tenantId: tenant._id, stage: 'Closed Won' });
  if (won) {
    const { project } = await S.createFromRecord(ctx, 'lead', won._id, { name: `${won.company || won.firstName} – factory CCTV and door phones` });
    const cust = won.company ? await Customer.findOne({ tenantId: tenant._id, company: won.company }) : null;
    await S.update(ctx, project.id, {
      status: 'In progress', startDate: day(-6), endDate: day(14), ...(cust ? { customerId: String(cust._id) } : {}),
      mapUrl: 'https://www.google.com/maps?q=11.6643,78.1460',
      scopeNotes: 'Supply and install 16 IP cameras with a 16-channel NVR across the factory floor and office, plus video door phones at both gates. Remote viewing on the owner’s phone, 30 days of recording.',
    });
    await S.setMembers(ctx, project.id, { add: ids(manager, sales, tech, tech2) });
    const t = [
      ['Site survey and camera positions', tech, day(-4), 'done'],
      ['Cable laying – factory floor', tech, day(2), 'doing'],
      ['Mount cameras – office block', tech2, day(5), 'todo'],
      ['Install NVR and set up remote viewing', tech2, day(8), 'todo'],
      ['Customer handover and training', sales, day(13), 'todo'],
    ];
    for (const [title, who, dueDate, status] of t) await S.createTask(ctx, project.id, { title, assigneeId: String(who._id), dueDate, status });
    const svc = cust ? await Service.findOne({ tenantId: tenant._id, customerId: cust._id }) : null;
    if (svc) await S.linkService(ctx, project.id, String(svc._id));
    await recordChat(ctx, { kind: 'project', id: project.id });
    const chat = await Chat.findOne({ tenantId: tenant._id, 'ref.kind': 'project', 'ref.id': project.id });
    await writeHistory(tenant._id, chat, [
      [admin, 4300, 'Project kicked off. Murugan, please share the survey photos here once done.'],
      [tech, 4000, 'Survey finished. 16 positions marked; the office block needs two extra junction boxes.'],
      [manager, 3900, 'Approved. I will add them to the material list.'],
      [tech, 200, 'Cable laying is 60% done on the factory floor. Should finish tomorrow.'],
    ], { [String(sales._id)]: 4000 });
  }

  // 2. From scratch for Green Leaf Hospital, with its ticket and billing linked.
  const hospital = await Customer.findOne({ tenantId: tenant._id, company: 'Green Leaf Hospital' });
  if (hospital) {
    const p = await S.create(ctx, {
      name: 'Green Leaf Hospital – CCTV upgrade', status: 'Planning', customerId: String(hospital._id),
      contact: { name: hospital.name, phone: hospital.phone, email: hospital.email, company: hospital.company },
      siteAddress: hospital.address, startDate: day(3), endDate: day(30), value: 450000 * 100,
      scopeNotes: 'Replace 12 analogue cameras with IP cameras, add 4 cameras in the new wing and an AMC for two years.',
      memberIds: ids(manager, tech),
    });
    for (const [title, who, dueDate] of [['Confirm camera count with the facilities team', manager, day(2)], ['Prepare material list', tech, day(4)]]) {
      await S.createTask(ctx, String(p._id), { title, assigneeId: String(who._id), dueDate });
    }
    const svc = await Service.findOne({ tenantId: tenant._id, customerId: hospital._id });
    if (svc) await S.linkService(ctx, String(p._id), String(svc._id));
    const docs = await BillingDoc.find({ tenantId: tenant._id, customerId: hospital._id }).select('_id');
    for (const d of docs) await S.linkDoc(ctx, String(p._id), String(d._id));
  }
}
