import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** A full-width block of the To-do page: heading on the left, a quiet note (or link) on the right. */
export function TodoSection({ id, title, aside, tone, children }: { id: string; title: ReactNode; aside?: ReactNode; tone?: 'bad'; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-24">
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-1">
        <h2 id={`${id}-title`} className={cn('text-[17px] font-extrabold tracking-tight', tone === 'bad' && 'text-bad')}>
          {title}
        </h2>
        {aside && <div className="text-xs text-faint">{aside}</div>}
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
