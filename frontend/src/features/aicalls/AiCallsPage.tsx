import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Ban, Bot, Phone, Plus, Settings2 } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows, StatTabs } from '@/components/ui/misc'
import { NewCampaignSheet } from './NewCampaign'
import { CampaignSheet } from './CampaignSheet'
import { DoNotCallSheet, SettingsSheet } from './SettingsSheet'
import { useAiSettings, whenText } from './api'
import { OUTCOME_LABEL, OUTCOME_TONE, PURPOSE_LABEL, STATUS_LABEL, STATUS_TONE, type Campaign, type Outcome } from './types'

const fmtN = (n: number) => n.toLocaleString('en-IN')
const finished = (c: Campaign['counts']) => c.done + c.no_answer + c.busy + c.failed + c.skipped + c.cancelled

/** Thin progress bar: calls finished out of everyone in the campaign. */
export function Progress({ c }: { c: Campaign['counts'] }) {
  const p = c.total ? Math.round((finished(c) / c.total) * 100) : 0
  return (
    <div
      className="h-1.5 overflow-hidden rounded-full bg-s2"
      role="progressbar"
      aria-label={`${p}% of calls finished`}
      aria-valuenow={p}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${p}%` }} />
    </div>
  )
}

/** Outcome chips, most common first; colour is never the only cue (each names its outcome and count). */
export function OutcomeChips({ outcomes }: { outcomes?: Campaign['outcomes'] }) {
  const list = Object.entries(outcomes || {}).filter(([, n]) => n) as [Outcome, number][]
  if (!list.length) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {list
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => (
          <Badge key={k} tone={OUTCOME_TONE[k]}>
            {OUTCOME_LABEL[k]} · {n}
          </Badge>
        ))}
    </div>
  )
}

function CampaignCard({ c, onOpen }: { c: Campaign; onOpen: () => void }) {
  const k = c.counts
  const unreached = k.no_answer + k.busy + k.failed
  const waiting = k.pending + k.calling + k.finishing
  return (
    <Panel>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[14px]">
            {c.name} · {fmtDate(c.createdAt)}
          </b>
          <span className="block truncate text-xs text-dim">
            {PURPOSE_LABEL[c.purpose]} · {whenText(c)}
            {c.createdBy?.name ? ` · by ${c.createdBy.name}` : ''}
          </span>
        </div>
        {c.sample && <Badge>Demo data</Badge>}
        <Badge tone={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge>
      </div>
      <div className="mt-4">
        <div className="mb-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px]">
          <span>
            <b>{fmtN(k.done)}</b> reached
          </span>
          <span className="text-dim">{fmtN(unreached)} not reached</span>
          {waiting > 0 && <span className="text-dim">{fmtN(waiting)} waiting</span>}
          {k.skipped > 0 && <span className="text-dim">{fmtN(k.skipped)} skipped</span>}
          <span className="flex-1" />
          <span className="text-xs text-faint">{fmtN(k.total)} people</span>
        </div>
        <Progress c={k} />
      </div>
      {c.outcomes && (
        <div className="mt-3">
          <OutcomeChips outcomes={c.outcomes} />
        </div>
      )}
      {c.blockedReason && ['running', 'paused'].includes(c.status) && (
        <p className={c.status === 'paused' ? 'mt-3 rounded-xl bg-bad-d px-3 py-2 text-xs text-bad' : 'mt-3 rounded-xl bg-warn-d px-3 py-2 text-xs text-warn'}>
          {c.blockedReason}
        </p>
      )}
      <div className="mt-4 flex items-center justify-end">
        <Button size="sm" variant="secondary" onClick={onOpen}>
          <Phone className="h-4 w-4" /> View calls
        </Button>
      </div>
    </Panel>
  )
}

/**
 * AI calls: upload an Excel or CSV list, see what the CRM knows about each person, and let the AI
 * assistant phone them one at a time in calling hours. Each answered call is written into the CRM.
 */
export default function AiCallsPage() {
  const settings = useAiSettings()
  const [filter, setFilter] = useState('all')
  const [creating, setCreating] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [dncOpen, setDncOpen] = useState(false)
  const list = useQuery({
    queryKey: ['aicalls', 'campaigns'],
    queryFn: () => get<Campaign[]>(`/ai-calls/campaigns${qs({})}`),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === 'running') ? 15_000 : false),
  })
  const all = list.data || []
  const by = (s: string) => all.filter((c) => c.status === s).length
  const shown = filter === 'all' ? all : all.filter((c) => c.status === filter)
  const s = settings.data
  return (
    <div className="page-in">
      <PageHeader
        kicker="Sales"
        title="AI calls"
        subtitle="Upload a list and let the AI assistant phone each person, one at a time, in calling hours. Every answered call is written up in the CRM."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDncOpen(true)}>
              <Ban className="h-4 w-4" /> Do-not-call list
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setSettingsOpen(true)}>
              <Settings2 className="h-4 w-4" /> Settings
            </Button>
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" /> New campaign
            </Button>
          </>
        }
      />
      {s && !s.configured && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-panel border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">
          <span className="min-w-0 flex-1">
            Calls cannot go out yet: connect your Bolna voice agent first (missing: {s.missing.join(', ')}). You can still upload a list and see what the CRM
            knows about each person.
          </span>
          <Button size="sm" variant="secondary" onClick={() => setSettingsOpen(true)}>
            Connect Bolna
          </Button>
        </div>
      )}
      {s && !s.aiReady && (
        <p className="mb-3 rounded-panel border border-line bg-s2 px-4 py-3 text-[13px] text-dim">
          The AI that turns each call into CRM notes, follow-ups and to-dos is not set up on this server (AI_PROVIDER). Calls are still made, and each is saved
          with the summary from Bolna.
        </p>
      )}
      <StatTabs
        active={filter}
        onSelect={setFilter}
        items={[
          { key: 'all', label: 'All', value: all.length },
          { key: 'running', label: 'Calling', value: by('running') },
          { key: 'paused', label: 'Paused', value: by('paused') },
          { key: 'draft', label: 'Drafts', value: by('draft') },
          { key: 'done', label: 'Done', value: by('done') },
        ]}
      />
      {list.isLoading ? (
        <SkeletonRows rows={5} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !shown.length ? (
        <Panel>
          <Empty
            title={filter === 'all' ? 'No AI call campaigns yet' : 'No campaigns here'}
            icon={<Bot className="h-6 w-6" />}
            action={filter === 'all' && <Button onClick={() => setCreating(true)}>New campaign</Button>}
          >
            {filter === 'all'
              ? 'Upload an Excel or CSV file with names and phone numbers. You will see what the CRM knows about each person before any call.'
              : 'Try another filter.'}
          </Empty>
        </Panel>
      ) : (
        <div className="grid items-start gap-3 lg:grid-cols-2">
          {shown.map((c) => (
            <CampaignCard key={c.id} c={c} onOpen={() => setOpenId(c.id)} />
          ))}
        </div>
      )}
      {creating && <NewCampaignSheet configured={!!s?.configured} onClose={() => setCreating(false)} onCreated={(id) => setOpenId(id)} />}
      {openId && <CampaignSheet id={openId} onClose={() => setOpenId(null)} />}
      {settingsOpen && <SettingsSheet onClose={() => setSettingsOpen(false)} />}
      {dncOpen && <DoNotCallSheet onClose={() => setDncOpen(false)} />}
    </div>
  )
}
