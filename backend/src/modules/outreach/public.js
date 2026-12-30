import { Tenant } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { safeEqual } from '../../utils/crypto.js';
import { runWithTenant } from '../../utils/tenantContext.js';
import { entitlement, platformConfig } from '../../services/plan.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { WaOptOut } from '../whatsapp/model.js';
import { systemCtx } from '../whatsapp/config.js';
import { Contact, OutreachCampaign, OutreachMessage, OutreachReply, CHANNELS } from './model.js';
import { setPrefs, enquiryLead } from './contacts.js';
import { tokenFor, firstName } from './fields.js';

const FEATURE = 'whatsapp';
const gone = () => ApiError.notFound('This link is not valid any more');
const mask = (ch, v) => {
  if (!v) return null;
  if (ch === 'email') {
    const [u, d] = String(v).split('@');
    return `${u.slice(0, 2)}${'•'.repeat(Math.max(1, u.length - 2))}@${d}`;
  }
  return `•••••${String(v).slice(-4)}`;
};

/**
 * The message behind a link, for the no-login page. Any mismatch (a bad or altered token, an
 * inactive company, a plan without messaging) is a plain 404.
 */
async function resolve(token, fn) {
  const m = /^([a-f0-9]{24})\.([A-Za-z0-9_-]{22})$/.exec(String(token || ''));
  if (!m) throw gone();
  const msg = await OutreachMessage.findOne({ _id: m[1] }).setOptions({ crossTenant: true }).lean();
  if (!msg || !safeEqual(token, tokenFor(msg.tenantId, msg._id))) throw gone();
  const tenant = await Tenant.findById(msg.tenantId).lean();
  if (!tenant || tenant.status !== 'active') throw gone();
  if (!entitlement(tenant, await platformConfig()).modules.includes(FEATURE)) throw gone();
  return runWithTenant(msg.tenantId, async () => {
    const ctx = systemCtx(msg.tenantId, 'Customer page');
    const [contact, campaign] = await Promise.all([
      Contact.findOne({ tenantId: msg.tenantId, _id: msg.contactId }).lean(),
      msg.campaignId ? OutreachCampaign.findOne({ tenantId: msg.tenantId, _id: msg.campaignId }).lean() : null,
    ]);
    if (!contact) throw gone();
    return fn({ ctx, tenant, msg, contact, campaign });
  });
}

function page({ tenant, msg, contact, campaign }, replies) {
  const rsvp = replies.find((r) => r.kind === 'rsvp');
  return {
    company: tenant.name,
    name: firstName(contact.name),
    channel: msg.channel,
    category: campaign?.category || null,
    campaign: campaign?.name || null,
    event: campaign?.category === 'invitation' ? { date: campaign.event?.date || null, place: campaign.event?.place || null } : null,
    rsvp: campaign?.category === 'invitation' ? { answer: rsvp?.answer || null, guests: rsvp?.guests ?? null } : null,
    enquiry: campaign ? { sent: replies.filter((r) => r.kind === 'enquiry').length } : null,
    // Which channels the person can be reached on, and what they said; the address itself is masked.
    prefs: CHANNELS.map((ch) => {
      const to = ch === 'email' ? contact.email : ch === 'whatsapp' ? contact.whatsapp || contact.phone : contact.phone;
      return to ? { channel: ch, to: mask(ch, to), service: contact.prefs?.[ch]?.service ?? null, promo: contact.prefs?.[ch]?.promo ?? null } : null;
    }).filter(Boolean),
  };
}

const repliesOf = (msg) => OutreachReply.find({ tenantId: msg.tenantId, messageId: msg._id }).lean();

export const view = (token) => resolve(token, async (r) => page(r, await repliesOf(r.msg)));

const tellOwner = async (campaign, what) => {
  if (campaign?.createdBy) await notify(campaign.tenantId, campaign.createdBy, { type: 'outreach.reply', title: what, body: `Campaign "${campaign.name}"`, link: `/outreach?tab=campaigns&campaign=${campaign._id}` });
};

