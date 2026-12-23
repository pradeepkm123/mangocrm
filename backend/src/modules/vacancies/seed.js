import { localDate } from '../../services/helpers.js';
import { Branch } from '../branches/index.js';
import { Vacancy } from './model.js';
import { create } from './service.js';

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * Demo company only: a handful of jobs posted by HR, so the Job Vacancies page has open, on-hold and
 * closed ones across a few branches. Real companies post their own on the page.
 */
export async function seedVacancies({ ctx }) {
  if (await Vacancy.exists({ tenantId: ctx.tenantId })) return;
  const t = localDate('Asia/Kolkata');
  const branches = await Branch.find({ tenantId: ctx.tenantId }).select('_id code').lean();
  const at = (code) => String(branches.find((b) => b.code === code)?._id || '') || null;
  const jobs = [
    {
      title: 'CCTV Installation Technician', department: 'Service', branchId: at('AVD'), type: 'full_time', openings: 3,
      experience: '1–3 years', salary: '₹16,000 – ₹22,000 a month', skills: ['CCTV cameras', 'DVR / NVR setup', 'Cabling', 'Two-wheeler licence'],
      description: 'Install and service CCTV cameras, DVRs and NVRs at customer sites around the branch. You will run cables, fix cameras, set up mobile viewing for the customer and explain how to use it. Travel allowance is paid for site visits.',
      howToApply: 'Tell HR the name of the person you are referring, or send your CV to HR.', closesOn: addDays(t, 20),
    },
    {
      title: 'Sales Executive', department: 'Sales', branchId: at('GDY'), type: 'full_time', openings: 2,
      experience: '0–2 years', salary: '₹15,000 a month + incentives', skills: ['Field sales', 'Tamil', 'English', 'Quotations'],
      description: 'Meet shops, offices and apartments that asked about security systems, show them the right products and send quotations. Follow up every enquiry in the CRM until it is won or lost.',
      howToApply: 'Speak to HR or your branch admin.', closesOn: addDays(t, 30),
    },
    {
      title: 'Accounts Assistant', department: 'Accounts', branchId: null, type: 'full_time', openings: 1,
      experience: '2+ years', salary: '₹20,000 – ₹26,000 a month', skills: ['Tally', 'GST returns', 'Excel'],
      description: 'Enter purchase and sales bills, match customer payments, prepare the monthly GST figures and help the Finance team close the books each month.',
      howToApply: 'Send your CV to HR.', closesOn: addDays(t, 10),
    },
    {
      title: 'Customer Support Executive', department: 'Support', branchId: at('SDP'), type: 'part_time', openings: 1,
      experience: 'Freshers welcome', salary: '₹9,000 a month', skills: ['Phone calls', 'Tamil', 'Hindi'],
      description: 'Answer customer calls, book service visits for the technicians and call customers back to check the work was done well. Afternoon shift, 2 pm to 7 pm.',
      howToApply: 'Tell HR the name of the person you are referring.',
    },
    {
      title: 'Network Engineer Intern', department: 'Service', branchId: null, type: 'internship', openings: 2,
      experience: 'Final-year students', salary: '₹8,000 a month stipend', skills: ['Networking basics', 'IP cameras', 'Routers'],
      description: 'Six months with the service team: set up IP cameras, routers and network video recorders, and learn site surveys. Good interns are offered a full-time job.',
      status: 'on_hold',
    },
    {
      title: 'Store Keeper', department: 'Stores', branchId: at('AVD'), type: 'full_time', openings: 1,
      experience: '1+ year', salary: '₹14,000 a month', skills: ['Stock register', 'Dispatch'],
      description: 'Keep the branch store: receive stock, issue materials to technicians against their jobs and count the stock every month.',
      status: 'closed', closesOn: addDays(t, -15),
    },
  ];
  // Oldest first, so the list (newest first) starts with the technician job.
  for (const job of jobs.reverse()) await create(ctx, job);
}
