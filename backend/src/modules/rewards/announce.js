import mongoose from 'mongoose';
import env from '../../config/env.js';
import { Customer, Product, Tenant, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany, runWithTenant } from '../../utils/tenantContext.js';
import { logger } from '../../utils/logger.js';
import { audit } from '../../services/audit.service.js';
import { MAIL_FEATURE, validAddress } from '../../services/account-mail.js';
import { entitlement, platformConfig } from '../../services/plan.service.js';
import { relayStatus, sendAsOrganisation } from '../mail/service.js';
import { TradeLink, TradePartner } from '../partners/model.js';
import { rs, tellPartner } from '../partners/notices.js';
import { dayText } from '../procure/words.js';
import { RewardAccount, RewardCampaign, RewardCoupon, RewardGift, RewardNotice, STAGES } from './model.js';
import { campaignFor, dayOf, settingsOf } from './engine.js';
import { qualifyingOf, tierOf } from './tiers.js';
import { audienceOf, checkFilters, cleanFilters, fixAudiences, hasFilters } from './audience.js';
import { claimRefusal, couponRefusal, offerText } from './coupons.js';
import { giftFor } from './gifts.js';

/**
 * Telling partners about rewards (docs/CHANNEL_NETWORK_PLAN.md phase F, sections 8 and 12 of the brief):
 *  - a campaign that starts: one notice to each partner it reaches, and, when the company ticked "Also email them", one email
 *    through the organisation mail relay, marked sent only when the mail server accepted it;
 *  - a new coupon or gift: one notice to each distributor or dealer it becomes available to (also later, when its distributor
 *    agrees to the coupon, its tier rises or the gift is back in stock, while the item is new), never a second one.
 * RewardNotice is written before anything is sent (one a partner and item), so runs at the same time never tell twice.
 * Runs every minute (the job) and right after staff create one. WhatsApp and SMS are not used: the owner has not confirmed
 * consent and cost.
 */

const oid = (x) => new mongoose.Types.ObjectId(String(x));
const DAY = 86400_000;
// A coupon or gift is "new" (and announced) for this long after it was made or started: later joiners are not flooded with old ones.
export const NEW_FOR_DAYS = 30;
const EMAIL_AT_ONCE = 3;
const fmt = (n) => Number(n || 0).toLocaleString('en-IN');

// ------------------------------------------------------------------ email

/** Whether the company's own mail relay may be used now (its plan includes Mail, and it is set up): { ready, reason, company }. */
export async function mailReady(ctx) {
  const [tenant, cfg] = await Promise.all([Tenant.findById(ctx.tenantId).select('name plan subscription').lean(), platformConfig()]);
  const company = tenant?.name || 'Your supplier';
  if (!tenant || !entitlement(tenant, cfg).modules.includes(MAIL_FEATURE)) return { ready: false, reason: 'Email is not part of your plan', company };
  const s = await relayStatus({ tenantId: ctx.tenantId });
  return s.ready ? { ready: true, reason: null, company } : { ready: false, reason: 'Organisation mail is not set up (Mail › Settings)', company };
}

/** Where a partner's email goes: its customer record's address, else that of one of its portal logins; null when there is none. */
async function emailOf(tenantId, partner) {
  const c = partner.customerId ? await Customer.findOne({ tenantId, _id: partner.customerId }).setOptions({ allBranches: true }).select('email').lean() : null;
  if (validAddress(c?.email)) return c.email;
  const logins = await User.find({ tenantId, tradePartnerId: partner._id, status: 'active' }).sort({ createdAt: 1 }).select('email').limit(5).lean();
  return logins.map((u) => u.email).find(validAddress) || null;
}

