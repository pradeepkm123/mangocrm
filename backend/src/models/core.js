import mongoose from 'mongoose';
import { applyCommon } from './plugins.js';
import { PLANS, PERM_VERSION } from '../config/permissions.js';
import { signedUrl } from '../utils/fileUrl.js';
import { currentPartner } from '../utils/tenantContext.js';
import { panDisagreement } from '../utils/identity-patterns.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

// ---------- Tenant (organization) ----------
const tenantSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
  status: { type: String, enum: ['active', 'suspended', 'deletion_requested'], default: 'active' },
  // Set when a Super Admin deletes the organization: logins stop at once and the data is purged
  // after 30 days, unless the platform owner restores it first (see modules/data).
  deletionRequestedAt: Date,
  deletionRequestedBy: { type: ObjectId, ref: 'User' },
  plan: { type: String, enum: Object.keys(PLANS), default: 'trial' },
  settings: {
    currency: { type: String, default: 'INR' },
    timezone: { type: String, default: 'Asia/Kolkata' },
    gstin: { type: String, trim: true, maxlength: 15, validate: { validator(v) { return !panDisagreement(this.settings?.pan, v); }, message: 'The GSTIN does not match the PAN saved with it' } },
    legalName: { type: String, trim: true },
    address: { type: String, trim: true },
    state: { type: String, trim: true }, // place of business, used for intra/inter-state GST
    phone: String,
    email: String,
    invoiceTerms: String,
    // What a tax invoice and a ledger print about the company besides the above (utils/identity-patterns.js gives the shapes; the
    // Settings screen's validator checks them). All optional: a paper prints only what is saved. The PAN must be the one inside the GSTIN.
    pincode: { type: String, trim: true, maxlength: 6 },
    altPhone: { type: String, trim: true, maxlength: 20 },
    pan: { type: String, trim: true, uppercase: true, maxlength: 10, validate: { validator(v) { return !panDisagreement(v, this.settings?.gstin); }, message: 'The PAN does not match the GSTIN' } },
    cin: { type: String, trim: true, uppercase: true, maxlength: 21 },
    udyam: { type: String, trim: true, uppercase: true, maxlength: 24 },
    leadSources: [String],
    interests: [String], // "Interested in" choices on leads (Settings → Settings lists)
    issueTypes: [String],
    leadAutoAssign: { type: String, enum: ['off', 'round_robin'], default: 'off' },
    rrCursor: { type: Number, default: 0 },
    // Who must sign in with a second step (an authenticator app code): no one, the Super Admins, all staff,
    // or everyone including partner portal logins (services/twofactor.service.js). Set by the Super Admin.
    twoFactor: { type: String, enum: ['off', 'admins', 'staff', 'everyone'], default: 'off' },
    // Permission catalogue version this tenant's system roles were last upgraded to (see migrations.service.js).
    permVersion: { type: Number, default: PERM_VERSION },
    // Print format version this company has been brought to (services/invoice-format.migration.js): 1 = invoices, challans and credit
    // notes print as a tax invoice unless the company chose another format. A new company starts at 1; an older one has none until start-up.
    invoiceFormat: { type: Number, default: 1 },
  },
  // Paid or trial period (see services/plan.service.js). `until` is the last included day (IST,
  // YYYY-MM-DD); with no `until` the plan never ends. After it ends only the free plan applies.
  subscription: {
    until: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
    seats: { type: Number, min: 1 },
    modules: { type: [String], default: undefined }, // for plan 'custom'
    lastPaidAt: Date,
    bill: { name: String, gstin: String, address: String }, // remembered for the next renewal
    remindedFor: String, // `${until}:${daysLeft}` of the last expiry reminder, so each is sent once
  },
}, { timestamps: true });
applyCommon(tenantSchema, { tenant: false, soft: false });
export const Tenant = model('Tenant', tenantSchema);

// ---------- Role ----------
const roleSchema = new Schema({
  key: { type: String, required: true },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  system: { type: Boolean, default: false },
  scope: { type: String, enum: ['all', 'branch', 'team', 'own'], default: 'own' },
  permissions: [{ type: String }],
  // Custom roles: the system role they work like (data scope and starting checklist), e.g. sales_executive.
  worksLike: { type: String, default: null },
}, { timestamps: true });
applyCommon(roleSchema, { soft: false });
roleSchema.index({ tenantId: 1, key: 1 }, { unique: true });
export const Role = model('Role', roleSchema);

