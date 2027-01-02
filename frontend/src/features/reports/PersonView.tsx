import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ArrowLeft, CalendarCheck, History as HistoryIcon, IndianRupee, MapPin, Phone, Printer, Receipt, ScrollText, Target, Wrench } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { fmtDate, fmtDateTime, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge, ErrorState, SkeletonRows, type Tone } from '@/components/ui/misc'
import { clock, fmtYmdLong, hm12, num, plural, rangeLabel, td, th } from './format'
import { Section, Tile } from './parts'
import type { PersonReport, StaffRow } from './types'

const ic = 'h-[18px] w-[18px]'

const SERVICE_TONE: Record<string, Tone> = {
  Resolved: 'ok', Closed: 'ok', 'Awaiting Payment': 'warn', 'Work Done': 'ok', Cancelled: 'bad', Assigned: 'info', 'In Progress': 'accent', 'Work Pending': 'warn',
}
const ATT_TONE: Record<string, Tone> = {
  present: 'ok', half: 'warn', absent: 'bad', leave: 'info', leave_half: 'info', holiday: 'neutral', weekoff: 'neutral', company_leave: 'neutral', today: 'accent',
}
const DOC_TONE: Record<string, Tone> = { Paid: 'ok', 'Partially Paid': 'warn', Overdue: 'bad', Accepted: 'ok', Rejected: 'bad', Cancelled: 'bad' }

