/**
 * Fixed lists of the feedback, complaints and grievances area (docs/HRMS_PLAN.md phase H2): what an employee can
 * send, where a ticket can be, the moves between those places, and the limits on it.
 */

import { declareHrPurpose } from './file-purposes.js';

export const KINDS = ['feedback', 'complaint'];

/**
 * What an employee can send (brief 3.1), in the order the form offers them. `kind` is worked out from the
 * category (the employee does not choose it): the Employee Feedback inbox is the feedback ones, Complaints &
 * Grievances the rest. `sensitive` categories are seen by the Super Admin and by the HR officer the Super Admin
 * assigns, not by other HR users (grievance-access.js).
 */
export const CATEGORIES = [
  { key: 'general_feedback', label: 'General feedback', kind: 'feedback', sensitive: false },
  { key: 'improvement_suggestion', label: 'Improvement suggestion', kind: 'feedback', sensitive: false },
  { key: 'workplace_complaint', label: 'Workplace complaint', kind: 'complaint', sensitive: false },
  { key: 'salary_concern', label: 'Salary concern', kind: 'complaint', sensitive: false },
  { key: 'management_concern', label: 'Management concern', kind: 'complaint', sensitive: true },
  { key: 'harassment', label: 'Harassment', kind: 'complaint', sensitive: true },
  { key: 'it_infrastructure', label: 'IT and infrastructure', kind: 'feedback', sensitive: false },
  { key: 'leave_attendance', label: 'Leave and attendance', kind: 'complaint', sensitive: false },
  { key: 'confidential_grievance', label: 'Confidential grievance', kind: 'complaint', sensitive: true },
];
export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
export const categoryOf = (key) => CATEGORIES.find((c) => c.key === key);
export const categoryLabel = (key) => categoryOf(key)?.label || key;
export const KIND_LABEL = { feedback: 'Feedback', complaint: 'Complaint' };

/** "This is about…" (the employee's own words): who must not see the ticket. */
export const CONCERNS = ['none', 'hr', 'super_admin'];
export const CONCERNS_OPTIONS = [
  { key: 'none', label: 'Nothing special', hint: 'HR looks after it.' },
  { key: 'hr', label: 'It is about HR', hint: 'HR cannot see it. Only the Super Admin (and the company’s escalation contact) reads it.' },
  { key: 'super_admin', label: 'It is about the Super Admin', hint: 'The Super Admin cannot see it. HR and the company’s escalation contact read it.' },
];

/** Set by the officer at triage; the first is the lowest. `priorityRank` is stored so a list can be sorted by it. */
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
export const PRIORITY_RANK = { low: 1, medium: 2, high: 3, urgent: 4 };
export const DEFAULT_PRIORITY = 'medium';

/**
 * Where a ticket is. `label` is what HR reads, `employeeLabel` what the employee reads. The seven steps of the
 * tracking page are the first seven; `reopen_requested` is the pending question of reopening one that was closed.
 */
export const STATUSES = [
  { key: 'submitted', label: 'Submitted', employeeLabel: 'Submitted' },
  { key: 'in_review', label: 'In review', employeeLabel: 'Being looked at' },
  { key: 'waiting_employee', label: 'Waiting for the employee', employeeLabel: 'Waiting for your reply' },
  { key: 'resolved', label: 'Resolved', employeeLabel: 'Resolved: please check it' },
  { key: 'acknowledged', label: 'Acknowledged', employeeLabel: 'You accepted the answer' },
  { key: 'closed', label: 'Closed', employeeLabel: 'Closed' },
  { key: 'reopened', label: 'Reopened', employeeLabel: 'Reopened' },
  { key: 'reopen_requested', label: 'Reopening asked for', employeeLabel: 'You asked to reopen it' },
];
export const STATUS_KEYS = STATUSES.map((s) => s.key);
export const statusLabel = (key) => STATUSES.find((s) => s.key === key)?.label || key;
export const employeeStatusLabel = (key) => STATUSES.find((s) => s.key === key)?.employeeLabel || key;
/** The tracking page's steps, in order. */
export const STEPS = ['submitted', 'in_review', 'waiting_employee', 'resolved', 'acknowledged', 'closed', 'reopened'];

