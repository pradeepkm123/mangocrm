import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Banknote, Landmark, Plus, X } from 'lucide-react'
import { ApiError, del, get, patch, post, put } from '@/lib/api'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { useSession } from '../auth/session'
import type { ServiceConfig } from './ops'

// ---------------- Service report ----------------

type NumberRef = { id: string; label: string; displayNumber: string; ready: boolean } | null
type ReportFields = { waNumberId: string; complaintPhone: string; reviewUrl: string; message: string }
type ReportSettings = {
  all: ReportFields
  branches: (ReportFields & { id: string; name: string; code: string; phone: string; active: boolean; auto: NumberRef })[]
  numbers: { id: string; label: string; displayNumber: string; enabled: boolean; ready: boolean }[]
  autoAll: NumberRef
  defaults: { message: string; phone: string }
}

const httpsOk = (v: string) => {
  if (!v.trim()) return true
  try {
    const u = new URL(v.trim())
    return u.protocol === 'https:' && u.hostname.includes('.')
  } catch {
    return false
  }
}
const phoneOk = (v: string) => !v.trim() || /^\+?[0-9\s-]{6,20}$/.test(v.trim())
const numberText = (n: NumberRef) => (n ? `${n.label}${n.displayNumber ? ` (${n.displayNumber})` : ''}${n.ready ? '' : ' — not connected'}` : 'no WhatsApp number yet')

/** Settings → Service report: the customer's report link, complaint number, Google review link and the WhatsApp sender. */
export function ServiceReportPanel() {
  const profile = useAuth((s) => s.profile)
  const show = allowed(profile, { perm: 'settings.manage', feature: 'service' })
  const qc = useQueryClient()
  const { data, error, refetch } = useQuery({ queryKey: ['service-config', 'report'], queryFn: () => get<ReportSettings>('/service-config/report'), enabled: show })
  const [scope, setScope] = useState('all')
  const [all, setAll] = useState<ReportFields | null>(null)
  const [branches, setBranches] = useState<Record<string, ReportFields>>({})
  useEffect(() => {
    if (!data) return
    setAll(data.all)
    setBranches(Object.fromEntries(data.branches.map((b) => [b.id, { waNumberId: b.waNumberId, complaintPhone: b.complaintPhone, reviewUrl: b.reviewUrl, message: b.message }])))
  }, [data])
  const save = useMutation({
    mutationFn: () => put<ReportSettings>('/service-config/report', { all, branches }),
    onSuccess: (r) => {
      toast.success('Service report settings saved')
      qc.setQueryData(['service-config', 'report'], r)
      qc.invalidateQueries({ queryKey: ['service'] })
    },
    onError: errMsg,
  })
  if (!show) return null
  if (error) return <Panel title="Service report"><p className="text-[13px] text-bad">{(error as Error).message} <button className="font-bold underline" onClick={() => refetch()}>Retry</button></p></Panel>
  if (!data || !all) return <Panel title="Service report"><SkeletonRows rows={4} /></Panel>

  const branch = data.branches.find((b) => b.id === scope)
  const v = branch ? branches[branch.id] : all
  const set = (k: keyof ReportFields, val: string) => (branch ? setBranches((x) => ({ ...x, [branch.id]: { ...x[branch.id], [k]: val } })) : setAll({ ...all, [k]: val }))
  const every = [all, ...Object.values(branches)]
  const bad = every.some((f) => !httpsOk(f.reviewUrl) || !phoneOk(f.complaintPhone))
  const phoneFallback = branch ? all.complaintPhone || branch.phone || data.defaults.phone : data.defaults.phone
  return (
    <Panel title="Service report" actions={<Button size="sm" loading={save.isPending} disabled={bad} onClick={() => save.mutate()}>Save</Button>}>
      <p className="mb-3 text-[13px] text-dim">
        When a job is finished the customer gets a service report link (no login needed). Set the number they call with a complaint, your Google review link (shown only after a manager approves their rating) and which WhatsApp number the ticket chat uses.
      </p>
      <Field label="Settings for" hint={branch ? 'Leave a field empty to use All branches.' : undefined}>
        <Select value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="all">All branches</option>
          {data.branches.map((b) => <option key={b.id} value={b.id}>{b.name}{b.active ? '' : ' (inactive)'}</option>)}
        </Select>
      </Field>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="WhatsApp sender" className="sm:col-span-2" hint={data.numbers.length ? undefined : 'No WhatsApp number is set up yet. Add one under WhatsApp.'}>
          <Select value={v.waNumberId} onChange={(e) => set('waNumberId', e.target.value)}>
            {branch && <option value="inherit">Same as All branches</option>}
            <option value="auto">Automatic — {branch ? 'branch’s' : 'the'} Service number: {numberText(branch ? branch.auto : data.autoAll)}</option>
            {data.numbers.map((n) => <option key={n.id} value={n.id} disabled={!n.enabled}>{n.label}{n.displayNumber ? ` (${n.displayNumber})` : ''}{!n.enabled ? ' — off' : n.ready ? '' : ' — not connected'}</option>)}
          </Select>
        </Field>
        <Field label="Complaint mobile" error={phoneOk(v.complaintPhone) ? undefined : 'Enter a valid phone number'} hint={!v.complaintPhone && phoneFallback ? `Empty uses ${phoneFallback}` : undefined}>
          <Input value={v.complaintPhone} onChange={(e) => set('complaintPhone', e.target.value)} inputMode="tel" maxLength={20} />
        </Field>
        <Field label="Google review link" error={httpsOk(v.reviewUrl) ? undefined : 'Enter a full link that starts with https://'}>
          <Input value={v.reviewUrl} onChange={(e) => set('reviewUrl', e.target.value)} placeholder="https://g.page/r/…" maxLength={500} />
        </Field>
        <Field label="Message under the complaint number" className="sm:col-span-2">
          <Textarea value={v.message} onChange={(e) => set('message', e.target.value)} maxLength={500} placeholder={branch ? all.message || data.defaults.message : data.defaults.message} className="min-h-16" />
        </Field>
      </div>
      {bad && <p className="mt-2 text-xs font-semibold text-bad">Fix the highlighted fields (check every branch) before saving.</p>}
    </Panel>
  )
}

