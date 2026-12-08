import { z } from 'zod';
import { LEAD_STAGES, LEAD_PRIORITIES } from '../../config/permissions.js';
import { fields } from '../../validators/index.js';
import { CALL_STATUSES, DIRECTIONS, ITEM_STATUSES, TRACK_OPTIONS } from './model.js';

const { id, optId, str, optStr, ymd, phone } = fields;
const DAY = 864e5;

export const ingest = z.object({
  deviceModel: optStr(80), // e.g. "Redmi Note 12", once per upload
  calls: z.array(z.object({
    number: z.string().trim().min(1).max(32),
    direction: z.enum(DIRECTIONS),
    startedAt: z.coerce.date(),
    durationSec: z.coerce.number().int().min(0).max(86400).default(0),
    name: optStr(120),
    simSlot: z.coerce.number().int().min(1).max(4).nullish(), // 1 = first SIM slot
    simLabel: optStr(40), // SIM name as the phone shows it, e.g. "Jio" or "SIM 2"
  })).min(1).max(500),
});

export const device = z.object({ name: str(80).min(1, 'Give the phone a name'), userId: optId, deviceModel: optStr(80) });
export const track = z.object({ track: z.enum(TRACK_OPTIONS, { message: 'Choose All SIMs, SIM 1 or SIM 2' }) });

export const manual = z.object({
  phone,
  direction: z.enum(DIRECTIONS),
  startedAt: z.coerce.date().refine((d) => d.getTime() <= Date.now() + 5 * 60_000, 'The call cannot be in the future'),
  durationSec: z.coerce.number().int().min(0).max(86400).default(0),
  contactName: optStr(120),
  note: optStr(500),
});

export const accept = z.object({
  firstName: str(80).min(1, 'Name is required'), lastName: optStr(80), company: optStr(140), interest: optStr(140),
  location: optStr(200), source: optStr(60), note: optStr(2000),
});
export const ignore = z.object({ reason: str(120).min(1, 'Choose a reason'), note: optStr(300) });
export const decide = z.object({ approve: z.boolean(), note: optStr(300) });

export const settings = z.object({
  minCallMinutes: z.coerce.number().min(0).max(60).optional(),
  reasons: z.array(str(120).min(1)).max(30).optional(),
  incomingCalls: z.boolean().optional(),
  outgoingCalls: z.boolean().optional(),
  missedCalls: z.boolean().optional(),
});

const reportQ = z.object({ from: ymd, to: ymd, userId: id.optional() })
  .refine((v) => v.from <= v.to, { message: 'From must be on or before To', path: ['to'] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / DAY <= 366, { message: 'Choose at most one year', path: ['to'] });

export const q = {
  list: z.object({
    status: z.enum([...CALL_STATUSES, 'all']).optional(), direction: z.enum(DIRECTIONS).optional(), userId: id.optional(), q: optStr(60),
    from: ymd.optional(), to: ymd.optional(), page: z.coerce.number().optional(), limit: z.coerce.number().optional(),
  }),
  counts: z.object({ userId: id.optional() }),
  report: reportQ,
};

const listFilter = z.object({
  stage: z.array(z.enum(LEAD_STAGES)).max(LEAD_STAGES.length).optional(), priority: z.enum(LEAD_PRIORITIES).optional(), source: optStr(60),
  assigneeId: id.optional(), followUpDue: z.boolean().optional(), withPhone: z.boolean().optional(), q: optStr(100),
});

export const lists = {
  create: z.object({
    name: str(120).min(1, 'Name the list'), description: optStr(500), assigneeId: id,
    leadIds: z.array(id).max(1000).optional(), filter: listFilter.optional(), limit: z.coerce.number().int().min(1).max(1000).optional(),
  }).refine((v) => v.leadIds?.length || v.filter, { message: 'Choose leads or filters', path: ['leadIds'] }),
  update: z.object({ name: str(120).min(1).optional(), description: optStr(500), assigneeId: id.optional() }),
  add: z.object({ leadIds: z.array(id).max(1000).optional(), filter: listFilter.optional(), limit: z.coerce.number().int().min(1).max(1000).optional() })
    .refine((v) => v.leadIds?.length || v.filter, { message: 'Choose leads or filters', path: ['leadIds'] }),
  item: z.object({ status: z.enum(ITEM_STATUSES), note: optStr(500) }),
  preview: listFilter,
};
