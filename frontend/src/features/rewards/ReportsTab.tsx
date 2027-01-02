import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { useCan } from '@/store/auth'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'

type Def = { key: string; title: string; group: string }

/** What each rewards report is for, in a line (the numbers are in the report itself). */
const ABOUT: Record<string, string> = {
  points_tx: 'Every points entry of every partner, one line each: earned, taken back, redeemed, by hand with its reason.',
  liability: 'The points partners hold now (available, waiting, reserved), by partner and by kind, in rupees once a point has a value.',
  points_expiry: 'When each partner’s points lapse (if you set that in Settings), and the points that expired in a period.',
  reward_cost: 'What the programme costs in a period: points given and redeemed, coupon discounts and the gifts sent.',
  campaign_perf: 'For each campaign: the partners it reached, the units and purchases it applied to, and the points it gave.',
  loyalty: 'Points earned, taken back, held and redeemed by each partner, with the balance.',
  distributor_rewards: 'The same, for distributors only.',
  dealer_rewards: 'The same, for dealers only.',
  gifts: 'Gift orders in a period, redeemed with points or given directly, with their state, and the gift stock.',
  coupons: 'Each coupon: how often it was used, by whom, and the discount it gave.',
  coupon_reimb: 'What the company owes each distributor for the coupons it funds on their sales, less returns, and whether it is settled.',
  targets: 'Sales targets in a period: what is done so far or what it came to, and the reward.',
  reward_fraud: 'Patterns worth a second look: a shared delivery address, many gift requests in a day, points taken back again and again, large adjustments by hand.',
}
const ORDER = ['points_tx', 'liability', 'points_expiry', 'reward_cost', 'campaign_perf', 'loyalty', 'distributor_rewards', 'dealer_rewards', 'gifts', 'coupons', 'coupon_reimb', 'targets', 'reward_fraud']
/** A report this tab does not know yet (one added later) goes last, never first. */
const rank = (key: string) => { const i = ORDER.indexOf(key); return i < 0 ? ORDER.length : i }

/**
 * Reports: the rewards reports of the Reports centre, each opening there with its filters, printing and
 * CSV or Excel file. This tab only lists them; it keeps no figures of its own, so a number is the same here,
 * in the Overview and in the ledger.
 */
export default function ReportsTab() {
  const can = useCan()
  const list = useQuery({ queryKey: ['network-reports'], queryFn: () => get<Def[]>('/network-reports'), enabled: can('reports.view') })
  if (!can('reports.view')) return <Panel><Empty title="Reports are not part of your role">Ask the Super Admin for the right to view reports to open the rewards reports.</Empty></Panel>
  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />
  if (!list.data) return <Panel><SkeletonRows rows={4} /></Panel>
  const mine = list.data.filter((d) => d.group === 'Rewards').sort((a, b) => rank(a.key) - rank(b.key))
  return (
    <Panel title="Rewards reports" actions={<Link to="/network-reports" className="text-xs font-bold text-accent hover:underline">Open the Reports centre</Link>}>
      {!mine.length ? <Empty title="No rewards reports for your role">The reports open in the Reports centre.</Empty> : (
        <ul className="grid gap-2.5 md:grid-cols-2" data-testid="rewards-report-links">
          {mine.map((d) => (
            <li key={d.key}>
              <Link to={`/network-reports?r=${d.key}`} className="group flex min-h-11 items-start gap-3 rounded-2xl border border-line bg-surface px-4 py-3 transition hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                <span className="min-w-0 flex-1">
                  <b className="block text-[14px]">{d.title}</b>
                  {ABOUT[d.key] && <span className="mt-0.5 block text-[12.5px] leading-snug text-dim">{ABOUT[d.key]}</span>}
                </span>
                <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
