import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { download, get, qs } from '@/lib/api'
import { cn, fmtYmd, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ColumnChart } from '@/components/charts'
import { Field, Input } from '@/components/ui/form'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '@/features/shared'
import { Stat } from '@/features/field/parts'
import type { CallReport as Report } from './types'

const th = 'whitespace-nowrap px-3 py-2 text-[11px] font-extrabold uppercase tracking-wider text-faint text-right'
const td = 'px-3 py-2.5 text-right tabular-nums'
const talk = (s: number) => (s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`)

export function CallReport({ onOpen }: { onOpen?: (userId: string) => void }) {
  const [from, setFrom] = useState(`${ymd().slice(0, 7)}-01`)
  const [to, setTo] = useState(ymd())
  const valid = !!from && !!to && from <= to
  const q = useQuery({ queryKey: ['calls', 'report', from, to], queryFn: () => get<Report>(`/calls/report${qs({ from, to })}`), enabled: valid })
  const t = q.data?.totals
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From"><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="w-auto" /></Field>
        <Field label="To"><Input type="date" value={to} min={from} max={ymd()} onChange={(e) => setTo(e.target.value)} className="w-auto" /></Field>
        <span className="flex-1" />
        <Button variant="secondary" disabled={!valid} onClick={() => download(`/calls/report/export${qs({ from, to })}`, `calls-${from}-to-${to}.csv`).catch(errMsg)}><Download className="h-4 w-4" /> CSV</Button>
      </div>
      {!valid ? <p className="text-[13px] text-bad">Choose a From date on or before the To date.</p> : q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data || !t ? <SkeletonRows /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Calls" value={t.calls} color="#8a63d2" hint={talk(t.talkSec) + ' talk time'} />
            <Stat label="Incoming" value={t.incoming} color="#2e9e6a" />
            <Stat label="Outgoing" value={t.outgoing} color="#4a6fd1" />
            <Stat label="Missed" value={t.missed} color="#d9363e" />
            <Stat label="Added to leads" value={t.accepted} color="#2fa38a" hint={`${t.existing} already leads`} />
            <Stat label="Ignored" value={t.ignored} color="#8b8a9b" hint={`${t.pending} waiting · ${t.ignoreRequested} for approval`} />
          </div>
          <Panel title="Calls per day">
            <ColumnChart ariaLabel="Calls per day" data={q.data.days.map((d) => ({ label: fmtYmd(d.date), value: d.calls }))} />
          </Panel>
          <Panel pad={false} title="By person">
            {!q.data.rows.length ? <Empty title="No calls in this period">Calls appear once phones upload them or calls are logged by hand.</Empty> : (
              <div className="overflow-x-auto pb-2">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr>
                      <th className={cn(th, 'text-left')}>Person</th><th className={th}>Calls</th><th className={th}>In</th><th className={th}>Out</th><th className={th}>Missed</th>
                      <th className={th}>Talk time</th><th className={th}>Added</th><th className={th}>Already leads</th><th className={th}>Ignored</th><th className={th}>Waiting</th>
                    </tr>
                  </thead>
                  <tbody>
                    {q.data.rows.map((r) => (
                      <tr key={r.user.id} className="border-t border-line">
                        <td className="px-3 py-2.5 font-semibold">
                          {onOpen ? <button type="button" className="text-left hover:text-accent" onClick={() => onOpen(r.user.id)}>{r.user.name}</button> : r.user.name}
                        </td>
                        <td className={cn(td, 'font-semibold')}>{r.calls}</td><td className={td}>{r.incoming}</td><td className={td}>{r.outgoing}</td><td className={td}>{r.missed}</td>
                        <td className={td}>{talk(r.talkSec)}</td><td className={td}>{r.accepted}</td><td className={td}>{r.existing}</td>
                        <td className={td}>{r.ignored}{r.ignoreRequested ? <span className="text-faint"> +{r.ignoreRequested}</span> : null}</td><td className={td}>{r.pending}</td>
                      </tr>
                    ))}
                  </tbody>
                  {q.data.rows.length > 1 && (
                    <tfoot>
                      <tr className="border-t border-line font-extrabold">
                        <td className="px-3 py-2.5">Total</td><td className={td}>{t.calls}</td><td className={td}>{t.incoming}</td><td className={td}>{t.outgoing}</td><td className={td}>{t.missed}</td>
                        <td className={td}>{talk(t.talkSec)}</td><td className={td}>{t.accepted}</td><td className={td}>{t.existing}</td><td className={td}>{t.ignored}</td><td className={td}>{t.pending}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
          </Panel>
          <p className="text-xs text-faint">“Ignored +n” shows ignore requests still waiting for a manager. Talk time counts answered calls only.</p>
        </>
      )}
    </div>
  )
}
