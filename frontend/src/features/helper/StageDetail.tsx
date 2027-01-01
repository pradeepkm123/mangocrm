import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import type { Stage } from './types'

/** **bold** in the content's text. The text is ours (typed in journeys/*.ts), never user input. */
export function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith('**') && part.endsWith('**') ? <b key={i}>{part.slice(2, -2)}</b> : <span key={i}>{part}</span>))}
    </>
  )
}

/**
 * What a stage says: its summary, its numbered steps, its note and the Open button to the real page (or, for a
 * login that cannot open it, who does it). Used by the stage list and by the Ask answers, so both say the same.
 */
export function StageDetail({ s, openable, href, onNavigate }: { s: Stage; openable: boolean; href: string | null; onNavigate: () => void }) {
  return (
    <div className="space-y-2.5">
      <p className="text-[13px] leading-relaxed text-dim">{s.summary}</p>
      <ol className="list-decimal space-y-1.5 pl-4 text-[13px] leading-relaxed marker:font-bold marker:text-faint">
        {s.steps.map((t, i) => (
          <li key={i}>
            <Rich text={t} />
          </li>
        ))}
      </ol>
      {s.note && <p className="rounded-xl bg-tint px-3 py-2 text-[12.5px] font-semibold leading-snug text-accent">{s.note}</p>}
      {openable && href && s.page ? (
        <Link to={href} onClick={onNavigate} className="press inline-flex h-9 items-center gap-1.5 rounded-full bg-accent bg-[image:var(--accent-grad)] px-4 text-[12.5px] font-bold text-accent-fg hover:brightness-110">
          Open {s.page} <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      ) : !openable ? (
        <p className="text-[12.5px] font-semibold text-faint">Your role does not open this page. {s.who === 'You' ? 'Ask your administrator.' : `${s.who} does this.`}</p>
      ) : null}
    </div>
  )
}
