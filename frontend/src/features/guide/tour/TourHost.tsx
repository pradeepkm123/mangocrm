import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { X } from 'lucide-react'
import { onSaved, type Saved } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Mascot } from '../Mascot'
import { useGuide, type GuideLang } from '../data'
import { speak, stopSpeaking } from '../voice'
import { flowById, type Step } from './flows'
import { canGuide, useTour, type Run } from './store'
import { valueOf, visible } from './find'

/**
 * Runs one walkthrough on top of the real page: dims the screen around the control to use, shows a
 * card with what to do, and moves on only when the person has really done it (see flows.ts). The page
 * stays fully usable underneath; the walkthrough never clicks or types for anyone.
 */
export function TourHost() {
  const run = useTour((s) => s.run)
  return run ? <Runner key={`${run.id}:${run.startedAt}`} run={run} /> : <ResumeOffer />
}

const DONE_SAY: Record<GuideLang, string> = { en: 'Done. Well done!', ta: 'முடிந்தது! நல்ல வேலை.', hi: 'हो गया! बहुत बढ़िया।' }
const matches = (step: Step, s: Saved) => step.done.on === 'saved' && s.method === step.done.method && step.done.path.test(s.path) && (!step.done.check || step.done.check(s))
const sameRect = (a: DOMRect | null, b: DOMRect | null) => (!a && !b) || (!!a && !!b && Math.abs(a.top - b.top) < 1 && Math.abs(a.left - b.left) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1)
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
/** A text field still being typed in (a date picker or a select counts as chosen at once). */
const typing = (el: HTMLElement) => document.activeElement === el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['date', 'time', 'checkbox', 'radio'].includes((el as HTMLInputElement).type)))

