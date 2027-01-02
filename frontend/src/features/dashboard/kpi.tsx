import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { cn } from '@/lib/utils'

export type KpiTone = 'accent' | 'ok' | 'bad' | 'warn' | 'info'

/** One figure on the dashboard: an icon, a label, the value and a line under it; it opens its page. */
export function Kpi({ icon, label, value, sub, tone = 'accent', to }: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode; tone?: KpiTone; to?: string }) {
  const navigate = useNavigate()
  const toneCls = { accent: 'bg-tint text-accent', ok: 'bg-ok-d text-ok', bad: 'bg-bad-d text-bad', warn: 'bg-warn-d text-warn', info: 'bg-info-d text-info' }[tone]
  return (
    <button
      type="button"
      onClick={() => to && navigate(to)}
      className={cn('w-full rounded-[22px] border border-card-line bg-surface p-4 text-left shadow-panel transition md:p-5', to ? 'cursor-pointer hover:-translate-y-0.5 hover:shadow-pop' : 'cursor-default')}
    >
      <div className="flex items-center gap-2.5">
        <span className={cn('grid h-10 w-10 place-items-center rounded-2xl', toneCls)}>{icon}</span>
        <span className="text-[12px] font-bold text-dim">{label}</span>
      </div>
      <div className="mt-2.5 text-[26px] font-extrabold leading-none tracking-tight">{value}</div>
      {sub && <div className="mt-1.5 text-xs text-faint">{sub}</div>}
    </button>
  )
}
