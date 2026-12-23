import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Check, ChevronRight, Loader2, LockKeyhole, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { SkillAnswer, Tone } from './skills'

const toneText: Record<Tone, string> = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad' }

/** What the card is at: waiting for yes (or the password), done, or stopped. */
export type SkillStage = 'answer' | 'proposal' | 'working' | 'done' | 'cancelled'

/**
 * One business answer from Mango: a few figures, the records behind them (each opens its page) and a
 * link to the page. A proposal (levels 3–4) shows what would be done; nothing changes until the
 * person says yes, and money actions also need their password again (the box below).
 */
export function SkillCard({ a, stage, latest, error, onPassword, onNavigate }: { a: SkillAnswer; stage: SkillStage; latest: boolean; error?: string; onPassword?: (password: string) => void; onNavigate: () => void }) {
  const [pw, setPw] = useState('')
  if (!latest && stage !== 'done') return <>{a.say}</>
  const asking = stage === 'proposal' && a.proposal?.needs === 'password'
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (pw && onPassword) onPassword(pw)
    setPw('')
  }
  return (
    <div className="min-w-0">
      <p className="font-extrabold">
        {stage === 'done' && a.proposal ? `${a.title}: done` : a.title}
        {stage === 'cancelled' && <span className="font-semibold text-faint"> · stopped</span>}
      </p>
      {a.stats?.length ? (
        <dl className={cn('mt-2 grid grid-cols-2 gap-2', stage === 'cancelled' && 'opacity-60')}>
          {a.stats.map((s) => (
            <div key={s.label} className="min-w-0 rounded-xl border border-line bg-surface px-2.5 py-2">
              <dt className="truncate text-[11.5px] font-bold text-dim">{s.label}</dt>
              <dd className={cn('break-words text-[14px] font-extrabold', s.tone && toneText[s.tone])}>{s.value}</dd>
              {s.note && <dd className="truncate text-[11.5px] text-faint">{s.note}</dd>}
            </div>
          ))}
        </dl>
      ) : null}
      {a.rows?.length ? (
        <ul className={cn('mt-2 divide-y divide-line', stage === 'cancelled' && 'opacity-60')}>
          {a.rows.map((r, i) => {
            const body = (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-semibold">{r.title}</span>
                  {r.sub && <span className="block break-words text-[12px] text-dim">{r.sub}</span>}
                </span>
                {r.right && <span className={cn('shrink-0 text-[12.5px] font-bold', r.tone ? toneText[r.tone] : 'text-dim')}>{r.right}</span>}
                {r.to && <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden />}
              </>
            )
            return (
              <li key={`${r.title}-${i}`}>
                {r.to ? (
                  <Link to={r.to} onClick={onNavigate} className="-mx-2 flex items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-hover">
                    {body}
                  </Link>
                ) : (
                  <div className={cn('flex items-center gap-2 py-1.5', r.tone && !r.right && toneText[r.tone])}>{body}</div>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
      <p className={cn('mt-2', stage === 'done' && a.done ? 'font-semibold text-ok' : a.stats?.length || a.rows?.length ? 'text-dim' : '')}>
        {stage === 'working' && <Loader2 className="mr-1.5 inline h-4 w-4 animate-spin align-[-3px]" aria-hidden />}
        {stage === 'done' && a.done && <Check className="mr-1 inline h-4 w-4 align-[-3px]" aria-hidden />}
        {a.say}
      </p>
      {stage === 'proposal' && a.proposal && (
        <p className="mt-1.5 inline-flex items-center gap-1.5 text-[12px] font-semibold text-faint">
          {asking ? <LockKeyhole className="h-3.5 w-3.5" aria-hidden /> : <ShieldCheck className="h-3.5 w-3.5" aria-hidden />}
          {asking ? 'Changes money records: needs your password again.' : 'Nothing changes until you say yes.'}
        </p>
      )}
      {asking && latest && (
        <form onSubmit={submit} className="mt-2 flex items-center gap-2">
          <label className="sr-only" htmlFor="mango-stepup">
            Your password
          </label>
          <input
            id="mango-stepup"
            type="password"
            autoComplete="current-password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            placeholder="Your password"
            className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 text-[14px] outline-none focus:border-accent focus:ring-4 focus:ring-[var(--ring)]"
          />
          <button type="submit" disabled={!pw} className="h-10 shrink-0 rounded-xl bg-accent px-3.5 text-[13px] font-bold text-accent-fg disabled:opacity-50">
            {a.proposal?.action || 'Confirm'}
          </button>
        </form>
      )}
      {error && <p role="alert" className="mt-1.5 text-[12.5px] font-semibold text-bad">{error}</p>}
      {a.more && (stage === 'answer' || stage === 'done') && (
        <Link to={a.more.to} onClick={onNavigate} className="mt-2 inline-flex items-center gap-1 text-[13px] font-bold text-accent hover:underline">
          {a.more.label} <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      )}
    </div>
  )
}
