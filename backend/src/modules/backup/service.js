import mongoose from 'mongoose';
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
import { Tenant, FileObject, User, Role } from '../../models/index.js';
import { permissionFilter } from '../../services/access.service.js';
import { audit } from '../../services/audit.service.js';
import { localDate } from '../../services/helpers.js';
import { notify } from '../../services/notification.service.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { ApiError } from '../../utils/errors.js';
import { BackupLog } from './model.js';
import { buildXlsx } from './xlsx.js';

const { EJSON } = mongoose.mongo.BSON;

/** Never in a backup: sign-in sessions, one-time links, device push keys, and the backup log itself. */
const SKIP_MODELS = new Set(['Session', 'OneTimeToken', 'PushSubscription', 'PushDevice', 'BackupLog']);
/** Field names that hold credentials: password hashes, token hashes, secrets, provider tokens. */
const SENSITIVE = /(hash|secret|token)$/i;
const MAX_COLUMNS = 250;

/** Tenant-owned models (those with a tenantId), including feature modules', in a stable order. */
export function backupModels() {
  return Object.values(mongoose.models)
    .filter((m) => m.schema.path('tenantId') && !SKIP_MODELS.has(m.modelName))
    .sort((a, b) => a.collection.collectionName.localeCompare(b.collection.collectionName));
}

/**
 * What feature modules narrow in a backup: their module object's `backupFilters: { Model: async (ctx) => filter }`
 * (modules/index.js). A backup is a copy of every table, so a table whose rows only some people may read (the
 * complaint tickets of the HRMS) is cut down to what the person who downloads it may read. The filters of one
 * model are ANDed to the backup's own. A filter keeps or drops whole rows; a row that may be read except for some fields (a salary cut
 * written into a material issue's own history) is cut down by the module's `backupRedactions: { Model: async (ctx) => (doc) => doc | null }`:
 * the function it returns is applied to every row of that model before it is written (null: nothing to hide from this person).
 * Returns { filter(model), redact(model, doc) }.
 */
async function narrowing(ctx) {
  const { modules } = await import('../index.js'); // lazy: the registry loads this module
  const by = new Map();
  const cut = new Map();
  for (const m of modules) {
    for (const [model, make] of Object.entries(m.backupFilters || {})) by.set(model, [...(by.get(model) || []), await make(ctx)]);
    for (const [model, make] of Object.entries(m.backupRedactions || {})) {
      const fn = await make(ctx);
      if (fn) cut.set(model, [...(cut.get(model) || []), fn]);
    }
  }
  return {
    filter: (model) => ({ tenantId: ctx.tenantId, ...(by.has(model) ? { $and: by.get(model) } : {}) }),
    redact: (model, doc) => (cut.has(model) ? cut.get(model).reduce((d, fn) => fn(d), doc) : doc),
  };
}

/**
 * A backup is the whole company: every branch's rows, everyone's notifications, chats and pay. Someone held to one branch (a role whose
 * scope is Branch) sees only that branch on every screen, and most tables of a backup (people, notifications, chats, counters, the audit
 * log, settings) carry no branch to cut them by, so a branch-held person cannot be given a copy that is both useful and safe: they are
 * refused, and told who can. The Super Admin viewing one branch in the switcher still gets everything (see streamBackup).
 */
export const backupRefusal = (ctx) => (ctx.branchLocked
  ? ApiError.forbidden('A backup holds the records of every branch, so it cannot be given to someone who works in one branch only. Ask your Super Admin to download it.')
  : null);

