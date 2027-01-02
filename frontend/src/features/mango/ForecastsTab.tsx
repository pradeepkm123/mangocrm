import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, Gauge, Hourglass, Lightbulb, PackageX, Search, Wallet, X } from 'lucide-react'
import { get, post } from '@/lib/api'
import { cn, fmtDate, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg } from '../shared'

/**
 * Forecasts worked out from the records each time, each showing the history it used: when stock
 * runs out at its recent sales speed, which customers may pay late and why, and where work waits.
 */
type StockRow = {
  productId: string; name: string; sku: string | null; unit: string | null; stock: number; lowStockAt: number
  perDay: number; daysLeft: number | null; runOutOn: string | null; basis: 'mangoflo' | 'inventory'
  history: { days: number; mangoflo: { out: number; returned: number; moves: number }; inventory: { model: string | null; dispatched?: number; lines?: number } | null }
}
type StockForecast = { days: number; inventory: { connected: boolean; read?: boolean; error?: string }; items: StockRow[] }
type RiskRow = {
  customerId: string; name: string; due: number; overdue: number; oldestOverdueDays: number; score: number; level: 'high' | 'medium' | 'low'
  reasons: string[]; history: { openInvoices: number; paidInvoices: number; paidLate: number }
  /** False when this login cannot open the customer's page (archived, or no permission). */
  open?: boolean
}
type DelayRow = { label: string; count: number; avgDays: number; oldestDays: number; bottleneck: boolean; blocked?: number; link?: string }
type DelaySection = { key: string; title: string; unit: string; basis: string; link?: string; rows: DelayRow[] }

const day = (n: number) => `${n} day${n === 1 ? '' : 's'}`
const at = (ymd: string) => fmtDate(`${ymd}T12:00:00+05:30`)
const RISK: Record<RiskRow['level'], { label: string; tone: Tone }> = { high: { label: 'High risk', tone: 'bad' }, medium: { label: 'Medium risk', tone: 'warn' }, low: { label: 'Low risk', tone: 'neutral' } }

export function ForecastsTab() {
  const can = useCan()
  return (
    <div className="grid gap-4">
      {(can('inventory.view') || can('purchases.view')) && <StockPanel />}
      {can('billing.view') && <PaymentsPanel />}
      <DelaysPanel />
    </div>
  )
}

function StockPanel() {
  const [days, setDays] = useState<'30' | '60' | '90'>('30')
  const [all, setAll] = useState(false)
  const q = useQuery({ queryKey: ['forecast', 'stock', days], queryFn: () => get<StockForecast>(`/forecast/stock?days=${days}`) })
  const f = q.data
  const rows = f ? (all ? f.items : f.items.filter((p) => p.daysLeft != null).slice(0, 12)) : []
  const idle = f ? f.items.filter((p) => p.daysLeft == null).length : 0
  return (
    <Panel title="When stock runs out" actions={<Segmented value={days} onChange={setDays} label="Sales speed over" options={[{ value: '30', label: '30 days' }, { value: '60', label: '60 days' }, { value: '90', label: '90 days' }]} />}>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !f ? (
        <SkeletonRows rows={3} />
      ) : (
        <>
          <p className="mb-3 text-[12.5px] text-dim">
            At the speed of the last {f.days} days: sales and materials given to jobs in MangoFlo, less returns
            {f.inventory.read ? ', and the inventory software’s dispatches of the same model number (the faster of the two is used)' : ''}.
            {f.inventory.connected && !f.inventory.read && <span className="text-warn"> The inventory software could not be read just now{f.inventory.error ? ` (${f.inventory.error})` : ''}, so only MangoFlo’s own records were used.</span>}
          </p>
          {!rows.length ? (
            <Empty title={f.items.length ? `Nothing was sold in the last ${f.days} days` : 'No stock-kept products'} icon={<PackageX className="h-6 w-6" />}>
              {f.items.length ? 'A forecast needs some sales to go by.' : 'Products show here when their stock is kept in MangoFlo.'}
            </Empty>
          ) : (
            <ul className="divide-y divide-line" aria-label="Stock run-out">
              {rows.map((p) => <StockItem key={p.productId} p={p} />)}
            </ul>
          )}
          {f.items.length > rows.length || all ? (
            <button type="button" className="mt-2 text-[12.5px] font-bold text-accent hover:underline" onClick={() => setAll((v) => !v)}>
              {all ? 'Show the soonest only' : `Show all ${f.items.length} products${idle ? ` (${idle} with no sales)` : ''}`}
            </button>
          ) : null}
        </>
      )}
    </Panel>
  )
}

