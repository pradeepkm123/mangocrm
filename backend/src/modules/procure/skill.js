import { z } from 'zod';
import { Product } from '../../models/index.js';
import { can } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { t, plural } from '../assist/agents/common.js';
import { createRequest, onOrder } from './service.js';

const objectId = z.string().regex(/^[a-f\d]{24}$/i);

/**
 * Asks to buy goods that ran low (used by the Low stock rule; never offered in chat). Like every
 * action it is a proposal until the company allows it at level 5; the purchase request it makes
 * still needs a buyer's approval before anything is ordered.
 */
export const purchaseRequest = {
  id: 'purchase.request',
  agent: 'purchase',
  level: 3,
  internal: true,
  allowed: (ctx) => can(ctx, 'purchases.create') || can(ctx, 'inventory.adjust'),
  args: z.object({
    items: z.array(z.object({ productId: objectId, qty: z.number().positive().max(1e6), why: z.string().trim().max(300).optional() }).strict()).min(1).max(25),
  }).strict(),
  async propose(ctx, a, lang) {
    const prods = await Product.find({ tenantId: ctx.tenantId, _id: { $in: a.items.map((i) => i.productId) } }).select('name unit stock').lean();
    const m = new Map(prods.map((p) => [String(p._id), p]));
    const items = a.items.filter((i) => m.has(i.productId));
    if (!items.length) return { title: 'Purchase request', empty: true, say: t(lang, { en: () => 'Those products are no longer there.', ta: () => 'அந்தப் பொருட்கள் இப்போது இல்லை.', hi: () => 'वे सामान अब नहीं हैं।' }) };
    return {
      title: items.length === 1 ? 'Ask to buy one product' : `Ask to buy ${items.length} products`,
      say: t(lang, {
        en: () => `Raise a purchase request for ${items.map((i) => `${i.qty} ${m.get(i.productId).unit || ''} ${m.get(i.productId).name}`.replace(/\s+/g, ' ')).join(', ')}?`,
        ta: () => `${items.length} பொருட்களுக்கு வாங்கும் கோரிக்கை எழுப்பவா?`,
        hi: () => `${items.length} सामान के लिए ख़रीद अनुरोध बनाऊँ?`,
      }),
      stats: [{ label: 'Products', value: String(items.length) }],
      rows: items.map((i) => ({ title: m.get(i.productId).name, sub: `Ask for ${i.qty} ${m.get(i.productId).unit || ''} · ${m.get(i.productId).stock} in stock${i.why ? ` · ${i.why}` : ''}`.replace(/\s+·/g, ' ·') })),
      proposal: { action: 'Raise the purchase request', needs: 'confirm', args: { items } },
    };
  },
  async act(ctx, a, lang) {
    // Something asked for or ordered since the proposal is not asked for twice.
    const pending = await onOrder(ctx, a.items.map((i) => i.productId));
    const items = a.items.filter((i) => !pending.get(i.productId));
    if (!items.length) throw ApiError.conflict('These products are already asked for or on order');
    const pr = await createRequest(ctx, { items: items.map((i) => ({ productId: i.productId, qty: i.qty, note: i.why })), reason: 'Low stock (Mango rule)' }, { source: 'rule' });
    return {
      title: 'Purchase request raised',
      done: true,
      say: t(lang, { en: () => `Done. ${pr.number} asks for ${plural(items.length, 'product', 'products')}; a buyer approves it before it is ordered.`, ta: () => `முடிந்தது. ${pr.number} உருவாக்கப்பட்டது.`, hi: () => `हो गया। ${pr.number} बनाया गया।` }),
      stats: [{ label: 'Request', value: pr.number }],
      more: { label: 'Open buying', to: `/billing?tab=buying&pr=${pr._id}` },
      audit: { entity: 'PurchaseRequest', entityId: pr._id, summary: `Mango asked to buy ${plural(items.length, 'product', 'products')} (${pr.number})` },
    };
  },
};
