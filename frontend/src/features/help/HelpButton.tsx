import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AudioLines, Sparkles, X } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'
import { get } from '@/lib/api'
import { APP_NAME, cn } from '@/lib/utils'
import { listenAlways } from '../guide/listen'
import { useGuidePrefs } from '../guide/data'
import { handsFreeOn, useMango } from './mangoStore'
import type { MangoInfo } from './skills'
import { WAKE } from './lang'

const HelpPanel = lazy(() => import('./HelpPanel'))

/** Phones: the panel is a full-width sheet, so following a link closes it to show the page. */
const isPhone = () => typeof window !== 'undefined' && !window.matchMedia('(min-width: 768px)').matches

/**
 * The MangoFlo Intelligence orb (bottom right, above the phone tab bar): opens the built-in Help guide,
 * where Mango answers. The search box and the dashboard open the same panel through useUi().setHelp.
 * Mounted once for signed-in people in App.tsx. The panel code loads on first open.
 *
 * Minimised in voice mode, the panel stays open behind the orb and Mango goes on listening. With
 * "Hey Mango" on (Profile → Mango voice, allowed by the company), the orb listens for it while
 * MangoFlo is open and on screen, and shows that it does.
 */
export function HelpButton() {
  const profile = useAuth((s) => s.profile)
  const open = useUi((s) => s.helpOpen)
  // On a phone the Helper's sheet and this orb would sit on top of each other: the orb waits while the Helper is open.
  const helperOpen = useUi((s) => s.helperOpen)
  const setOpen = useUi((s) => s.setHelp)
  const minimized = useMango((s) => s.minimized)
  const setMinimized = useMango((s) => s.setMinimized)
  const talking = useMango((s) => s.talking)
  const setWake = useMango((s) => s.setWake)
  const button = useRef<HTMLButtonElement>(null)
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const setAsk = useMango((s) => s.setAsk)

  const close = useCallback(() => {
    setOpen(false)
    setMinimized(false)
    // Back to the button, after the panel has gone.
    requestAnimationFrame(() => button.current?.focus())
  }, [setOpen, setMinimized])
  const navigated = useCallback(() => {
    if (!isPhone()) return
    // In voice mode the conversation goes on behind the page.
    if (useMango.getState().talking) setMinimized(true)
    else setOpen(false)
  }, [setOpen, setMinimized])

  // The morning briefing's notification links to /?mango=briefing: Mango opens with the summary.
  useEffect(() => {
    if (!profile || new URLSearchParams(search).get('mango') !== 'briefing') return
    setAsk('give me the business summary')
    setMinimized(false)
    setOpen(true)
    navigate(pathname, { replace: true })
  }, [profile, search, pathname, navigate, setAsk, setOpen, setMinimized])

  // Signing out closes it; the salary-slip print page never shows it.
  useEffect(() => {
    if (!profile) setOpen(false)
  }, [profile, setOpen])

  // ---- "Hey Mango" (hands-free): the person's own choice on this device, if the company allows it.
  useMango((s) => s.handsFreeTick)
  const mine = !!profile && handsFreeOn(profile.user.id)
  const info = useQuery({ queryKey: ['assist', 'mango'], queryFn: () => get<MangoInfo>('/assist/mango'), staleTime: 60_000, enabled: mine })
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible')
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])
  // Listens in the person's guide language, so "ஹே மேங்கோ" or "नमस्ते मैंगो" is heard in its own script.
  const wakeLang = useGuidePrefs().lang
  const wakeOn = mine && !!info.data?.settings.handsFree && visible && !talking && (!open || minimized) && !pathname.startsWith('/payroll/print')
  useEffect(() => {
    if (!wakeOn) return
    return listenAlways(
      wakeLang,
      (text) => {
        const m = text.match(WAKE)
        if (!m) return
        setWake({ text: m[1].trim(), at: Date.now() })
        setMinimized(false)
        setOpen(true)
      },
      () => undefined,
    )
  }, [wakeOn, wakeLang, setWake, setOpen, setMinimized])

  if (!profile || pathname.startsWith('/payroll/print')) return null
  const shown = open && !minimized

  return (
    <>
      {open && (
        <div hidden={minimized}>
          {/* Phones: dim the page behind the sheet; tapping it closes the sheet. */}
          <div className="scrim no-print fixed inset-0 z-40 bg-[var(--scrim)] md:hidden" data-state="open" onClick={close} aria-hidden />
          <Suspense fallback={null}>
            <HelpPanel onClose={close} onNavigate={navigated} />
          </Suspense>
        </div>
      )}
      <button
        ref={button}
        type="button"
        onClick={() => (minimized ? setMinimized(false) : open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && shown) close()
        }}
        aria-expanded={shown}
        aria-haspopup="dialog"
        aria-label={minimized ? (talking ? 'Mango is listening. Open help' : 'Open help') : open ? 'Close help' : `${APP_NAME} help${wakeOn ? ' (listening for “Hey Mango”)' : ''}`}
        title={minimized ? 'Open Mango' : open ? 'Close help' : wakeOn ? 'Help · listening for “Hey Mango”' : 'Help'}
        className={cn(
          'press no-print fixed right-3 z-40 isolate grid h-13 w-13 place-items-center rounded-full hover:brightness-105',
          shown ? 'glass-clear text-fg' : 'text-white',
          helperOpen && 'max-md:hidden',
          'bottom-[calc(84px+env(safe-area-inset-bottom))] md:bottom-5 md:right-5',
          shown && 'max-md:hidden',
        )}
      >
        {/* The orb breathes on an inner layer, so the button itself stays still (and easy to hit). */}
        {!shown && <span aria-hidden className="orb absolute inset-0 -z-10" />}
        {/* A soft shade behind the icon: the orb's gloss is white, and a white icon on it is under 3:1. */}
        {!shown && <span aria-hidden className="absolute inset-1.5 rounded-full bg-[radial-gradient(circle,rgba(30,20,120,0.42)_0_50%,rgba(30,20,120,0)_72%)]" />}
        {shown ? (
          <X className="h-5 w-5" />
        ) : minimized && talking ? (
          <AudioLines className="relative h-6 w-6 animate-pulse drop-shadow-[0_1px_2px_rgba(30,20,120,0.5)]" strokeWidth={2.2} />
        ) : (
          <Sparkles className="relative h-6 w-6 drop-shadow-[0_1px_2px_rgba(30,20,120,0.5)]" strokeWidth={2.2} />
        )}
        {/* Listening for "Hey Mango": a small dot, so it is never hidden. */}
        {wakeOn && !shown && <span aria-hidden className="absolute right-0.5 top-0.5 h-3 w-3 rounded-full border-2 border-white bg-ok" />}
      </button>
    </>
  )
}
