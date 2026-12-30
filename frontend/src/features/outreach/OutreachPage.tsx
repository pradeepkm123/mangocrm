import { lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { useCan } from '@/store/auth'
import { Segmented } from '@/components/ui/form'
import { PageHeader, SkeletonRows } from '@/components/ui/misc'
import type { Overview } from './types'

const CustomersTab = lazy(() => import('./CustomersTab'))
const CampaignsTab = lazy(() => import('./CampaignsTab'))
const FollowUpsTab = lazy(() => import('./FollowUpsTab'))
const TemplatesTab = lazy(() => import('./TemplatesTab'))
const SettingsTab = lazy(() => import('./SettingsTab'))

type Tab = 'customers' | 'campaigns' | 'followups' | 'templates' | 'settings'

/**
 * Customer CRM (/outreach): one list of the company's customers and its dealers' end customers,
 * campaigns on WhatsApp, SMS and email (service follow-ups, new products, festivals, invitations),
 * follow-ups and their automations, templates, and the channels' set-up. Someone with follow-ups
 * only (outreach.followup) sees just the ones given to them.
 */
export default function OutreachPage() {
  const can = useCan()
  const [params, setParams] = useSearchParams()
  const sees = can('outreach.view')
  const tabs: { value: Tab; label: string; show: boolean }[] = [
    { value: 'customers', label: 'Customers', show: sees },
    { value: 'campaigns', label: 'Campaigns', show: sees },
    { value: 'followups', label: 'Follow-ups', show: sees || can('outreach.followup') },
    { value: 'templates', label: 'Templates', show: sees },
    { value: 'settings', label: 'Settings', show: sees || can('outreach.manage') },
  ]
  const shown = tabs.filter((t) => t.show)
  const asked = params.get('tab') as Tab | null
  const tab: Tab = shown.some((t) => t.value === asked) ? (asked as Tab) : shown[0]?.value || 'followups'
  const o = useQuery({ queryKey: ['outreach', 'overview'], queryFn: () => get<Overview>('/outreach/overview'), staleTime: 30_000 })
  const v = o.data
  const go = (t: Tab) => setParams((p) => {
    const n = new URLSearchParams()
    if (p.get('q') && t === 'customers') n.set('q', p.get('q')!)
    n.set('tab', t)
    return n
  })

  return (
    <div className="page-in">
      <PageHeader
        kicker="Campaigns & follow-ups"
        title="Customer CRM"
        subtitle={sees
          ? 'Every customer of the company and of its dealers in one list. Send service follow-ups, new product news, festival wishes and invitations on WhatsApp, SMS and email, only to people who may get them.'
          : 'The follow-ups given to you: call or visit the customer, note how it went, and set the next one.'}
      />
      {v && sees && (
        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Figure label="Customers" value={v.contacts} hint={`${v.promoYes.toLocaleString('en-IN')} agreed to promotions`} onClick={() => go('customers')} />
          <Figure label="Campaigns this month" value={v.campaignsThisMonth} hint={`${v.groups} saved groups`} onClick={() => go('campaigns')} />
          <Figure label="Sent this month" value={v.sentThisMonth} hint={['whatsapp', 'sms', 'email'].map((c) => `${v.byChannel[c as 'sms']?.sent || 0} ${c === 'sms' ? 'SMS' : c === 'email' ? 'email' : 'WhatsApp'}`).join(' · ')} onClick={() => go('campaigns')} />
          <Figure label="Replies this month" value={v.repliesThisMonth} hint="Invitation answers and enquiries" onClick={() => go('campaigns')} />
          <Figure label="Follow-ups due" value={v.followUps.due} hint={v.followUps.overdue ? `${v.followUps.overdue} overdue` : 'None overdue'} alarm={v.followUps.overdue > 0} onClick={() => go('followups')} />
        </div>
      )}
      {shown.length > 1 && <Segmented label="Customer CRM" className="mb-4 flex-wrap" value={tab} onChange={go} options={shown.map((t) => ({ value: t.value, label: t.label }))} />}
      <Suspense fallback={<SkeletonRows />}>
        {tab === 'customers' && <CustomersTab />}
        {tab === 'campaigns' && <CampaignsTab />}
        {tab === 'followups' && <FollowUpsTab />}
        {tab === 'templates' && <TemplatesTab />}
        {tab === 'settings' && <SettingsTab />}
      </Suspense>
    </div>
  )
}

function Figure({ label, value, hint, onClick, alarm }: { label: string; value: number; hint: string; onClick: () => void; alarm?: boolean }) {
  return (
    <button type="button" onClick={onClick} className="min-w-0 rounded-[20px] border border-line/80 bg-surface px-4 py-3.5 text-left shadow-panel transition hover:-translate-y-0.5 hover:border-line">
      <small className="block truncate text-[12px] font-bold text-dim">{label}</small>
      <b className={`mt-1.5 block text-[24px] font-extrabold leading-none tracking-tight ${alarm ? 'text-bad' : 'text-fg'}`}>{value.toLocaleString('en-IN')}</b>
      <span className="mt-1.5 block truncate text-[11.5px] text-faint">{hint}</span>
    </button>
  )
}
