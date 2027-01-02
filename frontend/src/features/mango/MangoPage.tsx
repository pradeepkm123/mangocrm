import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bot, Check, LockKeyhole, PauseCircle, X } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { ago, cn, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Input, Segmented, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { Tabs } from '../hr/ui'
import { errMsg } from '../shared'
import type { MangoInfo } from '../help/skills'
import { AGENT_LABEL, KIND, STATUS, skillLabel } from './labels'
import { RECORD_PATH, type ActionsPage, type ApprovalRow, type ApprovalsPage } from './api'
import { UsageTab } from './UsageTab'
import { CentreTab } from './CentreTab'
import { RulesTab } from './RulesTab'
import { TargetsTab } from './TargetsTab'
import { KnowledgeTab } from './KnowledgeTab'
import { ForecastsTab, ImprovementsTab } from './ForecastsTab'

type Tab = 'approvals' | 'activity' | 'targets' | 'knowledge' | 'forecasts' | 'improvements' | 'centre' | 'rules' | 'usage'
const EVERYONE: Tab[] = ['activity', 'targets', 'knowledge', 'forecasts']
const MANAGERS_ONLY: Tab[] = ['centre', 'rules', 'usage']
const toneText = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad' } as const

/**
 * Mango AI: the actions waiting for a person's approval, and everything Mango did, with the reason.
 * People who manage settings see the whole company's; everyone else their own requests and activity.
 */
export default function MangoPage() {
  const [params, setParams] = useSearchParams()
  const can = useCan()
  const asked = params.get('tab')
  const improves = can('settings.manage') || can('reports.view')
  const tab: Tab = EVERYONE.includes(asked as Tab) ? (asked as Tab) : asked === 'improvements' && improves ? 'improvements' : MANAGERS_ONLY.includes(asked as Tab) && can('settings.manage') ? (asked as Tab) : 'approvals'
  const info = useQuery({ queryKey: ['assist', 'mango'], queryFn: () => get<MangoInfo>('/assist/mango'), staleTime: 60_000 })
  const waiting = useQuery({ queryKey: ['mango', 'approvals', 'pending'], queryFn: () => get<ApprovalsPage>('/assist/approvals?status=pending') })
  const setTab = (t: Tab) => setParams((p) => { p.set('tab', t); p.delete('id'); return p }, { replace: true })
  const mineToDecide = waiting.data?.waitingForMe || 0
  return (
    <div className="page-in">
      <PageHeader
        kicker="Assistant"
        title="Mango AI"
        subtitle={can('settings.manage') ? 'Actions waiting for approval, everything Mango did for the company with the reason, targets, company documents, forecasts, improvements, its rules and the Command Centre' : 'Your approval requests, what Mango did for you, targets, company documents and forecasts'}
      />
      {info.data?.settings.paused && (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-warn/40 bg-warn-d px-4 py-3 text-[13px]">
          <PauseCircle className="h-5 w-5 shrink-0 text-warn" aria-hidden />
          <p className="min-w-0 flex-1 font-semibold">Mango is paused: it answers how-to questions only, does nothing by itself, and nothing can be approved.</p>
          {can('settings.manage') && (
            <Link to="/settings#mango-ai" className="text-[13px] font-bold text-accent hover:underline">
              Settings → Mango AI
            </Link>
          )}
        </div>
      )}
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        items={[
          { value: 'approvals', label: <>Approvals{mineToDecide ? <Badge tone="warn" className="ml-1">{mineToDecide}</Badge> : null}</> },
          { value: 'activity', label: 'Activity' },
          { value: 'targets', label: 'Targets' },
          { value: 'knowledge', label: 'Knowledge' },
          { value: 'forecasts', label: 'Forecasts' },
          ...(improves ? [{ value: 'improvements' as const, label: 'Improvements' }] : []),
          ...(can('settings.manage')
            ? [
                { value: 'centre' as const, label: 'Command Centre' },
                { value: 'rules' as const, label: 'Rules' },
                { value: 'usage' as const, label: 'Usage & cost' },
              ]
            : []),
        ]}
      />
      {tab === 'approvals' ? (
        <ApprovalsTab focus={params.get('id')} />
      ) : tab === 'targets' ? (
        <TargetsTab focus={params.get('id')} />
      ) : tab === 'knowledge' ? (
        <KnowledgeTab focus={params.get('id')} />
      ) : tab === 'forecasts' ? (
        <ForecastsTab />
      ) : tab === 'improvements' ? (
        <ImprovementsTab focus={params.get('id')} />
      ) : tab === 'centre' ? (
        <CentreTab onTab={setTab} />
      ) : tab === 'rules' ? (
        <RulesTab />
      ) : tab === 'usage' ? (
        <UsageTab />
      ) : (
        <ActivityTab />
      )}
    </div>
  )
}

const FILTERS = [
  { value: 'pending', label: 'Waiting' },
  { value: 'done', label: 'Done' },
  { value: 'rejected', label: 'Not approved' },
  { value: 'expired', label: 'Expired' },
  { value: 'all', label: 'All' },
] as const
type Filter = (typeof FILTERS)[number]['value']

function ApprovalsTab({ focus }: { focus: string | null }) {
  const [status, setStatus] = useState<Filter>('pending')
  const list = useQuery({ queryKey: ['mango', 'approvals', status], queryFn: () => get<ApprovalsPage>(`/assist/approvals?status=${status}`) })
  return (
    <Panel>
      <div className="mb-3 overflow-x-auto">
        <Segmented<Filter> value={status} onChange={setStatus} options={FILTERS.map((f) => ({ ...f }))} label="Show" className="whitespace-nowrap" />
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : list.isLoading ? (
        <SkeletonRows rows={3} />
      ) : !list.data?.items.length ? (
        <Empty title={status === 'pending' ? 'Nothing is waiting for approval' : 'No requests here'} icon={<Bot className="h-6 w-6" />}>
          {status === 'pending' ? 'When Mango may not do an action by itself, it waits here for someone allowed to approve it.' : undefined}
        </Empty>
      ) : (
        <ul className="grid gap-3">
          {list.data.items.map((r) => (
            <ApprovalCard key={r.id} r={r} focused={r.id === focus} />
          ))}
        </ul>
      )}
    </Panel>
  )
}