/** Sends the emails waiting for one campaign, a few at a time; each is claimed before it is sent, so none goes twice. */
async function sendEmails(ctx, refId, { subject, text }) {
  const where = { tenantId: ctx.tenantId, kind: 'campaign', refId };
  // A send cut off half way (a restart) may or may not have gone: it is not sent again, and says so.
  await RewardNotice.updateMany({ ...where, email: 'sending', updatedAt: { $lt: new Date(Date.now() - 10 * 60_000) } }, { $set: { email: 'failed', emailNote: 'The send was interrupted: it may not have reached them' } });
  const rows = await RewardNotice.find({ ...where, email: 'pending' }).select('partnerId').lean();
  if (!rows.length) return { sent: 0, failed: 0, notSetUp: 0 };
  const mail = await mailReady(ctx);
  const partners = new Map((await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: rows.map((r) => r.partnerId) } }).select('customerId').lean()).map((p) => [String(p._id), p]));
  const out = { sent: 0, failed: 0, notSetUp: 0 };
  const one = async (row) => {
    const mine = await RewardNotice.findOneAndUpdate({ tenantId: ctx.tenantId, _id: row._id, email: 'pending' }, { $set: { email: 'sending' } }, { new: true }).lean();
    if (!mine) return;
    let set;
    const partner = partners.get(String(row.partnerId));
    const to = mail.ready && partner ? await emailOf(ctx.tenantId, partner) : null;
    if (!mail.ready) set = { email: 'not_set_up', emailNote: mail.reason };
    else if (!to) set = { email: 'not_set_up', emailNote: 'No email address on this partner’s record' };
    else {
      const r = await sendAsOrganisation(ctx, { to, subject, text, fromName: mail.company });
      set = r.status === 'sent' ? { email: 'sent', emailNote: '' } : { email: 'failed', emailNote: String(r.error || 'The mail server did not accept it').slice(0, 500) };
    }
    out[set.email === 'not_set_up' ? 'notSetUp' : set.email] += 1;
    await RewardNotice.updateOne({ tenantId: ctx.tenantId, _id: row._id }, { $set: { ...set, emailAt: new Date() } });
  };
  for (let i = 0; i < rows.length; i += EMAIL_AT_ONCE) await Promise.all(rows.slice(i, i + EMAIL_AT_ONCE).map(one));
  return out;
}

// ------------------------------------------------------------------ one notice a partner and item

/** Claims the notice first (the unique index): null when this partner was told of this item before, else how many of its logins were told. */
async function tellOnce(ctx, kind, refId, partner, notice, { email = false } = {}) {
  try {
    await RewardNotice.create({ tenantId: ctx.tenantId, kind, refId, partnerId: partner._id, ...(email ? { email: 'pending' } : {}) });
  } catch (e) {
    if (e?.code === 11000) return null;
    throw e;
  }
  const told = await tellPartner(ctx.tenantId, { _id: partner._id }, { type: 'portal.rewards', ...notice });
  if (told) await RewardNotice.updateOne({ tenantId: ctx.tenantId, kind, refId, partnerId: partner._id }, { $set: { told } });
  return told;
}

const toldAlready = async (ctx, kind, refId) => new Set((await RewardNotice.distinct('partnerId', { tenantId: ctx.tenantId, kind, refId })).map(String));

/** The distributors and dealers that have a portal login to be told through, and each dealer's distributor. */
async function partnersWithLogins(ctx) {
  const partners = await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: STAGES }, status: 'active' }).select('name kind').lean();
  const [logins, links] = await Promise.all([
    User.distinct('tradePartnerId', { tenantId: ctx.tenantId, tradePartnerId: { $in: partners.map((p) => p._id) }, status: 'active' }),
    TradeLink.find({ tenantId: ctx.tenantId, active: true }).select('dealerId distributorId').lean(),
  ]);
  const has = new Set(logins.map(String));
  return { partners: partners.filter((p) => has.has(String(p._id))), distOf: new Map(links.map((l) => [String(l.dealerId), l.distributorId])) };
}

// ------------------------------------------------------------------ campaigns

/** An email a cut-off run left waiting, for a campaign that is over by now, is not sent late: it is marked failed, with why. */
async function closeUnsent(ctx, day) {
  const left = { tenantId: ctx.tenantId, kind: 'campaign', updatedAt: { $lt: new Date(Date.now() - 10 * 60_000) } };
  const ids = await RewardNotice.distinct('refId', { ...left, email: { $in: ['pending', 'sending'] } });
  if (!ids.length) return;
  const over = await RewardCampaign.distinct('_id', { tenantId: ctx.tenantId, _id: { $in: ids }, $or: [{ stoppedAt: { $ne: null } }, { to: { $lt: day } }] });
  if (!over.length) return;
  const where = { ...left, refId: { $in: over } };
  await RewardNotice.updateMany({ ...where, email: 'pending' }, { $set: { email: 'failed', emailNote: 'Not sent: the campaign was over first' } });
  await RewardNotice.updateMany({ ...where, email: 'sending' }, { $set: { email: 'failed', emailNote: 'The send was interrupted: it may not have reached them' } });
}

