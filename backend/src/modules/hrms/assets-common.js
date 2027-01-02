import mongoose from 'mongoose';
import { FileObject } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { logger } from '../../utils/logger.js';
import { audit } from '../../services/audit.service.js';
import { assertFiles, readFileBuffer } from '../../services/files.service.js';
import { Branch } from '../branches/index.js';
import { HrProfile } from '../hr/models.js';
import { sid, peopleNamed, managerIds } from './common.js';
import { tellMany } from './audience.js';
import { employeeOf } from './documents.js';
import { Asset, AssetAssignment, AssetEvent } from './assets-models.js';
import { EVENT_ACTIONS, ASSET_PURPOSE, IMAGE_MIME, LIMITS, categoryLabel } from './assets-catalog.js';

/** Small pieces the assets files share: finding things, the movement history, claiming uploaded files, telling HR. */

export const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin';
export { peopleNamed, sid };

/** A serial number as it is compared: no spaces, lower case ("SN 123 A" and "sn123a" are one serial). */
export const serialKey = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();

/** How an asset reads in a list: its own name, else brand and model, else its category. */
export const displayName = (a) => a.name || [a.brand, a.model].filter(Boolean).join(' ') || categoryLabel(a.category);

export async function findAsset(ctx, id) {
  const a = await Asset.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)) });
  if (!a) throw ApiError.notFound('Asset not found');
  return a;
}

export async function findAssignment(ctx, id) {
  const a = await AssetAssignment.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)) });
  if (!a) throw ApiError.notFound('Assignment not found');
  return a;
}

/** An active employee of the company (never a partner login, never another company's person); 404 when there is none, 400 when they are not active. */
export async function activeEmployee(ctx, userId) {
  const u = await employeeOf(ctx, userId);
  if (u.status !== 'active') throw ApiError.badRequest(`${u.name} is not an active employee. Choose someone who is.`);
  return u;
}

/**
 * One entry of an asset's movement history AND one audit entry, together: every state change writes both.
 * `by` is the person at the keyboard, `userId` the employee it concerns. A failing write is logged and never
 * stops the change that was already made (the audit log works the same way).
 */
export async function recordEvent(ctx, asset, type, { userId = null, assignmentId = null, details, summary, changes, at = new Date() } = {}) {
  const text = summary || `${type.replace(/_/g, ' ')} ${asset.assetTag}`;
  try {
    await AssetEvent.create({
      tenantId: ctx.tenantId, assetId: asset._id, type, at, by: ctx.userId, userId, assignmentId, details, summary: text.slice(0, 300), sample: Boolean(asset.sample),
    });
  } catch (err) {
    logger.error({ err, type, asset: asset.assetTag }, 'asset history entry not written');
  }
  await audit(ctx, `hrms.asset.${EVENT_ACTIONS[type]}`, { entity: 'Asset', entityId: asset._id, summary: text, changes });
}

// ---------- Names for responses ----------

/** The people, their employee codes and the branches a response needs, loaded together. */
export async function lookups(ctx, { userIds = [], branchIds = [] } = {}) {
  const [people, profiles, branches] = await Promise.all([
    peopleNamed(ctx.tenantId, userIds),
    userIds.length ? HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: userIds.filter(Boolean) } }).select('userId employeeCode').lean() : [],
    branchIds.filter(Boolean).length ? Branch.find({ tenantId: ctx.tenantId, _id: { $in: branchIds.filter(Boolean) } }).select('name').setOptions({ withDeleted: true }).lean() : [],
  ]);
  const codes = new Map(profiles.map((p) => [String(p.userId), p.employeeCode || null]));
  const names = new Map(branches.map((b) => [String(b._id), b.name]));
  return {
    person: (id) => {
      const p = id ? people.get(String(id)) : null;
      return p ? { id: p.id, name: p.name, title: p.title, employeeCode: codes.get(p.id) || null } : null;
    },
    branch: (id) => (id ? { id: String(id), name: names.get(String(id)) || null } : null),
  };
}

// ---------- Uploaded files ----------

