import { partnerScope } from '../../models/plugins.js';

/**
 * What a distributor's or dealer's portal request may read of Partner Rewards: its own points and its
 * own ledger, read only. Everything else (settings, rules, campaigns, awards) is read by the server as
 * the company and given to it only as far as it concerns it; every change of points is the server's.
 */
const own = (p) => (p.kind === 'vendor' ? null : { partnerId: p.id });
partnerScope('RewardAccount', { read: own });
partnerScope('RewardEntry', { read: own });
