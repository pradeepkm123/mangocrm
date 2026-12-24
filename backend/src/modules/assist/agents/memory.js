import { z } from 'zod';
import { can } from '../../../middleware/auth.js';
import { ApiError } from '../../../utils/errors.js';
import { MangoMemory } from '../models.js';
import { t, plural, shortDate } from './common.js';

const STOP = new Set('a an the and or but of to in on at for from by with is are was were be been it its this that these those i me my we our you your he she they them their his her what which who when where how do does did not no yes please remember note keep mind know about forget tell say said'.split(' '));
const MAX_PER_PERSON = 300;

/** The words a memory is found by: lower case, without little words, each once; Tamil and Hindi words keep their vowel signs. */
export const wordsOf = (text) => [...new Set(String(text).toLowerCase().normalize('NFKC').split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length > 1 && !STOP.has(w)))].slice(0, 40);

/** What this person may read: their own notes and the company's. */
const visible = (ctx) => ({ tenantId: ctx.tenantId, $or: [{ scope: 'me', userId: ctx.userId }, { scope: 'company' }] });

/** Notes matching what was asked, the most words in common first (newest first on a tie). */
export async function recall(ctx, q, limit = 5) {
  const words = wordsOf(q);
  const base = visible(ctx);
  const list = await MangoMemory.find(words.length ? { ...base, words: { $in: words } } : base).sort({ createdAt: -1 }).limit(words.length ? 100 : limit).lean();
  if (!words.length) return list;
  const hits = (m) => m.words.filter((w) => words.includes(w)).length;
  return list.sort((a, b) => hits(b) - hits(a)).slice(0, limit);
}

const row = (m) => ({ title: m.text, sub: `${m.scope === 'company' ? `For everyone · added by ${m.userName || 'someone'}` : 'Just for you'} · ${shortDate(m.createdAt)}` });

/** "Remember that Sample Traders pays on the 10th" (level 3: Mango repeats it, the person says yes). */
export const remember = {
  id: 'memory.save',
  agent: 'memory',
  level: 3,
  allowed: () => true,
  args: z.object({ text: z.string().trim().min(3).max(500), scope: z.enum(['me', 'company']).default('me') }).strict(),
  async propose(ctx, a, lang) {
    if (a.scope === 'company' && !can(ctx, 'settings.manage')) throw ApiError.forbidden('Only people who manage settings can add a note for everyone');
    return {
      title: 'Remember this',
      say: t(lang, {
        en: () => `Shall I remember "${a.text}"${a.scope === 'company' ? ' for everyone in the company' : ' just for you'}?`,
        ta: () => `"${a.text}" என்பதை நினைவில் வைக்கவா?`,
        hi: () => `"${a.text}" याद रखूँ?`,
      }),
      stats: [{ label: 'Note', value: a.text }, { label: 'Who sees it', value: a.scope === 'company' ? 'Everyone in the company' : 'Just you' }],
      ...(a.scope === 'me' && can(ctx, 'settings.manage') ? { choices: [{ label: 'For everyone instead', args: { text: a.text, scope: 'company' } }] } : {}),
      proposal: { action: 'Remember', needs: 'confirm', args: a },
    };
  },
  async act(ctx, a, lang) {
    if (a.scope === 'company' && !can(ctx, 'settings.manage')) throw ApiError.forbidden('Only people who manage settings can add a note for everyone');
    if ((await MangoMemory.countDocuments({ tenantId: ctx.tenantId, userId: ctx.userId })) >= MAX_PER_PERSON) throw ApiError.badRequest(`Mango keeps up to ${MAX_PER_PERSON} notes for each person. Forget some first.`);
    const m = await MangoMemory.create({ tenantId: ctx.tenantId, scope: a.scope, userId: ctx.userId, userName: ctx.userName, text: a.text, words: wordsOf(a.text) });
    return {
      title: 'Remembered',
      done: true,
      say: t(lang, { en: () => `Got it. I'll remember that${a.scope === 'company' ? ' for everyone' : ''}.`, ta: () => 'சரி, நினைவில் வைத்துக்கொள்கிறேன்.', hi: () => 'ठीक है, याद रखूँगा।' }),
      rows: [row(m)],
      audit: { entity: 'MangoMemory', entityId: m._id, summary: `Mango remembered a note${a.scope === 'company' ? ' for everyone' : ''}` },
    };
  },
};