// ---------------- Bank & cash accounts ----------------

type Acc = { id: string; name: string; kind: 'cash' | 'bank'; active: boolean }

/** Settings → Bank & cash accounts: the accounts staff pick when they record money. */
export function BankAccountsPanel() {
  const profile = useAuth((s) => s.profile)
  const show = allowed(profile, { perm: 'accounts.manage', feature: 'billing' })
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { data, error, refetch } = useQuery({ queryKey: ['billing', 'accounts', 'list'], queryFn: () => get<{ accounts: Acc[] }>('/billing/accounts'), enabled: show })
  const [added, setAdded] = useState<{ key: number; name: string; kind: 'cash' | 'bank' }[]>([])
  const [removed, setRemoved] = useState<string[]>([])
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'cash' | 'bank'>('bank')
  const save = useMutation({
    mutationFn: async () => {
      const notes: string[] = []
      for (const a of added) await post('/billing/accounts', { name: a.name, kind: a.kind, openingBalance: 0 })
      for (const id of removed) {
        try {
          await del(`/billing/accounts/${id}`)
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 409)) throw e
          await patch(`/billing/accounts/${id}`, { active: false })
          notes.push(data?.accounts.find((a) => a.id === id)?.name || 'An account')
        }
      }
      return notes
    },
    onSuccess: (notes) => {
      toast.success(notes.length ? `Saved. ${notes.join(', ')} had transactions, so ${notes.length > 1 ? 'they were' : 'it was'} marked inactive instead.` : 'Accounts saved')
      setAdded([])
      setRemoved([])
      qc.invalidateQueries({ queryKey: ['billing'] })
      qc.invalidateQueries({ queryKey: ['service-accounts'] })
    },
    onError: (e) => {
      errMsg(e)
      qc.invalidateQueries({ queryKey: ['billing'] })
    },
  })
  if (!show) return null
  const list = (data?.accounts || []).filter((a) => a.active && !removed.includes(a.id))
  const add = () => {
    const t = name.trim()
    if (!t) return
    if ([...list, ...added].some((a) => a.name.toLowerCase() === t.toLowerCase())) return toast.error('That account is already in the list')
    setAdded((x) => [...x, { key: Date.now(), name: t, kind }])
    setName('')
  }
  const remove = async (a: Acc) => {
    const r = await confirm({ title: `Remove ${a.name}?`, body: 'Staff will no longer see it. An account that already has transactions is marked inactive instead, so its history stays.', confirm: 'Remove', danger: true })
    if (r.ok) setRemoved((x) => [...x, a.id])
  }
  const dirty = added.length > 0 || removed.length > 0
  const Icon = ({ k }: { k: 'cash' | 'bank' }) => (k === 'cash' ? <Banknote className="h-4 w-4 text-ok" /> : <Landmark className="h-4 w-4 text-accent" />)
  return (
    <Panel title="Bank & cash accounts" actions={<Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
      <p className="mb-3 text-[13px] text-dim">These show when staff record money received or paid (services, warranty & service, billing). Balances and statements are under <Link to="/billing/accounts" className="font-bold text-accent hover:underline">Cash & bank</Link>.</p>
      {error ? (
        <p className="text-[13px] text-bad">{(error as Error).message} <button className="font-bold underline" onClick={() => refetch()}>Retry</button></p>
      ) : !data ? (
        <SkeletonRows rows={3} />
      ) : (
        <ul className="mb-3 divide-y divide-line rounded-xl border border-line text-[13px]">
          {list.map((a) => (
            <li key={a.id} className="flex items-center gap-2 px-3 py-2">
              <Icon k={a.kind} /><span className="min-w-0 flex-1 truncate font-semibold">{a.name}</span><span className="text-xs text-faint">{a.kind === 'cash' ? 'Cash' : 'Bank'}</span>
              <button type="button" onClick={() => remove(a)} aria-label={`Remove ${a.name}`} className="rounded-lg p-1 text-faint hover:bg-hover hover:text-bad"><X className="h-4 w-4" /></button>
            </li>
          ))}
          {added.map((a) => (
            <li key={a.key} className="flex items-center gap-2 bg-tint/40 px-3 py-2">
              <Icon k={a.kind} /><span className="min-w-0 flex-1 truncate font-semibold">{a.name}</span><span className="text-xs text-accent">New · {a.kind === 'cash' ? 'Cash' : 'Bank'}</span>
              <button type="button" onClick={() => setAdded((x) => x.filter((y) => y.key !== a.key))} aria-label={`Remove ${a.name}`} className="rounded-lg p-1 text-faint hover:bg-hover hover:text-bad"><X className="h-4 w-4" /></button>
            </li>
          ))}
          {!list.length && !added.length && <li className="px-3 py-3 text-faint">No accounts yet. Payments go to the default account for their mode once you add one.</li>}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Select value={kind} onChange={(e) => setKind(e.target.value as 'cash' | 'bank')} className="w-28" aria-label="Account type">
          <option value="bank">Bank</option>
          <option value="cash">Cash</option>
        </Select>
        <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())} placeholder={kind === 'cash' ? 'e.g. Cash in hand' : 'e.g. Current account'} maxLength={80} className="min-w-40 flex-1" aria-label="Account name" />
        <Button variant="secondary" onClick={add} disabled={!name.trim()}><Plus className="h-4 w-4" /> Add</Button>
      </div>
      {dirty && <p className="mt-2 text-xs text-faint">Unsaved changes. Press Save to apply them.</p>}
    </Panel>
  )
}

