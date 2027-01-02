import type { Profile } from '@/lib/types'
import { allowed } from '@/components/layout/nav'

/**
 * Who may have which part of the dashboard at all: the gates the dashboard always had, kept in one place so the widget list
 * (layout/registry.ts) and the widgets draw from the same rule. The arrangement can hide, order and size; it never opens what these refuse.
 */

const NETWORK_PERMS = ['customers.view', 'vendors.view', 'billing.view', 'purchases.view', 'inventory.view', 'warranty.view', 'payments.verify', 'rewards.view']
/** Who may see the partner network figures at all (each figure then shows only when the API returned it). */
export const networkAllowed = (profile: Profile | null) => allowed(profile, { perm: NETWORK_PERMS, feature: 'billing' })
/** Who may see the customer CRM figures. */
export const crmAllowed = (profile: Profile | null) => allowed(profile, { perm: 'outreach.view', feature: 'whatsapp' })

/** Who gets the Today card: managers on a plan with attendance. */
export const attendanceTodayAllowed = (profile: Profile | null, can: (p: string) => boolean) =>
  !!profile && (profile.platformRole === 'superadmin' || profile.features.includes('attendance')) && (can('attendance.view_team') || can('attendance.manage'))

/** Which call-to-action card this person gets: choose a plan, install the app, speak a reminder; none when nothing fits. */
export function promoKind(profile: Profile | null, installEvent: boolean): 'plan' | 'install' | 'speak' | null {
  const s = profile?.subscription
  const admin = profile?.permissions.includes('settings.manage') && profile.platformRole !== 'superadmin' && profile.plans !== false
  if (admin && s && (s.kind === 'trial' || s.kind === 'free' || (s.daysLeft != null && s.daysLeft <= 14))) return 'plan'
  if (installEvent) return 'install'
  if (profile?.permissions.includes('tasks.create')) return 'speak'
  return null
}
