import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { cn, inr } from '@/lib/utils'
import { Badge, type Tone } from '@/components/ui/misc'
import { useAuth } from '@/store/auth'

/**
 * What this portal login's role allows (backend modules/partners/staff.js): an area's view, manage,
 * approve or export. The business administrator may do everything. The API checks the same.
 */
export function usePortalCan() {
  const can = useAuth((s) => s.profile?.partner?.role?.can)
  return (perm: string) => can == null || can.includes(perm)
}
/** Shows its children only when the role allows the permission (a button the API would refuse). */
export function Can({ perm, children }: { perm: string; children: ReactNode }) {
  return usePortalCan()(perm) ? <>{children}</> : null
}

/** The partner portal's small shared pieces. Money from the server is integer paise. */
export const money = (p?: number | null) => (Number(p) < 0 ? `−${inr(-Number(p), { decimals: true })}` : inr(p, { decimals: true }))

/** What is owed, or below zero the credit held instead ('₹1,180.00 credit'; `word` 'paid ahead' for what we paid a vendor): never a negative debt. */
export const Owed = ({ p, word = 'credit' }: { p?: number | null; word?: string }) => (Number(p) < 0 ? <span className="text-ok">{money(-Number(p))} {word}</span> : <>{money(p)}</>)

export type List<T> = { items: T[]; total: number; page: number; limit: number }

export function Back({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
      <ArrowLeft className="h-4 w-4" /> {children}
    </Link>
  )
}

/**
 * The size of a long amount in a tile, by the tile's own width (the tile is a size container), not the window's: five tiles in a row on a
 * laptop are as narrow as two on a phone. An amount of crores then stays in one piece.
 */
export const tileFigure = (v: unknown) => {
  const n = typeof v === 'string' ? v.length : 0
  return n > 15 ? '@max-[220px]:text-[17px] @max-[155px]:text-[15px] @max-[140px]:text-[13px]' : n > 12 ? '@max-[190px]:text-[17px] @max-[145px]:text-[15px] @max-[128px]:text-[13px]' : ''
}

export function Tile({ label, value, tone, sub, to }: { label: string; value: ReactNode; tone?: 'bad' | 'ok' | 'warn'; sub?: ReactNode; to?: string }) {
  const body = (
    <>
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
      <p className={cn('mt-1 break-words text-[19px] font-extrabold tabular-nums sm:text-[22px]', tileFigure(value), tone === 'bad' && 'text-bad', tone === 'ok' && 'text-ok', tone === 'warn' && 'text-warn')}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-dim [overflow-wrap:anywhere]">{sub}</p>}
    </>
  )
  const cls = '@container block rounded-panel border border-card-line bg-surface px-4 py-3.5 shadow-panel'
  return to ? (
    <Link to={to} className={cn(cls, 'press hover:border-[color-mix(in_srgb,var(--accent)_40%,transparent)]')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  )
}

export const th = 'px-3 py-2'

/** What `stack` does below the small breakpoint: each row becomes a small card, a cell with a data-label showing it (floated left) before its value (an empty cell goes). */
const STACK = [
  'max-sm:block max-sm:[&_thead]:hidden max-sm:[&_tbody]:block max-sm:[&_tr]:block max-sm:[&_tr]:py-1.5 max-sm:[&_td]:block',
  'max-sm:[&_td[data-label]]:flow-root max-sm:[&_td[data-label]]:text-right',
  'max-sm:[&_td[data-label]]:before:float-left max-sm:[&_td[data-label]]:before:mr-3 max-sm:[&_td[data-label]]:before:text-left max-sm:[&_td[data-label]]:before:content-[attr(data-label)] max-sm:[&_td[data-label]]:before:text-xs max-sm:[&_td[data-label]]:before:font-bold max-sm:[&_td[data-label]]:before:text-faint',
  'max-sm:[&_td:empty]:hidden!',
].join(' ')

/**
 * A table that scrolls sideways inside its own box. While columns lie off an edge it says so (a fade
 * at the edge and a line under the table), so an amount never hides unnoticed. A table of amounts that
 * must read on a phone sets `stack` and gives its cells a data-label: below the small breakpoint it is
 * then a list of small cards and nothing scrolls.
 */
export function Table({ head, children, min = 560, stack = false }: { head: ReactNode; children: ReactNode; min?: number; stack?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const look = () => setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 4)
    look()
    el.addEventListener('scroll', look, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(look)
    ro?.observe(el)
    if (el.firstElementChild) ro?.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', look)
      ro?.disconnect()
    }
  }, [])
  return (
    // min-w-0 / max-w-full: as a grid or flex item the table's own minimum width must not stretch its track (the scroll box is inside).
    <div className="min-w-0 max-w-full">
      <div className="relative">
        {/* relative: a header only for screen readers (sr-only is absolute) is then clipped by this box, not left to widen the page. */}
        <div ref={box} className="relative overflow-x-auto rounded-xl border border-line">
          <table className={cn('w-full text-[13px]', stack ? 'sm:min-w-(--table-min)' : 'min-w-(--table-min)', stack && STACK)} style={{ '--table-min': `${min}px` } as CSSProperties}>
            <thead className="bg-s2 text-left text-xs font-bold text-dim">{head}</thead>
            <tbody>{children}</tbody>
          </table>
        </div>
        {more && <span aria-hidden className="pointer-events-none absolute inset-y-px right-px w-10 rounded-r-xl bg-gradient-to-l from-surface to-transparent" />}
      </div>
      {more && <p className="mt-1.5 px-1 text-xs text-dim">Scroll sideways to see every column.</p>}
    </div>
  )
}

