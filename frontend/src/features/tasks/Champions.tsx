import { useEffect, useRef, useState, type ComponentType } from 'react'
import * as D from '@radix-ui/react-dialog'
import { useQuery } from '@tanstack/react-query'
import { Gem, IndianRupee, MapPin, Medal, MessagesSquare, PartyPopper, PhoneCall, Sparkles, Target, Trophy, Wrench, X } from 'lucide-react'
import { get } from '@/lib/api'
import { cn, inr } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { Avatar, ErrorState, Skeleton } from '@/components/ui/misc'

export type ChampionsPeriod = 'yesterday' | 'month' | 'last_month'
type Tier = 'platinum' | 'gold' | 'silver'
type CategoryKey = 'money' | 'services' | 'leads' | 'calls' | 'followups' | 'visits'
type Row = { rank: number; tier: Tier; user: { id: string; name: string; role: string; photoUrl?: string | null }; value: number | null; you: boolean }
type Category = { key: CategoryKey; title: string; audience: string; unit: 'paise' | 'count'; noun: { one: string; many: string }; valuesHidden: boolean; rows: Row[]; more: number }
export type Champions = {
  period: ChampionsPeriod
  label: string
  from: string
  to: string
  today: string
  categories: Category[]
  me: { rank: number; tier: Tier; category: CategoryKey; title: string } | null
  empty: boolean
}

export const championsKey = (period: ChampionsPeriod) => ['champions', period] as const
export const useChampions = (period: ChampionsPeriod, enabled = true) =>
  useQuery({ queryKey: championsKey(period), queryFn: () => get<Champions>(`/champions?period=${period}`), enabled, staleTime: 5 * 60_000 })

const PERIODS: { value: ChampionsPeriod; label: string; title: string; none: string }[] = [
  { value: 'yesterday', label: 'Yesterday', title: 'Yesterday’s champions', none: 'yesterday' },
  { value: 'month', label: 'This month', title: 'This month’s champions', none: 'this month so far' },
  { value: 'last_month', label: 'Last month', title: 'Last month’s champions', none: 'last month' },
]

const TIER: Record<Tier, { label: string; place: string; icon: ComponentType<{ className?: string }>; mark: string; row: string }> = {
  platinum: { label: 'Platinum', place: '1st', icon: Gem, mark: 'bg-tint text-accent', row: 'bg-[color-mix(in_srgb,var(--accent)_7%,var(--surface))]' },
  gold: { label: 'Gold', place: '2nd', icon: Medal, mark: 'bg-warn-d text-warn', row: 'bg-[color-mix(in_srgb,var(--warn)_8%,var(--surface))]' },
  silver: { label: 'Silver', place: '3rd', icon: Medal, mark: 'bg-s2 text-dim', row: 'bg-s2' },
}

const ICON: Record<CategoryKey, ComponentType<{ className?: string }>> = {
  money: IndianRupee,
  services: Wrench,
  leads: Target,
  calls: PhoneCall,
  followups: MessagesSquare,
  visits: MapPin,
}
/** What each category counts, for the legend line. */
const COUNTS: Record<CategoryKey, string> = {
  money: 'money collected',
  services: 'jobs done',
  leads: 'leads added',
  calls: 'calls made & answered',
  followups: 'lead notes, calls & new follow-up dates',
  visits: 'site visits completed',
}

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

function TierMark({ tier, className }: { tier: Tier; className?: string }) {
  const t = TIER[tier]
  const Icon = t.icon
  return (
    <span className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-full', t.mark, className)} title={`${t.label} = ${t.place}`}>
      <Icon className="h-3.5 w-3.5" />
      <span className="sr-only">{t.label}</span>
    </span>
  )
}

const valueText = (c: Category, v: number | null) => (v == null ? '' : c.unit === 'paise' ? inr(v) : `${v} ${v === 1 ? c.noun.one : c.noun.many}`)