/** "Brand Lumen", "every product" or the products' names (the first five). */
async function campaignOn(ctx, c) {
  if (c.scope === 'all') return 'every product';
  if (c.scope === 'product') {
    const rows = await Product.find({ tenantId: ctx.tenantId, _id: { $in: c.productIds || [] } }).setOptions({ allBranches: true }).select('name').lean();
    const names = rows.slice(0, 5).map((p) => p.name).join(', ');
    return rows.length > 5 ? `${names} and ${rows.length - 5} more products` : names || 'chosen products';
  }
  return `${c.scope === 'brand' ? 'brand' : 'category'} ${(c.values || []).join(', ')}`;
}

async function campaignNotice(ctx, c) {
  const gives = c.kind === 'multiplier' ? `${c.multiplier}× reward points` : `${fmt(c.points)} bonus points a unit`;
  return {
    title: `New campaign: ${c.name}`,
    body: `${gives} on ${await campaignOn(ctx, c)}, ${dayText(c.from)} to ${dayText(c.to)}.${c.description ? ` ${c.description}` : ''}`,
    link: '/portal/rewards',
  };
}

async function announceCampaigns(ctx, s, now) {
  const day = dayOf(now);
  await closeUnsent(ctx, day);
  if (!s.enabled) return; // a switched-off programme gives no campaign points: told when it is on again
  const due = await RewardCampaign.find({ tenantId: ctx.tenantId, notify: true, announcedAt: null, stoppedAt: null, from: { $lte: day }, to: { $gte: day } }).sort({ from: 1 }).limit(50).lean();
  for (const c of await fixAudiences(ctx, due, { now })) {
    const people = hasFilters(c)
      ? await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: c.reached || [] }, status: 'active' }).select('name kind customerId').lean()
      : await audienceOf(ctx, c, { now });
    const notice = await campaignNotice(ctx, c);
    // Only those a login reached are "told"; the others are counted apart, never as told.
    let told = 0;
    let noLogin = 0;
    for (const p of people) {
      const n = await tellOnce(ctx, 'campaign', c._id, p, notice, { email: c.alsoEmail });
      if (n > 0) told += 1;
      else if (n === 0) noLogin += 1;
    }
    let mail = null;
    if (c.alsoEmail) {
      const m = await mailReady(ctx);
      mail = await sendEmails(ctx, c._id, {
        subject: `${m.company}: ${notice.title}`,
        text: `${notice.body}\n\nSee it in your partner portal: ${env.APP_URL}/portal/rewards\n\n${m.company}`,
      });
    }
    await RewardCampaign.updateOne({ tenantId: ctx.tenantId, _id: c._id }, { $set: { announcedAt: now } });
    await audit(ctx, 'rewards.campaign_announced', {
      entity: 'RewardCampaign', entityId: c._id,
      summary: `Told ${told} partner${told === 1 ? '' : 's'} of the campaign ${c.name}${noLogin ? ` (${noLogin} had no portal login to be told through)` : ''}${mail ? ` (email: ${mail.sent} sent, ${mail.failed} failed, ${mail.notSetUp} not set up)` : ''}`,
    });
  }
}

// ------------------------------------------------------------------ coupons and gifts

const newSince = (now) => new Date(now.getTime() - NEW_FOR_DAYS * DAY);
const newItems = (now) => ({ $or: [{ createdAt: { $gte: newSince(now) } }, { from: { $gte: dayOf(newSince(now)) } }] });

/** Partners whose rewards are frozen: they can ask for no gift and use no points coupon, so neither is news for them yet. */
const frozenIds = async (ctx) => new Set((await RewardAccount.distinct('partnerId', { tenantId: ctx.tenantId, frozen: true })).map(String));

