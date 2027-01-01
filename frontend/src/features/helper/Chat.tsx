import { useEffect, useRef } from 'react'
import { ArrowRight, Route, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Answer } from './ask'
import { StageDetail } from './StageDetail'
import type { Journey, Stage } from './types'

/** One line of the conversation. The Helper's lines keep the answer (stage ids), so they re-render from the guide. */
export type Msg = { id: number; from: 'me'; text: string } | { id: number; from: 'helper'; answer: Answer }

type Ctx = {
  journey: Journey
  canOpen: (s: Stage) => boolean
  href: (s: Stage) => string | null
  onNavigate: () => void
  /** Show a stage as the answer (a chip was tapped). */
  show: (s: Stage) => void
  /** Ask Mango (staff only). */
  askMango?: () => void
  starters: Stage[]
}

function Chip({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="press inline-flex max-w-full items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-left text-[12.5px] font-semibold leading-snug text-accent hover:bg-hover">
      <span className="min-w-0 truncate">{children}</span>
      <ArrowRight aria-hidden className="h-3 w-3 shrink-0" />
    </button>
  )
}

function Card({ s, c, lead }: { s: Stage; c: Ctx; lead?: string }) {
  const openable = c.canOpen(s)
  return (
    <div className="space-y-2.5">
      {lead && <p className="text-[13px] leading-relaxed text-dim">{lead}</p>}
      <div className="rounded-2xl bg-surface p-3 ring-1 ring-inset ring-edge">
        <h4 className="text-[13.5px] font-bold leading-snug">{s.title}</h4>
        <p className="mb-2 text-[11.5px] font-semibold text-faint">{openable ? s.who : `${s.who} · not part of your role`}</p>
        <StageDetail s={s} openable={openable} href={c.href(s)} onNavigate={c.onNavigate} />
      </div>
    </div>
  )
}

function Reply({ answer, c }: { answer: Answer; c: Ctx }) {
  const by = (id: string | null) => (id ? c.journey.stages.find((s) => s.id === id) ?? null : null)
  const stages = c.journey.stages
  switch (answer.kind) {
    case 'stage': {
      const s = by(answer.id)
      if (!s) return <p>I could not find that stage.</p>
      const i = stages.indexOf(s)
      const next = stages[i + 1]
      const others = answer.others.map(by).filter((x): x is Stage => Boolean(x))
      return (
        <div className="space-y-2.5">
          <Card s={s} c={c} lead="This is how it works for your account:" />
          <div className="flex flex-wrap gap-1.5">
            {next && <Chip onClick={() => c.show(next)}>{`What comes next: ${next.title}`}</Chip>}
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
      if (!s) return <p>That was the last stage of the guide{from ? `, “${from.title}”` : ''}. The “Good to know” rules are at the end of the guide.</p>
      return <Card s={s} c={c} lead={from ? `After “${from.title}” comes:` : 'The next stage is:'} />
    }
    case 'pages': {
      const list = answer.ids.map(by).filter((x): x is Stage => Boolean(x))
      return (
        <div className="space-y-2">
          <p>{list.length ? `Your login can open the pages of ${list.length} stages. Tap one to see how it works:` : 'Your login cannot open any page of this guide yet. Ask your administrator.'}</p>
          <div className="flex flex-wrap gap-1.5">
            {list.map((s) => (
              <Chip key={s.id} onClick={() => c.show(s)}>{s.title}</Chip>
            ))}
          </div>
        </div>
      )
    }
    case 'hello':
      return <p>Hello! Ask me how to do something in your work, for example “how do I {(c.starters[0]?.title ?? 'start').toLowerCase()}”. I answer from the guide of your own account.</p>
    case 'thanks':
      return <p>You are welcome. Ask again whenever you are not sure what comes next.</p>
    case 'none':
      return (
        <div className="space-y-2">
          <p>I did not find that in the guide for your account. I only explain the process of the pages of this login, so try other words, or pick one:</p>
          <div className="flex flex-wrap gap-1.5">
            {c.starters.map((s) => (
              <Chip key={s.id} onClick={() => c.show(s)}>{s.title}</Chip>
            ))}
          </div>
          {c.askMango && (
            <button type="button" onClick={c.askMango} className="press inline-flex items-center gap-1.5 text-[12.5px] font-bold text-accent hover:underline">
              <Sparkles className="h-3.5 w-3.5" /> For questions about your figures and records, ask Mango
            </button>
          )}
        </div>
      )
  }
}

/** The conversation: what was asked and the answers, from the guide of this account only. */
export function AskView({ msgs, c, line }: { msgs: Msg[]; c: Ctx; line: string }) {
  // A new question scrolls to itself, so a long answer is read from its first line, not its last.
  const lastAsked = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (msgs.length) lastAsked.current?.scrollIntoView({ block: 'start' })
  }, [msgs.length])
  const lastMine = msgs.reduce((at, m, i) => (m.from === 'me' ? i : at), -1)
  return (
    <div role="log" aria-label="Conversation with the Helper" aria-live="polite" className="space-y-3">
      <div className="flex items-start gap-2.5">
        <span aria-hidden className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent bg-[image:var(--accent-grad)] text-accent-fg">
          <Route className="h-3.5 w-3.5" strokeWidth={2.2} />
        </span>
        <div className="min-w-0 flex-1 space-y-2 text-[13px] leading-relaxed">
          <p>Ask me how to do anything in your work. I answer only from the guide of this account ({line}), so you never get steps for a page you do not have.</p>
          {msgs.length === 0 && (
            <div className="flex flex-wrap gap-1.5">
              {c.starters.map((s) => (
                <Chip key={s.id} onClick={() => c.show(s)}>{s.title}</Chip>
              ))}
            </div>
          )}
        </div>
      </div>
      {msgs.map((m, i) =>
        m.from === 'me' ? (
          <div key={m.id} ref={i === lastMine ? lastAsked : undefined} className="flex scroll-mt-1 justify-end">
            <p className="max-w-[85%] rounded-2xl rounded-br-md bg-accent bg-[image:var(--accent-grad)] px-3.5 py-2 text-[13px] font-semibold leading-snug text-accent-fg">{m.text}</p>
          </div>
        ) : (
          <div key={m.id} className="flex items-start gap-2.5">
            <span aria-hidden className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent bg-[image:var(--accent-grad)] text-accent-fg">
              <Route className="h-3.5 w-3.5" strokeWidth={2.2} />
            </span>
            <div className={cn('min-w-0 flex-1 text-[13px] leading-relaxed')}>
              <Reply answer={m.answer} c={c} />
            </div>
          </div>
        ),
      )}
    </div>
  )
}
