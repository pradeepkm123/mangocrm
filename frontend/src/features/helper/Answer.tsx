import { useEffect, useRef } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowRight, Check, MousePointerClick, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'
import { flowById } from '@/features/guide/tour/flows'
import { canGuide, useTour } from '@/features/guide/tour/store'
import { question, type Answer } from './ask'
import { Rich } from './StageDetail'
import { useHelperChats } from './store'
import type { Journey, Stage } from './types'

/** What an answer needs from the page that shows it. */
export type AnswerCtx = {
  journey: Journey
  canOpen: (s: Stage) => boolean
  href: (s: Stage) => string | null
  /** Show a stage as the answer (a chip was tapped). */
  show: (s: Stage) => void
  /** Open the "whole process" list. */
  browse: () => void
  /** What to offer when nothing matched. */
  starters: Stage[]
  /** Ask Mango, for questions about figures and records (staff only). */
  askMango?: () => void
  /** The answer being read aloud just now, and the step the voice is on (from 0; null while it reads something else). */
  reading?: { msgId: number; step: number | null } | null
}

const NONE: number[] = []
const focus = 'outline-none focus-visible:ring-2 focus-visible:ring-accent'

function Chip({ children, onClick, strong }: { children: string; onClick: () => void; strong?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'press inline-flex max-w-full items-center gap-1.5 rounded-full border px-3.5 py-2 text-left text-[13px] font-semibold leading-snug',
        focus,
        strong ? 'border-accent bg-tint text-accent' : 'border-line text-accent hover:bg-hover',
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
      <ArrowRight aria-hidden className="h-3.5 w-3.5 shrink-0" />
    </button>
  )
}

/** Starts a MangoFlo Guide walkthrough (it points at the real buttons, one step at a time) and goes to the page it starts on. */
function useShowOnScreen() {
  const navigate = useNavigate()
  return (id: string) => {
    const flow = flowById(id)
    if (!flow || !useTour.getState().start(id)) return
    const start = typeof flow.start === 'function' ? flow.start({}) : flow.start
    navigate(start || '/')
  }
}

/**
 * One stage as a guide: what it is for, then its steps in order, each one to tick off, with a progress bar. Under
 * the steps: the real page to open, and, where the Guide has one, "Show me on screen" (a walkthrough that points
 * at each button and moves on when the person has really done the step).
 */
