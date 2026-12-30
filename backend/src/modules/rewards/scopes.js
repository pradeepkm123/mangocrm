import { partnerScope } from '../../models/plugins.js';

/**
 * What a distributor's or dealer's portal request may read of Partner Rewards: its own points, its
 * own ledger and its own gift orders, read only. Everything else (settings, rules, campaigns, awards,
 * the gift catalogue and its stock) is read by the server as the company and given to it only as far
 * as it concerns it; every change of points, stock or a gift order is the server's.
 */
const own = (p) => (p.kind === 'vendor' ? null : { partnerId: p.id });
partnerScope('RewardAccount', { read: own });
partnerScope('RewardEntry', { read: own });
partnerScope('RewardOrder', { read: own });
