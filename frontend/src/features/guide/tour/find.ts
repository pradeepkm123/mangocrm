/**
 * Finding the real element a walkthrough step points at, without adding hooks to every page: by role,
 * accessible name, label text or exact visible text (the same things a person reads on screen).
 */

const norm = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim()

export function visible(el: Element | null | undefined): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false
  if (!el.getClientRects().length) return false
  const cs = getComputedStyle(el)
  return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05
}

const all = (sel: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLElement>(sel)].filter(visible)

/** First visible match of a CSS selector. */
export const q = (sel: string, root: ParentNode = document) => all(sel, root)[0] || null

/** Text a person sees on (or hears for) an element. */
const textOf = (el: Element) => norm(el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.textContent)

/** First visible element matching `sel` whose text equals (string) or matches (RegExp) `text`. */
export function byText(sel: string, text: string | RegExp, root: ParentNode = document) {
  return all(sel, root).find((el) => (typeof text === 'string' ? textOf(el) === text : text.test(textOf(el)))) || null
}

/** The open dialog (or sheet) whose title matches. */
export function dialog(title: string | RegExp) {
  return all('[role="dialog"]:not([data-guide-ui])').find((d) => {
    const id = d.getAttribute('aria-labelledby')
    const t = norm(id ? document.getElementById(id)?.textContent : d.querySelector('h2,h3')?.textContent)
    return typeof title === 'string' ? t === title : title.test(t)
  }) || null
}

/** The form control a label names (aria-labelledby, <label for>, or a label wrapping it). */
export function control(root: ParentNode | null, label: string | RegExp, sel = 'input,select,textarea') {
  if (!root) return null
  const match = (t: string) => (typeof label === 'string' ? t.startsWith(label) : label.test(t))
  for (const el of all(sel, root)) {
    const ids = el.getAttribute('aria-labelledby')
    if (ids && ids.split(' ').some((id) => match(norm(document.getElementById(id)?.textContent)))) return el
    if (el.id && match(norm(document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent))) return el
    const wrap = el.closest('label')
    if (wrap && match(norm(wrap.textContent))) return el
    if (match(norm(el.getAttribute('aria-label')))) return el
  }
  return null
}

/** A panel/section by the text of its heading. */
export function section(heading: string | RegExp) {
  const h = all('h2,h3').find((x) => (typeof heading === 'string' ? norm(x.textContent) === heading : heading.test(norm(x.textContent))))
  return (h?.closest('section') as HTMLElement | null) || null
}

/** A link to a page in whichever navigation is on screen (desktop rail, favourites, phone bar, "All pages"). */
export function navLink(path: string) {
  return (
    q(`nav[aria-label="Main"] a[href="${path}"]`) ||
    q(`nav[aria-label="Favourites"] a[href="${path}"]`) ||
    q(`nav[aria-label="Mobile"] a[href="${path}"]`) ||
    q(`[role="dialog"] a[href="${path}"]`) ||
    q('nav[aria-label="Mobile"] button[aria-haspopup="dialog"]')
  )
}

/** The value of a field right now (for "filled" and "changed" checks). */
export const valueOf = (el: Element | null) => (el && 'value' in el ? String((el as HTMLInputElement).value ?? '') : '')
