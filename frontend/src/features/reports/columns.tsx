import type { ReactNode } from 'react'
import { cn, inr, inrShort } from '@/lib/utils'
import { num } from './format'
import type { Columns, Figures } from './types'

export type Col = { key: string; head: string; group: string; cell: (r: Figures) => ReactNode; csv: (r: Figures) => (string | number)[]; csvHead: string[] }

const n0 = (v?: number | null) => <span className={cn('tabular-nums', !v && 'text-faint')}>{num(v)}</span>
const two = (a: ReactNode, b?: ReactNode) => (
  <span className="inline-flex flex-col items-end leading-tight">
    {a}
    {b != null && <span className="text-[11px] text-faint">{b}</span>}
  </span>
)
const leaveAbsent = (r: Figures) => (r.attendance ? `${num(r.attendance.leave)} / ${num(r.attendance.absent)}` : '—')

/** The table's columns for what the viewer may see, in the reference's order. */
export function tableColumns(cols: Columns): Col[] {
  const c: Col[] = []
  if (cols.leads) c.push(
    { key: 'leads', head: 'Leads', group: 'Leads', cell: (r) => n0(r.leads), csv: (r) => [r.leads || 0], csvHead: ['Leads'] },
    { key: 'converted', head: 'Converted', group: 'Leads', cell: (r) => n0(r.converted), csv: (r) => [r.converted || 0], csvHead: ['Converted'] },
    { key: 'followups', head: 'Follow-ups', group: 'Leads', cell: (r) => n0(r.followups), csv: (r) => [r.followups || 0], csvHead: ['Follow-ups'] },
  )
  if (cols.billing) c.push(
    { key: 'quotations', head: 'Quotations', group: 'Sales', cell: (r) => two(n0(r.quotations?.n), r.quotations?.value ? inrShort(r.quotations.value) : undefined), csv: (r) => [r.quotations?.n || 0, (r.quotations?.value || 0) / 100], csvHead: ['Quotations', 'Quotations (INR)'] },
    { key: 'invoices', head: 'Invoices', group: 'Sales', cell: (r) => two(n0(r.invoices?.n), r.invoices?.value ? inrShort(r.invoices.value) : undefined), csv: (r) => [r.invoices?.n || 0, (r.invoices?.value || 0) / 100], csvHead: ['Invoices', 'Invoices (INR)'] },
  )
  if (cols.calls) c.push({ key: 'calls', head: 'Calls', group: 'Calls', cell: (r) => two(n0(r.calls?.n), r.calls?.minutes ? `${r.calls.minutes} min` : undefined), csv: (r) => [r.calls?.n || 0, r.calls?.minutes || 0], csvHead: ['Calls', 'Call minutes'] })
  if (cols.services) c.push(
    { key: 'made', head: 'Tickets made', group: 'Service', cell: (r) => n0(r.ticketsMade), csv: (r) => [r.ticketsMade || 0], csvHead: ['Tickets made'] },
    { key: 'done', head: 'Services done', group: 'Service', cell: (r) => two(n0(r.servicesDone), r.servicesOpen ? `${r.servicesOpen} open` : undefined), csv: (r) => [r.servicesDone || 0, r.servicesOpen || 0], csvHead: ['Services done', 'Open now'] },
  )
  if (cols.warranty) c.push({ key: 'warranty', head: 'Warranty', group: 'Service', cell: (r) => n0(r.warranty), csv: (r) => [r.warranty || 0], csvHead: ['Warranty cases'] })
  if (cols.money) c.push({ key: 'collected', head: 'Collected ₹', group: 'Money', cell: (r) => two(<span className={cn('tabular-nums', !r.collected?.total && 'text-faint')}>{inr(r.collected?.total)}</span>, r.collected?.cash ? `${inrShort(r.collected.cash)} cash` : undefined), csv: (r) => [(r.collected?.total || 0) / 100, (r.collected?.cash || 0) / 100], csvHead: ['Collected (INR)', 'Cash (INR)'] })
  if (cols.field) c.push(
    { key: 'visits', head: 'Visits', group: 'Field', cell: (r) => n0(r.visits), csv: (r) => [r.visits || 0], csvHead: ['Visits'] },
    { key: 'km', head: 'Km', group: 'Field', cell: (r) => n0(r.km), csv: (r) => [r.km || 0], csvHead: ['Km'] },
    { key: 'travel', head: 'Travel ₹', group: 'Field', cell: (r) => <span className={cn('tabular-nums', !r.travel?.total && 'text-faint')}>{inr(r.travel?.total)}</span>, csv: (r) => [(r.travel?.total || 0) / 100], csvHead: ['Travel claim (INR)'] },
  )
  if (cols.attendance) c.push(
    { key: 'present', head: 'Present', group: 'Attendance', cell: (r) => n0(r.attendance?.present), csv: (r) => [r.attendance?.present || 0], csvHead: ['Present'] },
    { key: 'late', head: 'Late', group: 'Attendance', cell: (r) => n0(r.attendance?.late), csv: (r) => [r.attendance?.late || 0], csvHead: ['Late'] },
    { key: 'leave', head: 'Leave / Absent', group: 'Attendance', cell: (r) => <span className="tabular-nums">{leaveAbsent(r)}</span>, csv: (r) => [r.attendance?.leave || 0, r.attendance?.absent || 0], csvHead: ['Leave', 'Absent'] },
  )
  return c
}
