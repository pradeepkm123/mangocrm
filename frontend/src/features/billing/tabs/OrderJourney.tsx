import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Ban, Circle, CircleCheck, CircleDashed, CircleDot, ClipboardCheck, ClipboardList, FileMinus, FileQuestion, Handshake, IndianRupee, PackageCheck, Receipt, ShoppingCart, TriangleAlert, Truck, type LucideIcon } from 'lucide-react'
import { get } from '@/lib/api'
import { cn, fmtDate, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge, ErrorState, SkeletonRows, type Tone } from '@/components/ui/misc'
import { money } from '../kit'

/**
 * One purchase order's whole journey (docs/CHANNEL_NETWORK_PLAN.md J1; backend procure/journey.js):
 * how far it has gone, the money on it and its open claims, then every step in the order it happened,
 * each linked to where it was recorded. Read only. The key starts with 'billing', the entity the procure
 * module's realtime 'changed' event names, so the journey refreshes as the order moves.
 */
type StageState = 'done' | 'current' | 'waiting' | 'stopped'
type Stage = { key: string; label: string; state: StageState; at: string | null; note: string }
type EventKind = 'request' | 'quote' | 'order' | 'vendor' | 'dispatch' | 'receipt' | 'inspection' | 'claim' | 'note' | 'bill' | 'payment'
type JourneyEvent = { at: string; kind: EventKind; title: string; detail: string; link: string | null; by: string }
/** Paise; dueOn a YYYY-MM-DD day (backend procure/payments.js). */
type Money = { total: number; billed: number; paid: number; advance: number; balance: number; notComing?: number; dueOn: string | null; state: 'none' | 'paid' | 'overdue' | 'due' | 'not_due' }
/** toRecover: paise paid beyond what the order owes once nothing more will come on it (cancelled, or all in with the rest closed as not coming). */
type Journey = { order: { id: string; number: string; status: string; vendor: string; date: string }; stages: Stage[]; money: Money | null; toRecover: number; openClaims: number; events: JourneyEvent[] }

/** Each state has its own icon and word, so it never rests on colour alone. */
const STAGE: Record<StageState, { icon: LucideIcon; word: string; tone: string; box: string }> = {
  done: { icon: CircleCheck, word: 'Done', tone: 'text-ok', box: 'border-line bg-surface' },
  current: { icon: CircleDot, word: 'In progress', tone: 'text-accent', box: 'border-accent bg-tint' },
  waiting: { icon: CircleDashed, word: 'Waiting', tone: 'text-dim', box: 'border-dashed border-line' },
  stopped: { icon: Ban, word: 'Stopped', tone: 'text-bad', box: 'border-line bg-s2' },
}
const EVENT_ICON: Record<EventKind, LucideIcon> = {
  request: ClipboardList, quote: FileQuestion, order: ShoppingCart, vendor: Handshake, dispatch: Truck, receipt: PackageCheck,
  inspection: ClipboardCheck, claim: TriangleAlert, note: FileMinus, bill: Receipt, payment: IndianRupee,
}
const MONEY_TONE: Record<Money['state'], Tone> = { none: 'neutral', paid: 'ok', overdue: 'bad', due: 'warn', not_due: 'neutral' }
const MONEY_WORD: Record<Money['state'], string> = { none: '', paid: 'Paid', overdue: 'Payment overdue', due: 'Payment due', not_due: 'Not due yet' }
/** The pages a step links to that open what it names (Buying reads pr, rfq, grn and claim); any other link stays text. */
const OPENS = /^\/billing(\?tab=buying&(pr|rfq|grn|claim)=[a-f\d]{24}|\/purchases\/[a-f\d]{24})$/
/** The latest steps shown at first; the earlier ones on asking. */
const LATEST = 4
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

export function OrderJourney({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['billing', 'procure', 'journey', id], queryFn: () => get<Journey>(`/procure/orders/${id}/journey`) })
  const j = q.data
  return (
    <section aria-label="Order journey" className="grid gap-3 rounded-[18px] border border-card-line p-3">
      <b className="text-[13.5px]">Order journey</b>
      {!j ? (
        q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : <SkeletonRows rows={2} />
      ) : (
        <>
          <Stages stages={j.stages} />
          <MoneyAndClaims m={j.money} openClaims={j.openClaims} cancelled={j.order.status === 'cancelled'} recover={(j.toRecover || 0) > 0} />
          <Events events={j.events} />
        </>
      )}
    </section>
  )
}

