import type { ReactNode } from 'react'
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

export type List<T> = { items: T[]; total: number; page: number; limit: number }

export function Back({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
      <ArrowLeft className="h-4 w-4" /> {children}
    </Link>
  )
}

export function Tile({ label, value, tone, sub, to }: { label: string; value: ReactNode; tone?: 'bad' | 'ok' | 'warn'; sub?: ReactNode; to?: string }) {
  const body = (
    <>
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
      <p className={cn('mt-1 text-[22px] font-extrabold tabular-nums', tone === 'bad' && 'text-bad', tone === 'ok' && 'text-ok', tone === 'warn' && 'text-warn')}>{value}</p>
      {sub && <p className="mt-0.5 truncate text-xs text-dim">{sub}</p>}
    </>
  )
  const cls = 'block rounded-panel border border-card-line bg-surface px-4 py-3.5 shadow-panel'
  return to ? (
    <Link to={to} className={cn(cls, 'press hover:border-[color-mix(in_srgb,var(--accent)_40%,transparent)]')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  )
}

export const th = 'px-3 py-2'

export function Table({ head, children, min = 560 }: { head: ReactNode; children: ReactNode; min?: number }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full text-[13px]" style={{ minWidth: min }}>
        <thead className="bg-s2 text-left text-xs font-bold text-dim">{head}</thead>
        <tbody>{children}</tbody>
      </table>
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
