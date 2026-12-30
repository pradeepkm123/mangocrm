import { useQuery } from '@tanstack/react-query'
import { Mail, MessageCircle, MessageSquareText } from 'lucide-react'
import { get } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { Channel, Filters, Group, Options, Prefs, Settings, Template } from './types'
import { CHANNEL_LABEL } from './types'

export const useOptions = () => useQuery({ queryKey: ['outreach', 'options'], queryFn: () => get<Options>('/outreach/options'), staleTime: 60_000 })
export const useGroups = () => useQuery({ queryKey: ['outreach', 'groups'], queryFn: () => get<Group[]>('/outreach/groups'), staleTime: 30_000 })
export const useTemplates = () => useQuery({ queryKey: ['outreach', 'templates'], queryFn: () => get<Template[]>('/outreach/templates'), staleTime: 30_000 })
export const useSettings = (enabled = true) => useQuery({ queryKey: ['outreach', 'settings'], queryFn: () => get<Settings>('/outreach/settings'), staleTime: 30_000, enabled })

const ICON = { whatsapp: MessageCircle, sms: MessageSquareText, email: Mail }
export function ChannelIcon({ channel, className }: { channel: Channel; className?: string }) {
  const I = ICON[channel]
  return <I aria-label={CHANNEL_LABEL[channel]} className={cn('h-3.5 w-3.5', className)} />
}

/** Filters as the list's query string (everything flat). */
export const filterQuery = (f: Filters) => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '' && v !== undefined && v !== false && v !== null))

/** Filters as a campaign or group body: consent and campaign as objects, as the API reads them. */
export function filterBody(f: Filters) {
  const { groupId: _g, consent, campaign, ...rest } = filterQuery(f) as Filters
  const out: Record<string, unknown> = { ...rest }
  if (consent) {
    const [channel, purpose, value] = consent.split('.')
    out.consent = { channel, purpose, value }
  }
  if (campaign) {
    const [id, who] = campaign.split('.')
    out.campaign = { id, who: who || 'got' }
  }
  return out
}

/** A saved group's filters back into the filter bar's shape. */
export function groupToFilters(g: Record<string, unknown>): Filters {
  const { consent, campaign, ...rest } = g as Omit<Filters, 'consent' | 'campaign'> & { consent?: { channel: string; purpose: string; value: string }; campaign?: { id: string; who?: string } }
  return {
    ...(rest as Filters),
    ...(consent && typeof consent === 'object' ? { consent: `${consent.channel}.${consent.purpose}.${consent.value}` } : {}),
    ...(campaign && typeof campaign === 'object' ? { campaign: `${campaign.id}.${campaign.who || 'got'}` } : {}),
  }
}

/** Which filters are on, in words (a campaign's audience line). */
export function describeFilters(f: Filters, o?: Options) {
  const name = (list: { id: string; name: string }[] | undefined, id?: string) => list?.find((x) => x.id === id)?.name || 'chosen'
  const parts: string[] = []
  if (f.q) parts.push(`“${f.q}”`)
  if (f.distributorId) parts.push(`distributor ${name(o?.distributors, f.distributorId)}`)
  if (f.dealerId) parts.push(`dealer ${name(o?.dealers, f.dealerId)}`)
  for (const k of ['city', 'district', 'state', 'brand', 'model'] as const) if (f[k]) parts.push(`${k} ${f[k]}`)
  if (f.boughtFrom || f.boughtTo) parts.push(`bought ${f.boughtFrom || '…'} to ${f.boughtTo || '…'}`)
  if (f.warranty) parts.push(`warranty ${f.warranty}`)
  if (f.openService) parts.push('open service')
  if (f.inactiveMonths) parts.push(`inactive ${f.inactiveMonths}+ months`)
  if (f.kind) parts.push(f.kind === 'unset' ? 'type not set' : f.kind)
  if (f.source) parts.push(f.source === 'retail' ? 'dealers’ customers' : 'company customers')
  if (f.tag) parts.push(`tag ${f.tag}`)
  if (f.consent) parts.push(`consent ${f.consent.replace(/\./g, ' ')}`)
  if (f.campaign) parts.push(`past campaign (${f.campaign.split('.')[1] || 'got'})`)
  return parts.length ? parts.join(', ') : 'Everyone in the list'
}

/** Three small dots per channel: green agreed, red said no, grey not asked (promotional). */
export function PrefDots({ prefs }: { prefs: Prefs }) {
  return (
    <span className="inline-flex items-center gap-2">
      {(['whatsapp', 'sms', 'email'] as Channel[]).map((ch) => {
        const p = prefs?.[ch] || {}
        const no = p.service === 'no' && p.promo === 'no'
        const tone = no ? 'text-bad' : p.promo === 'yes' ? 'text-ok' : p.promo === 'no' ? 'text-warn' : 'text-faint'
        const label = no ? 'no messages' : p.promo === 'yes' ? 'agreed to promotions' : p.promo === 'no' ? 'service only' : 'promotions not asked'
        return (
          <span key={ch} title={`${CHANNEL_LABEL[ch]}: ${label}`} className={cn('inline-flex items-center', tone)}>
            <ChannelIcon channel={ch} />
            <span className="sr-only">{`${CHANNEL_LABEL[ch]}: ${label}`}</span>
          </span>
        )
      })}
    </span>
  )
}
