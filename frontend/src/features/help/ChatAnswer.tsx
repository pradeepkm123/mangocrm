import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import { Sparkles } from 'lucide-react'

/** "**Bold**" → <b>. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g)
  return <>{parts.map((p, i) => (i % 2 ? <b key={i} className="font-bold">{p}</b> : <Fragment key={i}>{p}</Fragment>))}</>
}

/**
 * The AI's answer in a Mango chat: its words (streamed in as they come), then the cards it was
 * made from, each a link to its page, and a reminder that an AI answer can be wrong.
 */
export function ChatAnswer({ text, sources, refused, done, onNavigate }: { text: string; sources?: { n: number; title: string; to?: string }[]; refused?: boolean; done: boolean; onNavigate: () => void }) {
  return (
    <div className="min-w-0">
      <p className="whitespace-pre-line"><Rich text={text} /></p>
      {!!sources?.length && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-dim">
          <span className="font-semibold">From:</span>{' '}
          {sources.map((s, i) => (
            <Fragment key={s.n}>
              {i > 0 && <span className="sr-only">, </span>}
              {s.to ? (
                <Link to={s.to} onClick={onNavigate} className="font-bold text-accent hover:underline">
                  {s.title}
                </Link>
              ) : (
                <span className="font-semibold">{s.title}</span>
              )}
            </Fragment>
          ))}
        </p>
      )}
      {done && !refused && (
        <small className="mt-2 flex items-center gap-1 text-[11px] text-faint">
          <Sparkles className="h-3 w-3 shrink-0" aria-hidden /> AI answer from your records. It can be wrong: check the record before you act.
        </small>
      )}
    </div>
  )
}
