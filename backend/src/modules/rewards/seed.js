import { RewardSettings } from './model.js';
import { putSettings, createRule } from './service.js';
import { createGift } from './gifts.js';
import { createCoupon } from './coupons.js';
import { dayOf } from './engine.js';
import * as V from './validators.js';

/**
 * The demo company's Partner Rewards programme (a new local demo company only), made through the same services the screens use: on,
 * a point for every ₹100 bought (counted when a sale is dispatched, so the demo sales show their points at once), three gifts in the
 * gift stock and a coupon. The Super Admin's sale form then has something to give, and a distributor's or dealer's Rewards page
 * has something to show. Run before the demo network's sales, so that they earn.
 */
export async function seedRewards(ctx) {
  if (await RewardSettings.exists({ tenantId: ctx.tenantId })) return;
  const day = (n) => dayOf(new Date(Date.now() + n * 864e5));
  await putSettings(ctx, V.settings.parse({ enabled: true, earnWhen: 'dispatched' }));
  await createRule(ctx, V.rule.parse({ name: 'A point for every ₹100 bought', basis: 'value', points: 1, per: 100 }));
  for (const g of [
    { name: 'Steel water bottle', description: 'Company-branded, 750 ml', points: 500, stock: 40 },
    { name: 'Desk clock', description: 'A small table clock with the company name', points: 1200, stock: 25 },
    { name: 'Tool kit', description: 'A 40-piece installer’s tool kit', points: 3000, stock: 10 },
  ]) await createGift(ctx, V.gift.parse(g));
  await createCoupon(ctx, V.coupon.parse({
    code: 'STOCKUP5', name: '5% off a bigger order', description: 'Five percent off the invoice, before GST, on a purchase of ₹20,000 or more.',
    kind: 'percent', percent: 5, minValue: 20000, from: day(-1), to: day(90), limitPerPartner: 5,
  }));
}
