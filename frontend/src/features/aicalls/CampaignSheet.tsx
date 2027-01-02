import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Link } from 'react-router-dom'
import { Headphones, Pause, Play, RotateCcw, SkipForward, Trash2, X } from 'lucide-react'
import { del, get, post, qs } from '@/lib/api'
import { cn, fmtDateTime, fmtYmd } from '@/lib/utils'
import { Button, buttonClass } from '@/components/ui/button'
import { Input } from '@/components/ui/form'
import { Badge, ErrorState, KV, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { OutcomeChips, Progress } from './AiCallsPage'
import { useAiSettings, whenText } from './api'
import { DetailFacts } from './NewCampaign'
import {
  ITEM_LABEL,
  ITEM_TONE,
  LANG_LABEL,
  OUTCOME_LABEL,
  OUTCOME_TONE,
  PURPOSE_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  type Campaign,
  type Item,
  type ItemFull,
  type ItemPage,
  type ItemStatus,
} from './types'

const FILTERS: { key: string; label: string; n: (c: Campaign['counts']) => number }[] = [
  { key: 'all', label: 'All', n: (c) => c.total },
  { key: 'done', label: 'Reached', n: (c) => c.done },
  { key: 'open', label: 'Waiting', n: (c) => c.pending + c.calling + c.finishing },
  { key: 'unreached', label: 'Not reached', n: (c) => c.no_answer + c.busy + c.failed },
  { key: 'skipped', label: 'Skipped', n: (c) => c.skipped },
  { key: 'cancelled', label: 'Cancelled', n: (c) => c.cancelled },
]
const RETRYABLE: ItemStatus[] = ['no_answer', 'busy', 'failed', 'skipped', 'cancelled']
const mins = (s?: number) => (s ? (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`) : '—')

function ItemState({ it }: { it: Item }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge tone={ITEM_TONE[it.status]}>{ITEM_LABEL[it.status]}</Badge>
      {it.result?.outcome && <Badge tone={OUTCOME_TONE[it.result.outcome]}>{OUTCOME_LABEL[it.result.outcome]}</Badge>}
    </span>
  )
}

/** A campaign: progress, controls, and every person with their call and result. */
export function CampaignSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const ready = !!useAiSettings().data?.configured
  const [filter, setFilter] = useState('all')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [itemId, setItemId] = useState<string | null>(null)
  const camp = useQuery({
    queryKey: ['aicalls', 'campaign', id],
    queryFn: () => get<Campaign>(`/ai-calls/campaigns/${id}`),
    refetchInterval: (x) => (x.state.data?.status === 'running' ? 10_000 : false),
  })
  const params = { status: filter === 'all' ? undefined : filter, q: q.trim() || undefined, page, limit: 50 }
  const items = useQuery({
    queryKey: ['aicalls', 'calls', id, params],
    queryFn: () => get<ItemPage>(`/ai-calls/campaigns/${id}/calls${qs(params)}`),
    placeholderData: keepPreviousData,
    refetchInterval: camp.data?.status === 'running' ? 10_000 : false,
  })
  const act = useMutation({
    mutationFn: (a: 'start' | 'pause' | 'cancel') => post<Campaign>(`/ai-calls/campaigns/${id}/${a}`),
    onSuccess: (_r, a) => {
      toast.success(
        a === 'start'
          ? 'Calling: one person at a time, in calling hours'
          : a === 'pause'
            ? 'Paused. A call already on finishes and is saved.'
            : 'Campaign cancelled',
      )
      qc.invalidateQueries({ queryKey: ['aicalls'] })
    },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: () => del(`/ai-calls/campaigns/${id}`),
    onSuccess: () => {
      toast.success('Campaign deleted')
      qc.invalidateQueries({ queryKey: ['aicalls'] })
      onClose()
    },
    onError: errMsg,
  })
  const c = camp.data
  const k = c?.counts
  const pages = items.data ? Math.max(1, Math.ceil(items.data.total / items.data.limit)) : 1
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={c?.name || 'Campaign'}
      description={c ? `${PURPOSE_LABEL[c.purpose]} · ${LANG_LABEL[c.language]}${c.fileName ? ` · ${c.fileName}` : ''}` : undefined}
      className="max-w-3xl"
      footer={
        c &&
        !c.sample && (
          <>
            {['draft', 'done', 'cancelled'].includes(c.status) && (
              <Button
                variant="ghost"
                loading={remove.isPending}
                onClick={async () =>
                  (
                    await confirm({
                      title: 'Delete this campaign?',
                      body: 'Its calls, transcripts and results are deleted from this list. Notes and to-dos already written to the CRM stay, and so does the do-not-call list.',
                      confirm: 'Delete',
                      danger: true,
                    })
                  ).ok && remove.mutate()
                }
              >
                <Trash2 className="h-4 w-4" /> Delete
              </Button>
            )}
            {['draft', 'running', 'paused'].includes(c.status) && (
              <Button
                variant="secondary"
                loading={act.isPending && act.variables === 'cancel'}
                onClick={async () =>
                  (
                    await confirm({
                      title: 'Cancel this campaign?',
                      body: 'Nobody else on the list is called. A call already on finishes and its results are saved.',
                      confirm: 'Cancel campaign',
                      danger: true,
                    })
                  ).ok && act.mutate('cancel')
                }
              >
                <X className="h-4 w-4" /> Cancel campaign
              </Button>
            )}
            {c.status === 'running' && (
              <Button variant="secondary" loading={act.isPending && act.variables === 'pause'} onClick={() => act.mutate('pause')}>
                <Pause className="h-4 w-4" /> Pause
              </Button>
            )}
            {['draft', 'paused'].includes(c.status) && (
              <Button disabled={!ready} title={ready ? undefined : 'Connect Bolna in Settings first'} loading={act.isPending && act.variables === 'start'} onClick={() => act.mutate('start')}>
                <Play className="h-4 w-4" /> {c.status === 'paused' ? 'Resume calling' : 'Start calling'}
              </Button>
            )}
          </>
        )
      }
    >
      {camp.isLoading ? (
        <SkeletonRows rows={6} />
      ) : camp.error ? (
        <ErrorState error={camp.error} onRetry={() => camp.refetch()} />
      ) : c && k ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge>
            {c.sample && <Badge>Demo data</Badge>}
            <span className="text-xs text-dim">
              {whenText(c)}
              {c.createdBy?.name ? ` · set up by ${c.createdBy.name}` : ''}
            </span>
          </div>
          {!ready && !c.sample && ['draft', 'paused'].includes(c.status) && (
            <p className="rounded-xl bg-warn-d px-3 py-2 text-xs text-warn">Connect Bolna in AI call settings to start calling.</p>
          )}
          {c.sample && (
            <p className="rounded-xl bg-s2 px-3 py-2 text-xs text-dim">
              Demo data: no real calls were made and nothing was written to the CRM. Upload your own list to make real calls.
            </p>
          )}
          {c.blockedReason && ['running', 'paused'].includes(c.status) && (
            <p className={cn('rounded-xl px-3 py-2 text-xs', c.status === 'paused' ? 'bg-bad-d text-bad' : 'bg-warn-d text-warn')}>{c.blockedReason}</p>
          )}
          <Panel title="Progress">
            <Progress c={k} />
            <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <KV k="Reached" v={String(k.done)} />
              <KV k="Not reached" v={String(k.no_answer + k.busy + k.failed)} />
              <KV k="Waiting" v={String(k.pending + k.calling + k.finishing)} />
              <KV k="Skipped" v={String(k.skipped + k.cancelled)} />
            </dl>
            {c.outcomes && Object.keys(c.outcomes).length > 0 && (
              <div className="mt-4 border-t border-line pt-4">
                <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Results of answered calls</p>
                <OutcomeChips outcomes={c.outcomes} />
              </div>
            )}
            {c.ignoredRows > 0 && (
              <p className="mt-3 text-xs text-faint">
                {c.ignoredRows} row{c.ignoredRows === 1 ? '' : 's'} of the file had no usable phone number and were left out.
              </p>
            )}
          </Panel>
          {c.instructions && (
            <Panel title="Instructions for the assistant">
              <p className="whitespace-pre-wrap text-[13px] text-dim">{c.instructions}</p>
            </Panel>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <div className="scrollbar-thin -mx-1 flex min-w-0 flex-1 gap-1 overflow-x-auto px-1 pb-0.5" role="tablist" aria-label="Show calls">
              {FILTERS.filter((f) => f.key === 'all' || f.n(k) > 0 || f.key === filter).map((f) => (
                <button
                  key={f.key}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.key}
                  onClick={() => {
                    setFilter(f.key)
                    setPage(1)
                  }}
                  className={cn('shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-bold text-dim hover:bg-hover', filter === f.key && 'bg-tint text-accent')}
                >
                  {f.label}
                  <span className="ml-1 text-faint">{f.n(k)}</span>
                </button>
              ))}
            </div>
            <Input
              aria-label="Search people"
              placeholder="Search name or number"
              className="h-9 w-full sm:w-56"
              value={q}
              onChange={(e) => {
                setQ(e.target.value)
                setPage(1)
              }}
            />
          </div>
          {items.isLoading ? (
            <SkeletonRows rows={5} />
          ) : items.error ? (
            <ErrorState error={items.error} onRetry={() => items.refetch()} />
          ) : (
            <>
              <div className="overflow-x-auto rounded-xl border border-line bg-surface">
                <table className="w-full min-w-[600px] text-[13px]">
                  <thead className="bg-s2 text-left text-[11px] uppercase tracking-wider text-faint">
                    <tr>
                      <th className="px-3 py-2">Person</th>
                      <th className="px-3 py-2">Call</th>
                      <th className="px-3 py-2">Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.data!.items.map((it) => (
                      <tr key={it.id} className="cursor-pointer border-t border-line align-top hover:bg-hover" onClick={() => setItemId(it.id)}>
                        <td className="px-3 py-2">
                          <button type="button" className="block text-left font-bold hover:underline" onClick={() => setItemId(it.id)}>
                            {it.name || it.company || it.phone}
                          </button>
                          <span className="block text-xs text-dim">
                            {it.phone}
                            {it.match && it.match.label !== it.name ? ` · ${it.match.label}` : ''}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <ItemState it={it} />
                          <span className="mt-1 block text-xs text-faint">
                            {it.status === 'pending' && it.nextAttemptAt
                              ? `Next try ${fmtDateTime(it.nextAttemptAt)}`
                              : it.calledAt
                                ? `${fmtDateTime(it.calledAt)}${it.durationSec ? ` · ${mins(it.durationSec)}` : ''}`
                                : ''}
                            {it.attempts > 1 ? ` · ${it.attempts} tries` : ''}
                          </span>
                        </td>
                        <td className="max-w-[280px] px-3 py-2 text-xs text-dim">
                          <span className="line-clamp-2">{it.result?.summary || it.providerSummary || it.error || it.endedReason || ''}</span>
                        </td>
                      </tr>
                    ))}
                    {!items.data!.items.length && (
                      <tr>
                        <td colSpan={3} className="px-3 py-6 text-center text-dim">
                          Nobody here.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {pages > 1 && <Pagination page={page} pages={pages} total={items.data!.total} onPage={setPage} />}
            </>
          )}
        </div>
      ) : null}
      {itemId && <CallDialog id={itemId} onClose={() => setItemId(null)} />}
    </Sheet>
  )
}

/** One call: the result, what was written to the CRM, the transcript and recording. */
function CallDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['aicalls', 'call', id], queryFn: () => get<ItemFull>(`/ai-calls/calls/${id}`) })
  const act = useMutation({
    mutationFn: (a: 'retry' | 'skip') => post<ItemFull>(`/ai-calls/calls/${id}/${a}`),
    onSuccess: (_r, a) => {
      toast.success(a === 'retry' ? 'Will be called again in calling hours' : 'Skipped: this person will not be called')
      qc.invalidateQueries({ queryKey: ['aicalls'] })
    },
    onError: errMsg,
  })
  const it = q.data
  const r = it?.result
  const sample = !!it?.campaign?.sample
  const live = it?.campaign && !['cancelled'].includes(it.campaign.status)
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={it ? it.name || it.company || it.phone : 'Call'}
      description={it ? `${it.phone}${it.campaign ? ` · ${it.campaign.name}` : ''}` : undefined}
      className="max-w-2xl"
      footer={
        it &&
        !sample && (
          <>
            {it.status === 'pending' && (
              <Button variant="secondary" loading={act.isPending} onClick={() => act.mutate('skip')}>
                <SkipForward className="h-4 w-4" /> Skip this person
              </Button>
            )}
            {RETRYABLE.includes(it.status) && live && (
              <Button loading={act.isPending} onClick={() => act.mutate('retry')}>
                <RotateCcw className="h-4 w-4" /> Call again
              </Button>
            )}
          </>
        )
      }
    >
      {q.isLoading ? (
        <SkeletonRows rows={5} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : it ? (
        <div className="space-y-4 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <ItemState it={it} />
            {it.transferred && <Badge tone="info">Put through to the team</Badge>}
          </div>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <KV k="Called" v={it.calledAt ? fmtDateTime(it.calledAt) : '—'} />
            <KV k="Talk time" v={mins(it.durationSec)} />
            <KV k="Tries" v={String(it.attempts)} />
            <KV k="Ended" v={it.endedReason || it.providerStatus || '—'} />
          </dl>
          {it.error && <p className="rounded-xl bg-bad-d px-3 py-2 text-xs text-bad">{it.error}</p>}
          {it.match && (
            <div className="rounded-xl border border-line p-3">
              <span className="flex flex-wrap items-center gap-1.5">
                <Badge tone={it.match.kind === 'lead' ? 'accent' : 'info'}>{it.match.kind === 'lead' ? 'Lead' : 'Customer'}</Badge>
                {it.details ? (
                  <Link to={it.match.kind === 'lead' ? `/leads/${it.match.id}` : `/customers/${it.match.id}`} className="font-bold text-accent hover:underline">
                    {it.match.label}
                  </Link>
                ) : (
                  <b>{it.match.label}</b>
                )}
              </span>
              {it.details && <DetailFacts d={it.details} className="mt-1" />}
            </div>
          )}
          {r && (
            <Panel title="What the assistant found out">
              {r.summary && <p className="mb-3">{r.summary}</p>}
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {r.interest && <KV k="Interest" v={r.interest} />}
                {r.requirement && <KV k="Needs" v={r.requirement} />}
                {r.budget && <KV k="Budget" v={r.budget} />}
                {r.timeline && <KV k="When" v={r.timeline} />}
                {r.followUpDate && <KV k="Follow up on" v={fmtYmd(r.followUpDate)} />}
                {r.callbackDate && <KV k="Call back" v={`${fmtYmd(r.callbackDate)}${r.callbackTime ? ` ${r.callbackTime}` : ''}`} />}
                {(r.paymentPromiseDate || r.paymentPromiseAmount) && (
                  <KV
                    k="Will pay"
                    v={`${r.paymentPromiseAmount ? `₹${r.paymentPromiseAmount.toLocaleString('en-IN')}` : ''}${r.paymentPromiseDate ? ` on ${fmtYmd(r.paymentPromiseDate)}` : ''}`}
                  />
                )}
                {r.rating && <KV k="Rating" v={`${r.rating} / 5`} />}
                {r.complaint && <KV k="Complaint" v={r.complaint} />}
              </dl>
            </Panel>
          )}
          {it.analysis && it.analysis.status !== 'done' && <p className="rounded-xl bg-s2 px-3 py-2 text-xs text-dim">{it.analysis.reason}</p>}
          {!r && it.providerSummary && (
            <Panel title="Summary from Bolna">
              <p>{it.providerSummary}</p>
            </Panel>
          )}
          {!!it.saved?.length && (
            <Panel title="Written to the CRM">
              <ul className="space-y-1.5">
                {it.saved.map((s, i) => (
                  <li key={i} className="flex gap-2">
                    <span aria-hidden className="text-faint">
                      •
                    </span>
                    {s.link && (it.details || !/^\/(leads|customers)\//.test(s.link)) ? (
                      <Link to={s.link} className="text-accent hover:underline">
                        {s.text}
                      </Link>
                    ) : (
                      <span>{s.text}</span>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {it.recordingUrl && (
            // Recordings stay with the calling service; they open in a new tab (the page plays only MangoFlo's own files).
            <a href={it.recordingUrl} target="_blank" rel="noopener noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              <Headphones className="h-4 w-4" /> Play the recording
            </a>
          )}
          {it.transcript && (
            <div>
              <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-faint">Transcript</p>
              <div className="max-h-72 space-y-1.5 overflow-y-auto rounded-xl bg-s2 p-3">
                {it.transcript
                  .split('\n')
                  .filter(Boolean)
                  .map((line, i) => {
                    const m = line.match(/^\s*(assistant|user|agent|bot|human)\s*:\s*(.*)$/i)
                    const ai = m ? /assistant|agent|bot/i.test(m[1]) : false
                    return (
                      <p key={i} className={cn('text-[13px]', ai ? 'text-dim' : 'text-fg')}>
                        {m && <b className={cn('mr-1.5', ai ? 'text-accent' : 'text-fg')}>{ai ? 'Assistant' : 'Customer'}:</b>}
                        {m ? m[2] : line}
                      </p>
                    )
                  })}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </Dialog>
  )
}
