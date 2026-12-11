import { Fragment } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, Compass, Sparkles } from 'lucide-react'
import { Badge } from '@/components/ui/misc'
import { PRIORITY_LABEL, PRIORITY_TONE, time12 } from './data'
import type { GuideAnswer } from './assist'
import { canGuide, useTour } from './tour/store'

/** "**Bold**" → <b>. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g)
  return <>{parts.map((p, i) => (i % 2 ? <b key={i} className="font-bold">{p}</b> : <Fragment key={i}>{p}</Fragment>))}</>
}

/** A MangoFlo Guide answer in the Help panel: the sentence, then the records it is about (each opens). */
export function AssistAnswer({ a, onNavigate }: { a: GuideAnswer; onNavigate: () => void }) {
  const navigate = useNavigate()
  return (
    <div className="min-w-0">
      <p className={a.ai ? 'whitespace-pre-line' : undefined}><Rich text={a.text} /></p>
      {!!a.items?.length && (
        <ul className="mt-2 space-y-1.5">
          {a.items.map((i) => (
            <li key={i.key} className="rounded-2xl bg-surface p-2.5 ring-1 ring-[var(--border)]">
              <button type="button" onClick={() => { navigate(i.to); onNavigate() }} className="block w-full text-left">
                <span className="flex items-start gap-2">
                  {i.time && <span className="shrink-0 text-[12px] font-extrabold tabular-nums">{time12(i.time)}</span>}
                  <b className="min-w-0 flex-1 text-[13px] leading-snug hover:text-accent [overflow-wrap:anywhere]">{i.title}</b>
                  {i.priority && <Badge tone={PRIORITY_TONE[i.priority]}>{PRIORITY_LABEL[i.priority]}</Badge>}
                </span>
                {i.reason && <small className="mt-0.5 line-clamp-2 block text-[11.5px] text-dim">{i.reason}</small>}
              </button>
              {i.guide && canGuide(i.guide) && (
                <button type="button" onClick={() => { useTour.getState().start(i.guide!, { to: i.to }); onNavigate() }} className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-bold text-accent hover:underline">
                  <Compass className="h-3.5 w-3.5" aria-hidden /> Guide me through it
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {a.ai && (
        <small className="mt-2 flex items-center gap-1 text-[11px] text-faint">
          <Sparkles className="h-3 w-3 shrink-0" aria-hidden /> AI answer from your plan. It can be wrong: check the record before you act.
        </small>
      )}
      {!!a.done?.length && (
        <ul className="mt-2 space-y-1.5">
          {a.done.map((d, n) => (
            <li key={n} className="flex items-start gap-2 text-[12.5px]">
              <span className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded bg-ok-d text-ok"><Check className="h-3 w-3" aria-hidden /></span>
              <span className="min-w-0"><b className="font-semibold">{d.title}</b>{d.how && <small className="block text-faint">{d.how}</small>}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
