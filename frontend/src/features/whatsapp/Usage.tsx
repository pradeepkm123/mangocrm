import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { Dialog } from '@/components/ui/dialog'
import { Field, Select } from '@/components/ui/form'
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { ColumnChart } from '@/components/charts'
import { numberName, type WaNumber } from './api'

/** `free`: non-template messages sent (24-hour replies); `chatTemplates`: templates sent outside bulk campaigns. */
type UsageRow = { number: WaNumber; received: number; sent: number; failed: number; templates: number; bulk: number; free: number; chatTemplates: number; chats: number; conversations: number; billable: number; byCategory: Record<string, number> }
type Usage = { month: string; months: string[]; numbers: UsageRow[]; series: { month: string; received: number; sent: number }[] }

const monthName = (k: string) => new Date(`${k}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' })

/** Usage for a month ('' = this month). */
export const useUsage = (month: string) => useQuery({ queryKey: ['whatsapp', 'usage', month], queryFn: () => get<Usage>(`/whatsapp/usage${qs({ month })}`) })

/** Monthly usage per number, counted from stored messages and Meta's status webhooks. */
export function UsageDialog({ onClose }: { onClose: () => void }) {
  const [month, setMonth] = useState('')
  const q = useUsage(month)
  const d = q.data
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="WhatsApp usage" description="Counted from messages stored in the CRM. Meta’s invoice is the final word on charges." className="max-w-3xl">
      {q.isLoading ? (
        <SkeletonRows rows={4} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : d ? (
        <div className="space-y-4">
          <Field label="Month" className="max-w-xs">
            <Select value={month || d.month} onChange={(e) => setMonth(e.target.value)}>
              {[...d.months].reverse().map((m) => (
                <option key={m} value={m}>
                  {monthName(m)}
                </option>
              ))}
            </Select>
          </Field>
          {d.numbers.length === 0 ? (
            <Empty title="No numbers">Add a WhatsApp number to see its usage.</Empty>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full min-w-[640px] text-[13px]">
                <thead className="bg-s2 text-left text-[11px] uppercase tracking-wider text-faint">
                  <tr>
                    <th className="px-3 py-2">Number</th>
                    <th className="px-3 py-2 text-right">Received</th>
                    <th className="px-3 py-2 text-right">Sent</th>
                    <th className="px-3 py-2 text-right">Free replies</th>
                    <th className="px-3 py-2 text-right">Templates</th>
                    <th className="px-3 py-2 text-right">Bulk</th>
                    <th className="px-3 py-2 text-right">Failed</th>
                    <th className="px-3 py-2 text-right">Chats</th>
                    <th className="px-3 py-2 text-right">Meta conversations</th>
                  </tr>
                </thead>
                <tbody>
                  {d.numbers.map((r) => (
                    <tr key={r.number.id} className="border-t border-line">
                      <td className="px-3 py-2 font-bold">{numberName(r.number)}</td>
                      <td className="px-3 py-2 text-right">{r.received}</td>
                      <td className="px-3 py-2 text-right">{r.sent}</td>
                      <td className="px-3 py-2 text-right">{r.free}</td>
                      <td className="px-3 py-2 text-right">{r.templates}</td>
                      <td className="px-3 py-2 text-right">{r.bulk}</td>
                      <td className="px-3 py-2 text-right">{r.failed}</td>
                      <td className="px-3 py-2 text-right">{r.chats}</td>
                      <td className="px-3 py-2 text-right">
                        {r.conversations}
                        {r.conversations > 0 && (
                          <span className="block text-[11px] text-faint">
                            {r.billable} billable · {Object.entries(r.byCategory).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(', ')}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div>
            <p className="mb-2 text-[13px] font-extrabold">Messages sent per month</p>
            <ColumnChart ariaLabel="WhatsApp messages sent per month" data={d.series.map((s) => ({ label: monthName(s.month), value: s.sent }))} height={200} />
          </div>
        </div>
      ) : null}
    </Dialog>
  )
}
