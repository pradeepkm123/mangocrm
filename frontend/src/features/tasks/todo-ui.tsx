import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * A block of the To-do page: a glass panel with the heading, an optional count and a quiet note (or link)
 * on the right. Rows inside are grouped in one panel instead of each being its own wide card.
 */
export function TodoSection({ id, title, aside, tone, count, children }: { id: string; title: ReactNode; aside?: ReactNode; tone?: 'bad'; count?: number; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-28 rounded-[26px] border border-card-line bg-surface p-3 shadow-panel sm:p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-1.5 pt-0.5">
        <h2 id={`${id}-title`} className={cn('flex items-center gap-2 text-[16px] font-extrabold tracking-tight', tone === 'bad' && 'text-bad')}>
          {title}
          {!!count && (
            <span aria-hidden className={cn('grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-[11px] font-extrabold tabular-nums', tone === 'bad' ? 'bg-bad-d text-bad' : 'bg-tint text-accent')}>
              {count}
            </span>
          )}
        </h2>
        {aside && <div className="text-xs font-semibold text-faint">{aside}</div>}
      </div>
      {children}
    </section>
  )
}

/** Dashed placeholder for an empty section, with an optional action button (or the whole box as one). */
export function EmptyRow({ icon, title, hint, action, onClick }: { icon: ReactNode; title: string; hint?: ReactNode; action?: ReactNode; onClick?: () => void }) {
  const body = (
    <>
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-surface text-accent shadow-panel">{icon}</span>
      <span className="min-w-0 flex-1">
        <b className="block text-[13.5px]">{title}</b>
        {hint && <span className="block text-[12.5px] text-dim">{hint}</span>}
      </span>
    </>
  )
  const cls = 'dash-box flex w-full flex-wrap items-center gap-3 rounded-[20px] px-4 py-3.5 text-left sm:flex-nowrap'
  if (onClick)
    return (
      <button type="button" onClick={onClick} className={cn(cls, 'transition hover:border-accent/60')}>
        {body}
      </button>
    )
  return (
    <div className={cls}>
      {body}
      {action && <div className="ml-auto shrink-0">{action}</div>}
    </div>
  )
}
