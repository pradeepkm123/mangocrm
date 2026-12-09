import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

const TONE = { accent: 'bg-tint text-accent', ok: 'bg-ok-d text-ok', bad: 'bg-bad-d text-bad', warn: 'bg-warn-d text-warn', info: 'bg-info-d text-info' } as const
type ToneKey = keyof typeof TONE

/** One figure: an icon, a label, the number and a line under it. */
export function Tile({ icon, label, value, sub, tone = 'accent', testId }: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode; tone?: ToneKey; testId?: string }) {
  return (
    <div className="min-w-0 rounded-[22px] border border-card-line bg-surface p-4 shadow-panel print:shadow-none" data-testid={testId}>
      <div className="flex items-center gap-2.5">
        <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-xl print:hidden', TONE[tone])} aria-hidden>{icon}</span>
        <span className="truncate text-[12px] font-bold text-dim">{label}</span>
      </div>
      <b className="mt-3 block truncate text-[24px] font-extrabold leading-none tracking-tight tabular-nums">{value}</b>
      {sub != null && <span className="mt-1.5 block truncate text-[12px] text-faint">{sub}</span>}
    </div>
  )
}

/** A titled block of the person view with its own small table. */
export function Section({ title, count, children, empty }: { title: string; count: number; children: ReactNode; empty: string }) {
  return (
    <section className="rounded-panel border border-card-line bg-surface shadow-panel print:break-inside-avoid print:shadow-none" aria-label={title}>
      <h3 className="px-5 pt-5 text-[16px] font-extrabold tracking-tight md:px-6">{title} · {count}</h3>
      {count ? <div className="overflow-x-auto px-5 pb-4 pt-2 md:px-6">{children}</div> : <p className="px-5 pb-5 pt-2 text-[13px] text-faint md:px-6">{empty}</p>}
    </section>
  )
}
