/**
 * Widths on the dashboard grid: the same seven the server accepts (a 12-column row: full, three quarters, two
 * thirds, half, one third, one quarter, one sixth). The class names are written out in full, never built from
 * strings, so Tailwind finds them.
 */
export const SPANS = [12, 9, 8, 6, 4, 3, 2] as const
export type Span = (typeof SPANS)[number]

export const SPAN_LABEL: Record<Span, string> = {
  12: 'Full width',
  9: 'Three quarters',
  8: 'Two thirds',
  6: 'Half',
  4: 'One third',
  3: 'One quarter',
  2: 'One sixth',
}

export const isSpan = (n: unknown): n is Span => typeof n === 'number' && (SPANS as readonly number[]).includes(n)

/**
 * How a widget behaves on smaller screens.
 * - `block`: a card or table; full width on phones and tablets, the chosen width on large screens.
 * - `tile`: a small figure; two to a row on phones (full width when it was made two thirds or more), two or three on tablets.
 * - `pair`: a small card; full width on phones, two to a row on tablets.
 */
export type Size = 'block' | 'tile' | 'pair'

const LG: Record<Span, string> = {
  12: 'lg:col-span-12',
  9: 'lg:col-span-9',
  8: 'lg:col-span-8',
  6: 'lg:col-span-6',
  4: 'lg:col-span-4',
  3: 'lg:col-span-3',
  2: 'lg:col-span-2',
}

const MD_TILE: Record<Span, string> = {
  12: 'md:col-span-12',
  9: 'md:col-span-12',
  8: 'md:col-span-12',
  6: 'md:col-span-6',
  4: 'md:col-span-6',
  3: 'md:col-span-6',
  2: 'md:col-span-4',
}

const MD_PAIR: Record<Span, string> = {
  12: 'md:col-span-12',
  9: 'md:col-span-12',
  8: 'md:col-span-12',
  6: 'md:col-span-6',
  4: 'md:col-span-6',
  3: 'md:col-span-6',
  2: 'md:col-span-6',
}

/** The classes that place a widget of this width and size in the 12-column grid (phones, tablets, large screens). */
export function spanClass(span: Span, size: Size): string {
  if (size === 'block') return `col-span-12 ${LG[span]}`
  const phone = size === 'tile' && span < 8 ? 'col-span-6' : 'col-span-12'
  return `${phone} ${size === 'tile' ? MD_TILE[span] : MD_PAIR[span]} ${LG[span]}`
}
