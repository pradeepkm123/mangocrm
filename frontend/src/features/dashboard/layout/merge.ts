import { isSpan, type Span } from './spans'

/**
 * The dashboard arrangement as plain data: the list the server keeps ({ id, hidden, span } in the person's order) and
 * the list the screen draws (the same, for the widgets that exist and are available right now). Pure functions only.
 *
 * What the server saves is never the truth about what exists: the screen owns the widgets. So
 *  - a saved id the screen has never heard of is ignored (and dropped on the next save),
 *  - a widget the screen has but the saved list does not mention is shown at the end, visible, at its default width,
 *  - a saved widget that is not available right now (its feature is off, the person lost a permission) stays in the
 *    saved list, in its place, so it comes back as it was.
 */
export type Entry = { id: string; hidden: boolean; span: Span }
export type Item<D extends { id: string }> = { def: D; hidden: boolean; span: Span }

/** What the server accepts at most (modules/dashlayout/rules.js). */
export const MAX_WIDGETS = 80
/** What the server accepts as an id (modules/dashlayout/rules.js). */
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/

/**
 * What the server sent, made safe to draw from. The server checks every layout before it keeps one, so this only matters when the answer is
 * not the server's own (a proxy, an older or newer build that disagrees): an entry that is not a well formed { id, hidden, span } is left out
 * (its widget then takes its standard place and width), the first of a repeated id wins, at most MAX_WIDGETS are read, and anything that is
 * not a list, or leaves nothing, is the same as nothing saved: the standard dashboard. It never throws.
 */
export function cleanEntries(raw: unknown): Entry[] | null {
  if (!Array.isArray(raw)) return null
  const seen = new Set<string>()
  const out: Entry[] = []
  for (const e of raw) {
    if (out.length >= MAX_WIDGETS) break
    if (!e || typeof e !== 'object') continue
    const { id, hidden, span } = e as Record<string, unknown>
    if (typeof id !== 'string' || !ID_RE.test(id) || seen.has(id) || typeof hidden !== 'boolean' || !isSpan(span)) continue
    seen.add(id)
    out.push({ id, hidden, span })
  }
  return out.length ? out : null
}

/** The list to draw: the saved order first, then whatever the saved list does not mention, in the default order. */
export function resolve<D extends { id: string }>(present: D[], saved: Entry[] | null, defaultSpan: (d: D) => Span): Item<D>[] {
  const byId = new Map(present.map((d) => [d.id, d]))
  const out: Item<D>[] = []
  const seen = new Set<string>()
  for (const e of saved || []) {
    const def = byId.get(e.id)
    if (!def || seen.has(e.id)) continue
    seen.add(e.id)
    out.push({ def, hidden: e.hidden, span: e.span })
  }
  for (const def of present) if (!seen.has(def.id)) out.push({ def, hidden: false, span: defaultSpan(def) })
  return out
}

export const toEntries = <D extends { id: string }>(items: Item<D>[]): Entry[] => items.map((i) => ({ id: i.def.id, hidden: i.hidden, span: i.span }))

/**
 * The list to keep after a change: the drawn widgets as arranged, plus the saved entries of widgets that exist but are
 * not drawn right now (each put after the entry that preceded it), and none for ids the screen does not know.
 */
export function withKept<D extends { id: string }>(prev: Entry[] | null, items: Item<D>[], known: (id: string) => boolean): Entry[] {
  const out = toEntries(items)
  const inOut = new Set(out.map((e) => e.id))
  let at = -1
  for (const e of prev || []) {
    if (inOut.has(e.id)) {
      at = out.findIndex((x) => x.id === e.id)
    } else if (known(e.id)) {
      out.splice(at + 1, 0, e)
      inOut.add(e.id)
      at += 1
    }
  }
  return out.slice(0, MAX_WIDGETS)
}

/** Whether two lists draw the same thing: the same widgets, in the same order, as hidden or shown, at the same width. */
export function sameArrangement<D extends { id: string }>(a: Item<D>[], b: Item<D>[]): boolean {
  return a.length === b.length && a.every((x, i) => x.def.id === b[i].def.id && x.hidden === b[i].hidden && x.span === b[i].span)
}

/** The ids of the widgets that are drawn (not hidden), in order. */
export const shownIds = <D extends { id: string }>(items: Item<D>[]) => items.filter((i) => !i.hidden).map((i) => i.def.id)

/**
 * Puts the drawn widgets in a new order. A hidden widget keeps its own place in the list, so showing it again puts it back where
 * it was; the drawn ones fill the other places in the order given.
 */
export function reorderShown<D extends { id: string }>(items: Item<D>[], order: string[]): Item<D>[] {
  const byId = new Map(items.map((i) => [i.def.id, i]))
  let next = 0
  return items.map((i) => (i.hidden ? i : byId.get(order[next++]) || i))
}

/** One drawn widget one place earlier (-1) or later (1) among the drawn ones; the same list when it cannot move. */
export function moveShown<D extends { id: string }>(items: Item<D>[], id: string, by: -1 | 1): Item<D>[] {
  const order = shownIds(items)
  const from = order.indexOf(id)
  const to = from + by
  if (from < 0 || to < 0 || to >= order.length) return items
  const next = [...order]
  next.splice(to, 0, ...next.splice(from, 1))
  return reorderShown(items, next)
}

export const setHidden = <D extends { id: string }>(items: Item<D>[], id: string, hidden: boolean): Item<D>[] => items.map((i) => (i.def.id === id ? { ...i, hidden } : i))
export const setSpan = <D extends { id: string }>(items: Item<D>[], id: string, span: Span): Item<D>[] => items.map((i) => (i.def.id === id ? { ...i, span } : i))
