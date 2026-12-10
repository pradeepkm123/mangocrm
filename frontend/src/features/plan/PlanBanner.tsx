import { useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Clock, Gift, Lock } from 'lucide-react'
import { cn, ymd } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { fmtDay } from './plan'

const SOON_DAYS = 4

/**
 * For organization admins: a strip while on trial or after the plan ended, and a once-a-day
 * reminder when the trial or paid period ends within a few days.
 */
export function PlanBanner() {
  const profile = useAuth((s) => s.profile)
  const s = profile?.subscription
  // Only while the platform sells plans: with plans & billing off nothing ends, so nothing to renew.
  const admin = !!profile?.permissions.includes('settings.manage') && profile.platformRole !== 'superadmin' && profile.plans !== false
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [soon, setSoon] = useState(false)

  const ending = !!s && (s.kind === 'trial' || s.kind === 'paid') && s.daysLeft != null && s.daysLeft >= 0 && s.daysLeft <= SOON_DAYS
  useEffect(() => {
    if (!admin || !ending) return
    const key = `plan:soon:${ymd()}`
    try {
      if (localStorage.getItem(key)) return
      localStorage.setItem(key, '1')
    } catch { /* private mode */ }
    const t = setTimeout(() => setSoon(true), 1200)
    return () => clearTimeout(t)
  }, [admin, ending])

  if (!admin || !s || pathname.startsWith('/plan')) return null
  const renew = () => { setSoon(false); navigate('/plan?renew=1') }
  const what = s.kind === 'trial' ? 'Free trial' : 'Your plan'

  let strip = null
  if (s.kind === 'free' && s.expired) {
    strip = (
      <Strip tone="bad" icon={<Lock className="h-4 w-4" />} action={<Button size="sm" onClick={renew}>Renew plan</Button>}>
        <b>{s.was === 'paid' ? 'Your plan has ended.' : 'Your free trial has ended.'}</b> Leads, service, billing and field sales are locked — your data is safe. Attendance stays free for {s.seats} users.
      </Strip>
    )
  } else if (s.kind === 'trial' && s.daysLeft != null && s.daysLeft <= 30) {
    strip = (
      <Strip tone="accent" icon={<Gift className="h-4 w-4" />} action={<Link to="/plan?renew=1" className="text-[13px] font-bold text-accent hover:underline">Choose plan</Link>}>
        <b>Free trial</b> — everything is on · <b>{s.daysLeft ? `${s.daysLeft} day${s.daysLeft === 1 ? '' : 's'} left` : 'last day today'}</b>
      </Strip>
    )
  }

  return (
    <>
      {strip}
      <Dialog open={soon} onOpenChange={setSoon} title={`${what} ends ${s.daysLeft === 0 ? 'today' : `in ${s.daysLeft} day${s.daysLeft === 1 ? '' : 's'}`}`} footer={<><Button variant="ghost" onClick={() => setSoon(false)}>Later</Button><Button onClick={renew}>{s.kind === 'trial' ? 'Choose plan' : 'Renew now'}</Button></>}>
        <div className="flex gap-3">
          <Clock className="mt-0.5 h-6 w-6 shrink-0 text-warn" />
          <p className="text-[13.5px]">{s.kind === 'trial' ? 'Choose a plan to keep using leads, billing, service and field sales.' : 'Renew now so your team keeps working without a break.'} It ends on <b>{fmtDay(s.until)}</b>. Your data is always safe.</p>
        </div>
      </Dialog>
    </>
  )
}

function Strip({ tone, icon, action, children }: { tone: 'bad' | 'accent'; icon: ReactNode; action: ReactNode; children: ReactNode }) {
  return (
    <div role="status" className={cn('no-print mb-3 mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border px-4 py-2.5 text-[13px]', tone === 'bad' ? 'border-bad/30 bg-bad-d' : 'border-accent/25 bg-tint')}>
      <span className={tone === 'bad' ? 'text-bad' : 'text-accent'}>{icon}</span>
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  )
}
