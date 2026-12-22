import type { ReactNode } from 'react'
import { ExternalLink, MoveHorizontal, ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { isApp } from '@/lib/app'
import { cn } from '@/lib/utils'
import { errMsg } from '../shared'
import { ZOOMS, openOutside, outsideLabel, stepZoom } from './viewer-kit'

/** The bar above a viewer: anything extra (a search box), a status line, and the zoom buttons. */
export function ZoomBar({ status, zoom, onZoom, ready, reset = 'Fit width', children }: { status: ReactNode; zoom: number; onZoom: (z: number) => void; ready: boolean; reset?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
      {children}
      <span className="mr-auto text-[13px] text-dim" role="status">
        {status}
      </span>
      <Button size="icon" variant="ghost" onClick={() => onZoom(stepZoom(zoom, -1))} disabled={!ready || zoom === ZOOMS[0]} aria-label="Zoom out">
        <ZoomOut className="h-4 w-4" />
      </Button>
      <span className="w-12 text-center text-[13px] font-bold tabular-nums" aria-live="polite" aria-label={`Zoom ${Math.round(zoom * 100)} percent`}>
        {Math.round(zoom * 100)}%
      </span>
      <Button size="icon" variant="ghost" onClick={() => onZoom(stepZoom(zoom, 1))} disabled={!ready || zoom === ZOOMS[ZOOMS.length - 1]} aria-label="Zoom in">
        <ZoomIn className="h-4 w-4" />
      </Button>
      <Button size="sm" variant="secondary" onClick={() => onZoom(1)} disabled={!ready || zoom === 1}>
        <MoveHorizontal className="h-4 w-4" /> {reset}
      </Button>
    </div>
  )
}

/** The button that opens the file outside the page: the phone's app, a new tab, or a download. */
export function OutsideButton({ blob, name, variant = 'secondary', className }: { blob: Blob; name: string; variant?: 'secondary' | 'ghost'; className?: string }) {
  return (
    <Button size="sm" variant={variant} className={className} onClick={() => openOutside(blob, name).catch(errMsg)}>
      <ExternalLink className="h-4 w-4" /> {outsideLabel(blob.type)}
    </Button>
  )
}

/** Said when a file cannot be drawn on the page, with a way to open it elsewhere. `what`: "PDF", "Excel file"… */
export function CannotShow({ blob, name, what }: { blob: Blob; name: string; what: string }) {
  const how = isApp() ? 'Open it in another app on the phone instead.' : /^(application\/pdf|image\/|text\/plain)/.test(blob.type) ? 'Open it in a new tab instead.' : 'Download it and open it on this device instead.'
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <p className="font-extrabold">This {what} can’t be shown on this screen</p>
      <p className="max-w-sm text-[13px] text-dim">{how}</p>
      <OutsideButton blob={blob} name={name} />
    </div>
  )
}

/** A note above a file's contents: rows left out, pictures not shown. */
export function Note({ children, action, className }: { children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-wrap items-center gap-2 border-b border-line bg-tint px-4 py-2 text-[13px]', className)}>
      <span className="mr-auto">{children}</span>
      {action}
    </div>
  )
}

/** The scroll box every viewer draws into: keyboard-scrollable, named for screen readers. */
export function ScrollBox({ label, boxRef, className, children }: { label: string; boxRef?: (el: HTMLDivElement | null) => void; className?: string; children: ReactNode }) {
  return (
    <div ref={boxRef} tabIndex={0} aria-label={label} className={cn('h-[75vh] min-h-[420px] overflow-auto bg-s2 outline-none focus-visible:ring-2 focus-visible:ring-accent', className)}>
      {children}
    </div>
  )
}
