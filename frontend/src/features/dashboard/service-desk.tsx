import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { CheckCircle2, ChevronRight, ClipboardList, Hammer, Hourglass, IndianRupee, Inbox, UserCheck, UserX, Users, Wallet, Wrench } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn, fmtDateTime, inr, inrShort, ymd } from '@/lib/utils'
import { SERVICE_COLOR, type ServiceStatus } from '@/lib/types'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Avatar, Badge, Empty, ErrorState, Panel, Skeleton } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { DonutWithTable, TrendArea, TrendLines, type Part } from '@/components/charts'
import { MonthNav, dayLabel, monthLabel } from '../hr/ui'
import { useTicketSheet } from '../services/sheet-store'

// ---------- API shapes (GET /dashboard/service-desk, /dashboard/service-desk/crew/:id) ----------
type Who = { name: string; company: string | null }
type Tiles = { new: number; notAssigned: number; assigned: number; inProgress: number; workPending: number; openJobs: number; awaitingPayment: number; resolvedThisMonth: number }
type Ticket = {
  id: string; ticketNo: number; kind: 'Service' | 'Job'; status: ServiceStatus; issueType: string | null; description: string; createdAt: string
  branch: string | null; customer: Who | null; technician: string | null; helper: string | null
}
type Counts = {
  openAsTech: number; openAsHelper: number
  inMonth: { finishedAsTech: number; assignedAsTech: number; finishedAsHelper: number; assignedAsHelper: number }
  allTime: { finishedAsTech: number; finishedAsHelper: number }
}
type CrewRow = Counts & { id: string; name: string; role: string | null; photoUrl: string | null; branch: string | null }
type PaymentRow = {
  id: string; amount: number; mode: string; reference: string | null; receivedAt: string; customer: Who | null
  for: { kind: 'ticket' | 'invoice'; id: string; ref: string; open?: boolean } | null; receivedBy: string | null
}
type Desk = {
  month: string
  tiles: Tiles
  tickets14: { day: string; opened: number; finished: number }[]
  openNow: { status: ServiceStatus; n: number }[]
  issueTypes: { total: number; items: { type: string; n: number; other?: boolean }[] }
  workload: { id: string; name: string; photoUrl: string | null; n: number; branches: string[] }[]
  latest: Ticket[]
  collected?: { today: number; payments: number; customers: number; month: number; monthPayments: number }
  money14?: { day: string; total: number; n: number }[]
  paymentsToday?: PaymentRow[]
  serviceCharges?: { tickets: number; billed: number; paid: number; outstanding: number }
  crew?: { month: string; rows: CrewRow[] }
}
type Member = Counts & {
  user: { id: string; name: string; photoUrl: string | null; branch: string | null }
  month: string
  openJobs: { id: string; ticketNo: number; kind: string; status: ServiceStatus; issueType: string | null; role: 'technician' | 'helper'; technician: string | null; helper: string | null; customer: Who | null; branch: string | null }[]
}

/** Status words used on the service desk (same as the Services tabs). */
const STATUS_TEXT: Partial<Record<ServiceStatus, string>> = { 'In Progress': 'On-process', 'Work Pending': 'Work pending', 'Awaiting Payment': 'Awaiting payment' }
const statusText = (s: ServiceStatus) => STATUS_TEXT[s] || s
/** Open statuses keep one chart colour each (fixed order, validated in index.css). */
const STATUS_SLOT: Partial<Record<ServiceStatus, string>> = {
  New: 'var(--series-1)', Assigned: 'var(--series-2)', 'In Progress': 'var(--series-3)', 'Work Pending': 'var(--series-4)', 'Awaiting Payment': 'var(--series-5)',
}
const SLOTS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)']
const short = (d: string) => dayLabel(d, { day: 'numeric', month: 'short' })
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const openTicket = (id: string, focus?: 'assign') => useTicketSheet.getState().open(id, focus)