function ApprovalCard({ r, focused }: { r: ApprovalRow; focused: boolean }) {
  const qc = useQueryClient()
  const [pw, setPw] = useState('')
  const [note, setNote] = useState('')
  const [why, setWhy] = useState(false)
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['mango'] })
    void qc.invalidateQueries({ queryKey: ['notifications'] })
  }
  const approve = useMutation({
    mutationFn: async () => {
      const stepUp = r.needsPassword ? (await post<{ token: string }>('/assist/step-up', { password: pw })).token : undefined
      return post<{ answer: { say?: string } }>(`/assist/approvals/${r.id}/approve`, { ...(stepUp ? { stepUp } : {}), ...(note.trim() ? { note: note.trim() } : {}) })
    },
    onSuccess: (d) => {
      setPw('')
      toast.success('Approved and done', { description: d.answer?.say })
      refresh()
      // Whatever it changed shows fresh on the pages.
      void qc.invalidateQueries()
    },
    onError: (e) => {
      setPw('')
      errMsg(e)
      refresh()
    },
  })
  const reject = useMutation({
    mutationFn: () => post(`/assist/approvals/${r.id}/reject`, note.trim() ? { note: note.trim() } : {}),
    onSuccess: () => {
      toast.success(r.mine ? 'Request withdrawn' : 'Not approved')
      refresh()
    },
    onError: (e) => {
      errMsg(e)
      refresh()
    },
  })
  const st = STATUS[r.status]
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (r.needsPassword && !pw) return
    approve.mutate()
  }
  const who = r.source === 'person' ? r.requestedByName || 'Someone' : r.source === 'rule' ? 'A Mango rule' : 'Mango'
  return (
    <li className={cn('rounded-2xl border bg-surface p-4', focused ? 'border-accent ring-4 ring-[var(--ring)]' : 'border-line')}>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[14.5px] font-extrabold">{r.title}</p>
          <p className="text-[12px] text-faint">
            {who} asked {ago(r.createdAt)} · {AGENT_LABEL[r.agent] || r.agent} · level {r.level}
            {r.status === 'pending' && <> · expires {fmtDateTime(r.expiresAt)}</>}
          </p>
        </div>
        <Badge tone={st.tone}>{st.label}</Badge>
      </div>
      {r.stats.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {r.stats.map((s) => (
            <div key={s.label} className="min-w-0 rounded-xl border border-line bg-s2/40 px-2.5 py-2">
              <dt className="truncate text-[11.5px] font-bold text-dim">{s.label}</dt>
              <dd className={cn('break-words text-[14px] font-extrabold', s.tone && s.tone in toneText && toneText[s.tone as keyof typeof toneText])}>{s.value}</dd>
              {s.note && <dd className="truncate text-[11.5px] text-faint">{s.note}</dd>}
            </div>
          ))}
        </dl>
      )}
      {r.say && r.status === 'pending' && <p className="mt-2 whitespace-pre-line text-[13px] text-dim">{r.say}</p>}
      {r.reason && (
        <p className="mt-1.5 text-[12.5px] text-dim">
          {/* What a person said is quoted; a rule's or agent's own reason is not. */}
          {r.source === 'person' ? (
            <>
              <b className="text-fg">Asked:</b> “{r.reason}”
            </>
          ) : (
            <>
              <b className="text-fg">Why:</b> {r.reason}
            </>
          )}
        </p>
      )}
      {r.records.length > 0 && (
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[12.5px]">
          <b className="text-fg">About:</b>
          {r.records.map((x) => {
            const to = x.open === false ? undefined : RECORD_PATH[x.entity]?.(x.id)
            return to ? (
              <Link key={`${x.entity}-${x.id}`} to={to} className="font-semibold text-accent hover:underline">
                {x.label || x.entity}
              </Link>
            ) : (
              <span key={`${x.entity}-${x.id}`} className="text-dim">
                {x.label || x.entity}
              </span>
            )
          })}
        </p>
      )}
      {r.status !== 'pending' && (r.decidedByName || r.result || r.error || r.note) && (
        <p className={cn('mt-2 text-[12.5px]', r.status === 'failed' ? 'text-bad' : 'text-dim')}>
          {r.decidedByName && <>{r.status === 'rejected' ? 'Decided' : 'Approved'} by <b className="text-fg">{r.decidedByName}</b>{r.decidedAt ? `, ${fmtDateTime(r.decidedAt)}` : ''}. </>}
          {r.note && <>“{r.note}” </>}
          {r.status === 'failed' ? r.error : r.result}
        </p>
      )}
      {r.canDecide && (
        <form onSubmit={submit} className="mt-3 grid gap-2">
          {why ? (
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Why (optional, the person who asked sees it)" aria-label="Note for the person who asked" />
          ) : (
            <button type="button" onClick={() => setWhy(true)} className="justify-self-start text-[12.5px] font-bold text-accent hover:underline">
              Add a note
            </button>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {r.needsPassword && (
              <>
                <label className="sr-only" htmlFor={`pw-${r.id}`}>
                  Your password
                </label>
                <Input id={`pw-${r.id}`} type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Your password" className="w-auto min-w-0 flex-1 sm:max-w-xs" />
              </>
            )}
            <Button type="submit" size="sm" loading={approve.isPending} disabled={r.needsPassword && !pw}>
              {r.needsPassword ? <LockKeyhole className="h-4 w-4" /> : <Check className="h-4 w-4" />} {r.action || 'Approve'}
            </Button>
            <Button size="sm" variant="secondary" loading={reject.isPending} onClick={() => reject.mutate()}>
              <X className="h-4 w-4" /> Don’t approve
            </Button>
          </div>
          {r.needsPassword && <p className="text-[12px] text-faint">This changes money records, so it needs your password again.</p>}
        </form>
      )}
      {r.canWithdraw && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 text-[12.5px] text-dim">Waiting for someone else to approve it. You’ll get a notification.</p>
          <Button size="sm" variant="ghost" loading={reject.isPending} onClick={() => reject.mutate()}>
            Withdraw
          </Button>
        </div>
      )}
      {r.status === 'pending' && !r.canDecide && !r.canWithdraw && <p className="mt-3 text-[12.5px] text-faint">You may not approve this action yourself.</p>}
    </li>
  )
}

