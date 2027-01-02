import { z } from 'zod';
import { REPORT_LIMITS } from './reports-catalog.js';

/**
 * The query of a report. Every filter arrives as a short text (no NUL character, no list, no object) and is checked a
 * second time against the filters of the report it is sent to (reports-common.js `parseFilters`), because the allowed
 * values and the filters a report takes are the report's own. A filter the report does not take is ignored.
 */

/** A filter value: short text without a NUL character (which a database pattern or a header could not carry). An empty one means "not given". */
const text = z.string().max(REPORT_LIMITS.filterText, 'That value is too long').refine((s) => !s.includes('\u0000'), 'That value is not allowed').optional();

/** Every filter key any report takes. */
export const FILTER_KEYS = [
  'from', 'to', 'branchId', 'status', 'category', 'state', 'type', 'priority', 'condition', 'kind', 'item', 'by', 'who', 'paid', 'finance', 'overdue', 'unassigned',
  'reopen', 'age', 'within', 'announcementId', 'approverId', 'held', 'notAcknowledged',
];

const paging = {
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(REPORT_LIMITS.pageMax).optional(),
};

export const runQuery = z.object({ ...Object.fromEntries(FILTER_KEYS.map((k) => [k, text])), ...paging });
export const exportQuery = z.object(Object.fromEntries(FILTER_KEYS.map((k) => [k, text])));
