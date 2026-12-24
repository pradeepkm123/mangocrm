import { z } from 'zod';
import { can, assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { escapeRegex } from '../../utils/query.js';
import { KnowledgeDoc } from './models.js';

/**
 * The knowledge centre: the company's own documents (policies, price rules, how-tos). Everyone reads
 * the published ones; people who manage settings write them. An answer is a passage of one document,
 * picked by the words of the question, and always names the document and its version. When no
 * passage matches well enough, there is no answer: nothing is made up.
 */
export const S = {
  doc: z.object({
    title: z.string().trim().min(2).max(160),
    body: z.string().trim().min(10).max(20000),
    tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
    status: z.enum(['published', 'draft']).optional(),
  }),
  list: z.object({ q: z.string().trim().max(200).optional() }),
  ask: z.object({ q: z.string().trim().min(2).max(300) }),
  idParam: z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) }),
};
S.update = S.doc.partial();

export const writes = (ctx) => can(ctx, 'settings.manage');
const shown = (ctx) => (writes(ctx) ? {} : { status: 'published' });
const view = (d, full = true) => ({
  id: String(d._id), title: d.title, tags: d.tags || [], status: d.status, version: d.version,
  updatedAt: d.updatedAt, updatedByName: d.updatedByName || null,
  ...(full ? { body: d.body } : { preview: d.body.slice(0, 220) }),
});
// One of each tag, ignoring case; the first spelling is kept.
const cleanTags = (tags) => { const seen = new Map(); for (const x of tags || []) if (!seen.has(x.toLowerCase())) seen.set(x.toLowerCase(), x); return [...seen.values()]; };

export async function listDocs(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId, ...shown(ctx) };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    f.$or = [{ title: rx }, { tags: rx }, { body: rx }];
  }
  const docs = await KnowledgeDoc.find(f).sort({ updatedAt: -1 }).limit(200).lean();
  return docs.map((d) => view(d, false));
}

export async function getDoc(ctx, docId) {
  const d = await KnowledgeDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(docId), ...shown(ctx) }).lean();
  if (!d) throw ApiError.notFound('Document not found');
  return view(d);
}

export async function createDoc(ctx, input) {
  if (!writes(ctx)) throw ApiError.forbidden('Only people who manage settings write company documents');
  const d = await KnowledgeDoc.create({ tenantId: ctx.tenantId, ...input, tags: cleanTags(input.tags), createdBy: ctx.userId, updatedBy: ctx.userId, updatedByName: ctx.userName });
  await audit(ctx, 'knowledge.create', { entity: 'KnowledgeDoc', entityId: d._id, summary: `Added the document “${d.title}”` });
  return view(d.toObject());
}

export async function updateDoc(ctx, docId, input) {
  if (!writes(ctx)) throw ApiError.forbidden('Only people who manage settings change company documents');
  const d = await KnowledgeDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(docId) });
  if (!d) throw ApiError.notFound('Document not found');
  const wording = (input.title !== undefined && input.title !== d.title) || (input.body !== undefined && input.body !== d.body);
  Object.assign(d, { ...input, ...(input.tags ? { tags: cleanTags(input.tags) } : {}), updatedBy: ctx.userId, updatedByName: ctx.userName });
  if (wording) d.version += 1;
  await d.save();
  await audit(ctx, 'knowledge.update', { entity: 'KnowledgeDoc', entityId: d._id, summary: `Changed the document “${d.title}”${wording ? ` (version ${d.version})` : ''}` });
  return view(d.toObject());
}

export async function removeDoc(ctx, docId) {
  if (!writes(ctx)) throw ApiError.forbidden('Only people who manage settings remove company documents');
  const d = await KnowledgeDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(docId) });
  if (!d) throw ApiError.notFound('Document not found');
  d.deletedAt = new Date();
  d.deletedBy = ctx.userId;
  await d.save();
  await audit(ctx, 'knowledge.delete', { entity: 'KnowledgeDoc', entityId: d._id, summary: `Removed the document “${d.title}”` });
}