/** Dashboard section: live tickets, money and crew. Shown to people who see services on a plan with the service desk. */
export function ServiceDesk() {
  const profile = useAuth((s) => s.profile)
  if (!allowed(profile, { perm: 'services.view', feature: 'service' })) return null
  return <DeskSection />
}

function DeskSection() {
  const now = ymd().slice(0, 7)
  const [month, setMonth] = useState(now)
  const [person, setPerson] = useState<{ id: string; name: string; photoUrl: string | null } | null>(null)
  const q = useQuery({
    queryKey: ['dashboard', 'service-desk', month],
    queryFn: () => get<Desk>(`/dashboard/service-desk${qs({ month: month === now ? undefined : month })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
  const d = q.data
  return (
    <section aria-labelledby="service-desk-title">
      <div className="mb-4">
        <h2 id="service-desk-title" className="text-[22px] font-extrabold tracking-tight">Service desk</h2>
        <p className="text-[13.5px] text-dim">Live tickets, money and crew</p>
      </div>
      {q.error && !d ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !d ? (
        <DeskSkeleton />
      ) : (
        <div className="space-y-4">
          <TileRow d={d} />
          <div className="grid gap-4 @min-[680px]:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <Panel title={<Titled main="Tickets" sub="last 14 days" />} className="min-w-0">
              <TrendLines
                data={d.tickets14}
                x="day"
                xLabel={short}
                series={[{ key: 'opened', label: 'Opened', color: 'var(--series-1)' }, { key: 'finished', label: 'Finished', color: 'var(--series-3)' }]}
                ariaLabel={`Tickets opened and finished per day over the last 14 days: ${sum(d.tickets14, 'opened')} opened, ${sum(d.tickets14, 'finished')} finished`}
                caption="Tickets opened and finished per day, last 14 days"
              />
            </Panel>
            <Panel title="Open tickets now" className="min-w-0">
              <OpenNow d={d} />
            </Panel>
          </div>
          {d.collected && <Money d={d} />}
          <div className="grid gap-4 @min-[680px]:grid-cols-2">
            <Panel title="Issue types" actions={<span className="text-xs text-faint">All tickets</span>} className="min-w-0">
              <DonutWithTable
                parts={d.issueTypes.items.map((t, i): Part => ({ key: t.type, label: t.type, value: t.n, color: t.other ? 'var(--series-other)' : SLOTS[i % SLOTS.length] }))}
                center={d.issueTypes.total}
                centerLabel={d.issueTypes.total === 1 ? 'Ticket' : 'Tickets'}
                ariaLabel={`Tickets by issue type, ${d.issueTypes.total} in all`}
                caption="Tickets by issue type"
                emptyTitle="No tickets yet"
              />
            </Panel>
            <Workload d={d} onPick={d.crew ? setPerson : undefined} />
          </div>
          {d.crew && <CrewTable crew={d.crew} month={month} now={now} onMonth={setMonth} loading={q.isPlaceholderData} onPick={setPerson} />}
          <Latest tickets={d.latest} />
        </div>
      )}
      {person && <CrewDialog person={person} month={month} onClose={() => setPerson(null)} />}
    </section>
  )
}

const sum = <T extends Record<string, unknown>>(rows: T[], k: keyof T) => rows.reduce((a, r) => a + Number(r[k] || 0), 0)

function Titled({ main, sub }: { main: string; sub: string }) {
  return <span>{main} <span className="text-[13px] font-bold text-dim">· {sub}</span></span>
}

function DeskSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading the service desk">
      <div className="grid grid-cols-2 gap-3 @min-[480px]:grid-cols-4 @min-[680px]:grid-cols-5">
        {Array.from({ length: 9 }).map((_, i) => <Skeleton key={i} className={cn('h-[118px] rounded-[22px]', i === 0 && 'col-span-2 @min-[480px]:col-span-4 @min-[680px]:col-span-2')} />)}
      </div>
      <div className="grid gap-4 @min-[680px]:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Skeleton className="h-[300px] rounded-[26px]" />
        <Skeleton className="h-[300px] rounded-[26px]" />
      </div>
    </div>
  )
}

// ---------- Tiles ----------
const TONE = { accent: 'bg-tint text-accent', ok: 'bg-ok-d text-ok', bad: 'bg-bad-d text-bad', warn: 'bg-warn-d text-warn', info: 'bg-info-d text-info' } as const
type TileDef = { key: keyof Tiles; label: string; icon: ReactNode; tone: keyof typeof TONE; to?: string }
const TILES: TileDef[] = [
  { key: 'new', label: 'New tickets', icon: <Inbox className="h-[18px] w-[18px]" />, tone: 'info' },
  { key: 'notAssigned', label: 'Not assigned', icon: <UserX className="h-[18px] w-[18px]" />, tone: 'bad', to: '/services?tab=unassigned' },
  { key: 'assigned', label: 'Assigned', icon: <UserCheck className="h-[18px] w-[18px]" />, tone: 'accent', to: '/services?tab=assigned' },
  { key: 'inProgress', label: 'On-process', icon: <Hammer className="h-[18px] w-[18px]" />, tone: 'warn', to: '/services?tab=in_progress' },
  { key: 'workPending', label: 'Work pending', icon: <Hourglass className="h-[18px] w-[18px]" />, tone: 'warn', to: '/services?tab=pending' },
  { key: 'openJobs', label: 'Open jobs', icon: <ClipboardList className="h-[18px] w-[18px]" />, tone: 'info', to: '/services?tab=open&kind=Job' },
  { key: 'awaitingPayment', label: 'Awaiting payment', icon: <Wallet className="h-[18px] w-[18px]" />, tone: 'bad', to: '/services?tab=awaiting' },
  { key: 'resolvedThisMonth', label: 'Resolved this month', icon: <CheckCircle2 className="h-[18px] w-[18px]" />, tone: 'ok', to: '/services?tab=resolved' },
]

function TileRow({ d }: { d: Desk }) {
  const money = !!d.collected
  return (
    <div className={cn('grid grid-cols-2 gap-3 @min-[480px]:grid-cols-4', money ? '@min-[680px]:grid-cols-5 @min-[1340px]:grid-cols-[minmax(0,1.9fr)_repeat(8,minmax(0,1fr))]' : '@min-[1340px]:grid-cols-8')}>
      {money && <CollectedTile d={d} />}
      {TILES.map((t) => <Tile key={t.key} def={t} value={d.tiles[t.key]} />)}
    </div>
  )
}

const tileCls = 'block min-w-0 rounded-[22px] border border-card-line bg-surface p-4 shadow-panel outline-none'
function Tile({ def, value }: { def: TileDef; value: number }) {
  const body = (
    <>
      <span className={cn('grid h-9 w-9 place-items-center rounded-xl', TONE[def.tone])} aria-hidden>{def.icon}</span>
      <span className="mt-3 block truncate text-[12px] font-bold text-dim">{def.label}</span>
      <b className="mt-1 block text-[26px] font-extrabold leading-none tracking-tight">{value}</b>
    </>
  )
  return def.to ? (
    <Link to={def.to} aria-label={`${def.label}: ${value}`} className={cn(tileCls, 'transition hover:-translate-y-0.5 hover:shadow-pop focus-visible:ring-2 focus-visible:ring-accent')}>{body}</Link>
  ) : (
    <div className={tileCls}>{body}</div>
  )
}

/** The emphasised money tile: today's collections, this month, and service charges still due. */
function CollectedTile({ d }: { d: Desk }) {
  const can = useCan()
  const c = d.collected!
  const sc = d.serviceCharges
  const body = (
    <>
      <span className="flex items-center gap-2.5">
        <span className="grid h-9 w-9 place-items-center rounded-xl bg-white/15" aria-hidden><IndianRupee className="h-[18px] w-[18px]" /></span>
        <span className="text-[12px] font-bold">Collected today</span>
      </span>
      <b className="mt-3 block text-[30px] font-extrabold leading-none tracking-tight">{inr(c.today)}</b>
      <span className="mt-2 block text-[12px] font-semibold leading-snug">
        {plural(c.payments, 'payment')} from {plural(c.customers, 'customer')} · {inr(c.month)} this month
      </span>
      {sc && (
        <span className="block text-[12px] leading-snug" title="Service charges on tickets opened this month (cancelled tickets left out), after discounts">
          {inr(sc.outstanding)} outstanding of {inr(sc.billed)} billed on this month’s tickets
        </span>
      )}
    </>
  )
  const cls = 'col-span-2 block min-w-0 rounded-[22px] bg-accent p-4 text-accent-fg shadow-[0_14px_30px_color-mix(in_srgb,var(--accent)_32%,transparent)] outline-none @min-[480px]:col-span-4 @min-[680px]:col-span-2 @min-[1340px]:col-span-1'
  return can('payments.view') ? (
    <Link to="/payments" aria-label={`Collected today: ${inr(c.today)}. Open payments`} className={cn(cls, 'transition hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2')}>{body}</Link>
  ) : (
    <div className={cls}>{body}</div>
  )
}

// ---------- Open tickets ----------
function OpenNow({ d }: { d: Desk }) {
  const total = d.openNow.reduce((a, s) => a + s.n, 0)
  return (
    <DonutWithTable
      parts={d.openNow.map((s) => ({ key: s.status, label: statusText(s.status), value: s.n, color: STATUS_SLOT[s.status] || 'var(--series-other)' }))}
      center={total}
      centerLabel="Open"
      ariaLabel={`Open tickets by status, ${total} in all`}
      caption="Open tickets by status"
      emptyTitle="No open tickets"
    />
  )
}

// ---------- Money ----------
function Money({ d }: { d: Desk }) {
  const total14 = sum(d.money14 || [], 'total')
  return (
    <div className="grid gap-4 @min-[680px]:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 content-start gap-4">
        <Panel title={<Titled main="Money collected" sub="last 14 days" />} actions={<Badge tone="ok">{inr(total14)}</Badge>} className="min-w-0">
          <TrendArea
            data={d.money14 || []}
            x="day"
            y="total"
            label="Collected"
            xLabel={short}
            format={(v) => inr(v)}
            axisFormat={inrShort}
            height={200}
            ariaLabel={`Money collected per day over the last 14 days, ${inr(total14)} in all`}
            caption="Money collected per day, last 14 days"
          />
        </Panel>
        {d.serviceCharges && <Collection sc={d.serviceCharges} />}
      </div>
      <PaymentsToday rows={d.paymentsToday || []} count={d.collected?.payments || 0} />
    </div>
  )
}

function Collection({ sc }: { sc: NonNullable<Desk['serviceCharges']> }) {
  const pct = sc.billed ? Math.round((sc.paid / sc.billed) * 100) : 0
  const thisMonth = monthLabel(ymd().slice(0, 7))
  return (
    <Panel title="Payment collection" actions={sc.billed ? <Badge tone={pct >= 100 ? 'ok' : 'accent'}>{pct}% paid</Badge> : undefined} className="min-w-0">
      {sc.billed ? (
        <>
          <div className="h-2.5 overflow-hidden rounded-full bg-tint" role="meter" aria-label="Service charges paid" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={`${inr(sc.paid)} of ${inr(sc.billed)} paid`}>
            <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, pct)}%` }} />
          </div>
          <p className="mt-3 text-[13.5px]">
            <b className="tabular-nums">{inr(sc.paid)}</b> <span className="text-dim">of</span> <b className="tabular-nums">{inr(sc.billed)}</b> <span className="text-dim">paid · {inr(sc.outstanding)} outstanding</span>
          </p>
          <p className="mt-1 text-xs text-faint">Service charges after discounts on the {plural(sc.tickets, 'ticket')} opened in {thisMonth}; cancelled tickets are left out.</p>
        </>
      ) : (
        <p className="text-[13px] text-dim">No service charges on tickets opened in {thisMonth} yet.</p>
      )}
    </Panel>
  )
}

