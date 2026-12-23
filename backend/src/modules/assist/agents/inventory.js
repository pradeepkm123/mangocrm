import { z } from 'zod';
import { can, hasFeature } from '../../../middleware/auth.js';
import { products as warehouseProducts } from '../../warehouse/service.js';
import { inventory as crmStock } from '../../billing-plus/inventory.js';
import { t } from './common.js';

const seesWarehouse = (ctx) => can(ctx, 'warehouse.view');
const seesCrmStock = (ctx) => can(ctx, 'inventory.view') && hasFeature(ctx, 'billing');

/**
 * Inventory agent: products out of stock. From the inventory software (read only) for people who
 * see the Inventory page; otherwise MangoFlo's own stock (Billing → Inventory). When the inventory
 * software is not connected, the own stock is used if the person may see it.
 */
export const outOfStock = {
  id: 'inventory.out',
  agent: 'inventory',
  level: 1,
  allowed: (ctx) => seesWarehouse(ctx) || seesCrmStock(ctx),
  args: z.object({}).strict(),
  async run(ctx, _args, lang) {
    if (seesWarehouse(ctx)) {
      try {
        const r = await warehouseProducts(ctx, { state: 'out', page: 1, limit: 10 });
        return answer(lang, {
          source: 'the inventory software',
          out: r.all.out,
          low: r.all.low,
          rows: r.items.map((p) => ({ title: [p.brand, p.model].filter(Boolean).join(' ') || p.description || 'Product', sub: [p.category, p.subCategory].filter(Boolean).join(' · ') || undefined, right: 'Out', tone: 'bad' })),
          more: { label: 'Open Inventory Sales', to: '/warehouse' },
        });
      } catch (e) {
        // Not connected (or unreachable): fall back to MangoFlo's own stock when the person sees it.
        if (!seesCrmStock(ctx)) throw e;
      }
    }
    const r = await crmStock(ctx, { stock: 'out', page: 1, limit: 10 });
    return answer(lang, {
      source: 'MangoFlo stock',
      out: r.summary.out,
      low: r.summary.low,
      rows: r.data.map((p) => ({ title: p.name, sub: [p.sku, p.category].filter(Boolean).join(' · ') || undefined, right: `${p.stock} ${p.unit || ''}`.trim(), tone: 'bad' })),
      more: { label: 'Open Inventory', to: '/billing?tab=inventory' },
    });
  },
};

function answer(lang, { source, out, low, rows, more }) {
  return {
    title: 'Out of stock',
    empty: !out,
    say: t(lang, {
      en: () => (out ? `${out} ${out === 1 ? 'product is' : 'products are'} out of stock in ${source}${low ? `, and ${low} running low` : ''}.` : `Nothing is out of stock in ${source}${low ? `, but ${low} ${low === 1 ? 'is' : 'are'} running low` : ''}.`),
      ta: () => (out ? `${out} பொருட்கள் இருப்பில் இல்லை${low ? `; ${low} குறைவாக உள்ளன` : ''}.` : `எல்லா பொருட்களும் இருப்பில் உள்ளன${low ? `; ${low} குறைவாக உள்ளன` : ''}.`),
      hi: () => (out ? `${out} उत्पाद स्टॉक में नहीं हैं${low ? `, और ${low} कम बचे हैं` : ''}।` : `कोई उत्पाद खत्म नहीं है${low ? `, पर ${low} कम बचे हैं` : ''}।`),
    }),
    stats: [
      { label: 'Out of stock', value: String(out), tone: out ? 'bad' : 'ok' },
      { label: 'Running low', value: String(low), tone: low ? 'warn' : undefined },
      { label: 'From', value: source.replace(/^the /, '').replace(/^./, (c) => c.toUpperCase()) },
    ],
    rows,
    more,
  };
}