/** An invitation reply; a second answer replaces the first. */
export const rsvp = (token, { answer, guests }) => resolve(token, async (r) => {
  if (r.campaign?.category !== 'invitation') throw ApiError.badRequest('This message is not an invitation');
  await OutreachReply.findOneAndUpdate(
    { tenantId: r.msg.tenantId, messageId: r.msg._id, kind: 'rsvp' },
    { $set: { answer, guests: answer === 'attending' ? guests || 1 : 0, campaignId: r.msg.campaignId, contactId: r.msg.contactId } },
    { upsert: true, setDefaultsOnInsert: true },
  );
  const label = { attending: 'will attend', not_attending: 'will not attend', interested: 'is interested' }[answer];
  await audit(r.ctx, 'outreach.rsvp', { entity: 'OutreachCampaign', entityId: r.msg.campaignId, summary: `${r.contact.name} ${label}${answer === 'attending' ? ` (${guests || 1})` : ''}: "${r.campaign.name}"` });
  await tellOwner(r.campaign, `${r.contact.name} ${label}`);
  emitToTenant(r.msg.tenantId, 'changed', { entity: 'outreach' });
  return page(r, await repliesOf(r.msg));
});

/** A product enquiry: it becomes a lead (source "Campaign"), assigned the usual way. At most 3 per message. */
export const enquiry = (token, { text }) => resolve(token, async (r) => {
  if (!r.campaign) throw ApiError.badRequest('Reply to this message by calling us');
  if ((await OutreachReply.countDocuments({ tenantId: r.msg.tenantId, messageId: r.msg._id, kind: 'enquiry' })) >= 3) throw new ApiError(429, 'RATE_LIMITED', 'We have your enquiries already; we will call you');
  const lead = await enquiryLead(r.ctx, r.contact, { text, campaign: r.campaign });
  await OutreachReply.create({ tenantId: r.msg.tenantId, messageId: r.msg._id, campaignId: r.msg.campaignId, contactId: r.msg.contactId, kind: 'enquiry', text, leadId: lead._id });
  await tellOwner(r.campaign, `Enquiry from ${r.contact.name}: lead #${lead.leadNo}`);
  emitToTenant(r.msg.tenantId, 'changed', { entity: 'outreach' });
  return page(r, await repliesOf(r.msg));
});

/**
 * Stop messages: promotional or all, on one channel or every channel. Stopping all WhatsApp also
 * puts the number on the company's WhatsApp do-not-message list, so bulk WhatsApp honours it too.
 */
export const stopMessages = (token, { channel, scope }) => resolve(token, async (r) => {
  const channels = channel === 'all' ? CHANNELS : [channel];
  const purposes = scope === 'all' ? ['service', 'promo'] : ['promo'];
  await setPrefs({ ...r.ctx, userName: 'The customer' }, [r.contact._id], { channels, purposes, value: 'no', how: 'On their message page' }, 'page');
  const phone = r.contact.whatsapp || r.contact.phone;
  if (scope === 'all' && channels.includes('whatsapp') && phone && !(await WaOptOut.exists({ tenantId: r.msg.tenantId, phone }))) {
    await WaOptOut.create({ tenantId: r.msg.tenantId, phone, source: 'manual', note: 'Stopped all messages on the Customer CRM page' });
  }
  await OutreachReply.create({ tenantId: r.msg.tenantId, messageId: r.msg._id, campaignId: r.msg.campaignId, contactId: r.msg.contactId, kind: 'unsubscribe', channels, scope });
  await audit(r.ctx, 'outreach.unsubscribe', { entity: 'Contact', entityId: r.contact._id, summary: `${r.contact.name} stopped ${scope === 'all' ? 'all' : 'promotional'} messages on ${channel === 'all' ? 'every channel' : channel}` });
  emitToTenant(r.msg.tenantId, 'changed', { entity: 'outreach' });
  const fresh = await Contact.findOne({ tenantId: r.msg.tenantId, _id: r.contact._id }).lean();
  return page({ ...r, contact: fresh }, await repliesOf(r.msg));
});