/** Whether this partner may use (an offer bought with points: may buy) the coupon now, by the rules of coupons.js themselves. */
async function couponOpen(ctx, c, p, distOf, day) {
  if (c.pointsCost) return !(await claimRefusal(ctx, c, p, day));
  const dist = distOf.get(String(p._id));
  const sellers = [...(c.where === 'distributors' ? [] : [null]), ...(c.where !== 'company' && dist ? [dist] : [])];
  for (const seller of sellers) if (!(await couponRefusal(ctx, c, p, seller, day))) return true;
  return false;
}

async function announceCoupons(ctx, s, now) {
  const day = dayOf(now);
  const coupons = await RewardCoupon.find({ tenantId: ctx.tenantId, announce: true, stoppedAt: null, from: { $lte: day }, to: { $gte: day }, ...newItems(now) }).limit(100).lean();
  // A coupon bought for points is its buyer's alone; offers cannot be bought while the programme is paused.
  const open = coupons.filter((c) => !c.offerId && (!c.pointsCost || s.enabled) && (!c.limitTotal || c.used < c.limitTotal));
  if (!open.length) return;
  const [{ partners, distOf }, frozen] = await Promise.all([partnersWithLogins(ctx), frozenIds(ctx)]);
  for (const c of open) {
    const have = await toldAlready(ctx, 'coupon', c._id);
    const free = c.freeProductId ? await Product.findOne({ tenantId: ctx.tenantId, _id: c.freeProductId }).setOptions({ allBranches: true }).select('name').lean() : null;
    const notice = {
      title: c.pointsCost ? `New coupon you can get with points: ${c.code}` : `New coupon for you: ${c.code}`,
      body: `${offerText(c, free?.name)}: ${c.name}.${c.pointsCost ? ` It costs ${fmt(c.pointsCost)} points.` : ''}${c.minValue ? ` On purchases of ${rs(c.minValue)} or more before GST.` : ''} Valid until ${dayText(c.to)}.`,
      link: '/portal/rewards?tab=coupons',
    };
    for (const p of partners) {
      // Who it is for first (a coupon's choices are among a campaign's): the other rules read the database.
      if (have.has(String(p._id)) || !campaignFor(c, p._id, p.kind, distOf.get(String(p._id)))) continue;
      if ((c.pointsCost && frozen.has(String(p._id))) || !(await couponOpen(ctx, c, p, distOf, day))) continue;
      await tellOnce(ctx, 'coupon', c._id, p, notice);
    }
  }
}

async function announceGifts(ctx, s, now) {
  if (!s.enabled) return; // gifts cannot be asked for while the programme is off
  const gifts = await RewardGift.find({ tenantId: ctx.tenantId, announce: true, active: true, stock: { $gt: 0 }, ...newItems(now) }).limit(100).lean();
  if (!gifts.length) return;
  const [{ partners }, frozen] = await Promise.all([partnersWithLogins(ctx), frozenIds(ctx)]);
  const day = dayOf(now);
  const q = await qualifyingOf(ctx.tenantId, s, partners.map((p) => p._id), now);
  for (const g of gifts) {
    const have = await toldAlready(ctx, 'gift', g._id);
    const notice = { title: `New gift in your rewards: ${g.name}`, body: `${fmt(g.points)} points. See it in Rewards › Gift Catalogue.`, link: '/portal/rewards?tab=gifts' };
    for (const p of partners) {
      if (have.has(String(p._id)) || frozen.has(String(p._id))) continue;
      // The same rule the partner's gift list uses (hidden, or locked to a higher tier: not yet available).
      if (giftFor(g, { id: p._id, kind: p.kind }, s, tierOf(s, q.get(String(p._id)) || 0, p.kind).tier.key, day) !== null) continue;
      await tellOnce(ctx, 'gift', g._id, p, notice);
    }
  }
}

// ------------------------------------------------------------------ running

const running = new Map(); // tenant → the run in hand (one at a time in this process; the ledger guards across servers)

async function announceAll(ctx, now) {
  const s = await settingsOf(ctx.tenantId);
  for (const [what, run] of [['campaigns', () => announceCampaigns(ctx, s, now)], ['coupons', () => announceCoupons(ctx, s, now)], ['gifts', () => announceGifts(ctx, s, now)]]) {
    try {
      await run();
    } catch (err) {
      logger.error({ err, tenantId: String(ctx.tenantId), what }, 'reward announcements failed');
    }
  }
}