function CategoryCard({ c }: { c: Category }) {
  const Icon = ICON[c.key]
  return (
    <section className="flex min-w-0 flex-col rounded-[22px] border border-line bg-surface p-3.5" aria-label={c.title}>
      <div className="flex items-start gap-2.5 px-0.5">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-tint text-accent">
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0">
          <h3 className="text-[14.5px] font-extrabold leading-tight tracking-tight">{c.title}</h3>
          <p className="mt-0.5 text-xs text-faint">{c.audience}{c.valuesHidden && c.rows.length > 0 ? ' · amounts hidden' : ''}</p>
        </div>
      </div>
      {c.rows.length === 0 ? (
        <p className="mt-3 rounded-2xl bg-s2 px-3 py-4 text-center text-xs text-faint">Nobody yet</p>
      ) : (
        <ol className="mt-3 space-y-1.5">
          {c.rows.map((r) => (
            <li key={r.user.id} className={cn('flex items-center gap-2.5 rounded-2xl px-2.5 py-2', TIER[r.tier].row, r.you && 'ring-2 ring-accent')}>
              <TierMark tier={r.tier} />
              <Avatar name={r.user.name} src={r.user.photoUrl} size="sm" className="h-8 w-8" />
              <div className="min-w-0 flex-1">
                <b className="block truncate text-[13px] leading-tight">
                  {r.user.name}
                  {r.you && <span className="font-semibold text-accent"> (you)</span>}
                </b>
                <span className="block truncate text-[11.5px] text-dim">{[TIER[r.tier].label, r.user.role].filter(Boolean).join(' · ')}</span>
              </div>
              {r.value != null && <b className="shrink-0 text-right text-[13px] tabular-nums">{valueText(c, r.value)}</b>}
            </li>
          ))}
        </ol>
      )}
      {c.more > 0 && <p className="mt-2 px-1 text-[11.5px] text-faint">+{c.more} more sharing these places</p>}
    </section>
  )
}

/** Gentle sparkles around the trophy; still when the person prefers reduced motion. */
function Celebration() {
  const spots = [
    'left-[18%] top-3 text-accent',
    'right-[20%] top-5 text-warn',
    'left-[30%] top-14 text-info',
    'right-[30%] top-16 text-accent',
  ]
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-28">
      {spots.map((s, i) => (
        <Sparkles key={s} className={cn('absolute h-4 w-4 opacity-70 motion-safe:animate-pulse', s)} style={{ animationDelay: `${i * 300}ms` }} />
      ))}
    </div>
  )
}

/**
 * Champions: who collected the most, finished the most jobs, added the most leads, made the most
 * calls and lead follow-ups, and completed the most site visits — yesterday, this month or last
 * month. Places 1 / 2 / 3 are Platinum / Gold / Silver; the viewer's own row is ringed and a banner
 * congratulates them on their best place. Every figure comes from GET /champions.
 */
