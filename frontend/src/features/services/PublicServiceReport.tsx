import { useEffect, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2, MessageSquareWarning, Phone, Printer, Star } from 'lucide-react'
import { get, ApiError } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button, buttonClass } from '@/components/ui/button'
import { qty, timeTiles, VISIT_MODE, type PublicReport } from './ops'

/** Customer-facing service report. No login: the signed token in the link is the only key. */
export default function PublicServiceReport() {
  const { token = '' } = useParams()
  const { data: r, error, isLoading } = useQuery({ queryKey: ['public-service-report', token], queryFn: () => get<PublicReport>(`/public/service-report/${encodeURIComponent(token)}`), retry: false })
  useEffect(() => {
    document.title = r ? `Service report${r.reportNo ? ` #${r.reportNo}` : ''} · ${r.org.name}` : 'Service report'
  }, [r])

  if (isLoading) return <div className="grid min-h-screen place-items-center text-faint"><Loader2 className="h-6 w-6 animate-spin" /></div>
  if (error || !r) {
    const gone = error instanceof ApiError && error.status === 404
    return (
      <div className="grid min-h-screen place-items-center p-6 text-center">
        <div className="max-w-sm">
          <h1 className="text-lg font-extrabold">{gone ? 'This report link is not valid' : 'Could not load the report'}</h1>
          <p className="mt-2 text-[13px] text-dim">{gone ? 'The link may have been replaced by a newer one. Ask the service team to send it again.' : (error as Error)?.message}</p>
        </div>
      </div>
    )
  }

  const tiles = timeTiles(r.times)
  return (
    <div className="min-h-screen bg-s2 px-3 py-6 print:bg-white print:p-0">
      <div className="mx-auto mb-3 flex max-w-3xl justify-end gap-2 print:hidden">
        <Button size="sm" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print / Save PDF</Button>
      </div>
      <article className="mx-auto max-w-3xl rounded-panel border border-card-line bg-surface p-6 shadow-panel print:max-w-none print:rounded-none print:border-0 print:shadow-none sm:p-8">
        <header className="flex flex-wrap items-start gap-4 border-b border-line pb-4">
          {r.org.logo && <img src={r.org.logo} alt="" className="h-14 w-14 rounded-xl object-contain" />}
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-extrabold">{r.org.name}</h1>
            {r.org.address && <p className="whitespace-pre-line text-[13px] text-dim">{r.org.address}</p>}
            <p className="text-[13px] text-dim">{[r.org.phone && `Phone ${r.org.phone}`, r.org.gstin && `GSTIN ${r.org.gstin}`].filter(Boolean).join(' · ')}</p>
          </div>
        </header>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-extrabold tracking-wider">SERVICE REPORT</h2>
          <span className={`rounded-lg px-2.5 py-0.5 text-xs font-bold ${r.paidService ? 'bg-tint text-accent' : 'bg-ok-d text-ok'}`}>{r.paidService ? 'Paid service' : 'Free service'}</span>
        </div>

        <dl className="mt-4 grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-2">
          <Item label="Report no.">{r.reportNo ? `#${r.reportNo}` : '—'}</Item>
          <Item label="Ticket no.">#{r.ticketNo}</Item>
          <Item label={r.kind === 'Job' ? 'Job type' : 'Issue type'}>{r.issueType || '—'}</Item>
          <Item label="Visit">{VISIT_MODE[r.visitMode] || '—'}</Item>
          <Item label="Engineer">{r.engineer || '—'}</Item>
          <Item label="Helper">{r.helper || '—'}</Item>
          <Item label="Customer">{r.customer.name || '—'}</Item>
          <Item label="Phone">{r.customer.phone || '—'}</Item>
          <Item label="Area" wide>{r.customer.area || '—'}</Item>
        </dl>

        <section className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {tiles.map(([label, at]) => (
            <div key={label} className="rounded-xl border border-line px-3 py-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
              <p className="text-[13px] font-semibold">{fmtDateTime(at)}</p>
            </div>
          ))}
        </section>

        {(r.problem || r.workDone) && (
          <section className="mt-5 grid gap-4 sm:grid-cols-2">
            {r.problem && <Block title="Problem reported"><p className="whitespace-pre-line">{r.problem}</p></Block>}
            {r.workDone && <Block title="Work done"><p className="whitespace-pre-line">{r.workDone}</p></Block>}
          </section>
        )}

        <Block title="Material used" className="mt-5">
          {r.materials.length ? (
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-line text-left text-xs text-faint"><th className="py-1.5 font-bold">Material</th><th className="py-1.5 text-right font-bold">Qty</th></tr>
              </thead>
              <tbody>
                {r.materials.map((m, k) => (
                  <tr key={k} className="border-b border-line last:border-0"><td className="py-1.5">{m.name}</td><td className="py-1.5 text-right">{qty(m.qty)} {m.unit}</td></tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-faint">No material used</p>
          )}
        </Block>

        <section className="mt-5 grid gap-4 sm:grid-cols-2">
          <Signature title="Engineer signature" sig={r.signatures.engineer} />
          <Signature title="Customer signature" sig={r.signatures.customer} />
        </section>

        {(r.feedback.phone || r.feedback.message) && (
          <section className="mt-5 flex items-start gap-3 rounded-xl border border-line bg-s2 p-4 print:bg-white">
            <MessageSquareWarning className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
            <div className="text-[13px]">
              <p className="font-bold">Complaint or feedback?</p>
              {r.feedback.message && <p className="text-dim">{r.feedback.message}</p>}
              {r.feedback.phone && <a href={`tel:${r.feedback.phone}`} className="mt-1 inline-flex items-center gap-1 font-bold text-accent"><Phone className="h-3.5 w-3.5" /> {r.feedback.phone}</a>}
            </div>
          </section>
        )}

        {r.review && (
          <section className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line p-4 print:hidden">
            <p className="text-[13px]"><b>Happy with our service?</b> <span className="text-dim">A short review helps other customers find us.</span></p>
            <a href={r.review.url} target="_blank" rel="noreferrer noopener" className={buttonClass({ size: 'sm' })}><Star className="h-4 w-4" /> Review us on Google</a>
          </section>
        )}

        <footer className="mt-8 flex justify-end">
          <div className="text-center text-[13px]">
            {r.seal ? <img src={r.seal.url} alt="Seal and signature" className="mx-auto h-20 object-contain" /> : <div className="h-20" />}
            <p className="mt-1 border-t border-line pt-1 font-bold">Authorised signatory</p>
            <p className="text-xs text-dim">{r.seal?.name || r.org.name}</p>
          </div>
        </footer>
      </article>
      <p className="mx-auto mt-3 max-w-3xl text-center text-xs text-faint print:hidden">This report was shared with you by {r.org.name}.</p>
    </div>
  )
}

function Item({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'sm:col-span-2' : undefined}>
      <dt className="text-xs font-bold uppercase tracking-wider text-faint">{label}</dt>
      <dd className="font-semibold">{children}</dd>
    </div>
  )
}

function Block({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={className}>
      <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-faint">{title}</h3>
      <div className="text-[13px]">{children}</div>
    </section>
  )
}

function Signature({ title, sig }: { title: string; sig: PublicReport['signatures']['engineer'] }) {
  return (
    <div className="rounded-xl border border-line p-3">
      <p className="text-xs font-bold uppercase tracking-wider text-faint">{title}</p>
      {sig ? (
        <>
          <img src={sig.url} alt={`${title} of ${sig.name}`} className="mt-1 h-20 w-full bg-white object-contain" />
          <p className="text-xs text-dim"><b>{sig.name}</b> · {fmtDateTime(sig.at)}</p>
        </>
      ) : (
        <p className="mt-2 text-[13px] text-faint">Not signed</p>
      )}
    </div>
  )
}