function Runner({ run }: { run: Run }) {
  const flow = flowById(run.id)!
  const step = flow.steps[run.step]
  const total = flow.steps.length
  const loc = useLocation()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const prefs = useGuide().data?.prefs
  const [rect, setRect] = useState<DOMRect | null>(null)
  // The form dialog the control is in (the card keeps clear of it).
  const [frame, setFrame] = useState<DOMRect | null>(null)
  const [missing, setMissing] = useState(false)
  const [finished, setFinished] = useState(false)
  const saved = useRef<{ at: number; s: Saved }[]>([])
  const base = useRef<string | null>(null)
  const scrolled = useRef(false)
  const startPath = (typeof flow.start === 'function' ? flow.start({ to: run.to }) : flow.start) || undefined
  const offPage = !!step.page && !step.page.test(loc.pathname)

  // Every accepted save since the walkthrough began (a quick person can be ahead of the card).
  useEffect(() => onSaved((s) => void saved.current.push({ at: Date.now(), s })), [])

  // Go to where the walkthrough starts.
  useEffect(() => {
    if (run.step === 0 && startPath && loc.pathname + loc.search !== startPath) navigate(startPath)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it starts
  }, [])

  // One move per step, even if the timer fires again before React has re-rendered.
  const moved = useRef(false)
  const finish = () => {
    setFinished(true)
    qc.invalidateQueries({ queryKey: ['guide'] })
    if (prefs?.voice) speak(DONE_SAY[prefs.lang], prefs.lang)
    setTimeout(() => useTour.getState().stop('done'), 4000)
  }
  const next = (to: number) => {
    if (moved.current) return
    moved.current = true
    if (to >= total) finish()
    else useTour.getState().go(to)
  }

  // Say the step out loud when voice is on.
  useEffect(() => {
    if (!prefs?.voice || finished) return
    const line = prefs.lang !== 'en' && step.say ? step.say[prefs.lang] : `${step.title}. ${step.body}`
    speak(line, prefs.lang !== 'en' && step.say ? prefs.lang : 'en')
    return () => stopSpeaking()
  }, [run.step, prefs?.voice, prefs?.lang, finished, step])

  // Watch the page: where the control is, and whether the step is done (measured before paint, so the
  // spotlight never shows the previous step's control).
  useLayoutEffect(() => {
    if (finished) return
    moved.current = false
    base.current = null
    scrolled.current = false
    let missSince = Date.now()
    const tick = () => {
      // Already saved further on (or this step's save came back before the card caught up)?
      for (let j = total - 1; j >= run.step; j--) {
        const st = flow.steps[j]
        if (st.done.on === 'saved' && saved.current.some((e) => e.at >= run.startedAt && matches(st, e.s))) return next(j + 1)
      }
      if (step.skipIf?.()) return next(run.step + 1)
      const found = step.find?.() || null
      const el = visible(found) ? found : null
      const r = el ? el.getBoundingClientRect() : null
      setRect((p) => (sameRect(p, r) ? p : r))
      const f = el?.closest('[role="dialog"]:not([data-guide-ui])')?.getBoundingClientRect() || null
      setFrame((p) => (sameRect(p, f) ? p : f))
      if (step.find && !el) {
        const gone = Date.now() - missSince
        if (gone > 2500) {
          // The person backed out (closed the form or menu): return to the last step that is on screen.
          for (let j = run.step - 1; j >= 0; j--) {
            const t = flow.steps[j].find?.()
            if (visible(t)) return useTour.getState().go(j)
          }
          setMissing(true)
        }
      } else {
        missSince = Date.now()
        setMissing(false)
      }
      if (el && !scrolled.current) {
        scrolled.current = true
        if (r && (r.top < 72 || r.bottom > window.innerHeight - 24)) el.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' })
      }
      const d = step.done
      if (d.on === 'route' && d.match.test(window.location.pathname)) return next(run.step + 1)
      if (d.on === 'visible' && visible(d.find())) return next(run.step + 1)
      if (d.on === 'when' && d.test()) return next(run.step + 1)
      if (d.on === 'filled' && el && valueOf(el).trim().length >= (d.min ?? 1) && !typing(el)) return next(run.step + 1)
      if (d.on === 'changed' && el) {
        const v = valueOf(el)
        if (base.current === null) base.current = v
        else if (v !== base.current && v !== '' && !typing(el)) return next(run.step + 1)
      }
    }
    tick()
    const t = setInterval(tick, 250)
    const off = onSaved(() => setTimeout(tick, 0))
    window.addEventListener('scroll', tick, true)
    window.addEventListener('resize', tick)
    return () => {
      clearInterval(t)
      off()
      window.removeEventListener('scroll', tick, true)
      window.removeEventListener('resize', tick)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-armed per step
  }, [run.step, finished])

  // Keys work even while a form dialog keeps the Tab key inside itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || finished) return
      if (e.key === 'ArrowRight' && (step.optional || step.done.on === 'next')) next(run.step + 1)
      else if (e.key === 'ArrowLeft' && run.step > 0) useTour.getState().go(run.step - 1)
      else if (e.code === 'KeyP') useTour.getState().stop('paused')
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-armed per step
  }, [run.step, finished])

  // Card placement: next to the control on wide screens, docked to the bottom (or top) on phones.
  const card = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 360, h: 180 })
  useLayoutEffect(() => {
    const el = card.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize((s) => (Math.abs(s.w - el.offsetWidth) > 1 || Math.abs(s.h - el.offsetHeight) > 1 ? { w: el.offsetWidth, h: el.offsetHeight } : s)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const vw = window.innerWidth
  const vh = window.innerHeight
  const spot = rect && !finished && !offPage ? rect : null
  let pos: CSSProperties
  let arrow: { at: number; side: 'top' | 'bottom' | 'left' | 'right' } | null = null
  const GAP = 16
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
  const sideTop = spot ? clamp(spot.top + spot.height / 2 - size.h / 2, 12, vh - size.h - 12) : 0
  if (!spot) pos = { left: Math.max(12, (vw - size.w) / 2), bottom: 24 }
  else if (vw < 640) pos = spot.bottom > vh - size.h - 40 ? { left: 12, right: 12, top: 12 } : { left: 12, right: 12, bottom: 'calc(12px + env(safe-area-inset-bottom))' }
  else if (frame && frame.right + GAP + size.w <= vw - 12) {
    // In a form dialog: beside it, so nothing the person needs in the form is covered.
    pos = { left: frame.right + GAP, top: sideTop }
    arrow = { side: 'left', at: clamp(spot.top + spot.height / 2 - sideTop, 18, size.h - 18) }
  } else if (frame && frame.left - GAP - size.w >= 12) {
    pos = { left: frame.left - GAP - size.w, top: sideTop }
    arrow = { side: 'right', at: clamp(spot.top + spot.height / 2 - sideTop, 18, size.h - 18) }
  } else if (frame && frame.bottom + GAP + size.h <= vh - 8) pos = { left: clamp(frame.left + frame.width / 2 - size.w / 2, 12, vw - size.w - 12), top: frame.bottom + GAP }
  else if (frame && frame.top - GAP - size.h >= 8) pos = { left: clamp(frame.left + frame.width / 2 - size.w / 2, 12, vw - size.w - 12), top: frame.top - GAP - size.h }
  else {
    const below = spot.bottom + 14 + size.h < vh - 8 || spot.top - 14 - size.h < 8
    const left = Math.min(Math.max(12, spot.left + spot.width / 2 - size.w / 2), vw - size.w - 12)
    const top = below ? Math.min(spot.bottom + 14, vh - size.h - 8) : spot.top - 14 - size.h
    pos = { left, top }
    arrow = { at: clamp(spot.left + spot.width / 2 - left, 18, size.w - 18), side: below ? 'top' : 'bottom' }
  }

  const expert = prefs?.mode === 'expert'
  const waitingFor = { saved: 'Waiting for the save…', visible: 'Waiting for you…', route: 'Waiting for the page…', when: 'Waiting for you…', filled: 'Fill it in, then move on', changed: 'Change it, then move on', next: '' }[step.done.on]
  const needsRecord = offPage && flow.needs && !run.to

  return (
    <>
      {spot && (
        <div
          data-guide-ui
          aria-hidden
          className="guide-spot pointer-events-none fixed z-[65] rounded-[14px] ring-2 ring-accent transition-all duration-300"
          style={{ top: spot.top - 6, left: spot.left - 6, width: spot.width + 12, height: spot.height + 12, boxShadow: '0 0 0 9999px rgba(23,23,60,0.42)' }}
        />
      )}
      {/* A live region: announced as steps change, and left visible to screen readers when a form dialog hides the rest of the page. */}
      <div data-guide-ui aria-live="polite">
      <div
        ref={card}
        data-guide-ui
        role="dialog"
        aria-modal="false"
        aria-labelledby="guide-step-title"
        onPointerDownCapture={() => (document.body.dataset.guidePress = String(Date.now()))}
        className="guide-tip pointer-events-auto fixed z-[70] w-[min(360px,calc(100vw-24px))] rounded-[22px] border border-card-line bg-surface p-4 shadow-pop transition-[top,left] duration-300 max-sm:w-auto"
        style={pos}
      >
        {arrow && (
          <span
            aria-hidden
            className={cn('absolute h-3 w-3 rotate-45 border-card-line bg-surface', { top: '-top-[7px] border-l border-t', bottom: '-bottom-[7px] border-b border-r', left: '-left-[7px] border-b border-l', right: '-right-[7px] border-r border-t' }[arrow.side])}
            style={arrow.side === 'top' || arrow.side === 'bottom' ? { left: arrow.at - 6 } : { top: arrow.at - 6 }}
          />
        )}
        <div className="flex items-start gap-3">
          {!expert && <Mascot state={finished ? 'completion' : missing ? 'thinking' : 'guidance'} size={48} label={false} />}
          <div className="min-w-0 flex-1">
            <small className="block text-[10.5px] font-extrabold uppercase tracking-wider text-accent">
              {flow.title} · {finished ? 'Done' : `Step ${run.step + 1} of ${total}`}
            </small>
            <b id="guide-step-title" className="mt-0.5 block text-[15.5px] leading-snug">{finished ? 'All done' : step.title}</b>
            <p className="mt-1 text-[13px] leading-relaxed text-dim">
              {finished
                ? flow.outcome
                : needsRecord
                  ? flow.needs!.text
                  : offPage
                    ? 'This step is on another page.'
                    : missing
                      ? `I can’t see this on your screen right now. It may not apply to this record, or your screen may hide it.`
                      : step.body}
            </p>
            {!finished && !missing && !offPage && waitingFor && (
              <p className="mt-2 flex items-center gap-1.5 text-[11.5px] font-semibold text-faint">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" /> {waitingFor}
              </p>
            )}
          </div>
          <button type="button" onClick={() => useTour.getState().stop(finished ? 'done' : 'skipped')} aria-label="Close the walkthrough" className="-mr-1 -mt-1 rounded-lg p-1.5 text-faint hover:bg-hover hover:text-fg">
            <X className="h-4 w-4" />
          </button>
        </div>
        {!finished && (
          <>
            <div className="mt-3 flex gap-1" aria-hidden>
              {flow.steps.map((_, i) => <span key={i} className={cn('h-1.5 flex-1 rounded-full', i < run.step ? 'bg-accent' : i === run.step ? 'bg-accent/50' : 'bg-s2')} />)}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" onClick={() => { useTour.getState().stop('paused'); toast('Walkthrough paused', { description: 'Continue it later from your plan or from Mango.' }) }}>Pause</Button>
              <span className="flex-1" />
              {needsRecord && <Button size="sm" onClick={() => navigate(flow.needs!.list)}>Open the list</Button>}
              {offPage && !needsRecord && startPath && <Button size="sm" onClick={() => navigate(startPath)}>Take me back</Button>}
              {run.step > 0 && <Button size="sm" variant="secondary" onClick={() => useTour.getState().go(run.step - 1)}>Back</Button>}
              {step.optional && <Button size="sm" variant="secondary" onClick={() => next(run.step + 1)}>Skip this</Button>}
              {step.done.on === 'next' && <Button size="sm" onClick={() => next(run.step + 1)}>{run.step + 1 === total ? 'Finish' : 'Next'}</Button>}
            </div>
          </>
        )}
        <p className="sr-only">Keyboard: Alt and right arrow for next or skip, Alt and left arrow for back, Alt and P to pause.</p>
      </div>
      </div>
    </>
  )
}

/** After a sign-in, offer once to continue a walkthrough left unfinished (saved on the server). */
function ResumeOffer() {
  const { data } = useGuide()
  const navigate = useNavigate()
  const r = data?.resume
  const expert = data?.prefs.mode === 'expert'
  useEffect(() => {
    if (!r || expert) return
    const flow = flowById(r.id)
    const key = `mf-guide-resume:${r.id}:${r.step}`
    if (!flow || !canGuide(r.id) || sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, '1')
    toast(`Continue “${flow.title}”?`, {
      id: 'guide-resume',
      description: `You stopped at step ${r.step + 1} of ${flow.steps.length}.`,
      duration: 12000,
      action: {
        label: 'Continue',
        onClick: () => {
          if (r.path) navigate(r.path)
          useTour.getState().start(r.id, { step: r.step, to: r.path || undefined })
        },
      },
    })
  }, [r, expert, navigate])
  return null
}