// ---------- User ----------
// A user belongs to exactly one tenant (membership is embedded: tenantId + roleId).
// Platform super admins have platformRole = 'superadmin' and still belong to a "platform" tenant.
const userSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  email: { type: String, required: true, lowercase: true, trim: true, maxlength: 160 },
  phone: { type: String, trim: true, maxlength: 20 },
  passwordHash: { type: String },
  roleId: { type: ObjectId, ref: 'Role', required: true },
  managerId: { type: ObjectId, ref: 'User', default: null },
  branchId: { type: ObjectId, ref: 'Branch', default: null }, // home branch (multi-branch companies)
  platformRole: { type: String, enum: [null, 'superadmin'], default: null },
  status: { type: String, enum: ['invited', 'active', 'disabled'], default: 'active' },
  emailVerified: { type: Boolean, default: false },
  title: String,
  avatarUrl: String,
  photoFileId: { type: ObjectId, ref: 'FileObject', default: null }, // profile photo (purpose user.photo)
  lastLoginAt: Date,
  // Wrong passwords and codes are counted, and lock, per email and address (services/sign-in-lock.js), not on the account: a stranger cannot lock the person out.
  // Two-factor sign-in (services/twofactor.service.js). The key is encrypted with ENCRYPTION_KEY, the
  // recovery codes are kept as SHA-256 only, and none of them is ever read unless asked for (select: false).
  twoFactor: {
    enabled: { type: Boolean, default: false },
    enabledAt: Date,
    secret: { type: String, select: false },
    pending: { type: String, select: false }, // a key being set up, until a code from it is entered
    pendingAt: { type: Date, select: false },
    recovery: { type: [String], select: false, default: undefined },
    lastStep: { type: Number, select: false }, // the last code's time step: a code is used once
  },
  prefs: {
    theme: { type: String, enum: ['light', 'dark', 'system'], default: 'system' },
    language: { type: String, default: 'en' },
    notifySound: { type: Boolean, default: true }, // play a chime in the app when a notification arrives
    lastDigest: String,
  },
  // Per-person feature overrides on top of the role (Roles & features). Effective permissions =
  // role permissions + permGrants - permRevokes (see services/access.service.js).
  permGrants: { type: [String], default: [] },
  permRevokes: { type: [String], default: [] },
  // Personal calendar feed + Siri hook link. The link token is HMAC(ENCRYPTION_KEY, id + nonce); only
  // the nonce and the token's SHA-256 are stored, so the database alone cannot rebuild a working link.
  feedNonce: { type: String, select: false },
  feedTokenHash: { type: String, select: false },
  // Set for a portal login of a vendor, distributor or dealer (modules/partners): not staff.
  tradePartnerId: { type: ObjectId, ref: 'TradePartner', default: null, index: true },
  // Its role inside the partner (modules/partners/staff.js). None: the partner's business administrator,
  // as every login made by the company or before partner roles existed is.
  partnerRoleId: { type: ObjectId, ref: 'PartnerRole', default: null },
  // The last invitation email made for this login (services/account-mail.js): when, whether a mail server took it, by which channel
  // ('platform' or 'company') and why not (NO_MAIL_CHANNEL, RECIPIENT_REJECTED, SEND_FAILED). No link, no token. Cleared when the person sets a password.
  lastInviteMail: { at: Date, delivered: Boolean, via: String, reason: String },
  // The moments of this login's invitation emails in the last 24 hours (at most five), for the resend limit. Never sent to a screen.
  inviteMailTimes: { type: [Date], select: false, default: undefined },
}, { timestamps: true });
applyCommon(userSchema);
// Portal logins are not staff: Team, people pickers, seat counts, payroll and everyone-with-a-permission
// leave them out. A look-up by id or email (sign-in, links, populate) still finds them, as does a
// filter on tradePartnerId or `.setOptions({ withPartners: true })`.
const pinned = (v) => v !== undefined && v !== null && (typeof v !== 'object' || v._bsontype === 'ObjectId' || Array.isArray(v.$in));
userSchema.pre(['find', 'findOne', 'countDocuments', 'updateMany', 'distinct'], function staffOnly() {
  if (this.getOptions().withPartners || currentPartner()) return; // a partner is already held to their own record
  const f = this.getFilter();
  if ('tradePartnerId' in f || pinned(f._id) || pinned(f.email)) return;
  this.and([{ tradePartnerId: null }]);
});
userSchema.pre('aggregate', function staffOnlyAgg() {
  if (this.options?.withPartners || currentPartner()) return;
  this.pipeline().splice(1, 0, { $match: { tradePartnerId: null } });
});
userSchema.index({ feedTokenHash: 1 }, { unique: true, partialFilterExpression: { feedTokenHash: { $type: 'string' } } });
userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { deletedAt: null } });
userSchema.index({ tenantId: 1, status: 1 });
userSchema.virtual('photoUrl').get(function photoUrl() { return this.photoFileId ? signedUrl(this.photoFileId) : null; });
export const User = model('User', userSchema);

