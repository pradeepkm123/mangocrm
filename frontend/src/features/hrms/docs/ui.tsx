import type { ReactNode } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge } from '@/components/ui/misc'
import type { Blocked } from './util'
import { DOC_STATUS, EXPIRY } from './util'
import type { DocStatus, Expiry } from './types'

export function StatusBadge({ status }: { status: DocStatus }) {
  return <Badge tone={DOC_STATUS[status].tone}>{DOC_STATUS[status].label}</Badge>
}

export function ExpiryBadge({ expiry }: { expiry: Expiry }) {
  return expiry === 'expired' || expiry === 'expiring' ? <Badge tone={EXPIRY[expiry].tone}>{EXPIRY[expiry].label}</Badge> : null
}

/**
 * A list as a table on a computer and as a stack of cards on a phone (a wide table would scroll sideways inside the page).
 * Both open the same row; the cards name it for a screen reader.
 */
export function TableOrCards<T extends { id: string }>({ id, label, rows, columns, card, onOpen, openLabel }: {
  id: string
  label: string
  rows: T[]
  columns: Column<T>[]
  card: (row: T) => ReactNode
  onOpen: (row: T) => void
  openLabel: (row: T) => string
}) {
  return (
    <>
      <div className="hidden md:block">
        <DataTable id={id} rows={rows} columns={columns} onRowClick={onOpen} />
      </div>
      <ul className="space-y-2 md:hidden" aria-label={label}>
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => onOpen(r)} aria-label={openLabel(r)} className="flex min-h-11 w-full flex-col gap-1.5 rounded-2xl border border-line bg-surface p-3.5 text-left [overflow-wrap:anywhere] hover:bg-hover">
              {card(r)}
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}

/** A short coloured note: what the page cannot do yet, or what to know before pressing a button. */
export function Callout({ tone = 'info', title, children, role, className }: { tone?: 'info' | 'warn' | 'bad' | 'ok'; title?: ReactNode; children?: ReactNode; role?: 'alert' | 'status'; className?: string }) {
  return (
    <div
      role={role}
      className={cn(
        'rounded-2xl border px-4 py-3 text-[13px] [overflow-wrap:anywhere]',
        tone === 'info' && 'border-info/30 bg-info-d',
        tone === 'warn' && 'border-warn/35 bg-warn-d',
        tone === 'bad' && 'border-bad/35 bg-bad-d',
        tone === 'ok' && 'border-ok/35 bg-ok-d',
        className,
      )}
    >
      {title && <b className={cn('block text-[13.5px]', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok', tone === 'info' && 'text-info')}>{title}</b>}
      {children && <div className={cn('text-dim', title && 'mt-0.5')}>{children}</div>}
    </div>
  )
}

/** Shown when the browser would not open a new tab: the same audited link, to open by hand (it works for a few minutes). */
export function BlockedLink({ link, onClose }: { link: Blocked; onClose: () => void }) {
  return (
    <Callout tone="warn" role="status" title="Your browser did not open a new tab">
      <p>
        <a href={link.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-bold text-accent underline">
          Open “{link.title}” (version {link.version}) <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        </a>
        . This link works for {Math.round(link.seconds / 60)} minutes.
      </p>
      <Button size="sm" variant="ghost" className="mt-1" onClick={onClose}>Dismiss</Button>
    </Callout>
  )
}

/** A button that opens a version in a new tab, with its busy state. */
export function OpenButton({ busy, onClick, children, variant = 'secondary', size = 'sm', label }: { busy: boolean; onClick: () => void; children: ReactNode; variant?: 'secondary' | 'primary' | 'ghost'; size?: 'sm' | 'md'; label?: string }) {
  return (
    <Button size={size} variant={variant} onClick={onClick} disabled={busy} aria-label={label} className="min-h-9">
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ExternalLink className="h-4 w-4" aria-hidden />} {children}
    </Button>
  )
}
