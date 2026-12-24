import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { useAuth } from '@/store/auth'
import { Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'

type Row = { calls: number; tokensIn: number; tokensOut: number; costCents: number; unpriced: number }
type Usage = {
  days: number
  total: Row
  today: { costCents: number; budgetCents: number | null }
  byDay: (Row & { date: string })[]
  byPerson: (Row & { userId: string | null; name: string })[]
  byModel: (Row & { provider: string; model: string; priced: boolean })[]
  active: { provider: string; model: string } | null
}

/** US$ from cents: "$0.42"; under a cent "<$0.01"; nothing priced "—". */
const usd = (cents: number, unpriced = 0, calls = 1) => {
  if (!cents && unpriced >= calls) return '—'
  if (cents > 0 && cents < 1) return '<$0.01'
  return `$${(cents / 100).toFixed(2)}`
}
const n = (x: number) => x.toLocaleString('en-IN')
const day = (ymd: string) => new Date(`${ymd}T00:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-2xl bg-s2 p-3 ring-1 ring-[var(--border)]">
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
      <p className="mt-1 text-[20px] font-extrabold tabular-nums">{value}</p>
      {note && <p className="text-[12px] text-dim">{note}</p>}
    </div>
  )
}

/**
 * Mango AI → Usage & cost (people who manage settings): every AI answer's tokens and estimated cost,
 * per day, person and model, from Mango's action log; and today's spend against the daily budget.
 */
export function UsageTab() {
  const [days, setDays] = useState<'7' | '30' | '90'>('30')
  const q = useQuery({ queryKey: ['mango', 'usage', days], queryFn: () => get<Usage>(`/assist/usage?days=${days}`) })
  const superAdmin = useAuth((s) => s.profile?.role.key === 'tenant_admin')
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  const u = q.data
  const budget = u?.today.budgetCents
  return (
    <div className="grid min-w-0 gap-4">
      <Panel>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-[13px] text-dim">
            {u?.active ? <>AI in use: <b className="text-fg">{u.active.provider}</b> · {u.active.model}</> : 'No AI provider is set up: Mango answers from its own skills only.'}
            {superAdmin && <> · <Link to="/settings" className="font-bold text-accent hover:underline">AI provider settings</Link></>}
          </p>
          <Segmented value={days} onChange={setDays} label="Period" options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} />
        </div>
        {!u ? (
          <SkeletonRows rows={3} />
        ) : (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="AI answers" value={n(u.total.calls)} note={`last ${u.days} days`} />
            <Tile label="Tokens" value={n(u.total.tokensIn + u.total.tokensOut)} note={`${n(u.total.tokensIn)} in · ${n(u.total.tokensOut)} out`} />
            <Tile label="Estimated cost" value={usd(u.total.costCents, u.total.unpriced, u.total.calls)} note={u.total.unpriced ? `${n(u.total.unpriced)} with no known price` : undefined} />
            <Tile label="Today" value={usd(u.today.costCents, 0, 1)} note={budget != null ? `of a ${usd(budget)} daily budget` : 'No daily budget'} />
          </div>
        )}
      </Panel>
      {u && !u.total.calls ? (
        <Panel>
          <Empty title="No AI answers yet">Questions answered by the AI model show here, with their tokens and estimated cost.</Empty>
        </Panel>
      ) : (
        u && (
          <div className="grid min-w-0 gap-4 lg:grid-cols-2">
            <Panel title="By day" className="min-w-0">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[300px] text-[13px]">
                  <thead>
                    <tr className="border-b border-line text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                      <th className="px-2 py-2">Day</th>
                      <th className="px-2 py-2 text-right">Answers</th>
                      <th className="px-2 py-2 text-right">Tokens</th>
                      <th className="px-2 py-2 text-right">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...u.byDay].reverse().map((d) => (
                      <tr key={d.date} className="border-b border-line/60">
                        <td className="px-2 py-1.5">{day(d.date)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{n(d.calls)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{n(d.tokensIn + d.tokensOut)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{usd(d.costCents, d.unpriced, d.calls)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
            <div className="grid content-start gap-4">
              <Panel title="By person">
                <ul className="divide-y divide-line">
                  {u.byPerson.map((p) => (
                    <li key={p.userId || 'mango'} className="flex items-center gap-3 py-2 text-[13px]">
                      <span className="min-w-0 flex-1 truncate font-semibold">{p.name}</span>
                      <span className="tabular-nums text-dim">{n(p.calls)} answers</span>
                      <span className="w-16 text-right font-bold tabular-nums">{usd(p.costCents, p.unpriced, p.calls)}</span>
                    </li>
                  ))}
                </ul>
              </Panel>
              <Panel title="By model">
                <ul className="divide-y divide-line">
                  {u.byModel.map((m) => (
                    <li key={`${m.provider}:${m.model}`} className="flex flex-wrap items-center gap-2 py-2 text-[13px]">
                      <span className="min-w-0 flex-1 truncate"><b>{m.model}</b> <span className="text-dim">· {m.provider}</span></span>
                      {!m.priced && <Badge tone="neutral">No price</Badge>}
                      <span className="tabular-nums text-dim">{n(m.calls)} answers</span>
                      <span className="w-16 text-right font-bold tabular-nums">{usd(m.costCents, m.unpriced, m.calls)}</span>
                    </li>
                  ))}
                </ul>
              </Panel>
            </div>
          </div>
        )
      )}
      <p className="text-xs text-faint">Costs are estimates from the provider’s published prices (or the ones entered in the AI provider settings), not a bill.</p>
    </div>
  )
}
