import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, History, TriangleAlert, type LucideIcon } from 'lucide-react'
import { cn, fmtDateTime } from '@/lib/utils'
import { Badge, Empty, Panel, Skeleton } from '@/components/ui/misc'
import { NAV_SECTIONS } from '@/components/layout/nav'
import type { Overview } from './types'
import { actionLabel, actionTone } from './util'

/**
 * The layout of the Human Resources landing page (HrmsHome.tsx holds the data): the sections, the cards of a
 * section, the number tiles of a card and the latest-activity list.
 *
 * Nothing here knows how many cards or tiles there will be. Rows are planned from what fits the width the
 * element really has (see `planRows`): every row is full, rows differ by at most one item, and the items of a
 * row are as tall as the tallest, so a section with one card, two cards or nine looks composed alike.
 */

export type Stat = { label: string; value: ReactNode; tone?: 'warn' | 'ok' }
export type Area = { to: string; icon: LucideIcon; title: string; text: string; stats: Stat[]; section: (typeof NAV_SECTIONS)[number] }

/** One true line under a section heading (only for the headings we know). */
const SECTION_ABOUT: Record<string, string> = {
  'Employee Engagement': 'News for everyone, company events and the complaints employees raise.',
  'Employee Management': 'What is kept on file for each employee.',
  'Exit Management': 'From a resignation to the final payment.',
  'Asset Management': 'What the company has given to its people, and what is due back.',
  Administration: 'How HR is run, and the record of what was done.',
}

/**
 * The gaps the plan counts with. The CSS uses the same pixels (gap-[16px], gap-[8px]), not rem, and so do the container
 * queries below (@[960px] and the like): the minimum widths (304 px for a card, 128 px for a tile) are pixels, so a raised
 * browser text size must not move them. The same goes for what a card spends on its icon, arrow, padding and gaps: in rem they would grow
 * with the text size and leave the words less room than the plan counted on (a long title then broke in the middle of a word).
 */
const CARD_GAP = 16
const TILE_GAP = 8

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)
const lcm = (a: number, b: number) => (a / gcd(a, b)) * b

/**
 * Splits `count` items into as few rows as `fit` (the most that fit side by side) allows, and makes the rows
 * as even as they can be: 5 items that fit 4 across become 3 + 2, not 4 + 1. The grid has `columns` tracks and
 * item i spans `spans[i]` of them, so a row of 3 and a row of 2 both fill the whole width, with no hole.
 */
function planRows(count: number, fit: number) {
  if (count < 1) return { columns: 1, spans: [] as number[] }
  const rows = Math.ceil(count / Math.max(1, Math.min(count, fit)))
  const base = Math.floor(count / rows)
  const extra = count % rows
  const sizes = Array.from({ length: rows }, (_, r) => base + (r < extra ? 1 : 0))
  const columns = sizes.reduce(lcm, 1)
  return { columns, spans: sizes.flatMap((k) => Array<number>(k).fill(columns / k)) }
}

/**
 * Measures the element and plans its rows. What is inside is drawn only after the first measure: a child measures itself in its own
 * layout effect, which runs before its parent's, so a child drawn at once would plan for a grid that is not yet in its final shape,
 * and the page would show that for a moment (tiles in the wrong rows, a card too tall) before it corrected itself.
 *
 * Items are at least `minItem` px wide, `gap` px apart, at most `maxPerRow` in a row.
 */
function useRows<T extends HTMLElement>(count: number, minItem: number, gap: number, maxPerRow = Infinity) {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => setWidth(Math.floor(el.clientWidth))
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const fit = Math.min(maxPerRow, Math.max(1, Math.floor((width + gap) / (minItem + gap))))
  const plan = planRows(count, fit)
  // `measured` is false until the element has been measured: what sits inside it is drawn only then (see AreaSection and AreaCard).
  return { ref, measured: width > 0, columns: plan.columns, spans: plan.spans, style: { gridTemplateColumns: `repeat(${plan.columns}, minmax(0, 1fr))` } }
}

/**
 * A number on a card. Its side padding is in pixels like the 128 px minimum width it is planned with: in rem it grows with a raised browser text size and
 * leaves a long word ("acknowledgement") two pixels short. A tile that needs a look is tinted and carries a warning sign, so it does not rest on colour alone.
 * The green of a number that is fine is mixed with the text colour: the plain green is 2.9:1 on the light tile, too faint for a number.
 */
