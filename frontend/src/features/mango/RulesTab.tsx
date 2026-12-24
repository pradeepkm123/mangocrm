import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Workflow } from 'lucide-react'
import { get, post, put } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Switch } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { AGENT_LABEL, runStatus } from './labels'

type Run = { id: string; rule: string; status: string; approval: string | null; title: string | null; reason: string | null; approvalId: string | null; tasks: number; told: number; error: string | null; at: string }
type Rule = {
  key: string
  label: string
  about: string
  agent: string
  trigger: 'event' | 'check' | 'both'
  acts: string | null
  on: boolean
  act: boolean
  mayDo: 'act' | 'propose' | 'tell' | 'blocked' | 'paused'
  settings: { key: string; label: string; min: number; max: number; def: number; value: number }[]
  owner: string | null
  lastScanAt: string | null
  week: Record<string, number>
  recent: Run[]
}
type Rules = { paused: boolean; rules: Rule[] }
type Checked = Rules & { result: { found: number; done: number; proposed: number; told: number; failed: number; skipped?: string } }

const TRIGGER = { event: 'When it happens', check: 'Every 30 minutes', both: 'When it happens, and every 30 minutes' }
const MAY_DO: Record<Rule['mayDo'], { label: string; tone: Tone }> = {
  act: { label: 'Acts on its own', tone: 'ok' },
  propose: { label: 'Proposes for approval', tone: 'info' },
  tell: { label: 'Tells people', tone: 'neutral' },
  blocked: { label: 'Blocked: level 0', tone: 'warn' },
  paused: { label: 'Mango is paused', tone: 'warn' },
}
const ACT_LABEL: Record<string, string> = {
  'tasks.followup': 'Also plan the to-do',
  'tasks.handback': 'Also hand the to-dos back',
  'purchase.request': 'Also plan the purchase request',
  'objective.plan': 'Also plan the to-dos to catch up',
}
const WEEK = [
  ['done', 'done'],
  ['proposed', 'proposed'],
  ['told', 'told people'],
  ['failed', 'failed'],
] as const

/**
 * Mango AI → Rules (people who manage settings): the built-in workflow rules. Each is off until switched
 * on; it then reads and acts with the permissions of whoever switched it on. A rule that acts does so on
 * its own only at level 5 (Settings → Mango AI); below that it proposes, and a person approves.
 */
export function RulesTab() {
  const q = useQuery({ queryKey: ['mango', 'rules'], queryFn: () => get<Rules>('/rules') })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <Panel><SkeletonRows rows={8} /></Panel>
  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-[13px] text-dim">
        A rule watches your records and tells the people concerned. One that acts creates its to-dos on its own only where Mango may work on its own (level 5 in{' '}
        <Link to="/settings#mango-ai" className="font-bold text-accent hover:underline">Settings → Mango AI</Link>
        ); otherwise it proposes them in Approvals. A rule works with the permissions of the person who switched it on.
      </p>
      {q.data.rules.map((r) => (
        <RuleCard key={r.key} rule={r} />
      ))}
    </div>
  )
}

