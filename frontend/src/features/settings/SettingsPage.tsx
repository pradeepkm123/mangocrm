import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { MessageCircle, Settings2, X } from 'lucide-react'
import { get, patch } from '@/lib/api'
import type { OrgSettings } from '@/lib/types'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { ErrorState, PageHeader, Panel, SkeletonRows, Badge } from '@/components/ui/misc'
import { applyServerErrors } from '../shared'
import { useSession } from '../auth/session'
import { Link, useLocation } from 'react-router-dom'
import { BackupPanel } from '../backup/Backup'
import { DeleteCompanyPanel, DeleteOldDataPanel } from '../data/DataControls'
import { WhatsAppSetupDialog } from '../whatsapp/SetupDialog'
import type { WaSettings } from '../whatsapp/api'
import { BranchesPanel } from './Branches'
import { ListsPanel } from './Lists'
import { MyEmailPanel, useCanMail, VersionFooter } from './Extras'

type Org = { id: string; name: string; plan: string; planInfo: { name: string; maxUsers: number }; settings: OrgSettings }

function ListEditor({ label, values, onChange, placeholder }: { label: string; values: string[]; onChange: (v: string[]) => void; placeholder: string }) {
  const [v, setV] = useState('')
  const add = () => { const t = v.trim(); if (t && !values.includes(t)) onChange([...values, t]); setV('') }
  return (
    <Field label={label}>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {values.map((x) => (
          <span key={x} className="inline-flex items-center gap-1 rounded-lg bg-s2 px-2 py-1 text-xs font-bold">
            {x}<button onClick={() => onChange(values.filter((y) => y !== x))} aria-label={`Remove ${x}`} className="text-faint hover:text-bad"><X className="h-3 w-3" /></button>
          </span>
        ))}
      </div>
      <div className="flex gap-2"><Input value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())} placeholder={placeholder} /><Button variant="secondary" onClick={add}>Add</Button></div>
    </Field>
  )
}

/** WhatsApp numbers at a glance, with "Set up" for the connection, numbers, team inbox and webhook log. */
function WhatsAppNumbersPanel() {
  const [open, setOpen] = useState(false)
  const { data } = useQuery({ queryKey: ['whatsapp', 'settings'], queryFn: () => get<WaSettings>('/whatsapp/settings') })
  const numbers = data?.numbers.filter((n) => !n.sample) || []
  return (
    <Panel title="WhatsApp numbers" actions={<Button size="sm" variant="secondary" onClick={() => setOpen(true)}><Settings2 className="h-3.5 w-3.5" /> Set up</Button>}>
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-tint text-accent" aria-hidden><MessageCircle className="h-5 w-5" /></span>
        <span className="min-w-0 flex-1 text-dim">
          {!data ? 'Checking…' : !data.hasAccessToken ? 'Not connected yet. Set up connects your WhatsApp Business numbers.' : numbers.length ? `${numbers.length} ${numbers.length === 1 ? 'number' : 'numbers'} · ${numbers.filter((n) => n.enabled).length} active` : 'Connected, but no number added yet.'}
        </span>
        {data && <Badge tone={data.hasAccessToken ? 'ok' : 'warn'}>{data.hasAccessToken ? 'Connected' : 'Not connected'}</Badge>}
      </div>
      {numbers.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {numbers.map((n) => (
            <li key={n.id}><Badge tone={n.enabled ? 'accent' : 'neutral'}>{n.label}{n.displayNumber ? ` · ${n.displayNumber}` : ''}</Badge></li>
          ))}
        </ul>
      )}
      {open && <WhatsAppSetupDialog onClose={() => setOpen(false)} />}
    </Panel>
  )
}