// ---------------- Issue types & job types ----------------

function Chips({ label, hint, values, onAdd, onRemove, busy, placeholder }: { label: string; hint: string; values: string[]; onAdd: (v: string) => void; onRemove: (v: string) => void; busy: boolean; placeholder: string }) {
  const [v, setV] = useState('')
  const add = () => {
    const t = v.trim()
    if (!t) return
    if (values.some((x) => x.toLowerCase() === t.toLowerCase())) return toast.error(`“${t}” is already in the list`)
    onAdd(t)
    setV('')
  }
  return (
    <div>
      <p className="text-[13px] font-bold">{label}</p>
      <p className="mb-2 text-xs text-faint">{hint}</p>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {values.map((x) => (
          <span key={x} className="inline-flex items-center gap-1 rounded-lg bg-s2 py-1 pl-2.5 pr-1 text-xs font-bold">
            {x}
            <button type="button" disabled={busy} onClick={() => onRemove(x)} aria-label={`Remove ${x}`} className="rounded p-0.5 text-faint hover:text-bad disabled:opacity-50"><X className="h-3 w-3" /></button>
          </span>
        ))}
        {!values.length && <span className="text-xs text-faint">None yet.</span>}
      </div>
      <div className="flex gap-2">
        <Input value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())} placeholder={placeholder} maxLength={60} aria-label={`New ${label.toLowerCase()}`} />
        <Button variant="secondary" onClick={add} disabled={busy || !v.trim()}><Plus className="h-4 w-4" /> Add</Button>
      </div>
    </div>
  )
}