/** Deep copy without credential fields. */
export function clean(v) {
  if (Array.isArray(v)) return v.map(clean);
  if (!v || typeof v !== 'object' || v instanceof Date || v._bsontype || Buffer.isBuffer(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) if (!SENSITIVE.test(k)) out[k] = clean(x);
  return out;
}

/** One spreadsheet row: nested objects become dotted columns; lists become text. */
export function flatten(doc, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(doc)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v == null) out[key] = '';
    else if (v instanceof Date) out[key] = v.toISOString();
    else if (v._bsontype) out[key] = String(v);
    else if (Buffer.isBuffer(v)) continue;
    else if (Array.isArray(v)) out[key] = v.every((x) => x == null || typeof x !== 'object' || x._bsontype) ? v.map((x) => (x == null ? '' : String(x))).join(', ') : JSON.stringify(v);
    else if (typeof v === 'object') flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

function toSheet(name, rows) {
  const columns = [];
  const seen = new Set();
  for (const r of rows) for (const k of Object.keys(r)) if (!seen.has(k) && columns.length < MAX_COLUMNS) { seen.add(k); columns.push(k); }
  return { name, columns, rows: rows.map((r) => columns.map((c) => r[c])) };
}

const README = (tenant, at, withFiles) => `Backup of ${tenant.name}
Made: ${at.toISOString()}

backup.xlsx        One sheet per table, for reading in Excel, LibreOffice or Google Sheets.
data/<table>.json  An exact copy of each table (MongoDB Extended JSON), for restoring with
                   mongoimport --jsonArray. Deleted records are included (deletedAt is set).
organization.json  Organization settings and plan.
${withFiles ? 'files/             Uploaded photos, voice notes and documents, by purpose.\n' : ''}
Amounts are stored in paise: divide by 100 for rupees. Dates are UTC.
Passwords, sign-in sessions and provider secrets are not included: after a restore,
everyone sets a new password and integrations are connected again.
Complaint tickets are included only as far as the person who made this backup may read them (HR and the
Super Admin, by the company's confidentiality rule); the other tickets, their files and traces are left out.
Salary and pay are included only if the person who made this backup runs payroll or HR, table by table: salary profiles
and bank details, payroll runs, salary slips and bonuses or deductions need the payroll permission, salary advances the
advances permission, and the notices and traces about them the same; a salary cut written into a material issue or a
ticket's history is blanked without the advances permission. The HR tables (employee papers, exits, settlements, assets,
policies, company news and events) are included only if they are HR. Otherwise those tables are there, empty. A backup is never made for someone who works
in one branch only: it holds every branch.
Keep this file private: it holds your customers' personal data.
`;

const running = new Set();

/**
 * Streams the organization's backup ZIP to `res`. Data is read one table at a time; the
 * workbook is assembled from the same pass and added after the tables.
 */
export async function streamBackup(ctx, res, { files = false } = {}) {
  const refusal = backupRefusal(ctx);
  if (refusal) throw refusal;
  const key = String(ctx.tenantId);
  if (running.has(key)) throw new ApiError(429, 'BACKUP_RUNNING', 'A backup is already being prepared. Please wait for it to finish.');
  running.add(key);
  try {
    const { filter: scoped, redact } = await narrowing(ctx);
    const tenant = await Tenant.findById(ctx.tenantId);
    const at = new Date();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${tenant.slug}-backup-${localDate()}${files ? '-with-files' : ''}.zip"`);
    res.setHeader('Cache-Control', 'no-store');

    let failed = null;
    const zip = new Zip((err, chunk, final) => {
      if (err) { failed = err; return; }
      if (!res.destroyed) res.write(chunk);
      if (final) res.end();
    });
    // Wait while the socket's buffer is full. Asked at wait time (not remembered from an earlier
    // write), because the buffer can drain while a table is being read, and a 'drain' that already
    // fired never fires again. A client that goes away ends the wait and stops the backup.
    const drain = async () => {
      if (res.destroyed) throw new Error('Backup download closed by the client');
      if (!res.writableNeedDrain) return;
      await new Promise((resolve) => {
        const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
        res.on('drain', done);
        res.on('close', done);
      });
      if (res.destroyed) throw new Error('Backup download closed by the client');
    };
    const addText = (name, text) => { const f = new ZipDeflate(name, { level: 6 }); zip.add(f); f.push(strToU8(text), true); };

    addText('README.txt', README(tenant, at, files));
    addText('organization.json', EJSON.stringify(clean(tenant.toObject()), null, 2, { relaxed: false }));

    const sheets = [];
    let rows = 0;
    for (const Model of backupModels()) {
      const name = Model.collection.collectionName;
      const entry = new ZipDeflate(`data/${name}.json`, { level: 6 });
      zip.add(entry);
      entry.push(strToU8('['));
      const flat = [];
      let first = true;
      // allBranches: a Super Admin who is viewing one branch in the switcher still gets the whole company (the branch narrowing of the lists must not cut a backup).
      const cursor = Model.find(scoped(Model.modelName)).setOptions({ withDeleted: true, allBranches: true }).sort({ _id: 1 }).lean().cursor();
      for await (const raw of cursor) {
        const doc = redact(Model.modelName, clean(raw));
        entry.push(strToU8(`${first ? '\n' : ',\n'}${EJSON.stringify(doc, { relaxed: false })}`));
        first = false;
        delete doc.tenantId;
        flat.push(flatten(doc));
        await drain();
        if (failed) throw failed;
      }
      entry.push(strToU8(first ? ']' : '\n]'), true);
      rows += flat.length;
      if (flat.length) sheets.push(toSheet(name, flat));
    }

    const xlsx = new ZipPassThrough('backup.xlsx'); // already compressed
    zip.add(xlsx);
    xlsx.push(buildXlsx(sheets), true);
    await drain();

    let fileCount = 0;
    if (files) {
      const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'files' });
      const list = await FileObject.find(scoped('FileObject')).sort({ _id: 1 }).lean();
      for (const f of list) {
        const safe = f.name.replace(/[^\w.\- ]+/g, '_').slice(0, 120);
        const compress = !/^(image|audio|video)\/|application\/(pdf|zip)/.test(f.mime);
        const entry = compress ? new ZipDeflate(`files/${f.purpose}/${f._id}-${safe}`, { level: 6 }) : new ZipPassThrough(`files/${f.purpose}/${f._id}-${safe}`);
        zip.add(entry);
        try {
          for await (const chunk of bucket.openDownloadStream(f.gridId)) { entry.push(chunk); await drain(); }
        } catch {
          // A missing blob should not spoil the whole backup; the entry stays empty.
        }
        entry.push(new Uint8Array(0), true);
        fileCount += 1;
        if (failed) throw failed;
      }
    }
    zip.end();
    if (failed) throw failed;

    await BackupLog.create({ tenantId: ctx.tenantId, by: ctx.userId, byName: ctx.userName, rows, files: files ? fileCount : 0, withFiles: files });
    await audit(ctx, 'backup.download', { entity: 'Tenant', entityId: ctx.tenantId, summary: `Downloaded a backup (${rows} rows${files ? `, ${fileCount} files` : ''})` });
  } finally {
    running.delete(key);
  }
}

