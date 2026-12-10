import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { create } from 'zustand'
import { CheckCircle2, FileText, MapPin, Pause, Play, UserPlus, type LucideIcon } from 'lucide-react'
import './workspace-story.css'

/**
 * "One connected workspace": a 15-second story on the sign-in panel. The dashboard floats and its
 * chart fills, then a lead, an invoice and a check-in arrive one by one, and "All up to date" closes
 * the loop before it starts again. It is an illustration (hidden from screen readers); its figures
 * are drawn, not read from any account. Moving parts can be paused, and stay still for people who
 * ask their system for less motion.
 */

/** One play/pause for the stage and its progress line, which sit in different places on the panel. */
const useStory = create<{ paused: boolean; shown: boolean; toggle: () => void }>((set) => ({
  paused: false,
  shown: false, // the stage hides itself when the panel leaves too little room
  toggle: () => set((s) => ({ paused: !s.paused })),
}))

// The stage is drawn at this size and scaled to the room the panel leaves for it.
const W = 640
const H = 350
const BARS = [34, 56, 44, 74, 58, 90, 78]
const RING = 2 * Math.PI * 26 // donut circumference (r = 26)

function useFit() {
  const ref = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setScale(Math.min(e.contentRect.width / W, e.contentRect.height / H, 1.3)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, scale] as const
}

function Note({ icon: Icon, title, sub, className, style }: { icon: LucideIcon; title: string; sub: string; className: string; style: CSSProperties }) {
  return (
    <div className={`mf-note absolute ${className}`} style={style}>
      <div className="mf-bob flex items-center gap-2.5 rounded-[14px] bg-white py-2 pl-2 pr-3.5 text-[#17173c] shadow-[0_18px_40px_rgba(20,20,70,0.28)]">
        <span className="mf-note-icon grid size-9 shrink-0 place-items-center rounded-[11px] bg-[#efeffd] text-accent">
          <Icon size={17} strokeWidth={2.2} />
        </span>
        <span className="leading-tight">
          <b className="block whitespace-nowrap text-[13.5px]">{title}</b>
          <small className="block whitespace-nowrap text-[11px] text-[#8d90ab]">{sub}</small>
        </span>
      </div>
    </div>
  )
}

function Tile({ label, value, pulse }: { label: string; value: string; pulse: string }) {
  return (
    <div className="mf-tile rounded-[9px] border border-[#eceef8] px-2 py-1.5" style={{ animationDelay: pulse }}>
      <small className="block text-[9px] text-[#9b9eb6]">{label}</small>
      <b className="block text-[16px] leading-tight text-[#17173c]">{value}</b>
    </div>
  )
}