/** Everything due for one company now; waits for a run already going. Never throws. */
export function announceDue(ctx, { now } = {}) {
  const key = String(ctx.tenantId);
  const next = (running.get(key) || Promise.resolve())
    .then(() => runWithTenant(ctx.tenantId, () => announceAll({ tenantId: ctx.tenantId, userName: 'MangoFlo' }, now || new Date())))
    .catch((err) => logger.error({ err, tenantId: key }, 'reward announcements failed'));
  running.set(key, next);
  next.then(() => { if (running.get(key) === next) running.delete(key); });
  return next;
}

/** After a campaign is made or changed: one that has started gets its partners now (so the screen can say how many), then all are told. */
export async function campaignSaved(ctx, campaign) {
  await fixAudiences(ctx, [campaign]);
  announceDue(ctx);
}

/** After staff make a coupon or a gift: it is announced to those it is available to. */
export async function added(ctx, kind, id) {
  const Model = kind === 'coupon' ? RewardCoupon : RewardGift;
  await Model.updateOne({ tenantId: ctx.tenantId, _id: id }, { $set: { announce: true } });
  announceDue(ctx);
}

// ------------------------------------------------------------------ staff views

/** What the campaign list adds to each campaign: its filters in words' parts, how many it reaches and what was told and sent. */
export async function campaignExtras(ctx, rows) {
  if (!rows.length) return new Map();
  const ids = rows.map((c) => c._id);
  const productIds = rows.flatMap((c) => c.filters?.productIds || []);
  const anyUnfiltered = rows.some((c) => !hasFilters(c));
  const [stats, products, s, partners, links] = await Promise.all([
    RewardNotice.aggregate([
      { $match: { tenantId: oid(ctx.tenantId), kind: 'campaign', refId: { $in: ids } } },
      {
        $group: {
          _id: '$refId',
          told: { $sum: { $cond: [{ $gt: ['$told', 0] }, 1, 0] } },
          noLogin: { $sum: { $cond: [{ $gt: ['$told', 0] }, 0, 1] } },
          sent: { $sum: { $cond: [{ $eq: ['$email', 'sent'] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ['$email', 'failed'] }, 1, 0] } },
          notSetUp: { $sum: { $cond: [{ $eq: ['$email', 'not_set_up'] }, 1, 0] } },
          waiting: { $sum: { $cond: [{ $in: ['$email', ['pending', 'sending']] }, 1, 0] } },
        },
      },
    ]),
    productIds.length ? Product.find({ tenantId: ctx.tenantId, _id: { $in: productIds } }).setOptions({ allBranches: true }).select('name').lean() : [],
    settingsOf(ctx.tenantId),
    anyUnfiltered ? TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: STAGES }, status: 'active' }).select('kind').lean() : [],
    anyUnfiltered ? TradeLink.find({ tenantId: ctx.tenantId, active: true }).select('dealerId distributorId').lean() : [],
  ]);
  const names = new Map(products.map((p) => [String(p._id), p.name]));
  const tierNames = new Map(s.tiers.map((t) => [t.key, t.name]));
  const distOf = new Map(links.map((l) => [String(l.dealerId), l.distributorId]));
  const by = new Map(stats.map((x) => [String(x._id), x]));
  return new Map(rows.map((c) => {
    const f = hasFilters(c) ? c.filters : null;
    const n = by.get(String(c._id));
    return [String(c._id), {
      filters: f && {
        states: f.states || [], cities: f.cities || [], tiers: (f.tiers || []).map((k) => ({ key: k, name: tierNames.get(k) || k })),
        boughtMin: f.boughtMin || null, boughtDays: f.boughtDays || null, soldMin: f.soldMin || null, soldDays: f.soldDays || null,
        products: (f.productIds || []).map((p) => ({ id: String(p), name: names.get(String(p)) || '—' })), brands: f.brands || [], productDays: f.productDays || null,
      },
      alsoEmail: Boolean(c.alsoEmail),
      audience: {
        // A filtered campaign that has not started has no list yet (null): it is worked out on the day it starts.
        reaches: f ? (c.reachedAt ? (c.reached || []).length : null) : partners.filter((p) => campaignFor(c, p._id, p.kind, distOf.get(String(p._id)))).length,
        fixedAt: c.reachedAt || null, announcedAt: c.announcedAt || null,
        told: n?.told || 0, noLogin: n?.noLogin || 0,
        email: c.alsoEmail ? { sent: n?.sent || 0, failed: n?.failed || 0, notSetUp: n?.notSetUp || 0, waiting: n?.waiting || 0 } : null,
      },
    }];
  }));
}

