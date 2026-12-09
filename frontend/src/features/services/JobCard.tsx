import { Link } from 'react-router-dom'
import { Boxes, MapPin, MessageCircle, Navigation, Phone, Percent } from 'lucide-react'
import { SERVICE_COLOR } from '@/lib/types'
import { buttonClass } from '@/components/ui/button'
import { Avatar, Badge } from '@/components/ui/misc'
import { fmtDateTime, inr } from '@/lib/utils'
import { mapsFor, waLink, type JobCard as Card } from './ops'

const CLOSED = ['Resolved', 'Cancelled']
const STATUS_LABEL: Record<string, string> = { Assigned: 'New job', 'In Progress': 'In progress', 'Work Pending': 'Pending', 'Awaiting Payment': 'Awaiting payment' }

/** Mobile-first job card with call / WhatsApp / directions shortcuts. */
export function JobCard({ job }: { job: Card }) {
  const c = job.customer
  const open = !CLOSED.includes(job.status)
  const address = job.address || [c.address, c.city].filter(Boolean).join(', ')
  const maps = mapsFor(job.siteLocation, address, job.mapUrl)
  const wa = waLink(c.whatsapp || c.phone, `Hello ${c.name}, this is regarding your ${job.kind.toLowerCase()} #${job.ticketNo}.`)
  return (
    <article className="flex flex-col rounded-panel border border-card-line bg-surface p-4 shadow-panel">
      <Link to={`/services/${job.id}`} className="group flex items-start gap-3">
        <Avatar name={c.name} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <b className="truncate text-[14.5px] group-hover:text-accent">{c.name}</b>
            <Badge color={SERVICE_COLOR[job.status]}>{STATUS_LABEL[job.status] || job.status}</Badge>
          </div>
          <p className="truncate text-xs text-dim">
            #{job.ticketNo} · {job.scheduledAt ? fmtDateTime(job.scheduledAt) : 'No visit time'}
            {c.company ? ` · ${c.company}` : ''}
          </p>
        </div>
      </Link>
      <p className="mt-2 text-xs font-semibold text-dim">
        {job.role === 'helper' ? `You are the helper · Technician: ${job.technician?.name || '—'}` : job.helper ? `Helper: ${job.helper.name}` : 'No helper'}
      </p>
      {address && (
        <p className="mt-1.5 flex items-start gap-1.5 text-[13px]">
          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" />
          <span className="line-clamp-2">{address}</span>
        </p>
      )}
      {job.description && <p className="mt-1.5 line-clamp-2 text-[13px] text-dim">{job.description}</p>}
      {job.status === 'Work Pending' && job.pendingReason && <p className="mt-1.5 rounded-lg bg-warn-d px-2 py-1 text-xs font-semibold text-warn">On hold: {job.pendingReason}</p>}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Badge tone="accent">{job.kind}</Badge>
        {job.issueType && <Badge>{job.issueType}</Badge>}
        {(job.priority === 'High' || job.priority === 'Urgent') && <Badge tone={job.priority === 'Urgent' ? 'bad' : 'warn'}>{job.priority}</Badge>}
        {job.due > 0 && <Badge tone="bad">Due {inr(job.due)}</Badge>}
        {job.discountPending && <Badge tone="warn"><Percent className="h-3 w-3" /> Discount waiting</Badge>}
        {job.custody > 0 && <Badge tone="info"><Boxes className="h-3 w-3" /> Material with you</Badge>}
      </div>
      {open && (c.phone || wa || maps) && (
        <div className="mt-3 flex gap-2 [&>a]:flex-1">
          {c.phone && <a href={`tel:${c.phone}`} className={buttonClass({ variant: 'secondary', size: 'sm' })}><Phone className="h-4 w-4" /> Call</a>}
          {wa && <a href={wa} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })}><MessageCircle className="h-4 w-4" /> WhatsApp</a>}
          {maps && <a href={maps} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })}><Navigation className="h-4 w-4" /> Maps</a>}
        </div>
      )}
    </article>
  )
}
