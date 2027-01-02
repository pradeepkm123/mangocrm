import { z } from 'zod';
import { can } from '../../middleware/auth.js';
import { t, plural, inr, shortDate } from '../assist/agents/common.js';

/** When stock runs out at its recent sales speed (Mango → Forecasts, as a chat answer). */
export const forecastStock = {
  id: 'forecast.stock',
  agent: 'inventory',
  level: 1,
  allowed: (ctx) => can(ctx, 'inventory.view') || can(ctx, 'purchases.view'),
  args: z.object({}).strict(),
  async run(ctx, _a, lang) {
    const { stockForecast } = await import('./service.js');
    const f = await stockForecast(ctx, { days: 30 });
    const soon = f.items.filter((p) => p.daysLeft != null && p.daysLeft <= 30);
    const source = f.inventory.read ? ' and the inventory software' : '';
    if (!soon.length) {
      return {
        title: 'Stock run-out',
        empty: true,
        say: t(lang, {
          en: () => `At the last 30 days’ sales speed (from MangoFlo${source}), no stock-kept product runs out in the next 30 days.`,
          ta: () => 'கடந்த 30 நாள் விற்பனை வேகத்தில், அடுத்த 30 நாட்களில் எந்தப் பொருளும் தீராது.',
          hi: () => 'पिछले 30 दिनों की बिक्री की रफ़्तार से, अगले 30 दिनों में कोई सामान ख़त्म नहीं होगा।',
        }),
        more: { label: 'Open forecasts', to: '/mango?tab=forecasts' },
      };
    }
    return {
      title: 'Stock run-out',
      say: t(lang, {
        en: () => `${plural(soon.length, 'product')} run${soon.length === 1 ? 's' : ''} out within 30 days at the last 30 days’ sales speed (from MangoFlo${source}): ${soon.slice(0, 5).map((p) => `${p.name} in ${plural(p.daysLeft, 'day')} (${p.stock} left, about ${p.perDay} a day)`).join('; ')}.`,
        ta: () => `${soon.length} பொருட்கள் 30 நாட்களுக்குள் தீரும்: ${soon.slice(0, 5).map((p) => `${p.name} ${p.daysLeft} நாளில்`).join(', ')}.`,
        hi: () => `${soon.length} सामान 30 दिनों में ख़त्म होंगे: ${soon.slice(0, 5).map((p) => `${p.name} ${p.daysLeft} दिन में`).join(', ')}।`,
      }),
      stats: [{ label: 'Run out in 30 days', value: String(soon.length), tone: 'bad' }],
      rows: soon.slice(0, 10).map((p) => ({ title: p.name, sub: `${p.stock} left · about ${p.perDay} a day · runs out ${shortDate(p.runOutOn)}`, tone: p.daysLeft <= 7 ? 'bad' : undefined, to: '/mango?tab=forecasts' })),
      more: { label: 'Open forecasts', to: '/mango?tab=forecasts' },
    };
  },
};

/** Customers most likely to pay late, with the reasons (Mango → Forecasts, as a chat answer). */
export const forecastPayments = {
  id: 'forecast.payments',
  agent: 'finance',
  level: 1,
  allowed: (ctx) => can(ctx, 'billing.view'),
  args: z.object({}).strict(),
  async run(ctx, _a, lang) {
    const { paymentRisk } = await import('./service.js');
    const { items } = await paymentRisk(ctx);
    const risky = items.filter((c) => c.level !== 'low');
    if (!risky.length) {
      return {
        title: 'Payment risk',
        empty: true,
        say: t(lang, { en: () => 'No customer looks likely to pay late right now.', ta: () => 'இப்போது தாமதமாகப் பணம் தரக்கூடிய வாடிக்கையாளர் இல்லை.', hi: () => 'अभी कोई ग्राहक देर से भुगतान करता नहीं दिखता।' }),
        more: { label: 'Open forecasts', to: '/mango?tab=forecasts' },
      };
    }
    return {
      title: 'Payment risk',
      say: t(lang, {
        en: () => `${plural(risky.length, 'customer')} may pay late: ${risky.slice(0, 5).map((c) => `${c.name}, ${inr(c.due)} due (${c.reasons[0].toLowerCase()})`).join('; ')}.`,
        ta: () => `${risky.length} வாடிக்கையாளர்கள் தாமதமாகப் பணம் தரலாம்: ${risky.slice(0, 5).map((c) => `${c.name} ${inr(c.due)}`).join(', ')}.`,
        hi: () => `${risky.length} ग्राहक देर से भुगतान कर सकते हैं: ${risky.slice(0, 5).map((c) => `${c.name} ${inr(c.due)}`).join(', ')}।`,
      }),
      stats: [{ label: 'High risk', value: String(risky.filter((c) => c.level === 'high').length), tone: 'bad' }, { label: 'Medium risk', value: String(risky.filter((c) => c.level === 'medium').length) }],
      rows: risky.slice(0, 10).map((c) => ({ title: c.name, sub: `${inr(c.due)} due · ${c.reasons.join(' · ')}`, tone: c.level === 'high' ? 'bad' : undefined, ...(c.open === false ? {} : { to: `/customers/${c.customerId}` }) })),
      more: { label: 'Open forecasts', to: '/mango?tab=forecasts' },
    };
  },
};