function StockItem({ p }: { p: StockRow }) {
  const tone: Tone = p.daysLeft == null ? 'neutral' : p.daysLeft <= 7 ? 'bad' : p.daysLeft <= 30 ? 'warn' : 'ok'
  const h = p.history
  return (
    <li className="py-2.5 text-[13px]" aria-label={p.name}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <b className="min-w-0 flex-1">{p.name}{p.sku && <span className="font-normal text-faint"> · {p.sku}</span>}</b>
        <span className="tabular-nums text-dim">{p.stock}{p.unit ? ` ${p.unit}` : ''} left{p.perDay ? ` · about ${p.perDay} a day` : ''}</span>
        <Badge tone={tone}>{p.daysLeft == null ? 'No sales' : p.daysLeft === 0 ? 'Runs out today' : `Runs out in ${day(p.daysLeft)}`}</Badge>
      </div>
      <p className="mt-0.5 text-[12px] text-faint">
        {p.runOutOn && <>Around {at(p.runOutOn)}. </>}
        From: MangoFlo {h.mangoflo.out} out, {h.mangoflo.returned} back in {h.mangoflo.moves} move{h.mangoflo.moves === 1 ? '' : 's'} over {day(h.days)}
        {h.inventory ? (h.inventory.model ? `; inventory software ${h.inventory.dispatched || 0} dispatched (model ${h.inventory.model})` : '; inventory software not matched (no SKU)') : ''}
        {p.basis === 'inventory' ? ' — the inventory software’s figure was used.' : '.'}
      </p>
    </li>
  )
}

function PaymentsPanel() {
  const q = useQuery({ queryKey: ['forecast', 'payments'], queryFn: () => get<{ items: RiskRow[] }>('/forecast/payments') })
  const rows = q.data?.items.filter((c) => c.level !== 'low') || []
  const low = (q.data?.items.length || 0) - rows.length
  return (
    <Panel title="Who may pay late">
      <p className="mb-3 text-[12.5px] text-dim">A score out of 100 from how long the oldest overdue invoice has waited (up to 40), how much of what they owe is overdue (up to 30) and how late they paid in the last 12 months (up to 30).</p>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <SkeletonRows rows={3} />
      ) : !rows.length ? (
        <Empty title="No customer looks likely to pay late" icon={<Wallet className="h-6 w-6" />}>{low ? `${low} customer${low === 1 ? '' : 's'} owe money, all at low risk.` : 'Nobody owes money right now.'}</Empty>
      ) : (
        <ul className="divide-y divide-line" aria-label="Payment risk">
          {rows.map((c) => (
            <li key={c.customerId} className="py-2.5 text-[13px]" aria-label={c.name}>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                {c.open === false ? <b className="min-w-0 flex-1">{c.name}</b> : <Link to={`/customers/${c.customerId}`} className="min-w-0 flex-1 font-bold hover:underline">{c.name}</Link>}
                <span className="tabular-nums text-dim">{inr(c.due)} due{c.overdue ? ` · ${inr(c.overdue)} overdue` : ''}</span>
                <Badge tone={RISK[c.level].tone}>{RISK[c.level].label} · {c.score}</Badge>
              </div>
              <p className="mt-0.5 text-[12px] text-faint">{c.reasons.join(' · ')}.</p>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && low > 0 && <p className="mt-2 text-[12px] text-faint">{low} more customer{low === 1 ? '' : 's'} owe money at low risk.</p>}
    </Panel>
  )
}

function DelaysPanel() {
  const q = useQuery({ queryKey: ['forecast', 'delays'], queryFn: () => get<{ sections: DelaySection[] }>('/forecast/delays') })
  return (
    <Panel title="Where work waits">
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <SkeletonRows rows={3} />
      ) : !q.data.sections.length ? (
        <Empty title="Nothing to show" icon={<Hourglass className="h-6 w-6" />}>What waits shows here for the work you can see.</Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {q.data.sections.map((s) => <DelayCard key={s.key} s={s} />)}
        </div>
      )}
    </Panel>
  )
}

