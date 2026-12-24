import { localDate } from '../../services/helpers.js';
import { Branch } from '../branches/index.js';
import { Objective, KnowledgeDoc } from './models.js';
import { actualOf } from './measure.js';
import { create } from './service.js';
import { createDoc } from './knowledge.js';

const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n) => String(n).padStart(2, '0');
/** Rounded up to a tidy figure (₹50,000 steps for money, whole numbers for counts). */
const tidyUp = (v, step) => Math.max(step, Math.ceil(v / step) * step);

/**
 * Demo company only: this month's objectives (set the way a manager would, a little above last
 * month's actual figures, so the progress shown is the demo records' own) and a few company
 * documents for the knowledge centre. Real companies set their own.
 */
export async function seedObjectives({ ctx, salesPerson }) {
  if (!(await Objective.exists({ tenantId: ctx.tenantId }))) {
    const today = localDate('Asia/Kolkata');
    const [y, m] = today.split('-').map(Number);
    const from = `${today.slice(0, 8)}01`;
    const to = `${today.slice(0, 8)}${pad(lastDay(y, m))}`;
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    const last = { from: `${py}-${pad(pm)}-01`, to: `${py}-${pad(pm)}-${pad(lastDay(py, pm))}` };
    const before = (measure, extra = {}) => actualOf({ tenantId: ctx.tenantId, measure, scope: 'company', ...last, ...extra }).then((r) => r.value);
    const [sales, collected, won] = await Promise.all([before('sales'), before('collections'), before('won_leads')]);
    const branch = await Branch.findOne({ tenantId: ctx.tenantId, active: { $ne: false } }).sort({ createdAt: 1 }).select('_id name').lean();
    const month = new Date(`${from}T12:00:00+05:30`).toLocaleDateString('en-IN', { month: 'long', timeZone: 'Asia/Kolkata' });
    const list = [
      { title: `${month} sales`, measure: 'sales', target: tidyUp((sales * 1.1) / 100, 50000), note: 'Ten percent above last month’s invoices.' },
      { title: `${month} collections`, measure: 'collections', target: tidyUp((collected * 1.1) / 100, 50000) },
      ...(branch ? [{ title: `${branch.name}: enquiries won`, measure: 'won_leads', target: tidyUp(won * 0.6, 1) + 2, scope: 'branch', branchId: String(branch._id) }] : []),
      ...(salesPerson ? [{ title: `New customers — ${salesPerson.name}`, measure: 'new_customers', target: 5, scope: 'person', userId: String(salesPerson._id) }] : []),
      { title: 'Site surveys done', measure: 'custom', target: 30, unit: 'surveys', note: 'Updated by the service head every Friday.' },
    ];
    for (const o of list) {
      const made = await create(ctx, { scope: 'company', from, to, ...o });
      if (o.measure === 'custom') await Objective.updateOne({ tenantId: ctx.tenantId, _id: made.id }, { $set: { manual: 12 } });
    }
  }
  if (!(await KnowledgeDoc.exists({ tenantId: ctx.tenantId }))) {
    for (const d of DOCS) await createDoc(ctx, d);
  }
}

const DOCS = [
  {
    title: 'Returns and refunds',
    tags: ['policy', 'customers'],
    body: [
      'A customer may return a product within 7 days of delivery, unused, in its box, with the invoice. Opened cameras and DVRs are checked by an engineer before the return is accepted.',
      'Refunds go back the way the customer paid (UPI, card or bank transfer) within 5 working days of the return being accepted. Cash payments are refunded by bank transfer.',
      'Installation and cabling charges are not refunded once the work is done. Cables cut to length cannot be returned.',
    ].join('\n\n'),
  },
  {
    title: 'Warranty claims',
    tags: ['service', 'warranty'],
    body: [
      'Cameras, DVRs and NVRs carry the maker’s warranty from the invoice date: usually 2 years for cameras and 1 year for recorders and power supplies. Hard disks carry their own maker’s warranty.',
      'To claim, open a service ticket with the serial number and the invoice number. The engineer checks the unit on site; a faulty unit is sent to the maker and a stand-by unit is fitted where one is in stock.',
      'Damage from lightning, water, wrong power supply or a third party’s work is not covered. The engineer explains this to the customer and gives a quotation for the repair.',
    ].join('\n\n'),
  },
  {
    title: 'Site visit booking',
    tags: ['sales', 'service'],
    body: [
      'A site visit is booked at least 24 hours ahead and confirmed with the customer by phone on the morning of the visit.',
      'The engineer takes the measuring tape, a sample camera and the tablet with the quotation app. Photos of each camera point are added to the enquiry the same day.',
      'If the customer is not there at the booked time, the engineer waits 15 minutes, calls once, and then notes the missed visit on the enquiry.',
    ].join('\n\n'),
  },
  {
    title: 'Discount approval rules',
    tags: ['sales', 'pricing'],
    body: [
      'Sales staff may give up to 5 percent off the list price on their own. From 5 to 10 percent needs the branch admin’s approval; above 10 percent needs the Super Admin’s.',
      'Dealer prices apply only to customers marked as dealers. A discount is never given on installation charges or annual maintenance contracts.',
    ].join('\n\n'),
  },
  {
    title: 'Installation checklist',
    tags: ['service', 'how-to'],
    body: [
      'Before leaving the site: every camera shows on the recorder, the recording is set to overwrite, the date and time are right, and mobile viewing works on the customer’s phone.',
      'Show the customer how to play back a recording and how to download a clip. Write the recorder’s password on the warranty card and hand it to the customer, never on the device.',
      'Take a photo of the recorder screen with all cameras and attach it to the job as proof of work.',
    ].join('\n\n'),
  },
];