/** "What do you know about Sample Traders?" / "What have I asked you to remember?" (level 1). */
export const recallSkill = {
  id: 'memory.find',
  agent: 'memory',
  level: 1,
  allowed: () => true,
  args: z.object({ q: z.string().trim().max(200).optional() }).strict(),
  async run(ctx, { q }, lang) {
    const list = await recall(ctx, q || '', q ? 5 : 10);
    if (!list.length) {
      return { title: 'Notes', empty: true, say: t(lang, { en: () => (q ? `I have nothing noted about ${q}.` : "I haven't been asked to remember anything yet. Say \"remember that…\" to add a note."), ta: () => 'இதைப் பற்றி எதுவும் குறிப்பில் இல்லை.', hi: () => 'इस बारे में कुछ भी याद नहीं है।' }) };
    }
    return {
      title: q ? `Notes about ${q}` : 'What I remember',
      say: t(lang, { en: () => (list.length === 1 ? `I have one note: ${list[0].text}` : `I have ${list.length} notes. The first: ${list[0].text}`), ta: () => `${list.length} குறிப்புகள் உள்ளன. முதலாவது: ${list[0].text}`, hi: () => `${list.length} नोट हैं। पहला: ${list[0].text}` }),
      rows: list.map(row),
    };
  },
};

/** "Forget the note about Sample Traders" (level 3). A company note needs settings.manage. */
export const forget = {
  id: 'memory.forget',
  agent: 'memory',
  level: 3,
  allowed: () => true,
  args: z.object({ q: z.string().trim().max(200).optional(), id: z.string().regex(/^[a-f0-9]{24}$/i).optional() }).strict(),
  async propose(ctx, a, lang) {
    const mayForget = (m) => (m.scope === 'me' ? String(m.userId) === String(ctx.userId) : can(ctx, 'settings.manage'));
    const list = (a.id ? await MangoMemory.find({ ...visible(ctx), _id: a.id }).lean() : await recall(ctx, a.q || '', 5)).filter(mayForget);
    if (!list.length) return { title: 'Forget a note', empty: true, say: t(lang, { en: () => 'I found no note of yours like that to forget.', ta: () => 'மறக்க அப்படி எந்தக் குறிப்பும் இல்லை.', hi: () => 'भूलने के लिए ऐसा कोई नोट नहीं मिला।' }) };
    if (list.length > 1 && !a.id) {
      return {
        title: 'Which note?',
        say: t(lang, { en: () => `I found ${plural(list.length, 'note')}. Which one should I forget?`, ta: () => `${list.length} குறிப்புகள். எதை மறக்க வேண்டும்?`, hi: () => `${list.length} नोट मिले। कौन सा भूलूँ?` }),
        choices: list.map((m) => ({ label: m.text.length > 60 ? `${m.text.slice(0, 57)}…` : m.text, sub: m.scope === 'company' ? 'For everyone' : 'Just for you', args: { id: String(m._id) } })),
      };
    }
    const m = list[0];
    return {
      title: 'Forget this note',
      say: t(lang, { en: () => `Forget "${m.text}"?`, ta: () => `"${m.text}" மறக்கவா?`, hi: () => `"${m.text}" भूल जाऊँ?` }),
      rows: [row(m)],
      proposal: { action: 'Forget', needs: 'confirm', args: { id: String(m._id) } },
    };
  },
  async act(ctx, a, lang) {
    if (!a.id) throw ApiError.badRequest('Pick the note first');
    const m = await MangoMemory.findOne({ ...visible(ctx), _id: a.id });
    if (!m) throw ApiError.notFound('That note was not found');
    if (m.scope === 'me' ? String(m.userId) !== String(ctx.userId) : !can(ctx, 'settings.manage')) throw ApiError.forbidden('Only people who manage settings can forget a note for everyone');
    m.deletedAt = new Date();
    m.deletedBy = ctx.userId;
    await m.save();
    return {
      title: 'Forgotten',
      done: true,
      say: t(lang, { en: () => "Done, I've forgotten it.", ta: () => 'சரி, மறந்துவிட்டேன்.', hi: () => 'ठीक है, भूल गया।' }),
      audit: { entity: 'MangoMemory', entityId: m._id, summary: 'Mango forgot a note' },
    };
  },
};
