import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { HelpCircle, X } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { APP_NAME, cn } from '@/lib/utils'

const HelpPanel = lazy(() => import('./HelpPanel'))

/** Phones: the panel is a full-width sheet, so following a link closes it to show the page. */
const isPhone = () => typeof window !== 'undefined' && !window.matchMedia('(min-width: 768px)').matches

/**
 * Round "?" button (bottom right, above the phone tab bar) that opens the built-in Help guide.
 * Mounted once for signed-in people in App.tsx. The panel code loads on first open.
 */
export function HelpButton() {
  const profile = useAuth((s) => s.profile)
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const { pathname } = useLocation()

  const close = useCallback(() => {
    setOpen(false)
    // Back to the button, after the panel has gone.
    requestAnimationFrame(() => button.current?.focus())
  }, [])
  const navigated = useCallback(() => {
    if (isPhone()) setOpen(false)
  }, [])

  // Signing out closes it; the salary-slip print page never shows it.
  useEffect(() => {
    if (!profile) setOpen(false)
  }, [profile])
  if (!profile || pathname.startsWith('/payroll/print')) return null

  return (
    <>
      {open && (
        <>
          {/* Phones: dim the page behind the sheet; tapping it closes the sheet. */}
          <div className="no-print fixed inset-0 z-40 bg-[rgba(23,23,60,0.3)] md:hidden" onClick={close} aria-hidden />
          <Suspense fallback={null}>
            <HelpPanel onClose={close} onNavigate={navigated} />
          </Suspense>
        </>
      )}
      <button
        ref={button}
        type="button"
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) close()
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={open ? 'Close help' : `${APP_NAME} help`}
        title={open ? 'Close help' : 'Help'}
        className={cn(
          'no-print fixed right-3 z-40 grid h-12 w-12 place-items-center rounded-full bg-accent text-accent-fg shadow-[0_12px_28px_color-mix(in_srgb,var(--accent)_38%,transparent)] transition hover:brightness-110',
          'bottom-[calc(76px+env(safe-area-inset-bottom))] md:bottom-5 md:right-5',
          open && 'max-md:hidden',
        )}
      >
        {open ? <X className="h-5 w-5" /> : <HelpCircle className="h-6 w-6" />}
      </button>
    </>
  )
}