function StepGuide({ s, c, msgId, lead }: { s: Stage; c: AnswerCtx; msgId: number; lead: string }) {
  const openable = c.canOpen(s)
  const href = c.href(s)
  const done = useHelperChats((st) => st.ticks[msgId]) ?? NONE
  const tick = useHelperChats((st) => st.tick)
  const showOnScreen = useShowOnScreen()
  const total = s.steps.length
  const finished = done.length >= total
  const tours = openable ? (s.tours ?? []).filter((id) => canGuide(id)) : []
  // The step the voice is reading: highlighted, and brought into view if it is off the screen.
  const now = c.reading?.msgId === msgId ? c.reading.step : null
  const rows = useRef<(HTMLLIElement | null)[]>([])
  useEffect(() => {
    if (now === null) return
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    rows.current[now]?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' })
  }, [now])
  return (
    <div className="space-y-3">
      <p className="text-[15px] leading-relaxed text-dim">{lead}</p>
      <article aria-label={s.title} className="rounded-3xl bg-surface p-5 shadow-panel ring-1 ring-inset ring-edge sm:p-6">
        <p className="text-[11px] font-extrabold uppercase tracking-wider text-accent">{s.group}</p>
        <h3 className="mt-0.5 text-[20px] font-extrabold leading-snug">{s.title}</h3>
        <p className="mt-1 text-[12.5px] font-semibold text-faint">{openable ? `Who does it: ${s.who}` : `${s.who} · not part of your role`}</p>
        <p className="mt-3 text-[14.5px] leading-relaxed text-dim">{s.summary}</p>

        <div className="mt-5 flex items-center gap-3">
          <h4 className="text-[12px] font-extrabold uppercase tracking-wider text-faint">Step by step</h4>
          <div role="progressbar" aria-label="Steps done" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done.length} className="h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-s2">
            <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${(done.length / total) * 100}%` }} />
          </div>
          <span className="shrink-0 text-[12px] font-bold text-faint">{done.length} of {total} done</span>
        </div>

        <ol className="mt-4">
          {s.steps.map((t, i) => {
            const on = done.includes(i)
            return (
              <li key={i} ref={(el) => { rows.current[i] = el }} aria-current={now === i ? 'step' : undefined} className="relative flex scroll-my-6 gap-3.5 pb-5 last:pb-0">
                {i < total - 1 && <span aria-hidden className="absolute bottom-0 left-[15px] top-9 w-px bg-line" />}
                <button
                  type="button"
                  aria-pressed={on}
                  aria-label={`Step ${i + 1}${on ? ', done' : ''}`}
                  title={on ? 'Done. Press to undo.' : 'Press when you have done this step'}
                  onClick={() => tick(msgId, i)}
                  className={cn('press relative z-[1] grid h-8 w-8 shrink-0 place-items-center rounded-full text-[13px] font-extrabold', focus, on ? 'bg-[var(--ok)] text-white' : 'bg-tint text-accent hover:bg-hover', now === i && 'ring-2 ring-accent ring-offset-2 ring-offset-[var(--surface-opaque)]')}
                >
                  {on ? <Check aria-hidden className="h-4 w-4" strokeWidth={3} /> : i + 1}
                </button>
                <div className={cn('-ml-2.5 -mt-0.5 min-w-0 flex-1 rounded-2xl px-2.5 pb-1 pt-1.5 text-[14px] leading-relaxed transition-colors duration-200', on && 'text-faint', now === i && 'bg-tint ring-1 ring-inset ring-accent/50')}>
                  <Rich text={t} />
                </div>
              </li>
            )
          })}
        </ol>

        {finished && <p className="mt-4 rounded-2xl bg-[var(--ok-d)] px-4 py-2.5 text-[13.5px] font-bold text-[var(--ok)]" role="status">That is every step. Well done.</p>}
        {s.note && <p className="mt-4 rounded-2xl bg-tint px-4 py-2.5 text-[13px] font-semibold leading-snug text-accent">{s.note}</p>}

        <div className="mt-5 flex flex-wrap items-center gap-2">
          {openable && href && s.page && (
            <Link to={href} className={cn('press inline-flex h-10 items-center gap-1.5 rounded-full bg-accent bg-[image:var(--accent-grad)] px-5 text-[13.5px] font-bold text-accent-fg hover:brightness-110', focus)}>
              Open {s.page} <ArrowRight aria-hidden className="h-4 w-4" />
            </Link>
          )}
          {tours.map((id) => (
            <button key={id} type="button" onClick={() => showOnScreen(id)} className={cn('press inline-flex h-10 items-center gap-1.5 rounded-full border border-line px-4 text-[13px] font-bold text-accent hover:bg-hover', focus)}>
              <MousePointerClick aria-hidden className="h-4 w-4" /> Show me on screen: {flowById(id)?.title}
            </button>
          ))}
        </div>
        {!openable && <p className="mt-4 text-[13px] font-semibold text-faint">Your role does not open this page. {s.who === 'You' ? 'Ask your administrator.' : `${s.who} does this.`}</p>}
      </article>
    </div>
  )
}

/** One reply of the Helper, from the guide of this account only. */
export function AnswerView({ answer, c, msgId }: { answer: Answer; c: AnswerCtx; msgId: number }) {
  const stages = c.journey.stages
  const by = (id: string | null) => (id ? stages.find((s) => s.id === id) ?? null : null)
  switch (answer.kind) {
    case 'stage': {
      const s = by(answer.id)
      if (!s) return <p>I could not find that stage.</p>
      const next = stages[stages.indexOf(s) + 1]
      const others = answer.others.map(by).filter((x): x is Stage => Boolean(x))
      return (
        <div className="space-y-3">
          <StepGuide s={s} c={c} msgId={msgId} lead="Here is how it works for your login. Tick each step when you have done it." />
          <div className="flex flex-wrap gap-2">
            {next && <Chip strong onClick={() => c.show(next)}>{`Next: ${next.title}`}</Chip>}
            {others.map((o) => (
              <Chip key={o.id} onClick={() => c.show(o)}>{o.title}</Chip>
            ))}
          </div>
        </div>
      )
    }
    case 'next': {
      const from = by(answer.from)
      const s = by(answer.id)
      if (!s) return <p className="text-[15px] leading-relaxed text-dim">That was the last stage of the guide{from ? `, “${from.title}”` : ''}. The “Good to know” rules are at the end of the whole process.</p>
      return <StepGuide s={s} c={c} msgId={msgId} lead={from ? `After “${from.title}” comes:` : 'The next stage is:'} />
    }
    case 'pages':
    case 'close': {
      const list = answer.ids.map(by).filter((x): x is Stage => Boolean(x))
      return (
        <div className="space-y-3">
          <p className="text-[15px] leading-relaxed text-dim">
            {!list.length ? 'Your login cannot open any page of this guide yet. Ask your administrator.' : answer.kind === 'close' ? 'These are the closest. Pick one to see the steps:' : `Your login can open the pages of ${list.length} stages. Pick one to see the steps:`}
          </p>
          <div className="flex flex-wrap gap-2">
            {list.map((s) => (
              <Chip key={s.id} onClick={() => c.show(s)}>{s.title}</Chip>
            ))}
          </div>
        </div>
      )
    }
    case 'hello':
      return (
        <div className="space-y-3">
          <p className="text-[15px] leading-relaxed text-dim">Hello! Ask me how to do something in your work and I will guide you step by step. For example:</p>
          <div className="flex flex-wrap gap-2">
            {c.starters.slice(0, 3).map((s) => (
              <Chip key={s.id} onClick={() => c.show(s)}>{question(s.title)}</Chip>
            ))}
          </div>
        </div>
      )
    case 'thanks':
      return <p className="text-[15px] leading-relaxed text-dim">You are welcome. Ask again whenever you are not sure what comes next.</p>
    case 'none':
      return (
        <div className="space-y-3">
          <p className="text-[15px] leading-relaxed text-dim">I did not find that in the guide for your account. I only explain the pages your login can use, so try other words, or pick one:</p>
          <div className="flex flex-wrap gap-2">
            {c.starters.map((s) => (
              <Chip key={s.id} onClick={() => c.show(s)}>{question(s.title)}</Chip>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] font-bold text-accent">
            <button type="button" onClick={c.browse} className={cn('hover:underline', focus)}>Browse the whole process</button>
            {c.askMango && (
              <button type="button" onClick={c.askMango} className={cn('inline-flex items-center gap-1.5 hover:underline', focus)}>
                <Sparkles aria-hidden className="h-3.5 w-3.5" /> For your figures and records, ask Mango
              </button>
            )}
          </div>
        </div>
      )
  }
}