function Stages({ stages }: { stages: Stage[] }) {
  return (
    <ol className="flex flex-wrap gap-1.5" aria-label="Stages">
      {stages.map((s) => {
        const look = STAGE[s.state] || STAGE.waiting
        const Icon = look.icon
        return (
          <li key={s.key} aria-current={s.state === 'current' ? 'step' : undefined} className={cn('flex min-w-[8.5rem] items-start gap-1.5 rounded-xl border px-2.5 py-1.5', look.box)}>
            <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', s.state === 'waiting' ? 'text-faint' : look.tone)} aria-hidden />
            <span className="min-w-0 leading-tight">
              <b className={cn('block text-[12.5px]', s.state === 'waiting' && 'text-dim')}>{s.label}</b>
              <span className="block text-[11.5px] text-dim">
                <span className={cn('font-bold', look.tone)}>{look.word}</span>
                {s.at ? ` · ${fmtDate(s.at)}` : ''}
                {s.note ? ` · ${s.note}` : ''}
              </span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/**
 * What the order costs, billed, paid and still owed, and the claims still open with the vendor. Money
 * paid beyond the bills of an order that will be billed no further (cancelled, or the rest closed as
 * not coming) is not paid ahead: the vendor owes it back (`recover`, as the backend works it out).
 */
function MoneyAndClaims({ m, openClaims, cancelled, recover: owedBack }: { m: Money | null; openClaims: number; cancelled: boolean; recover: boolean }) {
  const recover = owedBack && !!m && m.balance < 0
  return (
    <div className="grid gap-2 rounded-xl bg-s2 px-3 py-2.5 text-[13px]">
      {m && m.state !== 'none' ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <b>Money</b>
            {recover ? <Badge tone="warn">To recover from the vendor</Badge> : <Badge tone={MONEY_TONE[m.state]}>{MONEY_WORD[m.state]}</Badge>}
            {m.dueOn && m.state !== 'paid' && !cancelled && <span className="text-xs text-dim">due {fmtDate(m.dueOn)}</span>}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <span>Ordered <b className="block tabular-nums">{money(m.total)}</b></span>
            <span>Billed <b className="block tabular-nums">{money(m.billed)}</b></span>
            <span>Paid <b className="block tabular-nums">{money(m.paid)}</b></span>
            <span>{recover ? 'To recover' : m.balance < 0 ? 'Paid ahead' : 'To pay'} <b className={cn('block tabular-nums', (m.state === 'overdue' || recover) && 'text-bad')}>{money(Math.abs(m.balance))}</b></span>
          </div>
          {!!m.notComing && !cancelled && <p className="text-xs text-dim">{money(m.notComing)} of the order is not coming, so it is not owed.</p>}
        </>
      ) : (
        <p className="text-dim">Nothing to pay on this order.</p>
      )}
      {openClaims > 0 ? (
        <p className="flex items-center gap-1.5">
          <TriangleAlert className="h-4 w-4 shrink-0 text-warn" aria-hidden />
          <Link className="font-bold text-accent hover:underline" to="/billing?tab=buying&view=claims">{plural(openClaims, 'claim')} open with the vendor</Link>
        </p>
      ) : (
        <p className="text-dim">No claims open with the vendor.</p>
      )}
    </div>
  )
}

/** Every step, oldest first (as the backend orders them): the latest few, and the earlier ones on asking. */
function Events({ events }: { events: JourneyEvent[] }) {
  const [all, setAll] = useState(false)
  const listId = useId()
  if (!events.length) return <p className="text-[12.5px] text-dim">Nothing is recorded on this order yet.</p>
  const hidden = all ? 0 : Math.max(0, events.length - LATEST)
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13px]">What happened</b>
        <span className="text-xs text-dim">{plural(events.length, 'step')}, oldest first</span>
        <span className="flex-1" />
        {events.length > LATEST && (
          <Button size="sm" variant="ghost" aria-expanded={all} aria-controls={listId} onClick={() => setAll(!all)}>
            {all ? 'Show the latest only' : `Show ${plural(hidden, 'earlier step')}`}
          </Button>
        )}
      </div>
      <ol id={listId} className="grid gap-2" aria-label="What happened, oldest first">
        {events.slice(hidden).map((e, i) => {
          const Icon = EVENT_ICON[e.kind] || Circle
          return (
            <li key={`${e.at}-${hidden + i}`} className="flex gap-2.5 text-[13px]">
              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-faint" aria-hidden />
              <span className="min-w-0 flex-1">
                {e.link && OPENS.test(e.link) ? <Link className="font-bold text-accent hover:underline" to={e.link}>{e.title}</Link> : <b>{e.title}</b>}
                {e.detail && <span className="block text-[12.5px] text-dim">{e.detail}</span>}
                <span className="block text-xs text-dim">
                  <time dateTime={e.at} title={fmtDate(e.at)}>{fmtDateTime(e.at)}</time>
                  {e.by ? ` · ${e.by}` : ''}
                </span>
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
