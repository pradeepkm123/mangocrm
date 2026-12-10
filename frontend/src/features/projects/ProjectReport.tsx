import type { ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Printer } from 'lucide-react'
import { get } from '@/lib/api'
import { DOC_LABEL, type DocType } from '@/lib/types'
import { fmtDate, fmtDateTime, fmtYmd, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ErrorState, SkeletonRows } from '@/components/ui/misc'
import { mapsFor, progressOf, TASK_LABEL, type ProjectReport as Report } from './api'

const muted = 'text-[#5f5d73]'
const label = 'text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]'

function Row({ k, v }: { k: string; v?: string | null }) {
  return (
    <div>
      <p className={label}>{k}</p>
      <p className="font-semibold">{v || '—'}</p>
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="break-inside-avoid-page border-t border-[#e7e5f1] py-4">
      <h3 className="mb-2 text-[13px] font-extrabold uppercase tracking-wider text-[#6d4aff]">{title}</h3>
      {children}
    </section>
  )
}

/** Printable project report (use the browser's Print / Save as PDF). Shows only what the viewer may see. */
export default function ProjectReport() {
  const { id = '' } = useParams()
  // Not keyed under "project": opening the report is audited, so live project events must not re-run it.
  const q = useQuery({ queryKey: ['project-report', id], queryFn: () => get<Report>(`/projects/${id}/report`), staleTime: Infinity })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={10} />
  const { org, project: p, tasks, services, finance, history } = q.data
  const pct = progressOf(p.tasks)
  const map = mapsFor(p)

  return (
    <div className="page-in">
      <div className="no-print mb-4 mt-2 flex flex-wrap items-center gap-2">
        <Link to={`/projects/${p.id}`} className="inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
          <ArrowLeft className="h-4 w-4" /> Back to project
        </Link>
        <span className="flex-1" />
        <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print / PDF</Button>
      </div>

      <article className="mx-auto max-w-4xl rounded-panel border border-line bg-white p-5 text-[13px] text-[#15141f] shadow-panel sm:p-8 print:border-0 print:p-0 print:shadow-none">
        <header className="flex flex-wrap justify-between gap-6 pb-5">
          <div>
            <h2 className="text-xl font-extrabold">{org.legalName || org.name}</h2>
            {org.address && <p className={`max-w-xs whitespace-pre-line ${muted}`}>{org.address}</p>}
            <p className={muted}>{[org.phone, org.email].filter(Boolean).join(' · ')}</p>
            {org.gstin && <p className="mt-1 font-bold">GSTIN: {org.gstin}</p>}
          </div>
          <div className="sm:text-right">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#6d4aff]">Project report</p>
            <p className="text-lg font-extrabold">#{p.projectNo} {p.name}</p>
            <p className={muted}>Status: <b className="text-[#15141f]">{p.status}</b></p>
            <p className={muted}>Generated {fmtDateTime(q.data.generatedAt)}{q.data.generatedBy ? ` by ${q.data.generatedBy}` : ''}</p>
          </div>
        </header>

        <Section title="Customer and site">
          <div className="grid gap-3 sm:grid-cols-3">
            <Row k="Customer" v={p.customer?.name} />
            <Row k="Contact" v={[p.contact.name, p.contact.phone].filter(Boolean).join(' · ')} />
            <Row k="Email" v={p.contact.email || p.customer?.email} />
            <Row k="Start" v={p.startDate ? fmtYmd(p.startDate) : null} />
            <Row k="Target end" v={p.endDate ? fmtYmd(p.endDate) : null} />
            <Row k="Completed" v={p.completedAt ? fmtDate(p.completedAt) : null} />
            <Row k="Project manager" v={p.owner?.name} />
            <Row k="Team" v={p.members.map((m) => `${m.name}${m.title || m.role ? ` (${m.title || m.role})` : ''}`).join(', ')} />
            <Row k="Project value" v={p.value ? inr(p.value) : null} />
          </div>
          <div className="mt-3">
            <p className={label}>Site address</p>
            <p className="whitespace-pre-line font-semibold">{p.siteAddress || '—'}</p>
            {map && <p className={`break-all text-xs ${muted}`}>{map}</p>}
          </div>
          {p.scopeNotes && (
            <div className="mt-3">
              <p className={label}>Scope of work</p>
              <p className="whitespace-pre-wrap">{p.scopeNotes}</p>
            </div>
          )}
        </Section>

        <Section title={`Tasks · ${p.tasks.done} of ${p.tasks.total} done (${pct}%)`}>
          {!tasks.length ? (
            <p className={muted}>No tasks.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px]">
                <thead>
                  <tr className={`border-b border-[#e7e5f1] text-left ${label}`}>
                    <th className="py-1.5">Task</th><th className="py-1.5">Assigned to</th><th className="py-1.5">Due</th><th className="py-1.5">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((t) => (
                    <tr key={t.id} className="border-b border-[#f1f0f8] align-top">
                      <td className="py-1.5 pr-2 font-semibold">{t.title}</td>
                      <td className="py-1.5 pr-2">{t.assigneeId?.name || 'Anyone'}</td>
                      <td className="py-1.5 pr-2">{t.dueDate ? fmtYmd(t.dueDate) : '—'}</td>
                      <td className="py-1.5">{TASK_LABEL[t.status]}{t.status === 'done' && t.doneAt ? ` · ${fmtDate(t.doneAt)}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        {services && (
          <Section title="Service tickets">
            {!services.length ? (
              <p className={muted}>No linked tickets.</p>
            ) : (
              <ul className="space-y-1">
                {services.map((s) => {
                  const used = (s as { materials?: { name: string; unit?: string; used: number; issued: number; status: string }[] }).materials?.filter((m) => m.status !== 'rejected' && (m.used || m.issued)) || []
                  return (
                    <li key={s.id} className="border-b border-[#f1f0f8] pb-1 last:border-0">
                      <div className="flex flex-wrap justify-between gap-2">
                        <span><b>#{s.ticketNo}</b> {s.issueType || s.kind} · {s.status}</span>
                        <span className={muted}>{s.technicianId?.name || 'Not assigned'} · {fmtDate(s.createdAt)}</span>
                      </div>
                      {used.length > 0 && <p className={`text-xs ${muted}`}>Material: {used.map((m) => `${m.name} × ${m.used || m.issued}${m.unit && m.unit !== 'Nos' ? ` ${m.unit}` : ''}`).join(', ')}</p>}
                    </li>
                  )
                })}
              </ul>
            )}
          </Section>
        )}

        {finance && (
          <Section title="Money">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {finance.summary.quoted !== null && <Row k="Quoted" v={inr(finance.summary.quoted)} />}
              {finance.summary.invoiced !== null && <Row k="Invoiced" v={inr(finance.summary.invoiced)} />}
              {finance.summary.received !== null && <Row k="Received" v={inr(finance.summary.received)} />}
              {finance.summary.outstanding !== null && <Row k="Outstanding" v={inr(finance.summary.outstanding)} />}
            </div>
            {finance.docs && finance.docs.length > 0 && (
              <ul className="mt-3 space-y-1">
                {finance.docs.map((d) => (
                  <li key={d.id} className="flex flex-wrap justify-between gap-2">
                    <span><b>{d.number}</b> {DOC_LABEL[d.type as DocType] || d.type} · {d.status} · {fmtDate(d.date)}</span>
                    <b className="tabular-nums">{inr(d.total)}</b>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}

        <Section title="History">
          {!history.length ? (
            <p className={muted}>No history.</p>
          ) : (
            <ul className="space-y-1">
              {history.map((h) => (
                <li key={h.id} className="flex flex-wrap justify-between gap-2">
                  <span>{h.summary || h.action}</span>
                  <span className={muted}>{h.userName || 'System'} · {fmtDateTime(h.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </article>
    </div>
  )
}