const KINDS = ['action', 'proposal', 'request', 'told', 'refused', 'declined', 'failed', 'read', 'open', 'ask', 'rejected'] as const

function ActivityTab() {
  const [kind, setKind] = useState('')
  const [agent, setAgent] = useState('')
  const q = useInfiniteQuery({
    queryKey: ['mango', 'actions', kind, agent],
    initialPageParam: '',
    queryFn: ({ pageParam }) => get<ActionsPage>(`/assist/actions${qs({ kind, agent, before: pageParam || undefined })}`),
    getNextPageParam: (last) => (last.more ? last.items[last.items.length - 1]?.at : undefined),
  })
  const items = q.data?.pages.flatMap((p) => p.items) || []
  const all = q.data?.pages[0]?.all
  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select className="w-auto" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="What happened">
          <option value="">Everything</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND[k].label}
            </option>
          ))}
        </Select>
        <Select className="w-auto" value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Agent">
          <option value="">All agents</option>
          {Object.entries(AGENT_LABEL).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </Select>
        <p className="ml-auto text-[12px] text-faint">{all ? 'Everyone in the company' : 'Only what Mango did for you'}</p>
      </div>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : q.isLoading ? (
        <SkeletonRows />
      ) : !items.length ? (
        <Empty title="Nothing yet" icon={<Bot className="h-6 w-6" />}>
          What Mango reads, proposes and does is listed here, with what was asked.
        </Empty>
      ) : (
        <>
          <ul className="divide-y divide-line">
            {items.map((a) => {
              const k = KIND[a.kind] || { label: a.kind, tone: 'neutral' as const }
              return (
                <li key={a.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2.5 text-[13px]">
                  <span className="w-36 shrink-0 text-xs text-faint" title={fmtDateTime(a.at)}>
                    {fmtDateTime(a.at)}
                  </span>
                  <Badge tone={k.tone}>{k.label}</Badge>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <b>{a.title && a.title !== a.skill ? a.title : skillLabel(a.skill)}</b>
                    <span className="text-dim"> · {AGENT_LABEL[a.agent || ''] || a.agent}</span>
                    {/* What a person said is quoted; Mango's own reasons (an approval, a rule) are not. */}
                    {a.reason && <span className="block text-[12.5px] text-dim">{a.actor === 'person' && !a.approvalId ? `“${a.reason}”` : a.reason}</span>}
                    {a.error && <span className="block text-[12.5px] text-bad">{a.error}</span>}
                    {a.records.map((r) => {
                      const to = r.open === false ? undefined : RECORD_PATH[r.entity]?.(r.id)
                      return to ? (
                        <Link key={`${r.entity}-${r.id}`} to={to} className="block text-[12.5px] font-semibold text-accent hover:underline">
                          {r.label || r.entity}
                        </Link>
                      ) : (
                        <span key={`${r.entity}-${r.id}`} className="block text-[12.5px] text-dim">
                          {r.label || r.entity}
                        </span>
                      )
                    })}
                  </span>
                  <span className="text-xs font-semibold text-dim">{a.actor === 'person' ? a.userName : a.actor === 'rule' ? 'Mango rule' : 'Mango'}</span>
                </li>
              )
            })}
          </ul>
          {q.hasNextPage && (
            <div className="mt-3 flex justify-center">
              <Button size="sm" variant="secondary" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                Show older
              </Button>
            </div>
          )}
        </>
      )}
    </Panel>
  )
}
