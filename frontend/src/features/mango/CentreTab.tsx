import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { get } from '@/lib/api'
import { cn, fmtDateTime, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { AGENT_LABEL, KIND, LEVEL_LABEL, runStatus, skillLabel } from './labels'

type Tone = 'ok' | 'warn' | 'bad'
type Watch = { key: string; label: string; value: number; amount?: number; note?: string; tone?: Tone; to: string }
type Centre = {
  at: string
  mango: {
    paused: boolean
    maxLevel: number
    agents: { key: string; level: number }[]
    ai: { on: false } | { on: true; provider: string; model: string | null; source: string }
    briefing: { on: boolean; time: string }
  }
  today: { total: number; kinds: Record<string, number>; actors: Record<string, number> }
  latest: { id: string; at: string; actor: string; userName: string | null; kind: string; skill: string | null; title: string | null }[]
  approvals: { pending: number; waitingLong: number; oldestAt: string | null; mineToDecide: number }
  rules: { on: number; total: number; today: Record<string, number>; failedWeek: number; latest: { id: string; rule: string; label: string; status: string; approval: string | null; title: string | null; error: string | null; at: string }[] }
  events: Record<string, number>
  watch: Watch[]
}

const toneText: Record<Tone, string> = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad' }
const n = (x: number) => x.toLocaleString('en-IN')

function Tile({ label, value, note, tone, to }: { label: string; value: string; note?: string; tone?: Tone; to?: string }) {
  const body = (
    <>
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
      <p className={cn('mt-1 text-[20px] font-extrabold tabular-nums', tone && tone !== 'ok' && toneText[tone])}>{value}</p>
      {note && <p className="text-[12px] text-dim">{note}</p>}
    </>
  )
  const cls = 'block min-w-0 rounded-2xl bg-s2 p-3 ring-1 ring-[var(--border)]'
  return to ? (
    <Link to={to} className={cn(cls, 'transition hover:ring-accent/50 focus-visible:outline-2 focus-visible:outline-accent')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  )
}

/**
 * Mango AI → Command Centre (people who manage settings): what Mango may do, what it did today, what
 * waits for a person, what its rules did, and the business figures the rules watch. Every number is
 * counted from the company's records when the page loads (and every minute while it is open).
 */
export function CentreTab({ onTab }: { onTab: (t: 'approvals' | 'activity' | 'rules') => void }) {
  const q = useQuery({ queryKey: ['mango', 'centre'], queryFn: () => get<Centre>('/rules/centre'), refetchInterval: 60_000 })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  const c = q.data
  if (!c) return <Panel><SkeletonRows rows={8} /></Panel>
  const ai = c.mango.ai
  const lower = c.mango.agents.filter((a) => a.level < c.mango.maxLevel)
  const done = (c.today.kinds.action || 0) + (c.today.kinds.told || 0)
  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-5">
        <Tile label="Mango" value={c.mango.paused ? 'Paused' : 'On'} tone={c.mango.paused ? 'warn' : undefined} note={c.mango.paused ? 'How-to answers only' : `Up to level ${LEVEL_LABEL[c.mango.maxLevel] || c.mango.maxLevel}`} to="/settings#mango-ai" />
        <Tile label="AI model" value={ai.on ? ai.provider : 'Not set up'} note={ai.on ? `${ai.model || ''}${ai.source === 'server' ? ' · server' : ''}` : 'Mango uses its own skills'} />
        <Tile label="Mango today" value={n(c.today.total)} note={`${n(done)} done or told · ${n(c.today.kinds.proposal || 0)} proposed`} />
        <Tile label="Waiting for approval" value={n(c.approvals.pending)} tone={c.approvals.waitingLong ? 'warn' : undefined} note={c.approvals.pending ? `${n(c.approvals.mineToDecide)} for you${c.approvals.waitingLong ? ` · ${n(c.approvals.waitingLong)} over a day` : ''}` : 'Nothing waiting'} to="/mango?tab=approvals" />
        <Tile label="Rules on" value={`${c.rules.on} of ${c.rules.total}`} tone={c.rules.failedWeek ? 'bad' : undefined} note={c.rules.failedWeek ? `${n(c.rules.failedWeek)} failed this week` : 'Mango → Rules'} to="/mango?tab=rules" />
      </div>
      {lower.length > 0 && !c.mango.paused && (
        <p className="text-[12.5px] text-dim">
          Lower for some areas: {lower.map((a) => `${AGENT_LABEL[a.key] || a.key} ${a.level}`).join(' · ')}
        </p>
      )}

      <Panel title="What the rules watch" actions={<span className="text-[12px] text-faint">From your records, {fmtDateTime(c.at)}</span>}>
        {c.watch.length ? (
          <div className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-4">
            {c.watch.map((w) => (
              <Tile key={w.key} label={w.label} value={w.amount ? `${n(w.value)} · ${inr(w.amount)}` : n(w.value)} note={w.note} tone={w.tone} to={w.to} />
            ))}
          </div>
        ) : (
          <Empty title="No figures for you here">Business figures appear for the pages you may open (leads, billing, stock, service, to-dos, leave).</Empty>
        )}
      </Panel>

      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <Panel
          className="min-w-0"
          title="Mango’s latest work"
          actions={
            <Button size="sm" variant="secondary" onClick={() => onTab('activity')}>
              All activity
            </Button>
          }
        >
          {c.latest.length ? (
            <ul className="divide-y divide-line">
              {c.latest.map((a) => {
                const k = KIND[a.kind] || { label: a.kind, tone: 'neutral' as const }
                return (
                  <li key={a.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 text-[13px]">
                    <Badge tone={k.tone}>{k.label}</Badge>
                    <span className="min-w-0 flex-1 truncate font-semibold">{a.title && a.title !== a.skill ? a.title : skillLabel(a.skill)}</span>
                    <span className="text-xs text-faint">
                      {a.actor === 'person' ? a.userName : a.actor === 'rule' ? 'Mango rule' : 'Mango'} · {fmtDateTime(a.at)}
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <Empty title="Nothing yet">What Mango reads, proposes and does appears here.</Empty>
          )}
        </Panel>

        <Panel
          className="min-w-0"
          title="Rules lately"
          actions={
            <Button size="sm" variant="secondary" onClick={() => onTab('rules')}>
              Rules
            </Button>
          }
        >
          {c.rules.latest.length ? (
            <ul className="divide-y divide-line">
              {c.rules.latest.map((r) => {
                const s = runStatus(r.status, r.approval)
                return (
                  <li key={r.id} className="py-2 text-[13px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={s.tone}>{s.label}</Badge>
                      <span className="min-w-0 flex-1 truncate font-semibold">{r.title || r.label}</span>
                      <span className="text-xs text-faint">{fmtDateTime(r.at)}</span>
                    </div>
                    <p className="text-[12px] text-dim">
                      {r.label}
                      {r.error && <span className="text-bad"> · {r.error}</span>}
                    </p>
                  </li>
                )
              })}
            </ul>
          ) : (
            <Empty title={c.rules.on ? 'Nothing found yet' : 'No rule is on'}>
              {c.rules.on ? 'What the rules find and do appears here.' : 'Switch rules on in Mango → Rules; they start by telling people and proposing, at the level you set.'}
            </Empty>
          )}
        </Panel>
      </div>

      <p className="flex flex-wrap items-center gap-2 text-[12px] text-faint">
        <span>
          Background events, last 24 hours: {n((c.events.done || 0) + (c.events.pending || 0) + (c.events.failed || 0))}
          {c.events.pending ? ` · ${n(c.events.pending)} waiting` : ''}
          {c.events.failed ? <span className="text-bad"> · {n(c.events.failed)} failed</span> : ''}
        </span>
        <button type="button" onClick={() => void q.refetch()} className="inline-flex items-center gap-1 font-bold text-accent hover:underline" disabled={q.isFetching}>
          <RefreshCw className={cn('h-3.5 w-3.5', q.isFetching && 'animate-spin')} aria-hidden />
          Refresh
        </button>
      </p>
    </div>
  )
}
