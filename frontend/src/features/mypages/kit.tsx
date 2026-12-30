import type { ReactNode } from 'react'
import { FileText, Phone } from 'lucide-react'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { Badge, type Tone } from '@/components/ui/misc'

/**
 * End customers' service requests (backend modules/mypages), as the shop that sold the unit and the
 * company's service team see them, and the labels the customer's own pages use too.
 */
export type RequestState = 'open' | 'claim_raised' | 'in_service' | 'resolved' | 'closed' | 'rejected'
export type CustomerRequest = {
  id: string; number: string; createdAt: string; serial: string; name: string
  kind: 'repair' | 'replacement'; problem: string; method: 'visit' | 'carry_in' | 'pickup'
  state: RequestState; stateText: string
  to: { kind: 'dealer' | 'company'; name: string }
  claim: { number: string; state: string; stateText: string; outcome: string | null; replacementSerial: string | null } | null
  ticket: { number: number; status: string } | null
  history: { at: string; state: string; text: string; byName?: string }[]
  files: { id: string; name: string; mime: string; url: string }[]
  contact: { name?: string; phone?: string; email?: string; address?: string }
  closedAt: string | null
  serviceId?: string | null
}

export const STATE: Record<RequestState, [string, Tone]> = {
  open: ['New', 'warn'], claim_raised: ['Claim raised', 'info'], in_service: ['With service', 'info'],
  resolved: ['Done', 'ok'], closed: ['Closed', 'neutral'], rejected: ['Turned down', 'bad'],
}
export const KIND = { repair: 'Repair', replacement: 'Replacement' }
export const METHOD = { visit: 'A technician visits', carry_in: 'I bring it in', pickup: 'Collect it from me' }

export function RequestBadge({ state }: { state: RequestState }) {
  return <Badge tone={STATE[state][1]}>{STATE[state][0]}</Badge>
}

/** One request, with the customer's details, photos and history; `actions` are the handler's buttons. */
export function RequestCard({ r, actions, staff = true }: { r: CustomerRequest; actions?: ReactNode; staff?: boolean }) {
  return (
    <article className="rounded-2xl border border-line bg-surface p-4 text-[13.5px]">
      <header className="flex flex-wrap items-start gap-2">
        <span className="min-w-0 flex-1">
          <b>{r.number}</b> <span className="text-dim">· {r.name} · {r.serial}</span>
          <span className="block text-xs text-faint">
            {fmtDateTime(r.createdAt)} · {KIND[r.kind]} · {METHOD[r.method]}
            {staff && r.to.kind === 'dealer' ? ` · to ${r.to.name}` : ''}
          </span>
        </span>
        <RequestBadge state={r.state} />
      </header>
      <p className="mt-2 whitespace-pre-line">{r.problem}</p>
      {staff && (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-dim">
          <span className="font-semibold text-fg">{r.contact.name}</span>
          {r.contact.phone && <a className="inline-flex items-center gap-1 text-accent" href={`tel:${r.contact.phone}`}><Phone className="h-3 w-3" />{r.contact.phone}</a>}
          {r.contact.email && <span>{r.contact.email}</span>}
          {r.contact.address && <span>{r.contact.address}</span>}
        </p>
      )}
      {r.files.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {r.files.map((f) => f.mime.startsWith('image/') ? (
            <a key={f.id} href={f.url} target="_blank" rel="noreferrer"><img src={f.url} alt={f.name} className="h-16 w-16 rounded-xl border border-line object-cover" /></a>
          ) : (
            <a key={f.id} href={f.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-xl border border-line px-2 py-1 text-xs"><FileText className="h-3.5 w-3.5" />{f.name}</a>
          ))}
        </div>
      )}
      {(r.claim || r.ticket) && (
        <p className="mt-2 text-xs text-dim">
          {r.claim && <>Warranty claim <b className="text-fg">{r.claim.number}</b>: {r.claim.stateText}{r.claim.outcome === 'replaced' && r.claim.replacementSerial ? `, replaced with ${r.claim.replacementSerial}` : ''}</>}
          {r.ticket && <>Service ticket <b className="text-fg">#{r.ticket.number}</b>: {r.ticket.status}</>}
        </p>
      )}
      {r.history.length > 1 && (
        <ol className="mt-3 space-y-1 border-l border-line pl-3 text-xs text-dim">
          {r.history.map((h, i) => (
            <li key={i}>
              {fmtDate(h.at)} · {h.text}
              {h.byName ? <span className="text-faint"> · {h.byName}</span> : null}
            </li>
          ))}
        </ol>
      )}
      {actions && <footer className="mt-3 flex flex-wrap justify-end gap-2">{actions}</footer>}
    </article>
  )
}