export function ChampionsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [period, setPeriod] = useState<ChampionsPeriod>('yesterday')
  const me = useAuth((s) => s.profile?.user)
  const q = useChampions(period, open)
  useEffect(() => {
    if (open) setPeriod('yesterday')
  }, [open])
  const p = PERIODS.find((x) => x.value === period)!
  const d = q.data
  const first = me?.name.split(' ')[0]
  const box = useRef<HTMLDivElement>(null)
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-[rgba(23,23,60,0.35)] backdrop-blur-[3px] data-[state=open]:animate-in" />
        <D.Content
          ref={box}
          // Focus the dialog itself (not the close button) so the board opens without a focus ring.
          onOpenAutoFocus={(e) => { e.preventDefault(); box.current?.focus() }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[calc(100vw-24px)] max-w-5xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[28px] border border-card-line bg-surface shadow-pop outline-none">
          <D.Close className="absolute right-3 top-3 z-10 rounded-lg p-1.5 text-faint hover:bg-hover hover:text-fg" aria-label="Close">
            <X className="h-5 w-5" />
          </D.Close>
          <div className="relative min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-6 md:px-7">
            {d && !d.empty && <Celebration />}
            <div className="relative text-center">
              <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-tint text-accent">
                <Trophy className="h-7 w-7" />
              </span>
              <div className="kick mt-3 uppercase tracking-[0.16em] text-accent">{d?.period === period ? d.label : ' '}</div>
              <D.Title className="mt-1 text-[22px] font-extrabold tracking-tight md:text-2xl">{p.title}</D.Title>
              <D.Description className="sr-only">Who did the most {p.none}: money collected, jobs done, leads added, calls, lead follow-ups and site visits.</D.Description>
              <Segmented className="mt-4" value={period} onChange={setPeriod} options={PERIODS.map((x) => ({ value: x.value, label: x.label }))} />
            </div>

            {q.error ? (
              <div className="mt-5"><ErrorState error={q.error} onRetry={q.refetch} /></div>
            ) : !d ? (
              <div className="mt-5 grid gap-3 md:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading">
                {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-40 rounded-[22px]" />)}
              </div>
            ) : d.empty ? (
              <div className="mt-6 flex flex-col items-center rounded-[22px] bg-s2 px-6 py-10 text-center">
                <Trophy className="h-7 w-7 text-faint" />
                <p className="mt-2 font-extrabold">No champions {p.none}</p>
                <p className="mt-1 max-w-sm text-[13px] text-dim">Nobody has recorded {list(d.categories.map((c) => COUNTS[c.key]))} for this period yet.</p>
              </div>
            ) : (
              <>
                {d.me && (
                  <p className="mt-5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-2xl bg-tint px-4 py-2.5 text-center text-[13.5px]" role="status">
                    <PartyPopper className="h-4 w-4 text-accent" aria-hidden />
                    <b>Congratulations{first ? `, ${first}` : ''}!</b>
                    <span className="inline-flex items-center gap-1.5 text-dim">
                      <TierMark tier={d.me.tier} className="h-6 w-6" />
                      {TIER[d.me.tier].label} — {d.me.title}
                    </span>
                  </p>
                )}
                <div className="mt-4 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {d.categories.map((c) => <CategoryCard key={c.key} c={c} />)}
                </div>
              </>
            )}
            {d && (
              <p className="mt-4 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-center text-xs text-faint">
                {(['platinum', 'gold', 'silver'] as Tier[]).map((t) => (
                  <span key={t} className="inline-flex items-center gap-1">
                    <TierMark tier={t} className="h-5 w-5 [&>svg]:h-3 [&>svg]:w-3" />
                    {TIER[t].label} = {TIER[t].place} ·
                  </span>
                ))}
                <span>a tie shares the place · counts {list(d.categories.map((c) => COUNTS[c.key]))}</span>
              </p>
            )}
          </div>
          <div className="border-t border-line px-4 py-3 md:px-7">
            <Button size="lg" className="w-full" onClick={() => onOpenChange(false)}>
              Great!
            </Button>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

/** "Champions" chip at the top of the To-do page. */
export function ChampionsChip({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-xs font-bold shadow-panel transition hover:border-accent/40 hover:text-accent"
    >
      <Trophy className="h-3.5 w-3.5 text-accent" /> Champions
    </button>
  )
}

/**
 * Opens the champions once a day per person (remembered in this browser) when yesterday has
 * anyone on the board. `enabled` lets the page hold it back while another dialog is opening.
 */
export function useChampionsOnceADay(onOpen: () => void, enabled = true) {
  const userId = useAuth((s) => s.profile?.user.id)
  const q = useChampions('yesterday', enabled && !!userId)
  useEffect(() => {
    if (!enabled || !userId || !q.data || q.data.empty) return
    const key = `champions:seen:${userId}`
    if (localStorage.getItem(key) === q.data.today) return
    localStorage.setItem(key, q.data.today)
    onOpen()
  }, [enabled, userId, q.data]) // eslint-disable-line react-hooks/exhaustive-deps
}