/**
 * The only moves a ticket makes: status → the statuses it may go to. Every route that changes a status checks
 * its move here (assertMove), and the route that is allowed to make it is named in MOVES below.
 *  - officers: submitted → in_review (also when they first reply), in_review ⇄ waiting_employee, resolve, close;
 *    a resolved ticket may be taken back to in_review;
 *  - the employee: answers a clarification (waiting_employee → in_review), acknowledges (resolved → acknowledged,
 *    which closes it at once), asks to reopen a resolved or closed ticket (→ reopen_requested);
 *  - HR decides the request: approve (→ reopened), refuse (back to resolved or closed, where it was).
 */
export const TRANSITIONS = {
  submitted: ['in_review', 'closed'],
  in_review: ['waiting_employee', 'resolved', 'closed'],
  waiting_employee: ['in_review', 'resolved', 'closed'],
  resolved: ['in_review', 'acknowledged', 'closed', 'reopen_requested'],
  acknowledged: ['closed'],
  reopen_requested: ['reopened', 'resolved', 'closed'],
  reopened: ['in_review', 'waiting_employee', 'resolved', 'closed'],
  closed: ['reopen_requested'],
};
/** What `POST status` itself may set (the other moves have their own route: they need a text or a reason). */
export const STATUS_SETTABLE = ['in_review', 'waiting_employee'];
/** The route that makes a move to this status, for the message when someone uses the wrong one. */
export const ROUTE_FOR = {
  resolved: 'Resolve it (it needs the resolution text)',
  closed: 'Close it (it needs a reason)',
  acknowledged: 'Only the employee acknowledges the answer',
  reopened: 'Decide the employee’s request to reopen it',
  reopen_requested: 'Only the employee asks to reopen a ticket',
  submitted: 'A ticket does not go back to submitted',
};

/** The statuses in which an employee may add to the ticket, and in which an officer may reply. */
export const EMPLOYEE_CAN_REPLY = ['submitted', 'in_review', 'waiting_employee', 'reopened'];
export const OFFICER_CAN_REPLY = ['submitted', 'in_review', 'waiting_employee', 'resolved', 'reopened', 'reopen_requested'];
export const REOPENABLE = ['resolved', 'closed'];
/** Where an officer may resolve a ticket from, and where an officer may force-close one from. */
export const RESOLVABLE = ['in_review', 'waiting_employee', 'reopened'];
export const CLOSABLE = ['submitted', 'in_review', 'waiting_employee', 'resolved', 'reopened'];

export const LIMITS = {
  subject: 150,
  description: 5000,
  message: 3000,
  resolution: 3000,
  reason: 500,
  reopenReason: 1000,
  files: 5,
  /** Messages (replies and notes together) on one ticket. */
  messages: 300,
  /** How many tickets one person may send in an hour (their own, counted atomically). */
  submitsPerHour: 10,
  windowMs: 60 * 60_000,
  /** How often one ticket may be asked to reopen. */
  reopenRequests: 5,
  exportRows: 5000,
  /** The most tickets the audit history is asked to hide from one viewer. */
  hiddenIds: 5000,
};

/** What a grievance attachment may be: pictures, a PDF, a text file or a Word file. */
export const FILE_MIME = /^(image\/(jpeg|png|webp|gif)|application\/pdf|text\/plain|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/;
/** The purpose of a grievance attachment (confidential: starts with hr.). */
export const FILE_PURPOSE = 'hr.grievance';
declareHrPurpose(FILE_PURPOSE, { area: 'grievance', uploadBy: ['hrms.self', 'hrms.manage'], tightQuota: true });

/** The company's own settings key (services/settings.service.js): `{ escalationUserId }`. */
export const SETTINGS_KEY = 'hrms.grievance';
export const CONFIDENTIAL_TITLE = 'A confidential ticket needs attention';