// ------------------------------------------------------------------------------------------------
// Answering

// The little words of a question, in English, Tamil and Hindi ("what", "என்ன", "क्या"): they say nothing about the topic.
const STOP = new Set([
  ...'a an and are as at be by can do does for from how i if in is it its me my of on or our should the their them there this to us was we what when where which who why will with you your'.split(' '),
  ...'என்ன எது எவை எப்படி எங்கே எப்போது யார் ஏன் நம் நமது நம்முடைய எங்கள் உங்கள் என் இது அது ஒரு மற்றும் உள்ளது இருக்கிறது பற்றி சொல்லுங்கள் சொல்'.split(' '),
  ...'क्या है हैं का की के को में से पर और हम हमारा हमारी हमारे मेरा मेरी यह वह कैसे कब कहाँ कहां कौन क्यों एक बारे बताओ बताइए'.split(' '),
]);
// Letters with their vowel signs (\p{M}): without them a Tamil or Hindi word falls apart ("கொள்கை" into "க", "ள", "க").
export const words = (s) => (String(s).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []).filter((w) => w.length > 1 && !STOP.has(w));
// Same word, or one is the start of the other for longer words (refund / refunds / refunded).
const hit = (q, w) => q === w || (q.length >= 4 && w.length >= 4 && (w.startsWith(q) || q.startsWith(w)));

/** Passages of a document: its paragraphs, long ones cut into a few sentences each. */
export function passages(body) {
  const out = [];
  for (const para of String(body).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    if (para.length <= 700) { out.push(para); continue; }
    const sentences = para.match(/[^.!?।]+[.!?।]+|\S[^.!?।]*$/g) || [para];
    let cur = '';
    for (const s of sentences) {
      if ((cur + s).length > 600 && cur) { out.push(cur.trim()); cur = ''; }
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out;
}

/**
 * How well a passage answers: `hits`, the question's words it has (each once); `score` adds half a
 * point for each also in the document's title or tags, to rank passages that already match.
 */
export function scorePassage(qWords, text, title) {
  const ws = [...new Set(words(text))];
  const ts = [...new Set(words(title))];
  let hits = 0;
  let extra = 0;
  for (const q of new Set(qWords)) {
    if (ws.some((w) => hit(q, w))) hits += 1;
    if (ts.some((w) => hit(q, w))) extra += 0.5;
  }
  return { hits, score: hits ? hits + extra : 0 };
}

export async function askKnowledge(ctx, question) {
  const q = words(question);
  if (!q.length) return { answer: null, more: [] };
  const base = { tenantId: ctx.tenantId, status: 'published' };
  let docs = await KnowledgeDoc.find({ ...base, $text: { $search: q.join(' ') } }, { score: { $meta: 'textScore' } }).sort({ score: { $meta: 'textScore' } }).limit(8).lean();
  if (!docs.length) {
    const rx = q.filter((w) => w.length >= 4).map((w) => new RegExp(escapeRegex(w.slice(0, Math.max(4, w.length - 2))), 'i'));
    if (rx.length) docs = await KnowledgeDoc.find({ ...base, $or: rx.flatMap((r) => [{ title: r }, { body: r }, { tags: r }]) }).limit(8).lean();
  }
  const need = q.length <= 2 ? 1 : 2;
  const found = [];
  for (const d of docs) {
    let best = null;
    for (const p of passages(d.body)) {
      const s = scorePassage(q, p, `${d.title} ${(d.tags || []).join(' ')}`);
      if (!best || s.score > best.score) best = { ...s, text: p };
    }
    if (best && best.hits >= need) found.push({ score: best.score, text: best.text, source: { id: String(d._id), title: d.title, version: d.version, updatedAt: d.updatedAt } });
  }
  found.sort((a, b) => b.score - a.score);
  return { answer: found[0] || null, more: found.slice(1, 3) };
}