// ---------- Session (refresh token family) ----------
const sessionSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true, index: true },
  family: { type: String, required: true, index: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true },
  revokedAt: Date,
  replacedBy: String,
  ip: String,
  userAgent: String,
}, { timestamps: true });
applyCommon(sessionSchema, { soft: false });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const Session = model('Session', sessionSchema);

// ---------- One-time tokens (email verification, password reset, invitation) ----------
const tokenSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  // two_factor: the password was right and the sign-in waits for the code (10 minutes).
  purpose: { type: String, enum: ['verify_email', 'reset_password', 'invite', 'two_factor'], required: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true },
  usedAt: Date,
}, { timestamps: true });
applyCommon(tokenSchema, { soft: false });
tokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const OneTimeToken = model('OneTimeToken', tokenSchema);

// ---------- Login history ----------
const loginEventSchema = new Schema({
  userId: { type: ObjectId, ref: 'User' },
  email: String,
  success: Boolean,
  reason: String,
  // How a sign-in was completed: password, authenticator (a code after it) or recovery_code.
  method: String,
  ip: String,
  userAgent: String,
}, { timestamps: { createdAt: true, updatedAt: false } });
applyCommon(loginEventSchema, { soft: false });
loginEventSchema.index({ tenantId: 1, createdAt: -1 });
export const LoginEvent = model('LoginEvent', loginEventSchema);

// ---------- Per-tenant sequence counters (ticket numbers, invoice numbers) ----------
const counterSchema = new Schema({ key: { type: String, required: true }, seq: { type: Number, default: 0 } });
applyCommon(counterSchema, { soft: false });
counterSchema.index({ tenantId: 1, key: 1 }, { unique: true });
export const Counter = model('Counter', counterSchema);

export async function nextSeq(tenantId, key) {
  const c = await Counter.findOneAndUpdate({ tenantId, key }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
  return c.seq;
}

// ---------- Audit log ----------
const auditSchema = new Schema({
  userId: { type: ObjectId, ref: 'User' },
  userName: String,
  action: { type: String, required: true }, // e.g. lead.create, lead.stage, auth.login
  entity: String,
  entityId: ObjectId,
  summary: String,
  changes: Schema.Types.Mixed,
  ip: String,
}, { timestamps: { createdAt: true, updatedAt: false } });
applyCommon(auditSchema, { soft: false });
auditSchema.index({ tenantId: 1, createdAt: -1 });
auditSchema.index({ tenantId: 1, entity: 1, entityId: 1, createdAt: -1 });
// The HR audit history reads one family of actions (`hrms.` and the like) of a company.
auditSchema.index({ tenantId: 1, action: 1, createdAt: -1 });
export const AuditLog = model('AuditLog', auditSchema);

// ---------- Notification ----------
const notificationSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  type: { type: String, required: true },
  title: { type: String, required: true },
  body: String,
  link: String,
  // Set for what the sender marked as more than routine (an urgent announcement): the app can stand it out.
  priority: { type: String, enum: ['important', 'urgent'] },
  readAt: Date,
}, { timestamps: true });
applyCommon(notificationSchema, { soft: false });
notificationSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });
export const Notification = model('Notification', notificationSchema);