/** "This reaches N partners": the campaign's own audience function, on a draft's who and filters. */
export async function preview(ctx, input) {
  const spec = { who: input.who, partnerId: input.partnerId || null, partnerIds: input.partnerIds || [], filters: cleanFilters(input.filters) };
  await checkFilters(ctx, spec.filters);
  const [people, mail] = await Promise.all([audienceOf(ctx, spec), mailReady(ctx)]);
  return {
    count: people.length,
    distributors: people.filter((p) => p.kind === 'distributor').length,
    dealers: people.filter((p) => p.kind === 'dealer').length,
    partners: people.slice(0, 50).map((p) => ({ id: String(p._id), name: p.name, kind: p.kind })),
    mail: { ready: mail.ready, reason: mail.reason },
  };
}

/** What the filters can choose from: the states and cities of the partners' customer records, the tiers and the product brands. */
export async function audienceOptions(ctx) {
  return asCompany(async () => {
    const partners = await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: STAGES }, status: 'active' }).select('customerId').lean();
    const [customers, brands, s] = await Promise.all([
      Customer.find({ tenantId: ctx.tenantId, _id: { $in: partners.map((p) => p.customerId).filter(Boolean) } }).setOptions({ allBranches: true }).select('state city').lean(),
      Product.distinct('brand', { tenantId: ctx.tenantId, deletedAt: null }),
      settingsOf(ctx.tenantId),
    ]);
    // One of each, whatever the capitals; the first spelling seen is shown.
    const unique = (list) => [...new Map(list.map((x) => String(x || '').trim()).filter(Boolean).map((x) => [x.toLowerCase(), x])).values()].sort((a, b) => a.localeCompare(b));
    return {
      states: unique(customers.map((c) => c.state)),
      cities: unique(customers.map((c) => c.city)),
      brands: unique(brands).slice(0, 200),
      tiers: [...s.tiers].sort((a, b) => a.min - b.min).map((t) => ({ key: t.key, name: t.name })),
    };
  });
}

/** One campaign's partners, with what each was told in the app and by email. */
export async function campaignRecipients(ctx, id) {
  const c = await RewardCampaign.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).lean();
  if (!c) throw ApiError.notFound('Campaign not found');
  const filtered = hasFilters(c);
  const fixed = filtered && Boolean(c.reachedAt);
  const listed = fixed
    ? await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: c.reached || [] } }).select('name kind').lean()
    : await audienceOf(ctx, c);
  const notices = await RewardNotice.find({ tenantId: ctx.tenantId, kind: 'campaign', refId: c._id }).lean();
  const by = new Map(notices.map((n) => [String(n.partnerId), n]));
  // Everyone told, even when no longer in the list (a campaign without filters follows `who` as it stands).
  const here = new Set(listed.map((p) => String(p._id)));
  const gone = notices.filter((n) => !here.has(String(n.partnerId))).map((n) => n.partnerId);
  const others = gone.length ? await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: gone } }).select('name kind').lean() : [];
  const items = [...listed, ...others].sort((a, b) => a.name.localeCompare(b.name)).map((p) => {
    const n = by.get(String(p._id));
    return {
      id: String(p._id), name: p.name, kind: p.kind,
      told: n ? n.told || 0 : null, // null: not told yet (it has not started, or is being sent)
      email: n?.email || null, emailNote: n?.emailNote || '', emailAt: n?.emailAt || null,
    };
  });
  return {
    // The list of a filtered campaign that has not started is today's: it is fixed on the day it starts.
    preview: filtered && !fixed, fixedAt: c.reachedAt || null, announcedAt: c.announcedAt || null, alsoEmail: Boolean(c.alsoEmail),
    total: items.length, items: items.slice(0, 1000),
  };
}