/** The animated stage: fills the space between the headline and the feature cards. */
export function WorkspaceStory() {
  const [ref, scale] = useFit()
  const paused = useStory((s) => s.paused)
  const shown = scale >= 0.42
  useEffect(() => {
    useStory.setState({ shown })
    return () => useStory.setState({ shown: false })
  }, [shown])
  return (
    <div ref={ref} className="relative min-h-0 w-full max-w-3xl flex-1" aria-hidden="true">
      {shown && (
        <div className="mf-story absolute left-1/2 top-1/2" data-paused={paused || undefined} style={{ width: W, height: H, transform: `translate(-50%, -50%) scale(${scale})` }}>
          <div className="mf-dots absolute -inset-x-10 -inset-y-6" />
          <div className="mf-glow absolute left-[70px] top-[-10px] h-[360px] w-[500px] rounded-full" />
          <div className="mf-orbit absolute left-[18px] top-[4px] h-[330px] w-[600px] rounded-[50%] border border-white/20" />

          <div className="absolute left-[96px] top-[50px] [perspective:1400px]">
            <div className="mf-dash flex h-[228px] w-[432px] flex-col overflow-hidden rounded-[20px] bg-white shadow-[0_30px_70px_rgba(20,20,80,0.35)]">
              <div className="flex h-[34px] items-center justify-between border-b border-[#eef0f8] px-4">
                <b className="text-[12px] text-[#17173c]">Overview</b>
                <span className="text-[14px] font-bold tracking-[2px] text-[#b5b8cf]">•••</span>
              </div>
              <div className="flex min-h-0 flex-1">
                <div className="flex w-[86px] shrink-0 flex-col gap-[9px] border-r border-[#eef0f8] bg-[#f7f7fc] px-3 pt-4">
                  <i className="h-[6px] w-[90%] rounded-full bg-accent" />
                  {[70, 82, 64, 76, 58].map((w) => <i key={w} className="h-[6px] rounded-full bg-[#e5e6f2]" style={{ width: `${w}%` }} />)}
                </div>
                <div className="flex min-w-0 flex-1 flex-col px-3.5 pb-3 pt-2.5">
                  <small className="text-[9.5px] text-[#9b9eb6]">Your business at a glance</small>
                  <div className="mt-1.5 grid grid-cols-3 gap-2">
                    <Tile label="New leads" value="128" pulse="3.4s" />
                    <Tile label="Revenue" value="₹2.4L" pulse="6.4s" />
                    <Tile label="Tasks" value="24" pulse="9.4s" />
                  </div>
                  <div className="mt-2 flex min-h-0 flex-1 items-end gap-3 rounded-[10px] border border-[#eceef8] px-3 pb-2.5 pt-2">
                    <div className="flex h-full flex-1 items-end gap-[7px]">
                      {BARS.map((h, i) => (
                        <i key={i} className={`mf-bar w-full rounded-t-[4px] ${i % 2 ? 'bg-accent' : 'bg-[#c9c8f7]'}`} style={{ height: `${h}%`, animationDelay: `${i * 110}ms` }} />
                      ))}
                    </div>
                    <div className="relative grid size-[64px] shrink-0 place-items-center self-center">
                      <svg viewBox="0 0 64 64" className="mf-donut absolute inset-0">
                        <circle cx="32" cy="32" r="26" fill="none" stroke="#ebebfb" strokeWidth="9" />
                        <circle className="mf-donut-arc" cx="32" cy="32" r="26" fill="none" stroke="var(--accent)" strokeWidth="9" strokeLinecap="round" strokeDasharray={RING} style={{ '--ring': RING } as CSSProperties} />
                      </svg>
                      <b className="relative text-[11px] text-[#17173c]">78%</b>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <Note className="mf-lead" style={{ left: 4, top: 26 }} icon={UserPlus} title="New lead captured" sub="Follow-up scheduled" />
          <Note className="mf-invoice" style={{ left: 462, top: 108 }} icon={FileText} title="Invoice created" sub="GST billing ready" />
          <Note className="mf-team" style={{ left: 40, top: 262 }} icon={MapPin} title="Team checked in" sub="Attendance updated" />
          <Note className="mf-done" style={{ left: 402, top: 278 }} icon={CheckCircle2} title="All up to date" sub="One connected workspace" />
        </div>
      )}
    </div>
  )
}

/** The panel's last line: the tagline, the story's progress, and pause / play. */
export function StoryFooter() {
  const { paused, shown, toggle } = useStory()
  return (
    <div className="flex w-full max-w-3xl items-center justify-between gap-4">
      <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/75">One workspace. Every possibility.</span>
      <div className={`mf-motion flex items-center gap-3 ${shown ? '' : 'invisible'}`}>
        <span className="mf-progress relative h-[3px] w-40 overflow-hidden rounded-full bg-white/25" data-paused={paused || undefined}>
          {/* Restarts with the stage, so the line and the story stay in step. */}
          <span key={String(shown)} className="absolute inset-0 origin-left rounded-full bg-white" />
        </span>
        <button
          type="button"
          onClick={toggle}
          aria-label={paused ? 'Play the animation' : 'Pause the animation'}
          title={paused ? 'Play' : 'Pause'}
          className="grid size-7 place-items-center rounded-full bg-white/15 text-white transition hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          {paused ? <Play size={13} fill="currentColor" /> : <Pause size={13} fill="currentColor" />}
        </button>
      </div>
    </div>
  )
}
