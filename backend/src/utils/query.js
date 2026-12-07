/** Escape user input for safe use inside a RegExp (prevents ReDoS / regex injection). */
export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parsePaging(q, { maxLimit = 100, defaultLimit = 25 } = {}) {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, parseInt(q.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

/** sort=-createdAt,name → { createdAt: -1, name: 1 } limited to allowed fields. */
export function parseSort(sort, allowed, fallback = { createdAt: -1 }) {
  if (!sort) return fallback;
  const out = {};
  for (const part of String(sort).split(',')) {
    const desc = part.startsWith('-');
    const f = desc ? part.slice(1) : part;
    if (allowed.includes(f)) out[f] = desc ? -1 : 1;
  }
  return Object.keys(out).length ? out : fallback;
}

export const pageMeta = (total, { page, limit }) => ({ total, page, limit, pages: Math.ceil(total / limit) || 1 });