const timeOf = (d: string) => new Date(d).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })

function PaymentsToday({ rows, count }: { rows: PaymentRow[]; count: number }) {
  const can = useCan()
  // Beside the chart the card is exactly as tall as the chart and the collection bar together, and a long list scrolls inside it:
  // twenty payments must not make the row (and the white space under the chart) twenty rows tall. Stacked on a phone it is capped at about nine rows.
  return (
    <div className="relative min-h-[22rem] min-w-0">
    <Panel
      title="Payments received today"
      className="flex min-w-0 flex-col @min-[680px]:absolute @min-[680px]:inset-0"
      actions={can('payments.view') && <Link to="/payments" className="inline-flex items-center gap-0.5 text-xs font-bold text-accent hover:underline">All payments <ChevronRight className="h-3.5 w-3.5" /></Link>}
    >
      {rows.length ? (
        <div className="-mx-2 flex min-h-0 flex-1 flex-col px-2">
          <div
            role="region"
            aria-label="Payments received today, latest first"
            tabIndex={0}
            className="max-h-[26rem] min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent @min-[680px]:max-h-none"
          >
          <ul className="divide-y divide-line">
            {rows.map((p) => (
              <li key={p.id} className="flex items-start gap-3 py-2.5 first:pt-0">
                <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-ok-d text-ok" aria-hidden><IndianRupee className="h-4 w-4" /></span>
                <div className="min-w-0 flex-1">
                  <b className="block truncate text-[13.5px]">{p.customer?.name || 'Customer removed'}</b>
                  <span className="block truncate text-xs text-dim">
                    <PaidFor p={p} /> · {p.mode}{p.receivedBy ? ` · by ${p.receivedBy}` : ''}
                  </span>
                </div>
                <span className="shrink-0 text-right">
                  <b className="block text-[13.5px] tabular-nums">{inr(p.amount)}</b>
                  <span className="text-xs text-faint">{timeOf(p.receivedAt)}</span>
                </span>
              </li>
            ))}
          </ul>
          </div>
          {count > rows.length && <p className="mt-2 shrink-0 text-xs text-faint">The latest {rows.length} of {count} payments today.</p>}
        </div>
      ) : (
        <p className="py-8 text-center text-[13px] text-faint">No payments received yet today.</p>
      )}
    </Panel>
    </div>
  )
}

