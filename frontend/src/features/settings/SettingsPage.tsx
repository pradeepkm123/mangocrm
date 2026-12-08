import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { X } from 'lucide-react'
import { get, patch } from '@/lib/api'
import type { OrgSettings } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { ErrorState, PageHeader, Panel, SkeletonRows, Badge } from '@/components/ui/misc'
import { applyServerErrors } from '../shared'
import { useSession } from '../auth/session'
import { Link } from 'react-router-dom'
import { BackupPanel } from '../backup/Backup'
import { DangerZone } from '../data/DataControls'
import { BranchesPanel } from './Branches'
import { OfficeLocationPanel } from '../hr/office-location'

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

export default function SettingsPage() {
  const { reloadProfile } = useSession()
  const { data, error, refetch } = useQuery({ queryKey: ['org'], queryFn: () => get<Org>('/settings/organization') })
  const [v, setV] = useState<OrgSettings & { name: string }>({ name: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => { if (data) setV({ name: data.name, ...data.settings }) }, [data])
  const save = useMutation({
    mutationFn: () => patch('/settings/organization', {
      name: v.name, gstin: v.gstin || '', legalName: v.legalName || '', address: v.address || '', state: v.state || '', phone: v.phone || '', email: v.email || '',
      invoiceTerms: v.invoiceTerms || '', leadSources: v.leadSources, issueTypes: v.issueTypes, leadAutoAssign: v.leadAutoAssign,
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
          <div className="space-y-4">
            <Field label="Automatic lead assignment" hint="Round robin assigns new leads (with no assignee) across members who can edit leads">
              <Select value={v.leadAutoAssign || 'off'} onChange={s('leadAutoAssign')}><option value="off">Off — assign to the creator</option><option value="round_robin">Round robin</option></Select>
            </Field>
            <ListEditor label="Lead sources" values={v.leadSources || []} onChange={(x) => setV({ ...v, leadSources: x })} placeholder="e.g. IndiaMART" />
          </div>
        </Panel>
        <Panel title="Service desk">
          <ListEditor label="Issue & job types" values={v.issueTypes || []} onChange={(x) => setV({ ...v, issueTypes: x })} placeholder="e.g. Biometric Issue" />
        </Panel>
        <BranchesPanel />
        <OfficeLocationPanel />
        <BackupPanel />
        <DangerZone />
      </div>
    </div>
  )
}
