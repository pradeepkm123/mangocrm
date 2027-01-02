import { Pencil, Plus, Trash2, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/misc'
import { cn } from '@/lib/utils'
import type { Line, Settlement, Side } from './types'
import { Block, Callout } from './ui'
import { KIND_WORDS, blocks, money, words } from './util'

export type LineActions = {
  add: (side: Side, topic?: string) => void
  change: (line: Line) => void
  override: (line: Line) => void
  restore: (line: Line) => void
  remove: (line: Line) => void
  /** The key of the line a request is out for: its buttons wait. */
  busy: string | null
}

/** How a line came to be, in words: where a computed figure comes from, or who typed a manual one and why. */
function Origin({ l }: { l: Line }) {
  if (l.kind === 'manual') {
    return (
      <>
        <p className="wrap-anywhere text-xs text-dim"><b className="font-bold">Typed by HR.</b> Reason: {l.reason}</p>
        {l.note && <p className="wrap-anywhere text-xs text-dim">Note: {l.note}</p>}
      </>
    )
  }
  return (
    <>
      {l.source && <p className="wrap-anywhere text-xs text-dim"><b className="font-bold">From:</b> {words(l.source)}</p>}
      {l.basis?.summary && <p className="wrap-anywhere text-xs text-dim">{words(String(l.basis.summary))}</p>}
      {l.override && (
        <p className="wrap-anywhere text-xs text-dim">
          <b className="font-bold">Changed by HR</b> from {money(l.override.originalPaise)} (what the records say). Reason: {l.override.reason}
        </p>
      )}
    </>
  )
}

function LineRow({ l, edit, a }: { l: Line; edit: boolean; a: LineActions }) {
  const waiting = l.needsConfirmation && !l.override
  const busy = a.busy === l.key
  return (
    <li className={cn('rounded-xl border px-3 py-2.5', waiting ? 'border-warn/50 bg-warn-d' : 'border-line')} data-line={l.key}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <b className="wrap-anywhere text-[13.5px]">{words(l.label)}</b>
            <Badge tone={l.kind === 'manual' ? 'accent' : 'neutral'}>{KIND_WORDS[l.kind]}</Badge>
            {l.override && <Badge tone="info">Changed by HR</Badge>}
            {waiting && <Badge tone="warn">Needs your confirmation</Badge>}
            {l.needsConfirmation && l.override && <Badge tone="ok">Confirmed</Badge>}
            {l.info && <Badge tone="neutral">For information</Badge>}
          </div>
          <Origin l={l} />
          {l.capped && !l.info && <p className="text-xs text-dim">Can be lowered, never raised above what the records say is owed.</p>}
        </div>
        <div className="shrink-0 text-right">
          {l.info ? <b className="text-[13px] text-dim">No amount</b> : <b className="block whitespace-nowrap text-[14px] tabular-nums">{money(l.amountPaise)}</b>}
          {l.override && <small className="block whitespace-nowrap text-xs text-dim">was {money(l.override.originalPaise)}</small>}
        </div>
      </div>
      {edit && !l.info && (
        <div className="mt-2 flex flex-wrap gap-2">
          {l.kind === 'manual' ? (
            <>
              <Button size="sm" variant="secondary" className="min-h-9" disabled={busy} onClick={() => a.change(l)} aria-label={`Change the line ${words(l.label)}`}><Pencil className="h-4 w-4" aria-hidden /> Change</Button>
              <Button size="sm" variant="ghost" className="min-h-9" disabled={busy} onClick={() => a.remove(l)} aria-label={`Remove the line ${words(l.label)}`}><Trash2 className="h-4 w-4" aria-hidden /> Remove</Button>
            </>
          ) : (
            <>
              <Button size="sm" variant={waiting ? 'primary' : 'secondary'} className="min-h-9" disabled={busy} onClick={() => a.override(l)} aria-label={`${waiting ? 'Confirm the amount of' : 'Change the amount of'} ${words(l.label)}`}>
                <Pencil className="h-4 w-4" aria-hidden /> {waiting ? 'Confirm the amount' : 'Change the amount'}
              </Button>
              {l.override && (
                <Button size="sm" variant="ghost" className="min-h-9" disabled={busy} onClick={() => a.restore(l)} aria-label={`Take it back: ${words(l.label)}`}><Undo2 className="h-4 w-4" aria-hidden /> Take it back</Button>
              )}
            </>
          )}
        </div>
      )}
    </li>
  )
}

/**
 * What MangoFlo cannot work out for one side, from the server's own list: each is typed by hand with a reason, or left out on purpose. Closed by default
 * so the page is about the lines; a screen reader and the keyboard reach it as a normal disclosure.
 */
function ByHand({ s, side }: { s: Settlement; side: Side }) {
  const list = s.catalog.manualComponents.filter((c) => c.side === side)
  if (!list.length) return null
  const name = (topic: string) => s.catalog.topics[side].find((t) => t.key === topic)?.label || topic
  return (
    <details className="mt-2 rounded-xl border border-line px-3 py-2 text-[13px]">
      <summary className="min-h-9 cursor-pointer py-1.5 font-bold text-dim">What MangoFlo cannot work out for {side === 'earning' ? 'earnings' : 'deductions'}</summary>
      <ul className="mt-1 space-y-1.5 pb-1">
        {list.map((c) => (
          <li key={c.topic} className="wrap-anywhere"><b>{name(c.topic)}.</b> <span className="text-dim">{words(c.why)}</span></li>
        ))}
      </ul>
    </details>
  )
}

/**
 * The three blocks of the settlement: earnings, deductions and the lines that are information only. Every amount is the server's; the totals are in
 * the totals block, which the server worked out from these lines.
 */
export function LinesBlock({ s, a }: { s: Settlement; a: LineActions }) {
  const b = blocks(s.lines)
  const edit = s.can.edit
  const add = (side: Side) => (
    edit ? <Button size="sm" variant="secondary" className="min-h-9" onClick={() => a.add(side)}><Plus className="h-4 w-4" aria-hidden /> {side === 'earning' ? 'Add an earning' : 'Add a deduction'}</Button> : null
  )
  return (
    <div className="space-y-6">
      <Block title="Earnings" id="set-earnings" extra={add('earning')}>
        {b.earnings.length ? (
          <ul className="space-y-2" aria-label="Earnings">{b.earnings.map((l) => <LineRow key={l.key} l={l} edit={edit} a={a} />)}</ul>
        ) : <p className="text-[13px] text-dim">No earning on this settlement yet.{edit ? ' Add one if something is owed to the employee.' : ''}</p>}
        <ByHand s={s} side="earning" />
      </Block>
      <Block title="Deductions" id="set-deductions" extra={add('deduction')}>
        {b.deductions.length ? (
          <ul className="space-y-2" aria-label="Deductions">{b.deductions.map((l) => <LineRow key={l.key} l={l} edit={edit} a={a} />)}</ul>
        ) : <p className="text-[13px] text-dim">No deduction on this settlement.{edit ? ' Add one if something is to be recovered, with its reason.' : ''}</p>}
        <ByHand s={s} side="deduction" />
      </Block>
      <Block title="For information: assets not returned" id="set-info">
        <div className="space-y-2">
          {b.info.length ? (
            <ul className="space-y-2" aria-label="Assets not returned, damaged or lost">{b.info.map((l) => <LineRow key={l.key} l={l} edit={edit} a={a} />)}</ul>
          ) : <p className="text-[13px] text-dim">The employee has no asset that is unreturned, damaged or lost on the register.</p>}
          <Callout tone="info" title="The purchase value is never recovered automatically">
            These lines carry no amount, and the value the asset was bought for is never taken from the employee. To recover something for an asset, add a deduction of an approved figure and name the asset tag in its reason.
          </Callout>
          {edit && b.info.length > 0 && (
            <Button size="sm" variant="secondary" className="min-h-9" onClick={() => a.add('deduction', 'asset')}><Plus className="h-4 w-4" aria-hidden /> Add an approved asset recovery</Button>
          )}
        </div>
      </Block>
    </div>
  )
}
