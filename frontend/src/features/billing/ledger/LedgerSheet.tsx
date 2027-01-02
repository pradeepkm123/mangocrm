import { useEffect, useRef, useState, type ReactNode } from 'react'
import { MoveHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ErrorState } from '@/components/ui/misc'
import { AccountPaper } from './AccountPaper'
import { LedgerToolbar } from './LedgerToolbar'
import { TallyPaper } from './TallyPaper'
import type { LedgerSheet as LedgerSheetData, LedgerStyle } from './types'
import { defaultPeriod, ledgerPdfPath, periodReady, useLedgerSheet, type LedgerPeriod } from './useLedgerSheet'

/** The narrowest the paper is drawn: below this width the paper keeps this width and the box around it scrolls sideways (a page shrunk to a phone is unreadable). */
const PAPER_MIN = 640
/** A4 at 96 dpi. */
const PAPER_MAX = 794
/** A shadow on the edge of the box where the page runs on beyond it (it goes when the end is reached), so the way to scroll is visible along the whole page, not only at its foot. */
const EDGES = {
  backgroundColor: 'var(--bg)',
  backgroundImage: 'linear-gradient(to right, var(--bg) 30%, transparent), linear-gradient(to left, var(--bg) 30%, transparent), radial-gradient(farthest-side at 0 50%, rgba(0,0,0,.28), transparent), radial-gradient(farthest-side at 100% 50%, rgba(0,0,0,.28), transparent)',
  backgroundRepeat: 'no-repeat',
  backgroundPosition: 'left center, right center, left center, right center',
  backgroundSize: '28px 100%, 28px 100%, 12px 100%, 12px 100%',
  backgroundAttachment: 'local, local, scroll, scroll',
} as const

/**
 * The paper sits in a box that scrolls sideways when the screen is narrower than a readable page (a 390 px phone). The box can be
 * focused (arrow keys scroll it), says so in words while it overflows, and the browser's own pinch zoom still works.
 */
function Viewer({ children, busy, dim = busy }: { children: ReactNode; busy?: boolean; dim?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const check = () => setWide(el.scrollWidth > el.clientWidth + 1)
    check()
    const watch = new ResizeObserver(check)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  return (
    <div>
      {wide && (
        <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-dim">
          <MoveHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden /> Scroll sideways to see the whole page.
        </p>
      )}
      <div
        ref={box}
        role="region"
        aria-label="Ledger pages"
        aria-busy={busy || undefined}
        tabIndex={0}
        className={cn('scrollbar-thin overflow-x-auto rounded-2xl border border-line p-2 outline-none transition-opacity focus-visible:ring-4 focus-visible:ring-[var(--ring)] sm:p-4', dim && 'opacity-60')}
        style={EDGES}
      >
        <div style={{ minWidth: PAPER_MIN, maxWidth: PAPER_MAX, margin: '0 auto' }}>{children}</div>
      </div>
    </div>
  )
}

function Waiting() {
  return (
    <Viewer busy dim={false}>
      <div role="status" aria-label="Loading the ledger" className="bg-white p-8" style={{ aspectRatio: '595.28 / 841.89' }}>
        <div className="animate-pulse space-y-3">
          <div className="mx-auto h-4 w-2/3 rounded bg-neutral-200" />
          <div className="mx-auto h-3 w-1/2 rounded bg-neutral-200" />
          <div className="mx-auto h-3 w-2/5 rounded bg-neutral-200" />
          <div className="h-4" />
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i} className="h-3 rounded bg-neutral-200" />
          ))}
        </div>
      </div>
    </Viewer>
  )
}

export interface LedgerSheetProps {
  sheet?: LedgerSheetData
  loading?: boolean
  error?: unknown
  onRetry?: () => void
  /** A newer sheet is on its way (another period or layout): the page on screen is dimmed until it comes. */
  refreshing?: boolean
}

/** The ledger the server made, as paper: the two-sided tally or the boxed account layout by `sheet.style`, with its loading and error states. */
export function LedgerSheet({ sheet, loading, error, onRetry, refreshing }: LedgerSheetProps) {
  return (
    <div>
      {!!error && (
        <div className="mb-3">
          <ErrorState error={error} onRetry={onRetry} />
        </div>
      )}
      {sheet ? (
        <Viewer busy={refreshing}>{sheet.style === 'tally' ? <TallyPaper sheet={sheet} /> : <AccountPaper sheet={sheet} />}</Viewer>
      ) : loading || !error ? (
        <Waiting />
      ) : null}
    </div>
  )
}

export interface LedgerPanelProps {
  /** The route prefix of the ledger (`useLedgerSheet`), and the account's id for the staff routes. */
  base: string
  id?: string
  /** Staff: the Account | Tally switch (`defaultStyle` first). Without it the server's fixed layout is used. */
  layouts?: { defaultStyle: LedgerStyle }
  /** Anything else the route takes (`with` for a partner's account with a distributor). */
  extra?: Record<string, string | undefined>
  /** True only when the server has the PDF routes for this ledger: Print and Download show then, never before. */
  pdf?: boolean
  fileName?: string
  /** One more control of the page, shown in the toolbar. */
  controls?: ReactNode
}

/** Toolbar, period, layout and paper in one: what every screen that shows a ledger needs. The period and layout live here. */
export function LedgerPanel({ base, id, layouts, extra, pdf, fileName, controls }: LedgerPanelProps) {
  const [period, setPeriod] = useState<LedgerPeriod>(defaultPeriod)
  const [style, setStyle] = useState<LedgerStyle>(layouts?.defaultStyle ?? 'tally')
  const route = { base, id, style: layouts ? style : undefined, period, extra }
  const q = useLedgerSheet(route)
  const ready = periodReady(period)
  return (
    <div className="space-y-4">
      <LedgerToolbar
        period={period}
        onPeriod={setPeriod}
        style={layouts ? style : undefined}
        onStyle={layouts ? setStyle : undefined}
        printUrl={pdf && ready ? ledgerPdfPath(route) : undefined}
        downloadUrl={pdf && ready ? ledgerPdfPath(route, true) : undefined}
        fileName={fileName}
        busy={q.isFetching}
      >
        {controls}
      </LedgerToolbar>
      <LedgerSheet sheet={q.data} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} refreshing={q.isFetching && !!q.data} />
    </div>
  )
}