/**
 * Month-end reminder: from the 25th of a month to the 5th of the next, that month's backup is
 * due until one is downloaded on or after the 25th.
 */
export function backupDue(today, lastAt) {
  const [y, m, d] = today.split('-').map(Number);
  let month;
  if (d >= 25) month = `${y}-${String(m).padStart(2, '0')}`;
  else if (d <= 5) month = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  else return { due: false, month: null };
  const since = `${month}-25`;
  const done = lastAt && localDate('Asia/Kolkata', new Date(lastAt)) >= since;
  return { due: !done, month };
}

export async function status(ctx) {
  const last = await BackupLog.findOne({ tenantId: ctx.tenantId }).sort({ createdAt: -1 }).lean();
  const { due, month } = backupDue(localDate(), last?.createdAt);
  const refusal = backupRefusal(ctx);
  return {
    allowed: !refusal,
    refusal: refusal ? refusal.message : null,
    last: last ? { at: last.createdAt, by: last.byName, rows: last.rows, files: last.files, withFiles: last.withFiles } : null,
    due,
    month,
    tables: backupModels().map((m) => m.collection.collectionName),
  };
}

const REMINDER_KEY = 'backup.reminder';
const monthLabel = (ym) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * Month-end job: once a month, when that month's backup is due (from the 25th) and nobody has
 * downloaded it yet, every active member who manages the organization's settings gets a bell
 * notification. Remembers the month it reminded for, so each month is reminded once.
 */
export async function remindMonthly(tenantId, now = new Date()) {
  const tenant = await Tenant.findById(tenantId).select('status');
  if (tenant?.status !== 'active') return { sent: 0 };
  const ctx = { tenantId };
  const last = await BackupLog.findOne({ tenantId }).sort({ createdAt: -1 }).select('createdAt').lean();
  const { due, month } = backupDue(localDate('Asia/Kolkata', now), last?.createdAt);
  if (!due) return { sent: 0 };
  const done = await getSetting(ctx, REMINDER_KEY, {});
  if (done.month === month) return { sent: 0 };
  const holders = await User.find({ tenantId, status: 'active', platformRole: { $ne: 'superadmin' }, ...(await permissionFilter(tenantId, 'settings.manage')) }).select('_id roleId branchId').lean();
  // Someone held to one branch is refused a backup (backupRefusal): they are not asked to make one.
  const branchRoles = new Set((await Role.find({ tenantId, _id: { $in: [...new Set(holders.map((u) => String(u.roleId)))] }, scope: 'branch' }).select('_id').lean()).map((r) => String(r._id)));
  const admins = holders.filter((u) => !(u.branchId && branchRoles.has(String(u.roleId))));
  if (!admins.length) return { sent: 0 };
  await setSetting(ctx, REMINDER_KEY, { month, at: now });
  for (const u of admins) {
    await notify(tenantId, u._id, {
      type: 'backup.reminder',
      title: `Time for the ${monthLabel(month)} backup`,
      body: 'Download a backup of all your data and keep it somewhere safe — a pen drive or your own cloud storage.',
      link: '/settings#backup',
    });
  }
  return { sent: admins.length, month };
}
