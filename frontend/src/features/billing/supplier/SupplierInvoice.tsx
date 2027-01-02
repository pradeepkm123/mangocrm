import { useMemo, type CSSProperties } from 'react'
import { MoveHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { A4, FRAME_H, FRAME_W, MARGIN, REF, S, typeset, type FontKey, type ImageNode, type Measure, type Node, type PageOut, type RuleNode, type RupeeNode, type TextNode } from './layout'
import type { InvoiceSheet } from './types'

/**
 * The supplier-format tax invoice on screen: the paper the server's PDF prints (backend billing-plus/pdf-supplier.js), every page of it
 * one under the other, the header, the table head and the foot repeated on each page as on the PDF.
 *
 * It calculates nothing. The server's sheet carries every number and every sentence; `typeset` (layout.ts) breaks the text into lines and
 * the lines into pages with the PDF's own numbers, and this file draws what it returns. All sizes are in points on the A4 page and are
 * turned into a share of the width the paper really has (`cqw`, the width of the container round it), so the paper looks the same at
 * every width, like a picture of the page.
 *
 * On a phone the paper does not shrink below PAPER_MIN px (its small type would be unreadable): it sits in a box that scrolls sideways,
 * with a line above it that says so. The paper stays white in the dark theme, like the GST invoice. Printing from the browser (Ctrl+P)
 * prints the pages alone, A4, without the app around them; the Print button of the screens opens the PDF instead.
 */

/** The narrowest the paper is drawn, in px: body text is then 11 px, as on the GST invoice. */
const PAPER_MIN = 720
/** The widest it is drawn, in px. */
const PAPER_MAX = 920

const FAMILY = 'Arial, "Liberation Sans", Helvetica, sans-serif'

/* ---- measuring text with the browser's own font (the same font the page draws with) ---- */
let canvas: CanvasRenderingContext2D | null | undefined
const widths = new Map<string, number>()
const measure: Measure = (text: string, size: number, font: FontKey) => {
  if (canvas === undefined) canvas = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (!canvas) return text.length * size * (font.includes('b') ? 0.56 : 0.52)
  const key = `${font}|${text}`
  let w = widths.get(key)
  if (w === undefined) {
    canvas.font = `${font.includes('i') ? 'italic ' : ''}${font.includes('b') ? 'bold ' : ''}100px ${FAMILY}`
    w = canvas.measureText(text).width / 100
    if (widths.size > 20000) widths.clear()
    widths.set(key, w)
  }
  return w * size
}

/** A length in points on the A4 page as a share of the paper's width. */
const u = (pt: number) => `${((pt * 100) / A4.w).toFixed(4)}cqw`
/** A rule is at least one screen pixel thick. */
const hair = (pt: number) => `max(1px, ${u(pt)})`
/** Where the baseline of a line sits in a line box of 1.2 times the font size (Arial and its twins). */
const BASE = (1.2 - 1.117) / 2 + 0.905

const INK = '#000'

function Text({ n }: { n: TextNode }) {
  const style: CSSProperties = {
    position: 'absolute',
    top: u(n.y - BASE * n.size),
    fontSize: u(n.size),
    lineHeight: u(1.2 * n.size),
    whiteSpace: 'pre',
    fontWeight: n.f.includes('b') ? 700 : 400,
    fontStyle: n.f.includes('i') ? 'italic' : 'normal',
    textDecoration: n.u ? 'underline' : undefined,
  }
  if (n.a === 'l') style.left = u(n.x)
  else if (n.a === 'r') style.right = u(FRAME_W - n.x)
  else {
    style.left = u(n.x)
    style.transform = 'translateX(-50%)'
  }
  return <span style={style}>{n.s}</span>
}

function Rule({ n }: { n: RuleNode }) {
  return <i aria-hidden style={{ position: 'absolute', left: u(n.x), top: u(n.y), width: n.dir === 'v' ? hair(n.w) : u(n.w), height: n.dir === 'h' ? hair(n.h) : u(n.h), background: INK }} />
}

function Picture({ n }: { n: ImageNode }) {
  return (
    <img
      src={n.src}
      alt=""
      draggable={false}
      onError={(e) => {
        // A picture that cannot be read leaves its place empty: the page never breaks for it.
        e.currentTarget.style.visibility = 'hidden'
      }}
      style={{
        position: 'absolute',
        left: u(n.x),
        top: u(n.y),
        width: u(n.w),
        height: u(n.h),
        objectFit: 'contain',
        objectPosition: n.a === 'l' ? 'left center' : n.a === 'r' ? 'right center' : 'center',
        // A scanned signature or seal has a white background: multiplied, it does not hide the text under it (as in the PDF).
        mixBlendMode: n.multiply ? 'multiply' : undefined,
      }}
    />
  )
}

/** The rupee sign drawn as a shape, as the PDF draws it (the fonts of some phones have none): two bars, a bowl and a leg. */
function Rupee({ n }: { n: RupeeNode }) {
  const w = n.size * 0.62
  const h = n.size * 0.72
  return (
    <svg aria-hidden viewBox="0 0 62 72" style={{ position: 'absolute', left: u(n.x), top: u(n.y - h), width: u(w), height: u(h), overflow: 'visible' }} fill="none" stroke={INK} strokeWidth={7} strokeLinecap="butt" strokeLinejoin="miter">
      <path d="M5 6H57M5 24H57M13 6H31C51 6 51 38 31 38H13M21 38L47 70" />
    </svg>
  )
}

function Nodes({ nodes }: { nodes: Node[] }) {
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.k) {
          case 'text':
            return <Text key={i} n={n} />
          case 'rule':
            return <Rule key={i} n={n} />
          case 'img':
            return <Picture key={i} n={n} />
          case 'rupee':
            return <Rupee key={i} n={n} />
          case 'group':
            // A group is only for the reader of the screen: its box does not exist. The copies of the header and the foot on page 2 and later are hidden from it.
            return (
              <div key={i} role={n.hidden ? undefined : 'group'} aria-label={n.hidden ? undefined : n.label} aria-hidden={n.hidden || undefined} style={{ display: 'contents' }}>
                <Nodes nodes={n.kids} />
              </div>
            )
        }
      })}
    </>
  )
}