function Tile({ stat, span }: { stat: Stat; span: number }) {
  const warn = stat.tone === 'warn'
  return (
    <div
      style={{ gridColumn: `span ${span}` }}
      className={cn('flex min-w-0 flex-col-reverse justify-end gap-0.5 rounded-xl px-[10px] py-2', warn ? 'bg-warn-d ring-1 ring-inset ring-warn/30' : 'bg-s2')}
    >
      <dt className="text-[11.5px] font-bold leading-tight text-dim text-balance [overflow-wrap:anywhere]">{stat.label}</dt>
      <dd className={cn('flex items-center gap-1.5 text-[20px] font-extrabold leading-tight tracking-tight', warn && 'text-warn', stat.tone === 'ok' && 'text-[color-mix(in_srgb,var(--ok)_80%,var(--text))]')}>
        <span className="min-w-0 [overflow-wrap:anywhere]">{stat.value}</span>
        {warn && <TriangleAlert role="img" aria-label="Needs a look" className="h-4 w-4 shrink-0" />}
      </dd>
    </div>
  )
}

/** The arrow at the end of a card: it turns into the accent colour when the card is hovered or focused. */
const arrow = 'h-[28px] w-[28px] shrink-0 place-items-center rounded-full bg-s2 text-faint transition group-hover:bg-accent group-hover:text-accent-fg group-focus-visible:bg-accent group-focus-visible:text-accent-fg'

/**
 * One area of HR: the whole card is the link. The card answers to its own width: narrow, the text sits over the
 * tiles; wide (a section with a single card), the text sits left and the tiles fill the right.
 */
export function AreaCard({ area, span }: { area: Area; span: number }) {
  const tiles = useRows<HTMLDListElement>(area.stats.length, 128, TILE_GAP)
  // A page with no number to give is a card of its words alone: the text takes the whole width (wide), and there is no empty space where tiles would be.
  const bare = area.stats.length === 0
  return (
    <Link
      to={area.to}
      aria-label={`${area.title}: open`}
      style={{ gridColumn: `span ${span}` }}
      className="@container group flex min-w-0 rounded-panel border border-card-line bg-surface shadow-panel transition hover:-translate-y-0.5 hover:border-accent/40 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-[16px] p-[16px] @[384px]:p-[20px] @[960px]:flex-row @[960px]:items-center @[960px]:gap-[32px] @[960px]:p-[24px]">
        <div className={cn('flex min-w-0 items-start gap-[12px]', bare ? 'flex-1' : '@[960px]:w-[34%] @[960px]:max-w-md @[960px]:shrink-0')}>
          <span className="grid h-[44px] w-[44px] shrink-0 place-items-center rounded-2xl bg-tint text-accent" aria-hidden><area.icon className="h-[22px] w-[22px]" /></span>
          <span className="min-w-0 flex-1">
            <b className="block text-[15.5px] leading-snug text-balance [overflow-wrap:anywhere]">{area.title}</b>
            <span className="mt-1 block text-[13px] leading-relaxed text-dim text-pretty [overflow-wrap:anywhere]">{area.text}</span>
          </span>
          <span className={cn(arrow, 'mt-0.5 grid @[960px]:hidden')} aria-hidden>
            <ArrowRight className="h-4 w-4" />
          </span>
        </div>
        {!bare && (
          <dl ref={tiles.ref} style={tiles.style} className="mt-auto grid gap-[8px] @[960px]:mt-0 @[960px]:min-w-0 @[960px]:flex-1">
            {tiles.measured && area.stats.map((s, i) => <Tile key={s.label} stat={s} span={tiles.spans[i] ?? 1} />)}
          </dl>
        )}
        <span className={cn(arrow, 'hidden self-center @[960px]:grid')} aria-hidden>
          <ArrowRight className="h-4 w-4" />
        </span>
      </div>
    </Link>
  )
}

/** A heading with a thin rule, and the cards of that section sharing the row. */
export function AreaSection({ section, areas }: { section: string; areas: Area[] }) {
  const id = `hrms-${section.replace(/\W+/g, '-')}`
  const cards = useRows<HTMLDivElement>(areas.length, 304, CARD_GAP, 4)
  const about = SECTION_ABOUT[section]
  return (
    <section aria-labelledby={id}>
      <div className="mb-1 flex items-center gap-3">
        <h2 id={id} className="shrink-0 text-xs font-extrabold uppercase tracking-wider text-fg">{section}</h2>
        <span className="h-px flex-1 bg-line" aria-hidden />
      </div>
      {about && <p className="mb-3 text-[13px] text-dim">{about}</p>}
      <div ref={cards.ref} style={cards.style} className={cn('grid gap-[16px]', !about && 'mt-3')}>
        {cards.measured && areas.map((a, i) => <AreaCard key={a.to} area={a} span={cards.spans[i] ?? 1} />)}
      </div>
    </section>
  )
}

/**
 * The newest actions, two short lines each. Wide, the list runs down two columns so a row never stretches across the page:
 * a grid that fills its first column, then its second, so the rules between the rows line up and only the last row of each column has none.
 */
