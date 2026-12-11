import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { localDate, assertTenantUser } from '../../services/helpers.js';
import { currentBranchId } from '../../utils/tenantContext.js';
import { Branch } from '../branches/index.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { HrProfile } from '../hr/models.js';
import { assertOpen } from '../hr/calendar.js';
import { Holiday } from './model.js';

const changed = (ctx) => {
  emitToTenant(ctx.tenantId, 'changed', { entity: 'holidays' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'attendance' }); // office holidays shape the register
};
const today = () => localDate('Asia/Kolkata');

/**
 * A year's days. While a branch is picked in the topbar switcher only that branch's days and the
 * all-branch days are listed. `next` is the next office holiday for the caller (all-branch days
 * plus their own branch's).
 */
export async function list(ctx, { year } = {}) {
  const t = today();
  const y = year || Number(t.slice(0, 4));
  const picked = currentBranchId();
  const items = await Holiday.find({
    tenantId: ctx.tenantId, date: { $gte: `${y}-01-01`, $lte: `${y}-12-31` },
    ...(picked ? { branchId: { $in: [picked, null] } } : {}),
  }).sort({ date: 1, name: 1 });
  const mine = picked || ctx.homeBranchId || null;
  const next = await Holiday.findOne({ tenantId: ctx.tenantId, isHoliday: true, date: { $gte: t }, branchId: { $in: mine ? [mine, null] : [null] } }).sort({ date: 1 });
  return { year: y, today: t, items, next };
}

async function checkBranch(ctx, branchId) {
  if (!branchId) return null;
  const b = await Branch.findOne({ tenantId: ctx.tenantId, _id: assertId(branchId) }).select('_id name');
  if (!b) throw ApiError.badRequest('Choose one of your branches');
  return b;
}

async function checkDuplicate(ctx, { date, name, branchId }, exceptId) {
  const f = { tenantId: ctx.tenantId, date, branchId: branchId || null, name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
  if (exceptId) f._id = { $ne: exceptId };
  if (await Holiday.exists(f)) throw ApiError.conflict(`${name} is already on ${date}`);
}

export async function create(ctx, input) {
  const branch = await checkBranch(ctx, input.branchId);
  input = { ...input, branchId: branch?._id || null };
  await checkDuplicate(ctx, input);
  if (input.isHoliday) await assertOpen(ctx, [input.date.slice(0, 7)]);
  const h = await Holiday.create({ ...input, tenantId: ctx.tenantId, createdBy: ctx.userId });
  await audit(ctx, 'holidays.create', { entity: 'Holiday', entityId: h._id, summary: `Added ${h.name} on ${h.date}${h.isHoliday ? ' (office holiday)' : ''}${branch ? ` for ${branch.name}` : ''}` });
  changed(ctx);
  return h;
}

async function find(ctx, id) {
  const h = await Holiday.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!h) throw ApiError.notFound('Holiday not found');
  return h;
}

export async function update(ctx, id, input) {
  const h = await find(ctx, id);
  const branch = await checkBranch(ctx, input.branchId);
  input = { ...input, branchId: branch?._id || null };
  await checkDuplicate(ctx, input, h._id);
  if (h.isHoliday || input.isHoliday) await assertOpen(ctx, [h.date.slice(0, 7), input.date.slice(0, 7)]);
  const before = { date: h.date, name: h.name, isHoliday: h.isHoliday, branchId: h.branchId };
  // A new date (or a holiday turned on) gets a fresh greeting and reminder.
  if (input.date !== h.date) { h.wishSentAt = null; h.reminderSentAt = null; }
  if (input.isHoliday && !h.isHoliday) h.reminderSentAt = null;
  Object.assign(h, { emoji: undefined, greeting: undefined }, input);
  await h.save();
  await audit(ctx, 'holidays.update', { entity: 'Holiday', entityId: h._id, summary: `Updated ${h.name} (${h.date})`, changes: { before, after: { date: h.date, name: h.name, isHoliday: h.isHoliday, branchId: h.branchId } } });
  changed(ctx);
  return h;
}