/** One person's figures for the dates picked and the records behind them. */
export function PersonView({ id, from, to, onBack, onHistory }: { id: string; from: string; to: string; onBack: () => void; onHistory: (r: StaffRow) => void }) {
  const q = useQuery({ queryKey: ['staff-report', 'person', id, from, to], queryFn: () => get<PersonReport>(`/staff-report/people/${id}${qs({ from, to })}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const d = q.data
  const r = d.row
  const cols = d.columns
  const a = r.attendance

  return (
    <div className="space-y-4" data-testid="person-view">
      <section className="rounded-panel border border-card-line bg-surface p-5 shadow-panel print:border-0 print:p-0 print:shadow-none md:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 flex-1 text-[18px] font-extrabold tracking-tight" data-testid="person-heading">
            {d.person.name}{d.person.role ? ` · ${d.person.role}` : ''} · <span className="font-bold text-dim">{rangeLabel(d.range.from, d.range.to)}</span>
          </h2>
          <span className="no-print flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={onBack}><ArrowLeft className="h-4 w-4" /> All staff</Button>
            <Button size="sm" variant="secondary" onClick={() => onHistory(r)}><HistoryIcon className="h-4 w-4" /> History</Button>
            <Button size="sm" variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
          </span>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="person-tiles">
          {cols.attendance && a && <Tile icon={<CalendarCheck className={ic} />} tone="ok" label="Present" value={plural(a.present, 'day')} sub={`${num(a.late)} late · ${num(a.leave)} leave · ${num(a.absent)} absent`} testId="ptile-present" />}
          {cols.services && <Tile icon={<Wrench className={ic} />} tone="warn" label="Services done" value={num(r.servicesDone)} sub={`${num(r.servicesOpen)} open${r.servicesBilled != null ? ` · ${inr(r.servicesBilled)} billed` : ''}`} testId="ptile-services" />}
          {cols.money && <Tile icon={<IndianRupee className={ic} />} tone="ok" label="Money collected" value={inr(r.collected?.total)} sub={`${inr(r.collected?.cash)} cash · ${inr(r.collected?.other)} other`} testId="ptile-collected" />}
          {cols.billing && <Tile icon={<Receipt className={ic} />} tone="info" label="Invoices" value={num(r.invoices?.n)} sub={inr(r.invoices?.value)} testId="ptile-invoices" />}
          {cols.billing && <Tile icon={<ScrollText className={ic} />} tone="info" label="Quotations" value={num(r.quotations?.n)} sub={inr(r.quotations?.value)} testId="ptile-quotations" />}
          {cols.leads && <Tile icon={<Target className={ic} />} label="Leads" value={num(r.leads)} sub={`${num(r.converted)} won · ${plural(r.followups || 0, 'follow-up')}`} testId="ptile-leads" />}
          {cols.calls && <Tile icon={<Phone className={ic} />} tone="ok" label="Calls" value={num(r.calls?.n)} sub={`${num(r.calls?.minutes)} min`} testId="ptile-calls" />}
          {cols.field && <Tile icon={<MapPin className={ic} />} tone="bad" label="Field visits" value={num(r.visits)} sub={`${num(r.km)} km · ${inr(r.travel?.total)} travel`} testId="ptile-visits" />}
        </div>
      </section>

      {d.services && (
        <Section title="Services" count={d.services.length} empty="No service work in these dates.">
          <table className="w-full text-[13px]">
            <thead><tr><th className={th}>Ticket</th><th className={th}>Date</th><th className={th}>Customer</th><th className={th}>Work</th><th className={th}>Status</th>{cols.money && <th className={`${th} text-right`}>Amount</th>}</tr></thead>
            <tbody>
              {d.services.map((s) => (
                <tr key={s.id} className="border-t border-line">
                  <td className={td}>{s.open === false ? <b>#{s.ticketNo}</b> : <Link to={`/services/${s.id}`} className="font-bold text-accent hover:underline print:text-inherit">#{s.ticketNo}</Link>}</td>
                  <td className={td}>{fmtDate(s.date)}</td>
                  <td className="max-w-[220px] truncate py-2 pr-3">{s.customer}{s.company ? <span className="text-faint"> · {s.company}</span> : null}</td>
                  <td className="max-w-[240px] truncate py-2 pr-3">{s.issueType || s.kind}{s.role === 'Helper' && <span className="text-faint"> · as helper</span>}</td>
                  <td className={td}><Badge tone={SERVICE_TONE[s.status] || 'neutral'}>{s.status}</Badge></td>
                  {cols.money && <td className={`${td} text-right tabular-nums`}>{s.amount ? inr(s.amount) : '—'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {d.money && (
        <Section title="Money collected" count={d.money.length} empty="No money received in these dates.">
          <table className="w-full text-[13px]">
            <thead><tr><th className={th}>Date</th><th className={th}>For</th><th className={th}>Mode</th><th className={`${th} text-right`}>Amount</th></tr></thead>
            <tbody>
              {d.money.map((m) => (
                <tr key={m.id} className="border-t border-line">
                  <td className={td}>{fmtDateTime(m.date)}</td>
                  <td className="max-w-[320px] truncate py-2 pr-3">
                    {/* Money is listed for anyone who sees payments: the ticket or bill is a link only for those who can open it. */}
                    {m.ticketNo != null && m.serviceId ? (m.open !== false ? <Link to={`/services/${m.serviceId}`} className="font-bold text-accent hover:underline print:text-inherit">Ticket #{m.ticketNo}</Link> : <b>Ticket #{m.ticketNo}</b>)
                      : m.doc ? (m.open !== false ? <Link to={`/billing/${m.doc.id}`} className="font-bold text-accent hover:underline print:text-inherit">{m.doc.number}</Link> : <b>{m.doc.number}</b>) : null}
                    {(m.ticketNo != null || m.doc) && m.customer ? ' · ' : ''}{m.customer || (!m.doc && m.ticketNo == null ? 'Payment' : '')}
                  </td>
                  <td className={td}>{m.mode}{m.reference ? <span className="text-faint"> · {m.reference}</span> : null}</td>
                  <td className={`${td} text-right font-bold tabular-nums`}>{inr(m.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {d.docs && (
        <Section title="Invoices & quotations" count={d.docs.length} empty="No invoices or quotations made in these dates.">
          <table className="w-full text-[13px]">
            <thead><tr><th className={th}>Date</th><th className={th}>Number</th><th className={th}>Type</th><th className={th}>Customer</th><th className={th}>Status</th><th className={`${th} text-right`}>Amount</th></tr></thead>
            <tbody>
              {d.docs.map((x) => (
                <tr key={x.id} className="border-t border-line">
                  <td className={td}>{fmtDate(x.date)}</td>
                  <td className={td}>{x.open === false ? <b>{x.number}</b> : <Link to={`/billing/${x.id}`} className="font-bold text-accent hover:underline print:text-inherit">{x.number}</Link>}</td>
                  <td className={td}>{x.type === 'invoice' ? 'Invoice' : 'Quotation'}</td>
                  <td className="max-w-[240px] truncate py-2 pr-3">{x.customer}</td>
                  <td className={td}><Badge tone={DOC_TONE[x.status] || 'neutral'}>{x.status}</Badge></td>
                  <td className={`${td} text-right tabular-nums`}>{inr(x.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {d.attendance && (
        <Section title="Attendance" count={d.attendance.length} empty="No attendance days in these dates.">
          <table className="w-full text-[13px]">
            <thead><tr><th className={th}>Date</th><th className={th}>Status</th><th className={th}>In</th><th className={th}>Out</th></tr></thead>
            <tbody>
              {d.attendance.map((x) => (
                <tr key={x.date} className="border-t border-line">
                  <td className={td}>{fmtYmdLong(x.date)}</td>
                  <td className={td}><Badge tone={x.code === 'present' && x.late ? 'warn' : ATT_TONE[x.code] || 'neutral'}>{x.label}</Badge></td>
                  <td className={`${td} tabular-nums`}>{hm12(x.in)}</td>
                  <td className={`${td} tabular-nums`}>{x.out ? hm12(x.out) : x.missingOut ? <span className="text-warn">No check-out</span> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {d.fieldDays && (
        <Section title="Field days" count={d.fieldDays.length} empty="No field days in these dates.">
          <table className="w-full text-[13px]">
            <thead><tr><th className={th}>Date</th><th className={th}>Day</th><th className={`${th} text-right`}>Visits</th><th className={`${th} text-right`}>Km</th><th className={`${th} text-right`}>Allowance</th><th className={`${th} text-right`}>Petrol</th><th className={`${th} text-right`}>Travel claim</th></tr></thead>
            <tbody>
              {d.fieldDays.map((x) => (
                <tr key={x.id} className="border-t border-line">
                  <td className={td}>{fmtYmdLong(x.date)}</td>
                  <td className={`${td} text-dim`}>{clock(x.startedAt)} – {x.endedAt ? clock(x.endedAt) : 'still out'}</td>
                  <td className={`${td} text-right tabular-nums`}>{x.visits}</td>
                  <td className={`${td} text-right tabular-nums`}>{num(x.km)}</td>
                  <td className={`${td} text-right tabular-nums`}>{inr(x.allowance)}</td>
                  <td className={`${td} text-right tabular-nums`}>{inr(x.petrol)}</td>
                  <td className={`${td} text-right font-bold tabular-nums`}>{inr(x.allowance + x.petrol)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {d.leads && (
        <Section title="Leads added" count={d.leads.length} empty="No leads added in these dates.">
          <table className="w-full text-[13px]">
            <thead><tr><th className={th}>Lead</th><th className={th}>Added</th><th className={th}>Company</th><th className={th}>Stage</th><th className={`${th} text-right`}>Value</th></tr></thead>
            <tbody>
              {d.leads.map((l) => (
                <tr key={l.id} className="border-t border-line">
                  <td className="max-w-[240px] truncate py-2 pr-3">{l.open === false ? <b>#{l.leadNo} {l.name}</b> : <Link to={`/leads/${l.id}`} className="font-bold text-accent hover:underline print:text-inherit">#{l.leadNo} {l.name}</Link>}</td>
                  <td className={td}>{fmtDate(l.createdAt)}</td>
                  <td className="max-w-[200px] truncate py-2 pr-3">{l.company || '—'}</td>
                  <td className={td}><Badge tone={l.stage === 'Closed Won' ? 'ok' : l.stage === 'Closed Lost' ? 'bad' : 'accent'}>{l.stage}</Badge></td>
                  <td className={`${td} text-right tabular-nums`}>{l.value ? inr(l.value) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </div>
  )
}