function RuleCard({ rule }: { rule: Rule }) {
  const qc = useQueryClient()
  const [nums, setNums] = useState<Record<string, string>>(() => Object.fromEntries(rule.settings.map((s) => [s.key, String(s.value)])))
  const save = useMutation({
    mutationFn: (body: { on?: boolean; act?: boolean; settings?: Record<string, number> }) => put<Rules>(`/rules/${rule.key}`, body),
    onSuccess: (data) => {
      qc.setQueryData(['mango', 'rules'], data)
      void qc.invalidateQueries({ queryKey: ['mango', 'centre'] })
    },
    onError: (e) => toast.error(errMsg(e)),
  })
  const check = useMutation({
    mutationFn: () => post<Checked>(`/rules/${rule.key}/check`, {}),
    onSuccess: ({ result, ...data }) => {
      qc.setQueryData(['mango', 'rules'], data)
      void qc.invalidateQueries({ queryKey: ['mango'] })
      const parts = [result.done && `${result.done} done`, result.proposed && `${result.proposed} proposed`, result.told && `${result.told} told`, result.failed && `${result.failed} failed`].filter(Boolean)
      toast.success(result.skipped ? 'Nothing checked: Mango may not do this now.' : result.found ? `Found ${result.found}${parts.length ? `: ${parts.join(', ')}` : ', all handled before'}.` : 'Checked: nothing found.')
    },
    onError: (e) => toast.error(errMsg(e)),
  })
  const changed = rule.settings.filter((s) => nums[s.key] !== String(s.value))
  const bad = rule.settings.find((s) => {
    const v = Number(nums[s.key])
    return !Number.isInteger(v) || v < s.min || v > s.max
  })
  const may = MAY_DO[rule.mayDo]
  const week = WEEK.filter(([k]) => rule.week[k]).map(([k, l]) => `${rule.week[k]} ${l}`)
  return (
    <Panel
      className="min-w-0"
      title={
        <span className="flex flex-wrap items-center gap-2">
          {rule.label}
          <Badge tone="neutral">{TRIGGER[rule.trigger]}</Badge>
          {rule.on && <Badge tone={may.tone}>{may.label}</Badge>}
        </span>
      }
      actions={<Switch checked={rule.on} disabled={save.isPending} onChange={(on) => save.mutate({ on })} label={<span className="sr-only">{rule.label} rule on</span>} />}
    >
      <p className="text-[13px] text-dim">{rule.about}</p>
      <p className="mt-1 text-[12px] text-faint">
        Area: {AGENT_LABEL[rule.agent] || rule.agent}
        {rule.on && rule.owner ? ` · Works as ${rule.owner}` : ''}
        {rule.lastScanAt ? ` · Checked ${fmtDateTime(rule.lastScanAt)}` : ''}
        {week.length ? ` · Last 7 days: ${week.join(', ')}` : ''}
      </p>
      {(rule.acts || rule.settings.length > 0 || (rule.on && rule.trigger !== 'event')) && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          {rule.acts && (
            <Switch checked={rule.act} disabled={save.isPending} onChange={(act) => save.mutate({ act })} label={ACT_LABEL[rule.acts] || 'Also act'} hint={rule.act ? 'Off: it only tells people.' : 'It only tells people.'} className="min-w-[220px] flex-1" />
          )}
          {rule.settings.map((s) => (
            <Field key={s.key} label={s.label} hint={`${s.min} to ${s.max}`} className="w-48" error={bad?.key === s.key ? `${s.min} to ${s.max}` : undefined}>
              <Input type="number" inputMode="numeric" min={s.min} max={s.max} value={nums[s.key]} onChange={(e) => setNums({ ...nums, [s.key]: e.target.value })} />
            </Field>
          ))}
          {changed.length > 0 && (
            <Button size="sm" loading={save.isPending} disabled={Boolean(bad)} onClick={() => save.mutate({ settings: Object.fromEntries(rule.settings.map((s) => [s.key, Number(nums[s.key])])) }, { onSuccess: () => toast.success(`${rule.label}: saved`) })}>
              Save
            </Button>
          )}
          {rule.on && rule.trigger !== 'event' && (
            <Button size="sm" variant="secondary" loading={check.isPending} onClick={() => check.mutate()}>
              Check now
            </Button>
          )}
        </div>
      )}
      {rule.recent.length > 0 ? (
        <ul className="mt-3 divide-y divide-line border-t border-line">
          {rule.recent.map((x) => {
            const s = runStatus(x.status, x.approval)
            return (
              <li key={x.id} className="flex flex-wrap items-start gap-x-2 gap-y-1 py-2 text-[13px]">
                <Badge tone={s.tone}>{s.label}</Badge>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <b>{x.title}</b>
                  {x.reason && <span className="block text-[12.5px] text-dim">{x.reason}</span>}
                  {x.error && <span className="block text-[12.5px] text-bad">{x.error}</span>}
                  {x.approvalId && (
                    <Link to={`/mango?tab=approvals&id=${x.approvalId}`} className="block text-[12.5px] font-semibold text-accent hover:underline">
                      {x.approval === 'pending' ? 'Open the proposal' : 'See the request'}
                    </Link>
                  )}
                </span>
                <span className="text-xs text-faint">
                  {[x.tasks ? `${x.tasks} to-do${x.tasks === 1 ? '' : 's'}` : '', x.told ? `${x.told} told` : ''].filter(Boolean).join(' · ')}
                  {x.tasks || x.told ? ' · ' : ''}
                  {fmtDateTime(x.at)}
                </span>
              </li>
            )
          })}
        </ul>
      ) : rule.on ? (
        <div className="mt-3">
          <Empty title="Nothing found yet" icon={<Workflow className="h-6 w-6" />}>
            What this rule finds and does appears here.
          </Empty>
        </div>
      ) : null}
    </Panel>
  )
}