export async function remove(ctx, id) {
  const h = await find(ctx, id);
  if (h.isHoliday) await assertOpen(ctx, [h.date.slice(0, 7)]);
  h.deletedAt = new Date(); h.deletedBy = ctx.userId;
  await h.save();
  await audit(ctx, 'holidays.delete', { entity: 'Holiday', entityId: h._id, summary: `Removed ${h.name} (${h.date})` });
  changed(ctx);
}

/** Copy one year's list into the next, shifting dates by a year (skips names already present). */
export async function copyYear(ctx, { from, to }) {
  if (to !== from + 1) throw ApiError.badRequest('Copy into the following year only');
  const src = await Holiday.find({ tenantId: ctx.tenantId, date: { $gte: `${from}-01-01`, $lte: `${from}-12-31` } });
  const existing = await Holiday.find({ tenantId: ctx.tenantId, date: { $gte: `${to}-01-01`, $lte: `${to}-12-31` } }).select('name');
  const have = new Set(existing.map((h) => h.name.toLowerCase()));
  // Festivals that follow the lunar calendar move every year — check the copied dates.
  const docs = src.filter((h) => !have.has(h.name.toLowerCase()) && h.date.slice(5) !== '02-29').map((h) => ({
    tenantId: ctx.tenantId, date: `${to}-${h.date.slice(5)}`, name: h.name, kind: h.kind, isHoliday: h.isHoliday, greeting: h.greeting, emoji: h.emoji, branchId: h.branchId || null, createdBy: ctx.userId,
  }));
  if (docs.length) await Holiday.insertMany(docs);
  await audit(ctx, 'holidays.copy', { entity: 'Holiday', summary: `Copied ${docs.length} day(s) from ${from} to ${to}` });
  changed(ctx);
  return { copied: docs.length };
}

// ---------- Birthdays (date of birth lives on the HR profile) ----------
const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** The day a birthday falls on in `year`: 29 February is kept on 28 February outside leap years. */
export const birthdayOn = (year, dob) => `${year}-${dob.slice(5) === '02-29' && !leap(year) ? '02-28' : dob.slice(5)}`;

/** Birthdays today and in the next 30 days. Only day and month are shared, never the year. */
export async function birthdays(ctx) {
  const t = today();
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active' }).select('name title');
  const profiles = await HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: users.map((u) => u._id) }, dob: { $exists: true, $ne: null } }).select('userId dob');
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const y = Number(t.slice(0, 4));
  const upcoming = [];
  for (const p of profiles) {
    const u = byId.get(String(p.userId));
    if (!u || !p.dob) continue;
    let next = birthdayOn(y, p.dob);
    if (next < t) next = birthdayOn(y + 1, p.dob);
    const inDays = Math.round((Date.parse(`${next}T00:00:00Z`) - Date.parse(`${t}T00:00:00Z`)) / 864e5);
    if (inDays <= 30) upcoming.push({ user: { id: String(u._id), name: u.name, title: u.title }, date: next, inDays, me: String(u._id) === String(ctx.userId) });
  }
  upcoming.sort((a, b) => a.inDays - b.inDays || a.user.name.localeCompare(b.user.name));
  return { today: t, todayList: upcoming.filter((b) => b.inDays === 0), upcoming: upcoming.filter((b) => b.inDays > 0) };
}

export async function myDob(ctx) {
  const p = await HrProfile.findOne({ tenantId: ctx.tenantId, userId: ctx.userId }).select('dob');
  return { dob: p?.dob || null };
}

export async function setDob(ctx, userId, dob) {
  const user = await assertTenantUser(ctx, userId, 'Person');
  if (dob && dob > today()) throw ApiError.badRequest('Date of birth cannot be in the future');
  if (dob && dob < '1900-01-01') throw ApiError.badRequest('Enter a real date of birth');
  await HrProfile.findOneAndUpdate(
    { tenantId: ctx.tenantId, userId: user._id },
    dob ? { $set: { dob, updatedBy: ctx.userId } } : { $unset: { dob: 1 }, $set: { updatedBy: ctx.userId } },
    { upsert: true, setDefaultsOnInsert: true },
  );
  await audit(ctx, 'holidays.dob', { entity: 'HrProfile', summary: `${String(user._id) === String(ctx.userId) ? 'Updated own' : `Updated ${user.name}'s`} date of birth` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'holidays' });
  return { dob: dob || null };
}