export default function SettingsPage() {
  const { reloadProfile } = useSession()
  const can = useCan()
  const canMail = useCanMail()
  const whatsapp = useAuth((s) => !!s.profile && (s.profile.platformRole === 'superadmin' || s.profile.features.includes('whatsapp'))) && can('whatsapp.manage')
  const { hash } = useLocation()
  const { data, error, refetch } = useQuery({ queryKey: ['org'], queryFn: () => get<Org>('/settings/organization') })
  const [v, setV] = useState<OrgSettings & { name: string }>({ name: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => { if (data) setV({ name: data.name, ...data.settings }) }, [data])
  // Links such as /settings#backup (the monthly backup reminder) scroll to their panel once the page has loaded.
  useEffect(() => { if (data && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, [data, hash])
  const save = useMutation({
    mutationFn: () => patch('/settings/organization', {
      name: v.name, gstin: v.gstin || '', legalName: v.legalName || '', address: v.address || '', state: v.state || '', phone: v.phone || '', email: v.email || '',
      invoiceTerms: v.invoiceTerms || '', issueTypes: v.issueTypes, leadAutoAssign: v.leadAutoAssign,
    }),
    onSuccess: async () => { setErrors({}); toast.success('Settings saved'); await reloadProfile(); refetch() },
    onError: (e) => applyServerErrors(e, ((k: string, o: { message?: string }) => setErrors((x) => ({ ...x, [k]: o.message || '' }))) as never),
  })
  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return <SkeletonRows rows={8} />
  const s = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value })
  return (
    <div className="page-in">
      <PageHeader kicker="Organization" title="Settings" subtitle={<>Plan: <Badge tone="accent">{data.planInfo.name}</Badge> · <Link to="/plan" className="font-bold text-accent hover:underline">Plan & billing</Link></>} actions={<Button loading={save.isPending} onClick={() => save.mutate()}>Save settings</Button>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Business & GST details" className="lg:row-span-2">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Display name" error={errors.name} className="sm:col-span-2"><Input value={v.name} onChange={s('name')} /></Field>
            <Field label="Legal name (on invoices)" error={errors.legalName} className="sm:col-span-2"><Input value={v.legalName || ''} onChange={s('legalName')} /></Field>
            <Field label="GSTIN" error={errors.gstin}><Input className="uppercase" maxLength={15} value={v.gstin || ''} onChange={s('gstin')} /></Field>
            <Field label="State" hint="Used to decide CGST+SGST vs IGST" error={errors.state}><Input value={v.state || ''} onChange={s('state')} placeholder="Tamil Nadu" /></Field>
            <Field label="Phone" error={errors.phone}><Input value={v.phone || ''} onChange={s('phone')} /></Field>
            <Field label="Email" error={errors.email}><Input value={v.email || ''} onChange={s('email')} /></Field>
            <Field label="Address" className="sm:col-span-2"><Textarea value={v.address || ''} onChange={s('address')} /></Field>
            <Field label="Default invoice terms" className="sm:col-span-2"><Textarea value={v.invoiceTerms || ''} onChange={s('invoiceTerms')} className="min-h-28" /></Field>
          </div>
        </Panel>
        <Panel title="Leads">
          <Field label="Automatic lead assignment" hint="Round robin assigns new leads (with no assignee) across members who can edit leads">
            <Select value={v.leadAutoAssign || 'off'} onChange={s('leadAutoAssign')}><option value="off">Off — assign to the creator</option><option value="round_robin">Round robin</option></Select>
          </Field>
        </Panel>
        {/* Slot: Service report and Issue / Job types (jobs builder). */}
        <Panel title="Service desk">
          <ListEditor label="Issue & job types" values={v.issueTypes || []} onChange={(x) => setV({ ...v, issueTypes: x })} placeholder="e.g. Biometric Issue" />
        </Panel>
        <ListsPanel />
        {whatsapp && <WhatsAppNumbersPanel />}
        {canMail && <MyEmailPanel />}
        <BranchesPanel />
        {/* Slot: Bank & cash accounts (accounts builder). */}
        {/* Slot: Office location for attendance (attendance builder). */}
        <div id="backup" className="scroll-mt-6">
          <BackupPanel />
        </div>
        <DeleteOldDataPanel />
        <DeleteCompanyPanel />
        <VersionFooter className="lg:col-span-2" />
      </div>
    </div>
  )
}
