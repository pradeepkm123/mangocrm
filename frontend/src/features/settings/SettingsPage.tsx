import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { MessageCircle, Settings2 } from 'lucide-react'
import { get, patch } from '@/lib/api'
import type { OrgSettings } from '@/lib/types'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { ErrorState, PageHeader, Panel, SkeletonRows, Badge } from '@/components/ui/misc'
import { applyServerErrors, errMsg } from '../shared'
import { GST_STATES, gstinProblem, type GstinLookup } from '../services/ops'
import { identityProblem, panOfGstin, panProblem } from '../billing/vendor/identity-types'
import { useSession } from '../auth/session'
import { Link, useLocation } from 'react-router-dom'
import { BackupPanel } from '../backup/Backup'
import { DeleteCompanyPanel, DeleteOldDataPanel } from '../data/DataControls'
import { WhatsAppSetupDialog } from '../whatsapp/SetupDialog'
import type { WaSettings } from '../whatsapp/api'
import { BranchesPanel } from './Branches'
import { ListsPanel } from './Lists'
import { MyEmailPanel, useCanMail, VersionFooter } from './Extras'
import { BankAccountsPanel, ServiceReportPanel, ServiceTypesPanel } from '../services/SettingsPanels'
import { OfficeLocationPanel } from '../hr/office-location'
import { MangoCompanyPanel } from './MangoPanels'
import { AiProviderPanel } from './AiProviderPanel'
import { SecurityPanel } from '../auth/TwoFactor'

const EMPTY: string[] = []

