/** Trimmed, without repeats (case-insensitive; the first spelling wins), order kept. */
export function tidy(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const v = String(raw).trim().replace(/\s+/g, ' ');
    const k = v.toLowerCase();
    if (!v || seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}
