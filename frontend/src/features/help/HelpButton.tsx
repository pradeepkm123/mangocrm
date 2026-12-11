import { lazy, Suspense, useCallback, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { Sparkles, X } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'
import { APP_NAME, cn } from '@/lib/utils'

const HelpPanel = lazy(() => import('./HelpPanel'))

/** Phones: the panel is a full-width sheet, so following a link closes it to show the page. */
const isPhone = () => typeof window !== 'undefined' && !window.matchMedia('(min-width: 768px)').matches

/**
 * The MangoFlo Intelligence orb (bottom right, above the phone tab bar): opens the built-in Help guide,
 * where Mango answers. The search box and the dashboard open the same panel through useUi().setHelp.
 * Mounted once for signed-in people in App.tsx. The panel code loads on first open.
 */
export function HelpButton() {
  const profile = useAuth((s) => s.profile)
  const open = useUi((s) => s.helpOpen)
  const setOpen = useUi((s) => s.setHelp)
  const button = useRef<HTMLButtonElement>(null)
  const { pathname } = useLocation()

  const close = useCallback(() => {
    setOpen(false)
    // Back to the button, after the panel has gone.
    requestAnimationFrame(() => button.current?.focus())
  }, [setOpen])
  const navigated = useCallback(() => {
    if (isPhone()) setOpen(false)
  }, [setOpen])

  // Signing out closes it; the salary-slip print page never shows it.
  useEffect(() => {
    if (!profile) setOpen(false)
  }, [profile, setOpen])
  if (!profile || pathname.startsWith('/payroll/print')) return null

  return (
    <>
      {open && (
        <>
          {/* Phones: dim the page behind the sheet; tapping it closes the sheet. */}
          <div className="scrim no-print fixed inset-0 z-40 bg-[var(--scrim)] md:hidden" data-state="open" onClick={close} aria-hidden />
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
          'press no-print fixed right-3 z-40 isolate grid h-13 w-13 place-items-center rounded-full hover:brightness-105',
          open ? 'glass-clear text-fg' : 'text-white',
          'bottom-[calc(84px+env(safe-area-inset-bottom))] md:bottom-5 md:right-5',
          open && 'max-md:hidden',
        )}
      >
        {/* The orb breathes on an inner layer, so the button itself stays still (and easy to hit). */}
        {!open && <span aria-hidden className="orb absolute inset-0 -z-10" />}
        {open ? <X className="h-5 w-5" /> : <Sparkles className="relative h-6 w-6 drop-shadow-[0_1px_2px_rgba(30,20,120,0.5)]" strokeWidth={2.2} />}
      </button>
    </>
  )
}