function Page({ page, count }: { page: PageOut; count: number }) {
  return (
    <div
      data-sp-page
      role="group"
      aria-label={`Page ${page.n} of ${count}`}
      className="border border-line bg-white shadow-panel print:border-0 print:shadow-none"
      style={{ position: 'relative', width: '100%', aspectRatio: `${A4.w} / ${A4.h}`, color: INK, fontFamily: FAMILY, overflow: 'hidden' }}
    >
      <div style={{ position: 'absolute', left: u(MARGIN), top: u(MARGIN), width: u(FRAME_W), height: u(FRAME_H) }}>
        <Nodes nodes={page.nodes} />
        <div aria-hidden style={{ position: 'absolute', inset: 0, border: `${hair(REF.rule.thin * S)} solid ${INK}`, pointerEvents: 'none' }} />
      </div>
    </div>
  )
}

/**
 * The browser's own print (Ctrl+P) while the paper is on the screen: A4 pages, nothing else. Everything that is neither the paper nor
 * what holds it is hidden; what holds it loses its size, padding and frame so the pages start at the top of the paper.
 */
const PRINT_CSS = `
@container sp (max-width: ${PAPER_MIN - 1}px) { [data-sp-hint] { display: flex; } }
@media print {
  @page { size: A4; margin: 0; }
  html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; height: auto !important; min-height: 0 !important; overflow: visible !important; }
  body:has([data-sp-root]) *:not(:has([data-sp-root])):not([data-sp-root]):not([data-sp-root] *) { display: none !important; }
  body:has([data-sp-root]) *:has([data-sp-root]) {
    display: block !important; position: static !important; width: auto !important; height: auto !important; min-height: 0 !important; max-height: none !important;
    overflow: visible !important; margin: 0 !important; padding: 0 !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important;
    background: none !important; transform: none !important; translate: none !important; inset: auto !important; opacity: 1 !important; filter: none !important;
    backdrop-filter: none !important; animation: none !important; contain: none !important; float: none !important;
  }
  [data-sp-root] { display: block !important; width: auto !important; margin: 0 !important; padding: 0 !important; container-type: normal !important; }
  [data-sp-hint] { display: none !important; }
  [data-sp-scroll] { display: block !important; overflow: visible !important; margin: 0 !important; padding: 0 !important; border: 0 !important; }
  [data-sp-sheet] { width: 210mm !important; min-width: 0 !important; max-width: none !important; margin: 0 !important; }
  [data-sp-page] { width: 210mm !important; height: 296.4mm !important; aspect-ratio: auto !important; margin: 0 !important; break-after: page; break-inside: avoid; }
  [data-sp-page]:last-child { break-after: auto; }
}
`

/** `<SupplierInvoice sheet={...} />`: the boxed A4 paper of one InvoiceSheet, every page of it. */
export function SupplierInvoice({ sheet, className }: { sheet: InvoiceSheet; className?: string }) {
  const pages = useMemo(() => typeset(sheet, measure), [sheet])
  return (
    <section data-sp-root aria-label={`${sheet.title} ${sheet.meta.number}`.trim()} className={cn('w-full', className)} style={{ containerType: 'inline-size', containerName: 'sp' }}>
      <style>{PRINT_CSS}</style>
      <p data-sp-hint role="note" className="mb-2 hidden items-center gap-2 rounded-control border border-line bg-s2 px-3 py-2 text-xs text-dim">
        <MoveHorizontal className="h-4 w-4 shrink-0" aria-hidden />
        Scroll sideways to see the whole page. Print and PDF give the paper copy.
      </p>
      <div data-sp-scroll role="region" aria-label="Invoice pages, scrolls sideways on a narrow screen" tabIndex={0} className="overflow-x-auto rounded-control">
        <div data-sp-sheet className="mx-auto flex flex-col gap-4 print:gap-0" style={{ minWidth: PAPER_MIN, maxWidth: PAPER_MAX, containerType: 'inline-size' }}>
          {pages.map((p) => (
            <Page key={p.n} page={p} count={pages.length} />
          ))}
        </div>
      </div>
    </section>
  )
}
