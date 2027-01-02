import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { get, put } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { Badge, ErrorState, Panel, Skeleton } from '@/components/ui/misc'
import { useServerErrors } from '../../hr/ui'
import { Callout, Fieldset } from './ui'
import type { AssetSettings } from './types'

const KEY = ['hrms', 'assets', 'settings']
const TERMS_MAX = 1500

/** "60, 30, 7" as numbers; a word that is not a whole number stays as NaN so the form can say so. */
const parseDays = (t: string) => t.split(/[\s,;]+/).filter(Boolean).map((x) => (/^\d+$/.test(x) ? Number(x) : NaN))

function Form({ s }: { s: AssetSettings }) {
  const qc = useQueryClient()
  const { errors, onError, clear } = useServerErrors()
  const [life, setLife] = useState<Record<string, string>>(() => Object.fromEntries(s.categories.map((c) => [c.key, s.own.usefulLifeYears[c.key] ? String(s.own.usefulLifeYears[c.key]) : ''])))
  const [salvage, setSalvage] = useState(String(s.salvagePercent))
  const [days, setDays] = useState(s.warrantyAlertDays.join(', '))
  const [cost, setCost] = useState(String(s.repairCostPercent))
  const [repeat, setRepeat] = useState(String(s.repeatRepairCount))
  const [terms, setTerms] = useState(s.handoverTerms)
  const [local, setLocal] = useState<Record<string, string>>({})

  // Only what changed is sent: a value left as the default stays the default, and stays out of "set by the company".
  const build = () => {
    const bad: Record<string, string> = {}
    const body: Record<string, unknown> = {}
    const lifeChanges: Record<string, number | null> = {}
    for (const c of s.categories) {
      const was = s.own.usefulLifeYears[c.key] ? String(s.own.usefulLifeYears[c.key]) : ''
      const now = (life[c.key] || '').trim()
      if (now === was) continue
      if (!now) lifeChanges[c.key] = null
      else if (!/^\d+$/.test(now) || Number(now) < 1 || Number(now) > 50) bad[`life.${c.key}`] = 'Use whole years, from 1 to 50'
      else lifeChanges[c.key] = Number(now)
    }
    if (Object.keys(lifeChanges).length) body.usefulLifeYears = lifeChanges
    const sv = salvage.trim()
    if (sv !== String(s.salvagePercent)) {
      if (sv === '' || Number.isNaN(Number(sv)) || Number(sv) < 0 || Number(sv) > 100) bad.salvagePercent = 'Use a percent from 0 to 100'
      else body.salvagePercent = Number(sv)
    }
    const list = parseDays(days)
    if (list.join(',') !== s.warrantyAlertDays.join(',')) {
      if (!list.length || list.length > 5 || list.some((d) => !Number.isInteger(d) || d < 1 || d > 365)) bad.warrantyAlertDays = 'Give 1 to 5 whole numbers of days, each from 1 to 365, for example 60, 30, 7'
      else body.warrantyAlertDays = list
    }
    if (cost.trim() !== String(s.repairCostPercent)) {
      if (!/^\d+$/.test(cost.trim()) || Number(cost) < 1 || Number(cost) > 500) bad.repairCostPercent = 'Use a whole percent from 1 to 500'
      else body.repairCostPercent = Number(cost)
    }
    if (repeat.trim() !== String(s.repeatRepairCount)) {
      if (!/^\d+$/.test(repeat.trim()) || Number(repeat) < 2 || Number(repeat) > 20) bad.repeatRepairCount = 'Use a whole number from 2 to 20'
      else body.repeatRepairCount = Number(repeat)
    }
    if (terms.trim() !== s.handoverTerms.trim()) {
      if (terms.length > TERMS_MAX) bad.handoverTerms = `At most ${TERMS_MAX} characters`
      else body.handoverTerms = terms.trim()
    }
    return { bad, body }
  }
  const { bad, body } = build()
  const dirty = Object.keys(body).length > 0
  const save = useMutation({
    mutationFn: (b: Record<string, unknown>) => put<AssetSettings>('/hrms/assets/settings', b),
    onSuccess: (r) => {
      qc.setQueryData(KEY, r)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      toast.success('Asset settings saved')
    },
    onError,
  })
  const submit = () => {
    clear()
    setLocal(bad)
    if (!Object.keys(bad).length && dirty) save.mutate(body)
  }
  const err = (k: string) => local[k] || errors[k] || errors[k.replace('life.', 'usefulLifeYears.')]
  return (
    <form className="space-y-5" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
      <Fieldset legend="Useful life of each category (for the book value estimate)">
        <p className="mb-3 text-xs text-dim">Left empty, a category uses the standard life shown. An asset can also carry its own life when it is registered or edited.</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {s.categories.map((c) => (
            <Field key={c.key} label={c.label} error={err(`life.${c.key}`)} hint={s.own.usefulLifeYears[c.key] ? 'Set by the company' : s.defaults.usefulLifeYears[c.key] ? `Standard: ${s.defaults.usefulLifeYears[c.key]} years` : 'No standard life: not estimated unless you set one'}>
              <Input inputMode="numeric" value={life[c.key]} placeholder={String(s.defaults.usefulLifeYears[c.key] ?? '')} onChange={(e) => setLife((l) => ({ ...l, [c.key]: e.target.value }))} aria-label={`${c.label}: useful life in years`} />
            </Field>
          ))}
        </div>
        <div className="mt-3 max-w-xs">
          <Field label="Salvage value, percent of the purchase value" error={err('salvagePercent')} hint={s.own.salvagePercent ? 'Set by the company' : `Standard: ${s.defaults.salvagePercent}%`}>
            <Input inputMode="decimal" value={salvage} onChange={(e) => setSalvage(e.target.value)} />
          </Field>
        </div>
      </Fieldset>

      <Fieldset legend="Warranty alerts">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Tell HR this many days before a warranty ends" error={err('warrantyAlertDays')} hint={`${s.own.warrantyAlertDays ? 'Set by the company' : `Standard: ${s.defaults.warrantyAlertDays.join(', ')}`}. Up to 5 windows, separated by commas.`}>
            <Input value={days} onChange={(e) => setDays(e.target.value)} placeholder="60, 30, 7" />
          </Field>
          <Callout>These alerts appear <b>inside the app</b> (the bell) for HR. Nothing is sent by email, SMS or WhatsApp.</Callout>
        </div>
      </Fieldset>

      <Fieldset legend="Replacement plan rule">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="List an asset repaired this many times or more" error={err('repeatRepairCount')} hint={s.own.repeatRepairCount ? 'Set by the company' : `Standard: ${s.defaults.repeatRepairCount} times`}>
            <Input inputMode="numeric" value={repeat} onChange={(e) => setRepeat(e.target.value)} />
          </Field>
          <Field label="List an asset whose finished repairs cost this percent of its purchase value" error={err('repairCostPercent')} hint={s.own.repairCostPercent ? 'Set by the company' : `Standard: ${s.defaults.repairCostPercent}%`}>
            <Input inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value)} />
          </Field>
        </div>
      </Fieldset>

      <Fieldset legend="Wording of the handover and return forms">
        <Callout tone="warn" className="mb-3">The standard wording is <b>generic</b>. Have the company&apos;s own adviser review it, or write your own below, before relying on it.</Callout>
        <Field label="The company's own wording (optional)" error={err('handoverTerms')} hint={`Left empty, the standard wording is printed. English letters only, at most ${TERMS_MAX} characters (${terms.length} used).`}>
          <Textarea rows={6} value={terms} maxLength={TERMS_MAX + 200} onChange={(e) => setTerms(e.target.value)} />
        </Field>
        <details className="mt-2 rounded-2xl border border-line px-3.5 text-[13px]">
          <summary className="min-h-9 cursor-pointer py-2.5 font-bold">The standard wording</summary>
          <ol className="mb-2 mt-1 list-decimal space-y-1.5 pl-5 text-dim">{s.standardTerms.map((t) => <li key={t}>{t}</li>)}</ol>
        </details>
      </Fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={save.isPending} disabled={!dirty}>Save the settings</Button>
        <span className="text-xs text-dim" role="status">{Object.keys(bad).length ? 'Some values need a look before they can be saved.' : dirty ? 'You have changes that are not saved.' : 'Nothing has changed.'}</span>
      </div>
    </form>
  )
}

/** The company's choices for its assets: what the estimates and alerts use. Only the values changed are sent. */
export function SettingsPanel() {
  const q = useQuery({ queryKey: KEY, queryFn: () => get<AssetSettings>('/hrms/assets/settings') })
  return (
    <Panel title={<span className="flex items-center gap-2">Asset settings {q.data && <Badge tone="neutral">{Object.keys(q.data.own.usefulLifeYears).length || q.data.own.salvagePercent || q.data.own.warrantyAlertDays || q.data.own.repairCostPercent || q.data.own.repeatRepairCount ? 'Some set by the company' : 'All standard'}</Badge>}</span>}>
      {q.error && !q.data ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <div className="space-y-3" aria-busy="true"><Skeleton className="h-10" /><Skeleton className="h-40" /></div> : <Form key={JSON.stringify([q.data.own, q.data.handoverTerms, q.data.salvagePercent, q.data.warrantyAlertDays, q.data.repairCostPercent, q.data.repeatRepairCount])} s={q.data} />}
    </Panel>
  )
}
