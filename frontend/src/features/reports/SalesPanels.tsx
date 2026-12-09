import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { downloadBlob, inr, inrShort } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { ColumnChart, HBarChart } from '@/components/charts'
import { csv } from './format'

type Rep = {
  range: { from: string; to: string }
  funnel: { stage: string; n: number; value: number }[]
  sources: { source: string; n: number; won: number; value: number; conversion: number }[]
  lostReasons: { reason: string; n: number }[]
  aging: { stage: string; avgDays: number; maxDays: number; n: number }[]
  monthly: { month: string; billed: number; tax: number; paid: number }[]
}
type Perf = { id: string; name: string; newLeads: number; won: number; wonValue: number; conversion: number; jobsResolved: number; tasksDone: number }

const month = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })

/** The sales side of the report: win rate per person, billing per month, funnel, loss reasons, lead sources and deal aging. */
export default function SalesPanels() {
  const can = useCan()
  const [range, setRange] = useState('month')
  const rep = useQuery({ queryKey: ['reports', range], queryFn: () => get<Rep>(`/reports${qs({ range })}`) })
  const perf = useQuery({ queryKey: ['reports', 'perf', range], queryFn: () => get<Perf[]>(`/reports/performance${qs({ range })}`) })
  const exportPerf = () => perf.data && downloadBlob(new Blob(['﻿' + csv([['Member', 'New leads', 'Won', 'Won value (INR)', 'Win %', 'Jobs resolved', 'Tasks done'], ...perf.data.map((p) => [p.name, p.newLeads, p.won, p.wonValue / 100, p.conversion, p.jobsResolved, p.tasksDone])])], { type: 'text/csv' }), `sales-performance-${range}.csv`)
  const exportSources = () => rep.data && downloadBlob(new Blob(['﻿' + csv([['Source', 'Leads', 'Won', 'Won value (INR)', 'Conversion %'], ...rep.data.sources.map((s) => [s.source, s.n, s.won, s.value / 100, s.conversion])])], { type: 'text/csv' }), `lead-sources-${range}.csv`)
  const csvButton = (onClick: () => void) => can('reports.export') && <Button size="sm" variant="secondary" className="no-print" onClick={onClick}><Download className="h-4 w-4" /> CSV</Button>

  return (
    <>
      <div className="no-print mb-4 flex flex-wrap items-center gap-2">
        <Select className="w-auto" value={range} onChange={(e) => setRange(e.target.value)} aria-label="Period">
          <option value="week">This week</option><option value="month">This month</option><option value="quarter">This quarter</option><option value="year">This year</option>
        </Select>
        {rep.data && <span className="text-[13px] text-dim">{rep.data.range.from} to {rep.data.range.to}</span>}
      </div>
      {rep.error ? <ErrorState error={rep.error} onRetry={rep.refetch} /> : !rep.data ? <SkeletonRows rows={8} /> : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel title="Sales performance" className="lg:col-span-2" actions={csvButton(exportPerf)} pad={false}>
            <div className="overflow-x-auto px-5 pb-4">
              <table className="w-full min-w-[560px] text-[13px]">
                <thead><tr className="whitespace-nowrap text-left text-[11px] font-bold uppercase tracking-wider text-faint"><th className="py-2">Member</th><th className="py-2 text-right">New leads</th><th className="py-2 text-right">Won</th><th className="py-2 text-right">Won value</th><th className="py-2 text-right">Win %</th><th className="py-2 text-right">Jobs resolved</th><th className="py-2 text-right">Tasks done</th></tr></thead>
                <tbody>{perf.data?.map((p) => <tr key={p.id} className="border-t border-line"><td className="py-2 font-semibold">{p.name}</td><td className="py-2 text-right tabular-nums">{p.newLeads}</td><td className="py-2 text-right tabular-nums">{p.won}</td><td className="py-2 text-right tabular-nums">{inr(p.wonValue)}</td><td className="py-2 text-right tabular-nums">{p.conversion}%</td><td className="py-2 text-right tabular-nums">{p.jobsResolved}</td><td className="py-2 text-right tabular-nums">{p.tasksDone}</td></tr>)}</tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Invoiced per month (last 12 months)" className="lg:col-span-2">
            <ColumnChart ariaLabel="Invoiced amount per month" data={rep.data.monthly.map((m) => ({ label: month(m.month), value: m.billed }))} format={inrShort} />
          </Panel>
          <Panel title="Sales funnel · leads created in period">
            <HBarChart ariaLabel="Leads created in the period by current stage" data={['New Enquiry', 'Contacted', 'Site Visit', 'Quotation', 'Negotiation', 'Closed Won', 'Closed Lost'].map((s) => ({ label: s, value: rep.data.funnel.find((f) => f.stage === s)?.n || 0 }))} />
          </Panel>
          <Panel title="Win / loss reasons">
            {rep.data.lostReasons.length ? <HBarChart ariaLabel="Leads lost by reason" data={rep.data.lostReasons.map((l) => ({ label: l.reason, value: l.n }))} /> : <p className="text-[13px] text-faint">No leads lost in this period.</p>}
          </Panel>
          <Panel title="Lead source analysis" actions={csvButton(exportSources)} pad={false}>
            <div className="overflow-x-auto px-5 pb-4">
              <table className="w-full text-[13px]">
                <thead><tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint"><th className="py-2">Source</th><th className="py-2 text-right">Leads</th><th className="py-2 text-right">Won</th><th className="py-2 text-right">Conv.</th><th className="py-2 text-right">Won value</th></tr></thead>
                <tbody>{rep.data.sources.map((s) => <tr key={s.source} className="border-t border-line"><td className="py-2 font-semibold">{s.source}</td><td className="py-2 text-right tabular-nums">{s.n}</td><td className="py-2 text-right tabular-nums">{s.won}</td><td className="py-2 text-right tabular-nums">{s.conversion}%</td><td className="py-2 text-right tabular-nums">{inr(s.value)}</td></tr>)}</tbody>
              </table>
              {!rep.data.sources.length && <p className="py-4 text-[13px] text-faint">No leads in this period.</p>}
            </div>
          </Panel>
          <Panel title="Deal aging · open leads" pad={false}>
            <div className="overflow-x-auto px-5 pb-4">
              <table className="w-full text-[13px]">
                <thead><tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint"><th className="py-2">Stage</th><th className="py-2 text-right">Leads</th><th className="py-2 text-right">Avg days in stage</th><th className="py-2 text-right">Oldest</th></tr></thead>
                <tbody>{rep.data.aging.map((a) => <tr key={a.stage} className="border-t border-line"><td className="py-2 font-semibold">{a.stage}</td><td className="py-2 text-right tabular-nums">{a.n}</td><td className="py-2 text-right tabular-nums">{a.avgDays}</td><td className="py-2 text-right tabular-nums">{a.maxDays}d</td></tr>)}</tbody>
              </table>
            </div>
          </Panel>
        </div>
      )}
    </>
  )
}
