import { Link } from 'react-router-dom'
import { ArrowRight, Check, CircleDashed, Loader2, PenLine } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Draft, FormDef } from './forms'

/**
 * The form Mango is filling in, as it fills: each detail asked (and any other given), what was said
 * for it, the one being asked now, and the question. Only the latest card of a conversation is shown
 * in full; earlier turns show just what Mango said.
 */
export function FormCard({ form, draft, say, dup, latest, onNavigate }: { form: FormDef; draft: Draft; say: string; dup?: { name: string | null; to?: string } | null; latest: boolean; onNavigate: () => void }) {
  if (!latest) return <>{say}</>
  const rows = form.fields.filter((f) => f.ask || draft.values[f.name])
  const asked = form.fields.filter((f) => f.ask)
  const done = asked.filter((f) => draft.values[f.name] || draft.skipped.includes(f.name)).length
  const title = draft.stage === 'saved' ? `New ${form.title} added` : draft.stage === 'cancelled' ? `New ${form.title} stopped` : `New ${form.title}`
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-extrabold">{title}</p>
        {(draft.stage === 'filling' || draft.stage === 'confirm') && (
          <span className="shrink-0 text-xs font-semibold text-faint">
            {done} of {asked.length} asked
          </span>
        )}
      </div>
      {(draft.stage === 'filling' || draft.stage === 'confirm') && (
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
          <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${asked.length ? (done / asked.length) * 100 : 100}%` }} />
        </div>
      )}
      <ul className={cn('mt-2 divide-y divide-line', draft.stage === 'cancelled' && 'opacity-60')} aria-label={`${form.title} details`}>
        {rows.map((f) => {
          const value = draft.shown?.[f.name] || draft.values[f.name]
          const now = draft.stage === 'filling' && draft.asking === f.name
          return (
            <li key={f.name} className="flex items-start gap-2 py-1.5" aria-current={now ? 'step' : undefined}>
              <span className="mt-0.5 shrink-0" aria-hidden>
                {value ? <Check className="h-4 w-4 text-ok" /> : now ? <PenLine className="h-4 w-4 text-accent" /> : <CircleDashed className="h-4 w-4 text-faint" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12px] font-bold text-dim">
                  {f.label.charAt(0).toUpperCase() + f.label.slice(1)}
                  {f.required ? ' (needed)' : ''}
                </span>
                <span className={cn('block break-words', !value && 'text-faint')}>
                  {value || (now ? 'Waiting for your answer…' : draft.skipped.includes(f.name) ? 'Skipped' : 'Not given yet')}
                </span>
              </span>
            </li>
          )
        })}
      </ul>
      <p className={cn('mt-2', draft.stage === 'saved' ? 'font-semibold text-ok' : 'font-semibold')}>
        {draft.stage === 'saving' && <Loader2 className="mr-1.5 inline h-4 w-4 animate-spin align-[-3px]" aria-hidden />}
        {say}
      </p>
      {dup?.to && (
        <Link to={dup.to} onClick={onNavigate} className="mt-2 inline-flex items-center gap-1 text-[13px] font-bold text-accent hover:underline">
          Open {dup.name} <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      )}
      {draft.stage === 'saved' && draft.saved && (
        <Link to={draft.saved.to} onClick={onNavigate} className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-[13px] font-bold text-accent-fg shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_30%,transparent)] hover:brightness-110">
          Open the {form.title} <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      )}
    </div>
  )
}