function ActivityList({ recent }: { recent: Overview['recent'] }) {
  const half = Math.ceil(recent.length / 2)
  return (
    <div className="@container min-h-0 @[1408px]:max-h-[calc(100dvh-15rem)] @[1408px]:overflow-y-auto">
      <ul style={{ gridTemplateRows: `repeat(${half}, auto)` }} className="@[704px]:grid @[704px]:grid-flow-col @[704px]:grid-cols-2 @[704px]:gap-x-10" aria-label="Latest HR actions">
        {recent.map((r, i) => (
          <li key={r.id} className={cn('border-b border-line py-3 text-[13px]', i === recent.length - 1 && 'border-b-0', i === half - 1 && '@[704px]:border-b-0')}>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <Badge tone={actionTone(r.action)}>{actionLabel(r.action)}</Badge>
              <span className="text-xs text-dim">{fmtDateTime(r.createdAt)}</span>
            </div>
            <p className="mt-1.5 text-pretty [overflow-wrap:anywhere]">{r.summary}</p>
            <p className="mt-0.5 text-xs font-semibold text-dim [overflow-wrap:anywhere]">{r.userName || 'The system'}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ActivityPanel({ recent }: { recent: Overview['recent'] }) {
  return (
    <Panel
      title="Latest activity"
      className="flex min-h-0 flex-col"
      actions={<Link to="/hrms/audit" className="inline-flex min-h-9 items-center text-[13px] font-bold text-accent hover:underline">See the whole history</Link>}
    >
      {!recent.length ? (
        <Empty title="Nothing has been done yet" icon={<History className="h-6 w-6" />}>When someone posts an announcement or sets up an event, it is recorded here.</Empty>
      ) : (
        <ActivityList recent={recent} />
      )}
    </Panel>
  )
}

/**
 * The page body: the sections, and beside them (when the page is wide enough: 1408 px, the width of the sections
 * at 3 cards and the activity) the latest activity. The parent is a size container: it decides by its own width, not
 * the screen's, because the menu can be open or shut. The skeleton uses the same grid, so nothing moves when the cards arrive.
 */
const LANDING_GRID = 'grid items-start gap-x-8 gap-y-9 @[1408px]:grid-cols-[minmax(0,1fr)_352px]'

export function AreaLanding({ areas, recent }: { areas: Area[]; recent: Overview['recent'] }) {
  return (
    <div className={LANDING_GRID}>
      <div className="min-w-0 space-y-9">
        {NAV_SECTIONS.map((section) => {
          const here = areas.filter((a) => a.section === section)
          return here.length ? <AreaSection key={section} section={section} areas={here} /> : null
        })}
      </div>
      <aside className="min-w-0 @[1408px]:sticky @[1408px]:top-24" aria-label="Latest activity">
        <ActivityPanel recent={recent} />
      </aside>
    </div>
  )
}

/** One grey section: the heading, its line, and `count` cards planned like the real ones (same widths, same gaps), `height` tall. */
function SkeletonSection({ count, height }: { count: number; height: string }) {
  const cards = useRows<HTMLDivElement>(count, 304, CARD_GAP, 4)
  return (
    <div>
      <div className="mb-1 flex h-4 items-center gap-3">
        <Skeleton className="h-3 w-36 shrink-0" />
        <span className="h-px flex-1 bg-line" />
      </div>
      <Skeleton className="mb-3 mt-1.5 h-3.5 w-72 max-w-full" />
      <div ref={cards.ref} style={cards.style} className="grid gap-[16px]">
        {Array.from({ length: count }, (_, i) => (
          <div key={i} style={{ gridColumn: `span ${cards.spans[i] ?? 1}` }} className="flex min-w-0">
            <Skeleton className={cn('w-full border border-card-line shadow-panel rounded-panel!', height)} />
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * Grey placeholders while the page loads: the five sections of the real page (4, 4, 6, 6 and 4 cards) and the activity, planned with the same
 * widths and gaps and about as tall as they end up (taller on a phone, where a card is a tall single column), so the page barely moves when the cards arrive.
 */
export function AreasSkeleton() {
  return (
    <div className={LANDING_GRID} aria-busy="true">
      <span className="sr-only" role="status">Loading</span>
      <div className="min-w-0 space-y-9">
        <SkeletonSection count={4} height="h-80 @[900px]:h-[16rem]" />
        <SkeletonSection count={4} height="h-80 @[900px]:h-[12rem]" />
        <SkeletonSection count={6} height="h-80 @[900px]:h-[14rem]" />
        <SkeletonSection count={6} height="h-80 @[900px]:h-[14rem]" />
        <SkeletonSection count={4} height="h-60 @[900px]:h-[10rem]" />
      </div>
      <div className="min-w-0">
        <Skeleton className="h-[30rem] border border-card-line shadow-panel rounded-panel! @[900px]:h-[24rem] @[1408px]:h-[40rem]" />
      </div>
    </div>
  )
}