function PaidFor({ p }: { p: PaymentRow }) {
  const can = useCan()
  if (!p.for) return <>On account</>
  if (p.for.kind === 'ticket' && p.for.open === false) return <>Ticket {p.for.ref}</>
  if (p.for.kind === 'ticket')
    return <button type="button" className="font-semibold text-accent hover:underline" onClick={() => openTicket(p.for!.id)}>Ticket {p.for.ref}</button>
  return can('billing.view') && p.for.open !== false ? <Link to={`/billing/${p.for.id}`} className="font-semibold text-accent hover:underline">Invoice {p.for.ref}</Link> : <>Invoice {p.for.ref}</>
}

// ---------- Workload ----------
function Workload({ d, onPick }: { d: Desk; onPick?: (p: { id: string; name: string; photoUrl: string | null }) => void }) {
  const max = Math.max(1, ...d.workload.map((w) => w.n))
  return (
    <Panel title="Technician workload" actions={<span className="text-xs text-faint">Open jobs as technician</span>} className="min-w-0">
      {d.workload.length ? (
        <ul className="space-y-1">
          {d.workload.map((w) => {
            const inner = (
              <>
                <span className="flex min-w-0 items-center gap-2.5">
                  <Avatar name={w.name} src={w.photoUrl} size="sm" />
                  <span className="min-w-0">
                    <b className="block truncate text-[13px]">{w.name}</b>
                    {w.branches.length > 0 && <span className="block truncate text-[11.5px] text-faint">{w.branches.join(', ')}</span>}
                  </span>
                </span>
                <span className="h-2 rounded-full bg-tint" aria-hidden>
                  <span className="block h-full rounded-full" style={{ width: `${(w.n / max) * 100}%`, background: 'var(--series-1)' }} />
                </span>
                <b className="text-right text-[13px] tabular-nums">{w.n}</b>
              </>
            )
            const cls = 'grid w-full grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)_2rem] items-center gap-3 rounded-xl px-1.5 py-1.5 text-left @min-[480px]:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_2rem]'
            const label = `${w.name}: ${plural(w.n, 'open job')}${w.branches.length ? ` · ${w.branches.join(', ')}` : ''}`
            return (
              <li key={w.id} title={label}>
                {onPick ? (
                  <button type="button" aria-label={`${label}. Show their jobs`} onClick={() => onPick(w)} className={cn(cls, 'transition hover:bg-hover')}>{inner}</button>
                ) : (
                  <div className={cls} aria-label={label} role="group">{inner}</div>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="py-8 text-center text-[13px] text-faint">No technician has open jobs right now.</p>
      )}
    </Panel>
  )
}

// ---------- Technicians & helpers ----------
function CrewTable({ crew, month, now, onMonth, loading, onPick }: { crew: NonNullable<Desk['crew']>; month: string; now: string; onMonth: (m: string) => void; loading: boolean; onPick: (p: CrewRow) => void }) {
  return (
    <Panel title="Technicians & helpers" pad={false} className="min-w-0" actions={<MonthNav month={month} onChange={onMonth} max={now} />}>
      <div className={cn('px-5 pb-5 transition-opacity @min-[560px]:px-6', loading && 'opacity-60')} aria-busy={loading}>
        {crew.rows.length > 0 && (
          // Phones get one card per person instead of a table that scrolls sideways.
          <ul className="divide-y divide-line @min-[480px]:hidden">
            {crew.rows.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => onPick(r)} className="flex w-full items-start gap-2.5 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent">
                  <Avatar name={r.name} src={r.photoUrl} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <b className="truncate text-[13px]">{r.name}</b>
                      <span className="shrink-0 text-xs text-dim"><b className="text-ink">{r.openAsTech + r.openAsHelper}</b> open</span>
                    </span>
                    {(r.branch || r.role) && <span className="block truncate text-[11.5px] text-faint">{[r.role, r.branch].filter(Boolean).join(' · ')}</span>}
                    <span className="mt-1 block text-xs tabular-nums text-dim">
                      Technician <b className="text-accent">{r.inMonth.finishedAsTech}</b>/{r.inMonth.assignedAsTech} · Helper <b className="text-accent">{r.inMonth.finishedAsHelper}</b>/{r.inMonth.assignedAsHelper}
                      <span className="text-faint"> · finished/assigned</span>
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {crew.rows.length ? (
          <div className="hidden overflow-x-auto @min-[480px]:block">
          <table className="w-full min-w-[620px] text-[13px]">
            <caption className="sr-only">Open jobs and jobs finished per person, {monthLabel(crew.month)}</caption>
            <thead>
              <tr className="text-left align-bottom text-[11px] font-bold uppercase tracking-wider text-faint">
                <th scope="col" className="py-2 pr-3">Technician</th>
                <th scope="col" className="py-2 pr-3">Open now</th>
                <th scope="col" className="py-2 pr-3">As technician<span className="block font-semibold normal-case tracking-normal">finished / assigned</span></th>
                <th scope="col" className="py-2 pr-3">As helper<span className="block font-semibold normal-case tracking-normal">finished / assigned</span></th>
                <th scope="col" className="py-2">All-time finished</th>
              </tr>
            </thead>
            <tbody>
              {crew.rows.map((r) => {
                const open = r.openAsTech + r.openAsHelper
                return (
                  <tr key={r.id} className="cursor-pointer border-t border-line transition hover:bg-hover" onClick={() => onPick(r)}>
                    <td className="py-2 pr-3">
                      <button type="button" className="flex min-w-0 items-center gap-2.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-accent" onClick={(e) => { e.stopPropagation(); onPick(r) }}>
                        <Avatar name={r.name} src={r.photoUrl} size="sm" />
                        <span className="min-w-0">
                          <b className="block truncate">{r.name}</b>
                          {(r.branch || r.role) && <span className="block truncate text-[11.5px] text-faint">{[r.role, r.branch].filter(Boolean).join(' · ')}</span>}
                        </span>
                      </button>
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      {open ? <><b>{open}</b> <span className="text-xs text-faint">({r.openAsTech} tech · {r.openAsHelper} helper)</span></> : <span className="text-faint">—</span>}
                    </td>
                    <td className="py-2 pr-3 tabular-nums"><b className="text-accent">{r.inMonth.finishedAsTech}</b> <span className="text-dim">/ {r.inMonth.assignedAsTech}</span></td>
                    <td className="py-2 pr-3 tabular-nums"><b className="text-accent">{r.inMonth.finishedAsHelper}</b> <span className="text-dim">/ {r.inMonth.assignedAsHelper}</span></td>
                    <td className="py-2 tabular-nums text-dim">{r.allTime.finishedAsTech} tech · {r.allTime.finishedAsHelper} helper</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </div>
        ) : (
          <Empty title="No technicians yet">People whose role can work on service tickets appear here.</Empty>
        )}
        <p className="mt-3 text-xs text-faint">
          Finished: work marked done (or resolved) in the month. Assigned: tickets the person is on that were opened or assigned in the month, not cancelled.
        </p>
      </div>
    </Panel>
  )
}

function RoleCard({ icon, title, finished, assigned, open, total }: { icon: ReactNode; title: string; finished: number; assigned: number; open: number; total: number }) {
  return (
    <div className="rounded-2xl border border-line bg-s2 p-4">
      <span className="flex items-center gap-1.5 text-xs font-bold text-accent">{icon}{title}</span>
      <p className="mt-2 leading-none">
        <b className="text-[28px] font-extrabold tracking-tight">{finished}</b>
        <span className="text-[15px] font-bold text-dim"> / {assigned}</span>
      </p>
      <p className="mt-1 text-[11.5px] font-semibold text-faint">finished / assigned</p>
      <p className="mt-2 text-xs text-dim">{open} open now · {total} finished in total</p>
    </div>
  )
}

function CrewDialog({ person, month, onClose }: { person: { id: string; name: string; photoUrl: string | null }; month: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['dashboard', 'service-desk', 'crew', person.id, month],
    queryFn: () => get<Member>(`/dashboard/service-desk/crew/${person.id}${qs({ month })}`),
  })
  const d = q.data
  const pick = (id: string) => {
    onClose()
    openTicket(id)
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={<span className="flex items-center gap-3"><Avatar name={person.name} src={person.photoUrl} />{person.name}</span>}
      description={`${monthLabel(month)}${d?.user.branch ? ` · ${d.user.branch}` : ''}`}
      className="max-w-xl"
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !d ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading"><Skeleton className="h-28" /><Skeleton className="h-16" /></div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <RoleCard icon={<Wrench className="h-3.5 w-3.5" aria-hidden />} title="As technician" finished={d.inMonth.finishedAsTech} assigned={d.inMonth.assignedAsTech} open={d.openAsTech} total={d.allTime.finishedAsTech} />
            <RoleCard icon={<Users className="h-3.5 w-3.5" aria-hidden />} title="As helper" finished={d.inMonth.finishedAsHelper} assigned={d.inMonth.assignedAsHelper} open={d.openAsHelper} total={d.allTime.finishedAsHelper} />
          </div>
          <h4 className="mb-2 mt-5 text-xs font-bold uppercase tracking-wide text-faint">Open jobs now · {d.openJobs.length}</h4>
          {d.openJobs.length ? (
            <ul className="space-y-1.5">
              {d.openJobs.map((j) => (
                <li key={j.id}>
                  <button type="button" onClick={() => pick(j.id)} className="flex w-full items-start gap-3 rounded-2xl border border-line p-3 text-left transition hover:bg-hover">
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-tint text-accent" aria-hidden>
                      {j.role === 'technician' ? <Wrench className="h-4 w-4" /> : <Users className="h-4 w-4" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <b className="block truncate text-[13.5px]">#{j.ticketNo} · {j.customer?.name || 'Customer removed'}</b>
                      <span className="block truncate text-xs text-dim">
                        {j.role === 'technician' ? 'Technician' : `Helper · technician ${j.technician || 'not set'}`}
                        {j.branch ? ` · ${j.branch}` : ''}
                        {j.issueType ? ` · ${j.issueType}` : ''}
                      </span>
                    </span>
                    <Badge color={SERVICE_COLOR[j.status]}>{statusText(j.status)}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-dim">No open jobs right now.</p>
          )}
        </>
      )}
    </Dialog>
  )
}

// ---------- Latest tickets ----------
function Latest({ tickets }: { tickets: Ticket[] }) {
  const can = useCan()
  return (
    <Panel title="Latest tickets" actions={<Link to="/services" className="inline-flex items-center gap-0.5 text-xs font-bold text-accent hover:underline">See all <ChevronRight className="h-3.5 w-3.5" /></Link>}>
      {tickets.length ? (
        <ul className="grid gap-3 @min-[480px]:grid-cols-2 @min-[680px]:grid-cols-3 @min-[1340px]:grid-cols-5">
          {tickets.map((t) => <li key={t.id} className="min-w-0"><TicketCard t={t} canAssign={can('services.assign')} /></li>)}
        </ul>
      ) : (
        <Empty title="No tickets yet">New service tickets and jobs appear here.</Empty>
      )}
    </Panel>
  )
}

function TicketCard({ t, canAssign }: { t: Ticket; canAssign: boolean }) {
  return (
    // The whole card opens the ticket for pointer users; the buttons inside are the keyboard route.
    <div onClick={() => openTicket(t.id)} className="flex h-full cursor-pointer flex-col rounded-[20px] border border-line bg-surface p-4 transition hover:-translate-y-0.5 hover:shadow-pop">
      <div className="flex items-start gap-2.5">
        <Avatar name={t.customer?.name} size="sm" />
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[14px]">{t.customer?.name || 'Customer removed'}</b>
          {t.customer?.company && <span className="block truncate text-xs text-dim">{t.customer.company}</span>}
        </div>
        <Badge color={SERVICE_COLOR[t.status]}>{statusText(t.status)}</Badge>
      </div>
      <p className="mt-2 text-xs tabular-nums text-faint">#{t.ticketNo} · {fmtDateTime(t.createdAt)}</p>
      <p className="mt-1.5 line-clamp-2 break-words text-[13px] text-dim">{t.description || 'No description'}</p>
      <div className="mt-auto pt-3">
        <div className="flex flex-wrap gap-1.5">
          {t.issueType && <Badge className="max-w-full truncate">{t.issueType}</Badge>}
          {t.kind === 'Job' && <Badge tone="accent"><ClipboardList className="h-3 w-3" aria-hidden /> Job</Badge>}
        </div>
        <div className="mt-2.5 flex items-center gap-2 text-xs">
          {t.technician ? (
            <span className="flex min-w-0 items-center gap-1 truncate font-semibold">
              <Wrench className="h-3.5 w-3.5 shrink-0 text-faint" aria-label="Technician" />
              <span className="truncate">{t.technician}</span>
              {t.helper && <><Users className="ml-1 h-3.5 w-3.5 shrink-0 text-faint" aria-label="Helper" /><span className="truncate">{t.helper}</span></>}
            </span>
          ) : canAssign ? (
            <button type="button" className="truncate font-bold text-accent hover:underline" onClick={(e) => { e.stopPropagation(); openTicket(t.id, 'assign') }}>
              Unassigned · tap to assign
            </button>
          ) : (
            <span className="text-faint">Unassigned</span>
          )}
          <button
            type="button"
            className="ml-auto inline-flex shrink-0 items-center font-bold text-accent hover:underline"
            aria-label={`Details of ticket #${t.ticketNo}`}
            onClick={(e) => { e.stopPropagation(); openTicket(t.id) }}
          >
            Details <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  )
}