/** The first bytes of a PDF or a picture tell what it really is: a scan is checked against its declared type. */
const SIGNATURES = {
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

/**
 * Takes uploaded files (purpose exactly hr.asset) for a record: the caller's own uploads, of the allowed types,
 * not on any record yet. Each is claimed with one atomic update (`ref.id` still empty), so a file cannot be put
 * on two records, and the ones THIS call took are put back if the claim is short (never another request's). `verify`
 * also reads the bytes of each (a scan, not a photograph).
 */
export async function claimFiles(ctx, ids, ref, { max = LIMITS.photos, mimes = IMAGE_MIME, what = 'photograph', verify = false } = {}) {
  const wanted = [...new Set((ids || []).map(String))];
  if (!wanted.length) return [];
  if (wanted.length > max) throw ApiError.badRequest(`Attach up to ${max} ${what}s`);
  const files = await assertFiles(ctx, wanted, { purpose: ASSET_PURPOSE, ownOnly: true });
  for (const f of files) {
    if (f.purpose !== ASSET_PURPOSE) throw ApiError.badRequest(`${f.name} was not uploaded for assets: upload it with the purpose ${ASSET_PURPOSE}`);
    if (!mimes.includes(f.mime)) throw ApiError.badRequest(`${f.name} must be ${mimes.includes('application/pdf') ? 'a PDF or a picture' : 'a picture'} (JPEG, PNG or WebP)`);
    if (f.ref?.id) throw ApiError.badRequest(`${f.name} is already attached to a record: upload it again`);
    if (verify) {
      const { buffer } = await readFileBuffer(ctx, String(f._id));
      if (!SIGNATURES[f.mime]?.(buffer)) throw ApiError.badRequest(`${f.name} is not what its type says. Upload a real PDF or picture.`);
    }
  }
  // One atomic update per file, and only what THIS call took is put back if one is short: two requests for the same file and the same
  // record (a double click) would otherwise each "put back" the other's claim and leave the winner's file attached to nothing.
  const taken = [];
  for (const id of wanted) {
    const res = await FileObject.updateOne({ tenantId: ctx.tenantId, _id: new mongoose.Types.ObjectId(id), ownerId: ctx.userId, 'ref.id': null }, { $set: { ref } });
    if (res.modifiedCount !== 1) {
      await releaseFiles(ctx, taken, ref);
      throw ApiError.badRequest('One of the files is already attached to a record: upload it again');
    }
    taken.push(id);
  }
  return wanted;
}

/** Puts claimed files back (a step after the claim failed). */
export const releaseFiles = (ctx, ids, ref) => (ids?.length
  ? FileObject.updateMany({ tenantId: ctx.tenantId, _id: { $in: ids.map((i) => new mongoose.Types.ObjectId(String(i))) }, 'ref.id': ref.id }, { $unset: { ref: 1 } }).catch(() => {})
  : Promise.resolve());

/** File metadata for a detail page: the id (to open it through the audited opener), the name and the type. Never a link. */
export async function fileMeta(ctx, ids) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!list.length) return [];
  const rows = await FileObject.find({ tenantId: ctx.tenantId, _id: { $in: list } }).select('name mime size createdAt').lean();
  const by = new Map(rows.map((f) => [String(f._id), { id: String(f._id), name: f.name, mime: f.mime, size: f.size, createdAt: f.createdAt }]));
  return list.map((i) => by.get(i)).filter(Boolean);
}

// ---------- Telling HR ----------

// Everyone who holds hrms.manage (HR and the Super Admin) and is an active employee: the only people an asset notification goes to (common.js).
export { managerIds };

/** A notification to HR (never to the employee: they have no asset page and are told nothing about assets). Returns how many were told. */
export async function tellManagers(ctx, notice, { except } = {}) {
  const ids = (await managerIds(ctx.tenantId)).filter((id) => id !== String(except || ''));
  return tellMany(ctx.tenantId, ids, notice);
}

/** Free-text names (accessories, damaged parts), trimmed, each once (ignoring case), empty ones dropped. */
export function cleanNames(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const t = String(raw).replace(/\s+/g, ' ').trim();
    if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
  }
  return out;
}