function DelayCard({ s }: { s: DelaySection }) {
  const rows = s.rows
  const top = Math.max(1, ...rows.map((r) => r.count * r.avgDays))
  return (
    <section className="rounded-2xl border border-line p-3.5" aria-label={s.title}>
      <div className="flex items-baseline gap-2">
        <h4 className="flex-1 text-[14px] font-extrabold">{s.title}</h4>
        {s.link && <Link to={s.link} className="text-[12px] font-bold text-accent hover:underline">Open</Link>}
      </div>
      <p className="text-[12px] text-faint">{s.basis}</p>
      {!rows.some((r) => r.count) ? (
        <p className="mt-2 text-[12.5px] text-dim">Nothing waiting.</p>
      ) : (
        <ul className="mt-2 grid gap-1.5">
          {rows.map((r) => (
            <li key={r.label} className="text-[12.5px]">
              <div className="flex flex-wrap items-baseline gap-x-2">
                {r.link ? <Link to={r.link} className="min-w-0 flex-1 font-semibold hover:underline">{r.label}</Link> : <span className="min-w-0 flex-1 font-semibold">{r.label}</span>}
                <span className="tabular-nums text-dim">{r.count} · {s.key === 'leads' || s.key === 'tickets' ? `${r.avgDays} days on average, oldest ${day(r.oldestDays)}` : `oldest ${day(r.oldestDays)}`}{r.blocked ? ` · ${r.blocked} blocked` : ''}</span>
                {r.bottleneck && <Badge tone="warn">Slowest</Badge>}
              </div>
              {/* Bar: how much waiting this row holds (how many × how long), against the slowest. */}
              <div className="mt-0.5 h-1.5 rounded-full bg-s2" aria-hidden>
                <div className={cn('h-1.5 rounded-full', r.bottleneck ? 'bg-warn' : 'bg-accent/60')} style={{ width: `${Math.round(((r.count * r.avgDays) / top) * 100)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1.5 text-[11.5px] text-faint">Figures: how many · {s.unit}.</p>
    </section>
  )
}

// ------------------------------------------------------------------------------------------------
// Improvements

type Reading = { value: number; at: string; note?: string }
export type Improvement = {
  id: string; title: string; why: string | null; metric: string; metricLabel: string; rule: string; ruleLabel: string
  status: 'proposed' | 'measuring' | 'done' | 'rejected'; before: Reading | null; after: Reading | null; readings: Reading[]
  measureDays: number; measureUntil: string | null; change: number | null; changePct: number | null
  decidedByName: string | null; decidedAt: string | null; note: string | null; createdAt: string
}
const STATUS: Record<Improvement['status'], { label: string; tone: Tone }> = {
  proposed: { label: 'Waiting for approval', tone: 'warn' },
  measuring: { label: 'Measuring', tone: 'info' },
  done: { label: 'Measured', tone: 'ok' },
  rejected: { label: 'Not approved', tone: 'neutral' },
}

/** Mango's proposals to switch on a rule, each measured before and after once a person approves it. */
export function ImprovementsTab({ focus }: { focus: string | null }) {
  const can = useCan()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['improvements'], queryFn: () => get<Improvement[]>('/improvements') })
  const look = useMutation({
    mutationFn: () => post<{ created: number }>('/improvements/suggest'),
    onSuccess: (r) => {
      toast.success(r.created ? `${r.created} new proposal${r.created === 1 ? '' : 's'}` : 'Nothing new to propose', { description: r.created ? 'Nothing changes until you approve.' : 'Every rule with something to improve is on or already proposed.' })
      qc.invalidateQueries({ queryKey: ['improvements'] })
    },
    onError: errMsg,
  })
  const manages = can('settings.manage')
  return (
    <Panel title="Improvements" actions={manages ? <Button size="sm" loading={look.isPending} onClick={() => look.mutate()}><Search className="h-4 w-4" /> Look for improvements</Button> : undefined}>
      <p className="mb-3 text-[12.5px] text-dim">Mango proposes switching on one of its rules where the figure the rule watches is above zero. Nothing changes until someone approves; then the figure is measured again for two weeks, so you can see whether it helped.</p>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : !list.data ? (
        <SkeletonRows rows={3} />
      ) : !list.data.length ? (
        <Empty title="No proposals yet" icon={<Lightbulb className="h-6 w-6" />}>{manages ? 'Press “Look for improvements” to check the figures now.' : 'Proposals show here when Mango makes them.'}</Empty>
      ) : (
        <ul className="grid gap-3" aria-label="Improvement proposals">
          {list.data.map((p) => <ImprovementCard key={p.id} p={p} focused={p.id === focus} manages={manages} />)}
        </ul>
      )}
    </Panel>
  )
}

function ImprovementCard({ p, focused, manages }: { p: Improvement; focused: boolean; manages: boolean }) {
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  const done = () => qc.invalidateQueries({ queryKey: ['improvements'] })
  const decide = useMutation({
    mutationFn: (yes: boolean) => post<Improvement>(`/improvements/${p.id}/${yes ? 'approve' : 'reject'}`, note.trim() ? { note: note.trim() } : {}),
    onSuccess: (r) => {
      toast.success(r.status === 'measuring' ? `${r.ruleLabel} rule switched on` : 'Not approved', { description: r.status === 'measuring' ? `Measuring ${r.metricLabel.toLowerCase()} for ${r.measureDays} days.` : undefined })
      setNote('')
      done()
      qc.invalidateQueries({ queryKey: ['rules'] })
    },
    onError: (e) => { errMsg(e); done() },
  })
  const measure = useMutation({ mutationFn: () => post<Improvement>(`/improvements/${p.id}/measure`), onSuccess: done, onError: errMsg })
  const st = STATUS[p.status]
  const better = p.change != null && p.change < 0
  return (
    <li className={cn('rounded-[20px] border border-card-line p-4', focused && 'ring-2 ring-accent')} aria-label={p.title}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2"><b className="text-[15px]">{p.title}</b><Badge tone={st.tone}>{st.label}</Badge></span>
          <span className="block text-[12.5px] text-dim">Switch on the “{p.ruleLabel}” rule · watches {p.metricLabel.toLowerCase()}</span>
        </div>
      </div>
      {p.why && <p className="mt-2 text-[13px]">{p.why}</p>}
      {p.before && (
        <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="rounded-xl border border-line bg-s2/40 px-2.5 py-2">
            <dt className="text-[11.5px] font-bold text-dim">Before</dt>
            <dd className="text-[15px] font-extrabold tabular-nums">{p.before.value}</dd>
            <dd className="text-[11.5px] text-faint">{p.before.note}, {fmtDate(p.before.at)}</dd>
          </div>
          {p.after && (
            <div className="rounded-xl border border-line bg-s2/40 px-2.5 py-2">
              <dt className="text-[11.5px] font-bold text-dim">{p.status === 'done' ? 'After' : 'Now'}</dt>
              <dd className="text-[15px] font-extrabold tabular-nums">{p.after.value}</dd>
              <dd className="text-[11.5px] text-faint">{p.after.note}, {fmtDate(p.after.at)}</dd>
            </div>
          )}
          {p.change != null && (
            <div className="rounded-xl border border-line bg-s2/40 px-2.5 py-2">
              <dt className="text-[11.5px] font-bold text-dim">Change</dt>
              <dd className={cn('text-[15px] font-extrabold tabular-nums', better ? 'text-ok' : p.change > 0 ? 'text-bad' : '')}>{p.change > 0 ? '+' : ''}{p.change}{p.changePct != null ? ` (${p.changePct > 0 ? '+' : ''}${p.changePct}%)` : ''}</dd>
              <dd className="text-[11.5px] text-faint">{better ? 'Fewer than before' : p.change > 0 ? 'More than before' : 'No change yet'}</dd>
            </div>
          )}
        </dl>
      )}
      {p.status === 'measuring' && p.measureUntil && <p className="mt-2 text-[12px] text-faint">Measured twice a day until {fmtDate(p.measureUntil)} ({p.readings.length} reading{p.readings.length === 1 ? '' : 's'} so far).</p>}
      {p.decidedByName && <p className="mt-2 text-[12px] text-faint">{p.status === 'rejected' ? 'Decided' : 'Approved'} by {p.decidedByName}{p.decidedAt ? `, ${fmtDate(p.decidedAt)}` : ''}{p.note ? ` — “${p.note}”` : ''}</p>}
      {manages && p.status === 'proposed' && (
        <div className="mt-3 grid gap-2">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Note (optional)" aria-label={`Note on ${p.title}`} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" loading={decide.isPending && decide.variables === true} onClick={() => decide.mutate(true)}><Check className="h-4 w-4" /> Approve and switch on</Button>
            <Button size="sm" variant="secondary" loading={decide.isPending && decide.variables === false} onClick={() => decide.mutate(false)}><X className="h-4 w-4" /> Don’t approve</Button>
          </div>
        </div>
      )}
      {manages && p.status === 'measuring' && (
        <div className="mt-3"><Button size="sm" variant="secondary" loading={measure.isPending} onClick={() => measure.mutate()}><Gauge className="h-4 w-4" /> Measure now</Button></div>
      )}
    </li>
  )
}