/** ?page= in the address, so Back returns to the same page of a list. */
export function usePage() {
  const [sp, setSp] = useSearchParams()
  const page = Math.max(1, Number(sp.get('page')) || 1)
  return {
    page,
    setPage: (p: number) =>
      setSp((s) => {
        s.set('page', String(p))
        return s
      }),
  }
}

/** ?tab= in the address (with the page reset when it changes). */
export function useTab<T extends string>(tabs: readonly T[], fallback: T) {
  const [sp, setSp] = useSearchParams()
  const asked = sp.get('tab') as T | null
  const tab = asked && tabs.includes(asked) ? asked : fallback
  return [tab, (t: T) => setSp(new URLSearchParams({ tab: t }), { replace: true })] as const
}

export const Row = ({ k, v }: { k: string; v: number }) => (
  <div className="flex justify-between">
    <dt className="text-dim">{k}</dt>
    <dd className="tabular-nums">{money(v)}</dd>
  </div>
)

const STATE: Record<string, [string, Tone]> = {
  packed: ['Being packed', 'info'],
  dispatched: ['On the way', 'warn'],
  received: ['Received', 'ok'],
  cancelled: ['Cancelled', 'neutral'],
}
export const StateBadge = ({ s }: { s: string }) => <Badge tone={STATE[s]?.[1] || 'neutral'}>{STATE[s]?.[0] || s}</Badge>

const ORDER: Record<string, [string, Tone]> = { sent: ['Waiting', 'info'], fulfilled: ['Billed', 'ok'], declined: ['Declined', 'bad'], cancelled: ['Cancelled', 'neutral'] }
export const TradeOrderBadge = ({ s }: { s: string }) => <Badge tone={ORDER[s]?.[1] || 'neutral'}>{ORDER[s]?.[0] || s}</Badge>

const RETURN: Record<string, [string, Tone]> = { requested: ['Asked', 'info'], accepted: ['Accepted', 'ok'], declined: ['Declined', 'bad'] }
export const ReturnBadge = ({ s }: { s: string }) => <Badge tone={RETURN[s]?.[1] || 'neutral'}>{RETURN[s]?.[0] || s}</Badge>

const CLAIM: Record<string, [string, Tone]> = {
  raised: ['Raised', 'info'],
  forwarded: ['With the company', 'warn'],
  accepted: ['In service', 'warn'],
  resolved: ['Done', 'ok'],
  rejected: ['Rejected', 'bad'],
}
export const ClaimBadge = ({ s }: { s: string }) => <Badge tone={CLAIM[s]?.[1] || 'neutral'}>{CLAIM[s]?.[0] || s}</Badge>

/** Where a unit's warranty stands (partners/common.js warrantyState): scheduled is the 4-month rule's fixed start (12.2). */
export type Warranty = {
  state: 'none' | 'not_started' | 'grace' | 'scheduled' | 'active' | 'expired'
  startedAt?: string; endsAt?: string; endsBy?: string; graceEndsAt?: string; startedBy?: string | null; months?: number | null
  daysLeft?: number | null; graceDaysLeft?: number | null; eligible?: boolean
}
export function WarrantyBadge({ w }: { w: Warranty }) {
  const d = (x?: string) => (x ? new Date(x).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
  if (w.state === 'active') return <Badge tone="ok">Until {d(w.endsAt)}</Badge>
  if (w.state === 'expired') return <Badge tone="bad">Ended {d(w.endsAt)}</Badge>
  if (w.state === 'grace') return <Badge tone="info">Starts by {d(w.graceEndsAt)}</Badge>
  if (w.state === 'scheduled') return <Badge tone="info">Starts {d(w.graceEndsAt)}</Badge>
  if (w.state === 'not_started') return <Badge>Starts at sale</Badge>
  return <Badge>No warranty</Badge>
}

/** A unit's warranty in lines (12.3): start, end, what is left and whether it can be serviced. */
export function WarrantyFacts({ w }: { w: Warranty }) {
  const d = (x?: string) => (x ? new Date(x).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '')
  const rows: [string, string][] = []
  if (w.state === 'scheduled') rows.push(['Starts on', d(w.graceEndsAt)], ['Ends on', d(w.endsAt)])
  if (w.state === 'grace') rows.push(['Starts', `at the sale, or on ${d(w.graceEndsAt)}`], ['Ends by', d(w.endsBy)])
  if ((w.state === 'scheduled' || w.state === 'grace') && w.graceDaysLeft != null) rows.push(['Grace period', w.graceDaysLeft > 0 ? `${w.graceDaysLeft} days left` : 'Ended'])
  if (w.startedAt) rows.push(['Started', d(w.startedAt)], [w.state === 'expired' ? 'Ended' : 'Ends on', d(w.endsAt)])
  if (w.state === 'active' && w.daysLeft != null) rows.push(['Left', w.daysLeft > 60 ? `about ${Math.round(w.daysLeft / 30.4)} months` : `${w.daysLeft} days`])
  if (w.months) rows.push(['Warranty', `${w.months} months`])
  if (w.eligible !== undefined) rows.push(['Service', w.eligible ? (w.state === 'active' ? 'Under warranty' : w.state === 'scheduled' || w.state === 'grace' ? 'A claim goes to the seller' : 'Can be claimed') : 'Not under warranty'])
  return (
    <>
      {rows.map(([k, v]) => (
        <p key={k} className="flex justify-between gap-2"><span className="text-dim">{k}</span> <span className="text-right">{v}</span></p>
      ))}
    </>
  )
}

/** Serial numbers typed or scanned one per line (or separated by commas/spaces), upper-cased. */
export const serialsOf = (text: string) => [...new Set(text.split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))]