/** Settings → Issue & job types. Each change saves straight away. */
export function ServiceTypesPanel({ initial }: { initial: string[] }) {
  const profile = useAuth((s) => s.profile)
  const { reloadProfile } = useSession()
  const qc = useQueryClient()
  const [issueTypes, setIssueTypes] = useState(initial)
  useEffect(() => setIssueTypes(initial), [initial])
  const manage = allowed(profile, { perm: 'settings.manage' })
  const jobs = allowed(profile, { perm: 'settings.manage', feature: 'service' })
  const config = useQuery({ queryKey: ['service-config'], queryFn: () => get<ServiceConfig>('/service-config'), enabled: jobs })
  const issues = useMutation({
    mutationFn: async (list: string[]) => {
      await patch('/settings/organization', { issueTypes: list })
      return list
    },
    // The rest of the Settings page may hold unsaved edits, so only this list and the profile refresh.
    onSuccess: async (list) => {
      toast.success('Issue types saved')
      setIssueTypes(list)
      qc.invalidateQueries({ queryKey: ['service-config'] })
      await reloadProfile()
    },
    onError: errMsg,
  })
  const jobTypes = useMutation({
    mutationFn: (list: string[]) => put<ServiceConfig>('/service-config', { jobTypes: list }),
    onSuccess: (r) => {
      toast.success('Job types saved')
      qc.setQueryData(['service-config'], r)
    },
    onError: errMsg,
  })
  if (!manage) return null
  const jt = config.data?.jobTypes || []
  return (
    <Panel title="Issue & job types">
      <div className="space-y-5">
        <Chips label="Issue types" hint="Offered on service complaints." values={issueTypes} busy={issues.isPending} placeholder="e.g. No display" onAdd={(x) => issues.mutate([...issueTypes, x])} onRemove={(x) => issues.mutate(issueTypes.filter((y) => y !== x))} />
        {jobs && (config.data ? (
          <Chips label="Job types" hint="Offered on installation and project jobs." values={jt} busy={jobTypes.isPending} placeholder="e.g. Installation" onAdd={(x) => jobTypes.mutate([...jt, x])} onRemove={(x) => jobTypes.mutate(jt.filter((y) => y !== x))} />
        ) : config.error ? (
          <p className="text-[13px] text-bad">{(config.error as Error).message}</p>
        ) : (
          <SkeletonRows rows={2} />
        ))}
      </div>
    </Panel>
  )
}