type Org = { id: string; name: string; plan: string; planInfo: { name: string; maxUsers: number }; settings: OrgSettings }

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
  const plans = useAuth((s) => s.profile?.plans !== false)
  // The AI provider and its keys are the Super Admin's to set.
  const superAdmin = useAuth((s) => s.profile?.role.key === 'tenant_admin')
  const { hash } = useLocation()
  const { data, error, refetch } = useQuery({ queryKey: ['org'], queryFn: () => get<Org>('/settings/organization') })
  const [v, setV] = useState<OrgSettings & { name: string }>({ name: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [gstNote, setGstNote] = useState('')
  const [fetching, setFetching] = useState(false)
  useEffect(() => { if (data) setV({ name: data.name, ...data.settings }) }, [data])
  /**
   * GSTIN "Fetch": checks the number, fills the state from its first two digits, and the legal name
   * and address only when a GST data provider is configured (never made up).
   */
  const fetchGstin = async () => {
    const g = (v.gstin || '').trim().toUpperCase()
    setGstNote('')
    const problem = gstinProblem(g)
    if (problem) return setErrors((x) => ({ ...x, gstin: problem }))
    setErrors((x) => ({ ...x, gstin: '' }))
    const state = GST_STATES[g.slice(0, 2)]
    setV((x) => ({ ...x, gstin: g, ...(state ? { state } : {}), ...(x.pan?.trim() ? {} : { pan: panOfGstin(g) }) }))
    setFetching(true)
    try {
      const res = await get<GstinLookup>(`/customers/gstin/${g}`)
      if (!res.provider) return setGstNote(`Valid GSTIN · ${res.state}. The legal name and address need a GST data provider, so fill them by hand.`)
      setV((x) => ({ ...x, legalName: x.legalName || res.legalName, address: x.address || [res.address, res.pincode].filter(Boolean).join(' - ') || x.address }))
      setGstNote(`Found: ${res.legalName}${res.status ? ` (${res.status})` : ''}. Check the details and Save settings.`)
    } catch (err) {
      errMsg(err)
    } finally {
      setFetching(false)
    }
  }
  // Links such as /settings#backup (the monthly backup reminder) scroll to their panel once the page has loaded.
  useEffect(() => { if (data && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, [data, hash])
  const save = useMutation({
    mutationFn: () => patch('/settings/organization', {
      name: v.name, gstin: v.gstin || '', legalName: v.legalName || '', address: v.address || '', state: v.state || '', phone: v.phone || '', email: v.email || '',
      invoiceTerms: v.invoiceTerms || '', leadAutoAssign: v.leadAutoAssign,
      pincode: v.pincode || '', altPhone: v.altPhone || '', pan: v.pan || '', cin: v.cin || '', udyam: v.udyam || '',
    }),
    onSuccess: async () => { setErrors({}); toast.success('Settings saved'); await reloadProfile(); refetch() },
    onError: (e) => applyServerErrors(e, ((k: string, o: { message?: string }) => setErrors((x) => ({ ...x, [k]: o.message || '' }))) as never),
  })
  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return <SkeletonRows rows={8} />
  // A box that is edited loses its old error: what was said about it no longer describes what is in it.
  const s = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => { setV({ ...v, [k]: e.target.value }); if (errors[k]) setErrors((x) => ({ ...x, [k]: '' })) }
  /** The details printed on invoices and ledgers are in capitals (PAN, CIN, Udyam). */
  const caps = (k: 'pan' | 'cin' | 'udyam') => (e: React.ChangeEvent<HTMLInputElement>) => { setV({ ...v, [k]: e.target.value.toUpperCase() }); if (errors[k]) setErrors((x) => ({ ...x, [k]: '' })) }
  const ofGstin = panOfGstin(v.gstin)
  /** Says what is wrong with the identity boxes before the save is sent (the server checks them again), and puts the cursor in the first one. */
  const submit = () => {
    const found: Record<string, string> = {
      pincode: identityProblem('pincode', v.pincode) || '', altPhone: identityProblem('altPhone', v.altPhone) || '', pan: panProblem(v.pan, v.gstin) || '',
      cin: identityProblem('cin', v.cin) || '', udyam: identityProblem('udyam', v.udyam) || '',
    }
    const first = Object.keys(found).find((k) => found[k])
    setErrors((x) => ({ ...x, ...found }))
    if (first) {
      toast.error('Some details need a change: see the highlighted boxes')
      document.getElementById(`org-${first}`)?.focus()
      return
    }
    save.mutate()
  }
  return (
    <div className="page-in">
      <PageHeader kicker="Organization" title="Settings" subtitle={plans ? <>Plan: <Badge tone="accent">{data.planInfo.name}</Badge> · <Link to="/plan" className="font-bold text-accent hover:underline">Plan & billing</Link></> : 'Company details, GST, branches, lists and backups'} actions={<Button loading={save.isPending} onClick={submit}>Save settings</Button>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Business & GST details" className="lg:row-span-2">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Display name" error={errors.name} className="sm:col-span-2"><Input value={v.name} onChange={s('name')} /></Field>
            <Field label="Legal name (on invoices)" error={errors.legalName} className="sm:col-span-2"><Input value={v.legalName || ''} onChange={s('legalName')} /></Field>
            <Field label="GSTIN" error={errors.gstin} hint={gstNote || (can('customers.create') || can('customers.edit') ? 'Fetch checks it and fills the state' : undefined)}>
              <div className="flex gap-2">
                <Input className="uppercase" maxLength={15} value={v.gstin || ''} onChange={(e) => { setGstNote(''); s('gstin')(e) }} />
                {(can('customers.create') || can('customers.edit')) && <Button type="button" variant="secondary" loading={fetching} disabled={(v.gstin || '').trim().length !== 15} onClick={fetchGstin}>Fetch</Button>}
              </div>
            </Field>
            <Field label="State" hint="Used to decide CGST+SGST vs IGST" error={errors.state}><Input value={v.state || ''} onChange={s('state')} placeholder="Tamil Nadu" /></Field>
            <Field label="Phone" error={errors.phone}><Input value={v.phone || ''} onChange={s('phone')} /></Field>
            <Field label="Email" error={errors.email}><Input value={v.email || ''} onChange={s('email')} /></Field>
            <Field label="Address" className="sm:col-span-2"><Textarea value={v.address || ''} onChange={s('address')} /></Field>
            <p className="text-xs text-faint sm:col-span-2">These are printed on the invoices your distributors and dealers receive, on their ledgers, and on your own invoices when you pick the supplier format in Billing settings. A box left empty prints nothing.</p>
            <Field label="PIN code" htmlFor="org-pincode" hint="6 digits, printed after the address" error={errors.pincode}>
              <Input id="org-pincode" inputMode="numeric" autoComplete="postal-code" maxLength={6} value={v.pincode || ''} onChange={s('pincode')} placeholder="600001" />
            </Field>
            <Field label="Second phone" htmlFor="org-altPhone" hint="Printed after the phone" error={errors.altPhone}>
              <Input id="org-altPhone" type="tel" autoComplete="off" maxLength={20} value={v.altPhone || ''} onChange={s('altPhone')} />
            </Field>
            <Field label="PAN" htmlFor="org-pan" error={errors.pan} hint={ofGstin && !v.pan?.trim() ? `Leave empty to use the PAN inside the GSTIN (${ofGstin})` : 'Like ABCDE1234F. It must be the one inside the GSTIN'}>
              <Input id="org-pan" className="uppercase" autoComplete="off" maxLength={10} value={v.pan || ''} onChange={caps('pan')} placeholder={ofGstin || 'ABCDE1234F'} />
            </Field>
            <Field label="CIN" htmlFor="org-cin" hint="21 characters. Leave empty if you have none" error={errors.cin}>
              <Input id="org-cin" className="uppercase" autoComplete="off" maxLength={21} value={v.cin || ''} onChange={caps('cin')} placeholder="U12345TN2010PTC123456" />
            </Field>
            <Field label="Udyam number" htmlFor="org-udyam" hint="Like UDYAM-TN-00-0000000. Leave empty if you have none" error={errors.udyam}>
              <Input id="org-udyam" className="uppercase" autoComplete="off" maxLength={24} value={v.udyam || ''} onChange={caps('udyam')} placeholder="UDYAM-TN-00-0000000" />
            </Field>
            <Field label="Default invoice terms" className="sm:col-span-2"><Textarea value={v.invoiceTerms || ''} onChange={s('invoiceTerms')} className="min-h-28" /></Field>
          </div>
        </Panel>
        <Panel title="Leads">
          <Field label="Automatic lead assignment" hint="Round robin assigns new leads (with no assignee) across members who can edit leads">
            <Select value={v.leadAutoAssign || 'off'} onChange={s('leadAutoAssign')}><option value="off">Off — assign to the creator</option><option value="round_robin">Round robin</option></Select>
          </Field>
        </Panel>
        <MangoCompanyPanel />
        {superAdmin && <AiProviderPanel />}
        <SecurityPanel superAdmin={superAdmin} />
        <ServiceTypesPanel initial={data.settings.issueTypes || EMPTY} />
        <ServiceReportPanel />
        <BankAccountsPanel />
        <ListsPanel />
        {whatsapp && <WhatsAppNumbersPanel />}
        {canMail && <MyEmailPanel />}
        <BranchesPanel />
        <OfficeLocationPanel />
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
