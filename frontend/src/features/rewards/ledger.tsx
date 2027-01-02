import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn, fmtDate, fmtDateTime } from '@/lib/utils'
import { Badge } from '@/components/ui/misc'
import { ENTRY_LABEL, ENTRY_TONE, pts, signed, tierAmount, type Entry, type TierBasis, type TierUnit } from './types'

/**
 * A points ledger, newest first: when, what, the points in or out and the balance after. Each line
 * opens to show the rules and campaigns behind it, the serial numbers, the products and how it was
 * approved. `staff` adds the partner's name and who approved it (partners see the how and when only).
 * `action` puts a button under an opened line (reversing a hand entry).
 */
export function Ledger({ items, staff, action }: { items: Entry[]; staff?: boolean; action?: (e: Entry) => ReactNode }) {
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
      {items.map((e) => <Line key={e.id} e={e} staff={staff} action={action?.(e)} />)}
    </ul>
  )
}

function Line({ e, staff, action }: { e: Entry; staff?: boolean; action?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const more = e.rules.length + e.campaigns.length + e.serials.length + e.items.length > 0 || !!e.note || !!e.approval.how || !!e.batchId || !!action
  const head = (
    <>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={ENTRY_TONE[e.kind]}>{ENTRY_LABEL[e.kind]}</Badge>
          {e.reversal && <Badge>Reversal</Badge>}
          {e.reversed && <Badge tone="warn">Reversed</Badge>}
          {staff && e.partner && <b className="truncate text-[13px]">{e.partner.name}</b>}
          <span className="text-xs text-faint">{fmtDateTime(e.at)}</span>
        </div>
        <p className="mt-0.5 text-[13px] text-dim">{e.text}</p>
      </div>
      <div className="shrink-0 text-right">
        <b className={cn('block text-[14px] tabular-nums', e.points > 0 ? 'text-ok' : e.points < 0 ? 'text-bad' : 'text-dim')}>{signed(e.points)}</b>
        <span className="block text-[11.5px] tabular-nums text-faint">Balance {pts(e.balance)}</span>
      </div>
      {more && <ChevronDown className={cn('mt-1 h-4 w-4 shrink-0 text-faint transition', open && 'rotate-180')} aria-hidden />}
    </>
  )
  const row = 'flex w-full items-start gap-3 px-3 py-2.5 text-left'
  return (
    <li>
      {more ? (
        <button type="button" className={cn(row, 'hover:bg-hover')} onClick={() => setOpen((o) => !o)} aria-expanded={open}>{head}</button>
      ) : <div className={row}>{head}</div>}
      {open && (
        <div className="grid gap-2 bg-s2/50 px-3 py-3 text-[12.5px]">
          {e.items.length > 0 && (
            <table className="w-full">
              <thead className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <tr><th className="pb-1">Product</th><th className="pb-1 text-right">Units</th><th className="pb-1 text-right">Points</th></tr>
              </thead>
              <tbody>
                {e.items.map((it, i) => (
                  <tr key={i}><td className="py-0.5">{it.name}</td><td className="py-0.5 text-right tabular-nums">{it.qty}</td><td className="py-0.5 text-right tabular-nums">{pts(it.points)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          {e.rules.length > 0 && <p><span className="text-faint">Rules: </span>{e.rules.map((r) => r.name).join(', ')}</p>}
          {e.campaigns.length > 0 && <p><span className="text-faint">Campaigns: </span>{e.campaigns.map((c) => c.name).join(', ')}</p>}
          {e.serials.length > 0 && <p className="break-words"><span className="text-faint">Serial numbers: </span><span className="font-mono">{e.serials.join(', ')}</span></p>}
          {e.qualifying !== 0 && <p><span className="text-faint">Towards the tier: </span>{signed(e.qualifying)}</p>}
          {e.note && <p><span className="text-faint">Note: </span>{e.note}</p>}
          {e.approval.how && (
            <p>
              <span className="text-faint">Approval: </span>{e.approval.how}
              {e.approval.at ? `, ${fmtDate(e.approval.at)}` : ''}
              {staff && e.approval.byName ? ` by ${e.approval.byName}` : ''}
            </p>
          )}
          {e.batchId && <p><span className="text-faint">Batch: </span>{e.batchId}</p>}
          {action && <div>{action}</div>}
        </div>
      )}
    </li>
  )
}

/** A tier and how far to the next one. */
export function TierProgress({ s, basis }: { s: { tier: { name: string; multiplier: number }; next: { name: string; needed: number } | null; progress: number; qualifying: number; unit?: TierUnit }; basis?: TierBasis }) {
  const rupees = s.unit === 'rupees'
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[15px] font-extrabold">{s.tier.name}{s.tier.multiplier > 1 && <span className="ml-1.5 text-xs font-bold text-accent">×{s.tier.multiplier} points</span>}</span>
        <span className="text-xs text-dim">{rupees ? `${tierAmount('rupees', s.qualifying)} of purchases in the last 12 months` : `${pts(s.qualifying)} qualifying points${basis === '12m' ? ' in the last 12 months' : ''}`}</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-s2" role="progressbar" aria-valuenow={s.progress} aria-valuemin={0} aria-valuemax={100} aria-label={s.next ? `Progress to ${s.next.name}` : 'Top tier'}>
        <div className="h-full rounded-full bg-accent" style={{ width: `${s.progress}%` }} />
      </div>
      <p className="mt-1.5 text-xs text-dim">{s.next ? `${rupees ? `${tierAmount('rupees', s.next.needed)} more purchases` : `${pts(s.next.needed)} more points`} to ${s.next.name}` : 'The top tier'}</p>
    </div>
  )
}
