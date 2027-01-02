import { AuditLog } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { toCsv } from '../../services/helpers.js';
import { parsePaging, pageMeta } from '../../utils/query.js';
import { today } from './common.js';
import { REPORT_LIMITS, REPORT_ACTIONS, REPORT_ENTITY } from './reports-catalog.js';
import { parseFilters, describeFilters, appliedFilters, timeSafe } from './reports-common.js';
import * as People from './reports-people.js';
import * as Exit from './reports-exit.js';
import * as Assets from './reports-assets.js';

/**
 * The HR reports (docs/HRMS_PLAN.md H7, docs/modules/hrms.md "Phase H7"): one catalogue, one way to run a report, one way to
 * export it. HR and the Super Admin only (hrms.manage). Every figure is worked out from the company's own records when the
 * report runs; nothing is stored, nothing typed. A report is built from the phase's own filter, so it never shows what the
 * phase's own list hides.
 *
 * A report is `{ key, title, counts, filters, columns(f), run(ctx, filters, { skip, limit }) }` and `run` answers
 * `{ rows, total, totals, notes, truncated }`. The twelfth report, the asset book value, is an ESTIMATE and says so in its
 * title, its column headings and the name of its file.
 */

export const REPORTS = [
  People.employeeDocuments, People.announcements, People.feedback, People.grievances,
  Exit.resignations, Exit.exitClearance, Exit.settlements,
  Assets.assetInventory, Assets.employeeAssets, Assets.assetDamage, Assets.assetWarranty, Assets.assetBookValue,
];

/** The report a key names, or 404. */
export function findReport(key) {
  const def = REPORTS.find((r) => r.key === String(key));
  if (!def) throw ApiError.notFound('Report not found');
  return def;
}

const columnsOf = (def, filters) => def.columns(filters).map(({ key, label, type }) => ({ key, label, type: type || 'text' }));

/** The catalogue: what each report counts, the filters it takes and whether it may be exported. */
export function catalogue() {
  return {
    reports: REPORTS.map((d) => ({
      key: d.key, title: d.title, counts: d.counts, filters: describeFilters(d), columns: columnsOf(d, {}), exportable: true, estimate: Boolean(d.estimate),
      notice: d.notice || null, recordsEachLook: Boolean(d.audited),
    })),
    limits: { pageSize: REPORT_LIMITS.pageMax, exportRows: REPORT_LIMITS.exportRows, readRows: REPORT_LIMITS.readRows },
    note: `A report reads at most ${REPORT_LIMITS.readRows} records and a CSV holds at most ${REPORT_LIMITS.exportRows} rows: past that the answer says so (truncated) and asks for narrower filters. Every export is recorded before the file is given.`,
  };
}

/**
 * An entry that must exist BEFORE the answer is given: the report key and the filters (ids, days and fixed words), the
 * row count of an export (not for the ticket reports: a count of tickets the exporter may read would tell the people who
 * read the entry, who may not read the same tickets, that some exist), never a figure, a name or a word of the data. If it
 * cannot be written the answer is refused (503).
 */
async function auditFirst(ctx, action, def, filters, extra = {}) {
  try {
    await AuditLog.create({
      tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action, entity: REPORT_ENTITY,
      summary: `${action === REPORT_ACTIONS.export ? 'Exported' : 'Opened'} the report ${def.key}`,
      changes: { report: def.key, filters: appliedFilters(ctx, filters), ...extra }, ip: ctx.ip,
    });
  } catch (err) {
    logger.error({ err, action }, 'report refused: the audit entry could not be written');
    throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'The report was not given because the look could not be recorded. Try again.');
  }
}

/** One page of a report, with its server-computed totals and the filters as applied. */
export async function runReport(ctx, key, query = {}) {
  const def = findReport(key);
  const filters = parseFilters(def, query);
  const paging = parsePaging({ page: query.page, limit: query.limit }, { maxLimit: REPORT_LIMITS.pageMax, defaultLimit: 25 });
  if (def.audited) await auditFirst(ctx, REPORT_ACTIONS.view, def, filters, { page: paging.page });
  const out = await timeSafe(() => def.run(ctx, filters, { skip: paging.skip, limit: paging.limit }));
  return {
    data: {
      report: { key: def.key, title: def.title, estimate: Boolean(def.estimate), notice: def.notice || null },
      filters: appliedFilters(ctx, filters), columns: columnsOf(def, filters), rows: out.rows, totals: out.totals, notes: out.notes || [], truncated: Boolean(out.truncated),
      // The number of records the answer was counted from when it was cut short (a report may have a smaller cap of its own): the page says it in words.
      cap: out.cap ?? REPORT_LIMITS.readRows, today: today(),
    },
    meta: pageMeta(out.total, paging),
  };
}

/** One cell of a CSV: a typed value as the file shows it (the formula guard is in `toCsv`, which every text cell goes through). */
function cell(column, v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.join('; ');
  if (column.type === 'bool') return v ? 'Yes' : 'No';
  if (column.type === 'number') return typeof v === 'number' ? v : String(v);
  return typeof v === 'number' ? v : String(v);
}

/**
 * The report as a CSV file (UTF-8 with a byte-order mark, so that a spreadsheet opens the accented names right). At most
 * `exportRows` rows: a longer report is cut and says so. The export is recorded BEFORE the file is given.
 */
export async function exportReport(ctx, key, query = {}) {
  const def = findReport(key);
  const filters = parseFilters(def, query);
  const cap = REPORT_LIMITS.exportRows;
  const out = await timeSafe(() => def.run(ctx, filters, { skip: 0, limit: cap + 1 }));
  const truncated = out.rows.length > cap || Boolean(out.truncated);
  const shown = out.rows.slice(0, cap);
  await auditFirst(ctx, REPORT_ACTIONS.export, def, filters, { ...(def.noRowCountInAudit ? {} : { rows: shown.length }), truncated });
  const columns = def.columns(filters);
  const body = toCsv(shown, columns.map((c) => ({ label: c.label, get: (r) => cell(c, r[c.key]) })));
  return {
    name: `hr-report-${def.key.replace(/_/g, '-')}${def.estimate ? '-ESTIMATE' : ''}-${today()}.csv`,
    body: `\uFEFF${body}`, rows: shown.length, truncated,
  };
}
