import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { Download, Printer } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn, downloadBlob, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Input, Segmented, Select } from '@/components/ui/form'
import { ErrorState, PageHeader, SkeletonRows } from '@/components/ui/misc'
import { PRESETS, csv, presetOf, presetRange, rangeLabel, type Preset } from './format'
import { Highlights, StaffTable, TeamTiles } from './StaffList'
import { tableColumns } from './columns'
import { PersonView } from './PersonView'
import { HistoryDialog } from './HistoryDialog'
import SalesPanels from './SalesPanels'
import type { StaffReport, StaffRow } from './types'

const isDay = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s)

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn('h-9 rounded-full border px-3.5 text-[12.5px] font-bold transition', on ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-dim hover:border-accent/50 hover:text-fg')}>
      {children}
    </button>
  )
}

/**
 * Staff report: how much each person did in the dates picked — leads, quotations, invoices, calls,
 * services, money collected, field visits, travel and attendance — with who is ahead, a Total row,
 * each person's details and history. Dates, the person and the tab live in the address, so a view can
 * be shared or reloaded. The sales panels (funnel, sources, aging, billing per month) are the second tab.
 */
export default function ReportsPage() {
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const today = ymd()
  const def = presetRange('month', today)
  const from = isDay(sp.get('from')) ? sp.get('from')! : def.from
  const to = isDay(sp.get('to')) ? sp.get('to')! : def.to
  const person = sp.get('person') || ''
  const tab = sp.get('tab') === 'sales' ? 'sales' : 'staff'
  const preset = presetOf(from, to, today)
  const [hist, setHist] = useState<StaffRow | null>(null)

  const set = (patch: Record<string, string | null>, push = false) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(patch)) if (v) n.set(k, v); else n.delete(k)
    setSp(n, { replace: !push })
  }
  const pickPreset = (p: Preset) => set(presetRange(p, today))
  const pickDates = (f: string, t: string) => isDay(f) && isDay(t) && set({ from: f, to: t })

  const rep = useQuery({
    queryKey: ['staff-report', from, to],
    queryFn: () => get<StaffReport>(`/staff-report${qs({ from, to })}`),
    placeholderData: keepPreviousData,
    enabled: tab === 'staff' && from <= to,
  })
  const people = [...(rep.data?.rows || [])].sort((a, b) => a.name.localeCompare(b.name))

  const exportCsv = () => {
    const d = rep.data
    if (!d) return
    const cols = tableColumns(d.columns)
    const rows = [['Person', 'Role', ...cols.flatMap((c) => c.csvHead)], ...d.rows.map((r) => [r.name, r.role, ...cols.flatMap((c) => c.csv(r))]), ['Total', '', ...cols.flatMap((c) => c.csv(d.totals))]]
    downloadBlob(new Blob(['﻿' + csv(rows)], { type: 'text/csv' }), `staff-report-${from}-to-${to}.csv`)
  }

  return (
    <div className="page-in">
      <PageHeader
        kicker="Team performance"
        title="Staff report"
        subtitle="How much each person did — leads, quotations, calls, services, field visits and attendance."
        actions={
          <span className="no-print flex flex-wrap items-center gap-2">
            <Segmented label="Report" value={tab} onChange={(v) => set({ tab: v === 'sales' ? 'sales' : null })} options={[{ value: 'staff', label: 'Staff' }, { value: 'sales', label: 'Sales & billing' }]} />
            {tab === 'staff' && can('reports.export') && !person && <Button variant="secondary" onClick={exportCsv} disabled={!rep.data}><Download className="h-4 w-4" /> CSV</Button>}
            <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
          </span>
        }
      />

      {tab === 'sales' ? <SalesPanels /> : (
        <div className="space-y-4">
          <div className="no-print flex flex-wrap items-center gap-2 rounded-panel border border-card-line bg-surface p-3 shadow-panel" role="group" aria-label="Dates and staff">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick dates">
              {PRESETS.map((p) => <Chip key={p.key} on={preset === p.key} onClick={() => pickPreset(p.key)}>{p.label}</Chip>)}
            </div>
            <span className="mx-1 hidden h-6 w-px bg-line sm:block" aria-hidden />
            <Select className="h-9 w-auto min-w-[160px]" aria-label="Staff" value={person} onChange={(e) => set({ person: e.target.value || null }, true)}>
              <option value="">All staff</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              {person && !people.some((p) => p.id === person) && <option value={person}>Selected person</option>}
            </Select>
            <span className="ml-auto flex flex-wrap items-center gap-1.5">
              <label className="flex items-center gap-1.5 text-[12px] font-bold text-dim">From
                <Input type="date" className="h-9 w-auto" value={from} max={to} onChange={(e) => pickDates(e.target.value, to)} />
              </label>
              <label className="flex items-center gap-1.5 text-[12px] font-bold text-dim">To
                <Input type="date" className="h-9 w-auto" value={to} min={from} max={today} onChange={(e) => pickDates(from, e.target.value)} />
              </label>
            </span>
          </div>
          <p className="hidden text-[13px] font-bold print:block">{rangeLabel(from, to)}</p>

          {person ? (
            <PersonView id={person} from={from} to={to} onBack={() => set({ person: null }, true)} onHistory={setHist} />
          ) : from > to ? (
            <p className="rounded-panel border border-card-line bg-surface p-6 text-[13.5px] text-dim">The start date is after the end date.</p>
          ) : rep.error ? <ErrorState error={rep.error} onRetry={rep.refetch} /> : !rep.data ? <SkeletonRows rows={8} /> : (
            <div className={cn('space-y-4 transition-opacity', rep.isPlaceholderData && 'opacity-60')}>
              <TeamTiles cols={rep.data.columns} t={rep.data.totals} />
              <Highlights h={rep.data.highlights} onOpen={(id) => set({ person: id }, true)} />
              <section className="rounded-panel border border-card-line bg-surface shadow-panel print:border-0 print:shadow-none" aria-label="Every person">
                <div className="flex flex-wrap items-baseline gap-2 px-5 pt-5 md:px-6">
                  <h2 className="flex-1 text-[17px] font-extrabold tracking-tight">Every person · {rangeLabel(rep.data.range.from, rep.data.range.to)}</h2>
                  <span className="text-[12px] text-faint">Busiest first</span>
                </div>
                <div className="pb-2 pt-3">
                  <StaffTable data={rep.data} onDetails={(id) => set({ person: id }, true)} onHistory={setHist} />
                </div>
              </section>
            </div>
          )}
        </div>
      )}
      <HistoryDialog row={hist} from={from} to={to} onClose={() => setHist(null)} />
    </div>
  )
}
