import type { ComponentType } from 'react'
import { allowed } from '@/components/layout/nav'
import { TodayPlan, NextBest } from '../../guide/dashboard'
import { attendanceTodayAllowed, crmAllowed, networkAllowed, promoKind } from '../access'
import { AttendanceToday } from '../attendance-today'
import { CrmHeading, type NetworkData } from '../network'
import { ServiceDesk } from '../service-desk'
import { quickShortcuts } from '../shortcuts'
import { AssignmentsPanel, NextMeeting, NotificationsPanel, PromoCard, QuickActions, TodayTasks, WeekCalendar } from '../widgets'
import type { AccessCtx, Dash, DashCtx, SourceKey } from './context'
import {
  BilledRange, CCampaigns, CCustomers, CFollowUps, CReplies, CSent, CashAndBank, CollectedRange, CollectedToday, CollectionsChart, CustomersOwe, ExpectedRevenue, ExpensesMonth, FollowUpsToday, JobsResolved,
  LeadsLost, LeadsWon, NChecks, NClaims, NCoupons, NDealers, NDistributors, NGifts, NInside, NOwed, NPayable, NPurchases, NRewardPoints, NSold, NStock, NTrend, NVendors, NetHead, NetNote, NewLeads, OpenPipeline, Outstanding,
  OverviewHeading, PipelineChart, RecentActivity, SourcesChart, TeamPerformance, WeOweVendors, WinRate, Welcome,
} from './pieces'
import type { Size, Span } from './spans'

export type Group = 'Top of the page' | 'Today' | 'Sales' | 'Service' | 'Money' | 'Network' | 'Team'
/** The hidden-widgets tray lists them in this order. */
export const GROUPS: Group[] = ['Top of the page', 'Today', 'Sales', 'Service', 'Money', 'Network', 'Team']

/**
 * One thing on the dashboard that can be hidden, moved and resized. The registry order below IS the default order.
 * A widget is drawn only when `access` says the person may have it and `has` has not found its figures missing, exactly the gates the
 * dashboard always had: the layout can hide, order and size, never reveal.
 */
export type WidgetDef = {
  /** Stable for ever: it is what the server keeps (lower case letters, digits, dash: the server's rule for an id). */
  id: string
  title: string
  /** One line about what it shows (the hidden-widgets tray). */
  description: string
  group: Group
  /** How wide it is when nothing is saved. */
  span: Span | ((c: DashCtx) => Span)
  size?: Size
  /** Starts a new section: a little more room above it. */
  section?: boolean
  /** Keeps its own height instead of filling the row (the next best action follows the page as it scrolls). */
  fill?: boolean
  /** In the standard arrangement, on phones and tablets (where everything stacks) it comes before this widget instead of after it. */
  phoneBefore?: string
  /** The shared figures it is drawn from: asked for only while it is drawn, and it waits for them (a placeholder while they load, the error if they fail). */
  needs?: SourceKey[]
  /** Shared figures it reads when they are there but does not wait for: also asked for while it is drawn. */
  uses?: SourceKey[]
  /** May this person have it at all (permission, plan feature). */
  access: (c: AccessCtx) => boolean
  /** Once its figures have loaded: are they there? `undefined` while they are not known yet. `false` means not drawn at all. */
  has?: (c: DashCtx) => boolean | undefined
  Component: ComponentType
}

const yes = () => true

/** Whether a part of the shared /dashboard figures came back (`undefined` until they have loaded). */
const dashHas = (key: 'leads' | 'services' | 'revenue' | 'performance' | 'activity') => (c: DashCtx) => (c.dash.data ? !!c.dash.data[key] : undefined)
const moneyHas = (pick: (o: NonNullable<DashCtx['money']['data']>, c: DashCtx) => unknown) => (c: DashCtx) => (c.money.data ? !!pick(c.money.data, c) : undefined)
/** The network figures: each needs the whole-company view (All branches) and its own part in the answer. */
const netHas = (pick: (d: NetworkData) => unknown) => (c: DashCtx) => (c.network.data ? c.network.data.allBranches && !!pick(c.network.data) : undefined)
const crmHas = (c: DashCtx) => (c.crm.data ? true : undefined)
const financeMoney = (c: AccessCtx) => c.finance && c.can('billing.view')
const mine = (c: AccessCtx) => c.can('tasks.view')

const netAccess = (c: AccessCtx) => networkAllowed(c.profile)
const crmAccess = (c: AccessCtx) => crmAllowed(c.profile)

export const REGISTRY: WidgetDef[] = [
  // ---------- Top of the page ----------
  { id: 'welcome', title: 'Welcome banner', description: 'The greeting with your summary for the day, Start my day and Ask Mango.', group: 'Top of the page', span: 8, uses: ['dash'], access: yes, Component: Welcome },
  { id: 'quick-actions', title: 'Quick actions', description: 'Shortcuts to start a lead, a service job, a quotation or a to-do.', group: 'Top of the page', span: 4, access: (c) => quickShortcuts(c.can).length > 0, Component: QuickActions },

  // ---------- Today ----------
  { id: 'plan', title: 'Today’s plan', description: 'What to do today, most urgent first, with filters and a day summary.', group: 'Today', span: 8, access: yes, Component: TodayPlan },
  { id: 'next-best', title: 'Next best action', description: 'The one thing to do next, today’s progress and your schedule.', group: 'Today', span: 4, fill: false, phoneBefore: 'plan', access: yes, Component: NextBest },
  { id: 'attendance', title: 'Today’s attendance', description: 'Who is in, on leave or not in yet today, and requests waiting for your approval.', group: 'Today', span: 12, access: (c) => attendanceTodayAllowed(c.profile, c.can), Component: AttendanceToday },
  { id: 'notifications', title: 'Notifications', description: 'Your latest notifications, with Mark all read.', group: 'Today', span: 4, access: yes, Component: NotificationsPanel },
  { id: 'assignments', title: 'Assignments', description: 'Your open to-dos, the ones other people gave you first.', group: 'Today', span: 4, access: mine, Component: AssignmentsPanel },
  { id: 'calendar', title: 'Week calendar', description: 'This week, with the to-dos of the day you pick.', group: 'Today', span: 4, access: mine, Component: WeekCalendar },
  { id: 'tasks-today', title: 'Today’s tasks', description: 'Your to-dos for today, overdue ones included, with tick boxes.', group: 'Today', span: 8, access: mine, Component: TodayTasks },
  { id: 'promo', title: 'Suggestion card', description: 'A card with one next step: choose a plan, install the app or speak a reminder.', group: 'Today', span: 4, access: (c) => promoKind(c.profile, c.installEvent) !== null, Component: PromoCard },
  { id: 'ring-win', title: 'Win rate', description: 'The share of your leads won in the date range.', group: 'Sales', span: 3, size: 'pair', needs: ['dash'], access: yes, has: dashHas('leads'), Component: WinRate },
  { id: 'ring-jobs', title: 'Jobs resolved', description: 'The share of new service jobs resolved in the date range.', group: 'Service', span: 3, size: 'pair', needs: ['dash'], access: yes, has: dashHas('services'), Component: JobsResolved },
  { id: 'next-meeting', title: 'Next call or meeting', description: 'Your next call or meeting today, with Reschedule and Mark done.', group: 'Today', span: (c) => meetingSpan(c.dash.data), access: mine, Component: NextMeeting },

  // ---------- Service ----------
  { id: 'service-desk', title: 'Service desk', description: 'Live tickets, money and crew: tiles, charts, the technicians and the latest tickets.', group: 'Service', span: 12, section: true, access: (c) => allowed(c.profile, { perm: 'services.view', feature: 'service' }), Component: ServiceDesk },

  // ---------- Business overview ----------
  { id: 'overview-heading', title: 'Business overview heading', description: 'The heading and the date range buttons that set the figures below it.', group: 'Money', span: 12, section: true, fill: false, access: yes, Component: OverviewHeading },
  { id: 'rev-today', title: 'Collected today', description: 'Payments received today.', group: 'Money', span: 3, size: 'tile', needs: ['dash'], access: yes, has: dashHas('revenue'), Component: CollectedToday },
  { id: 'rev-collected', title: 'Collected in the date range', description: 'Payments received in the date range.', group: 'Money', span: 3, size: 'tile', needs: ['dash'], access: yes, has: dashHas('revenue'), Component: CollectedRange },
  { id: 'rev-billed', title: 'Billed in the date range', description: 'Invoices raised in the date range.', group: 'Money', span: 3, size: 'tile', needs: ['dash'], access: yes, has: dashHas('revenue'), Component: BilledRange },
  { id: 'rev-outstanding', title: 'Outstanding', description: 'What customers still owe, with the overdue part.', group: 'Money', span: 3, size: 'tile', needs: ['dash'], access: yes, has: dashHas('revenue'), Component: Outstanding },
  { id: 'money-cash', title: 'Cash & bank', description: 'Cash and bank balances across every branch.', group: 'Money', span: 3, size: 'tile', needs: ['money'], access: (c) => financeMoney(c) && c.can('accounts.view'), has: moneyHas((o) => o.accounts), Component: CashAndBank },
  { id: 'money-owed', title: 'Customers owe', description: 'What customers owe you, with the overdue part.', group: 'Money', span: 3, size: 'tile', needs: ['money'], access: financeMoney, has: moneyHas((o) => o.sales), Component: CustomersOwe },
  { id: 'money-payable', title: 'We owe vendors', description: 'What you owe your vendors, with the overdue bills.', group: 'Money', span: 3, size: 'tile', needs: ['money'], access: financeMoney, has: moneyHas((o) => o.payables), Component: WeOweVendors },
  { id: 'money-expenses', title: 'Expenses this month', description: 'What was spent this month.', group: 'Money', span: 3, size: 'tile', needs: ['money'], access: financeMoney, has: moneyHas((o) => o.expenses), Component: ExpensesMonth },
  { id: 'lead-new', title: 'New leads', description: 'Leads added in the date range.', group: 'Sales', span: 2, size: 'tile', needs: ['dash'], access: yes, has: dashHas('leads'), Component: NewLeads },
  { id: 'lead-pipeline', title: 'Open pipeline', description: 'The value of the leads still open.', group: 'Sales', span: 2, size: 'tile', needs: ['dash'], access: yes, has: dashHas('leads'), Component: OpenPipeline },
  { id: 'lead-expected', title: 'Expected revenue', description: 'The open pipeline weighted by lead score.', group: 'Sales', span: 2, size: 'tile', needs: ['dash'], access: yes, has: dashHas('leads'), Component: ExpectedRevenue },
  { id: 'lead-won', title: 'Leads won', description: 'Leads won in the date range, with their value.', group: 'Sales', span: 2, size: 'tile', needs: ['dash'], access: yes, has: dashHas('leads'), Component: LeadsWon },
  { id: 'lead-lost', title: 'Leads lost', description: 'Leads lost in the date range, with the win rate.', group: 'Sales', span: 2, size: 'tile', needs: ['dash'], access: yes, has: dashHas('leads'), Component: LeadsLost },
  { id: 'lead-followups', title: 'Follow-ups today', description: 'Lead follow-ups due today, with the overdue ones.', group: 'Sales', span: 2, size: 'tile', needs: ['dash'], access: yes, has: dashHas('leads'), Component: FollowUpsToday },
  { id: 'chart-collections', title: 'Collections chart', description: 'Payments collected each month for the last 12 months.', group: 'Money', span: 8, needs: ['dash'], access: yes, has: dashHas('revenue'), Component: CollectionsChart },
  { id: 'chart-pipeline', title: 'Lead pipeline by stage', description: 'How many leads are in each stage.', group: 'Sales', span: 4, needs: ['dash'], access: yes, has: dashHas('leads'), Component: PipelineChart },
  { id: 'chart-sources', title: 'Lead sources', description: 'Where the new leads of the date range came from.', group: 'Sales', span: 4, needs: ['dash'], access: yes, has: dashHas('leads'), Component: SourcesChart },
  { id: 'team-performance', title: 'Team performance', description: 'Leads, wins and jobs resolved for each member of the team.', group: 'Team', span: 8, needs: ['dash'], access: yes, has: dashHas('performance'), Component: TeamPerformance },
  { id: 'recent-activity', title: 'Recent activity', description: 'The latest changes made by your team.', group: 'Team', span: (c) => activityDefaultSpan(c.dash.data), needs: ['dash'], access: yes, has: dashHas('activity'), Component: RecentActivity },

  // ---------- Partner network ----------
  { id: 'network-heading', title: 'Partner network heading', description: 'The heading of the vendor, distributor and dealer figures.', group: 'Network', span: 12, section: true, fill: false, access: netAccess, Component: NetHead },
  { id: 'network-note', title: 'Partner network notice', description: 'Says what to do when the branch switcher is not on All branches.', group: 'Network', span: 12, needs: ['network'], access: netAccess, has: (c) => (c.network.data ? !c.network.data.allBranches : undefined), Component: NetNote },
  { id: 'net-sold', title: 'Sold to the network', description: 'Sales to distributors and dealers in the date range.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.sales), Component: NSold },
  { id: 'net-owed', title: 'Partners owe us', description: 'What distributors and dealers owe you.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.receivables), Component: NOwed },
  { id: 'net-payable', title: 'We owe vendors (network)', description: 'Vendor bills you still have to pay.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.purchases), Component: NPayable },
  { id: 'net-purchases', title: 'Purchases (network)', description: 'Vendor bills and open purchase orders in the date range.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.purchases), Component: NPurchases },
  { id: 'net-distributors', title: 'Distributors', description: 'Active distributors and the new ones.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.partners?.distributors), Component: NDistributors },
  { id: 'net-dealers', title: 'Dealers', description: 'Active dealers and who they buy from.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.partners?.dealers), Component: NDealers },
  { id: 'net-vendors', title: 'Vendors with a portal', description: 'Vendors who have a portal login.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.partners?.vendors), Component: NVendors },
  { id: 'net-stock', title: 'Units in stock', description: 'Units with you, your distributors and your dealers.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.stock), Component: NStock },
  { id: 'net-claims', title: 'Open warranty claims', description: 'Claims still open and who has them.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.claims), Component: NClaims },
  { id: 'net-checks', title: 'Payments to check', description: 'Partner payments waiting to be checked or flagged.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.checks), Component: NChecks },
  { id: 'net-gifts', title: 'Gift requests waiting', description: 'Gift redemptions and direct gifts waiting to go out.', group: 'Network', span: 3, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.gifts), Component: NGifts },
  { id: 'net-reward-points', title: 'Outstanding reward points', description: 'Points distributors and dealers hold now. Only for those who may view Partner Rewards.', group: 'Network', span: 6, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.rewards), Component: NRewardPoints },
  { id: 'net-coupons', title: 'Active coupons', description: 'Coupons running today. Only for those who may view Partner Rewards.', group: 'Network', span: 6, size: 'tile', needs: ['network'], access: netAccess, has: netHas((d) => d.rewards), Component: NCoupons },
  { id: 'net-trend', title: 'Sales and purchases chart', description: 'Network sales and purchases for the last 12 months.', group: 'Network', span: 8, needs: ['network'], access: netAccess, has: netHas((d) => d.trend), Component: NTrend },
  { id: 'net-inside', title: 'Inside the network', description: 'What is waiting inside the network: dispatches, returns, shortages and orders.', group: 'Network', span: 4, needs: ['network'], access: netAccess, has: netHas((d) => d.sales || d.receivables), Component: NInside },

  // ---------- Customer CRM ----------
  { id: 'crm-heading', title: 'Customer CRM heading', description: 'The heading of the customer and campaign figures.', group: 'Network', span: 12, section: true, fill: false, access: crmAccess, Component: CrmHeading },
  { id: 'crm-customers', title: 'Customers', description: 'Customers in the CRM and how many agreed to offers.', group: 'Network', span: 3, size: 'tile', needs: ['crm'], access: crmAccess, has: crmHas, Component: CCustomers },
  { id: 'crm-campaigns', title: 'Campaigns', description: 'Campaigns this month and saved groups.', group: 'Network', span: 3, size: 'tile', needs: ['crm'], access: crmAccess, has: crmHas, Component: CCampaigns },
  { id: 'crm-sent', title: 'Messages sent', description: 'Messages sent this month and how many were delivered.', group: 'Network', span: 3, size: 'tile', needs: ['crm'], access: crmAccess, has: crmHas, Component: CSent },
  { id: 'crm-replies', title: 'Replies', description: 'Invitation answers and enquiries this month.', group: 'Network', span: 3, size: 'tile', needs: ['crm'], access: crmAccess, has: crmHas, Component: CReplies },
  { id: 'crm-followups', title: 'Follow-ups due', description: 'Customer follow-ups due and late.', group: 'Network', span: 3, size: 'tile', needs: ['crm'], access: crmAccess, has: crmHas, Component: CFollowUps },
]

const BY_ID = new Map(REGISTRY.map((w) => [w.id, w]))
export const widgetById = (id: string) => BY_ID.get(id)
export const isKnownWidget = (id: string) => BY_ID.has(id)

/** The widgets this person may have right now, in the default order (figures that came back without them are left out). */
export const presentWidgets = (c: DashCtx) => REGISTRY.filter((w) => w.access(c) && w.has?.(c) !== false)

/** Which shared figures to ask for: those of the widgets that are drawn (not hidden), or all of them while the arrangement is being edited. */
export function wantedSources(c: AccessCtx, hidden: ReadonlySet<string>, everything: boolean): Record<SourceKey, boolean> {
  const out: Record<SourceKey, boolean> = { dash: false, network: false, crm: false, money: false }
  for (const w of REGISTRY) {
    if (!w.access(c) || (!everything && hidden.has(w.id))) continue
    for (const s of [...(w.needs || []), ...(w.uses || [])]) out[s] = true
  }
  return out
}

/** How wide Next call or meeting is when nothing is saved: it fills what the two rings (Win rate, Jobs resolved) leave of their row. */
export function meetingSpan(d: Dash | undefined): 12 | 9 | 6 {
  const rings = d ? (d.leads ? 1 : 0) + (d.services ? 1 : 0) : 2
  return rings === 2 ? 6 : rings === 1 ? 9 : 12
}

/** How wide Recent activity is when nothing is saved: it fills what is left of the last row of charts, as it always did. */
export function activityDefaultSpan(d: Dash | undefined): 12 | 8 | 4 {
  const used = d ? (d.revenue ? 2 : 0) + (d.leads ? 2 : 0) + (d.performance ? 2 : 0) : 0
  return used % 3 === 0 ? 12 : used % 3 === 1 ? 8 : 4
}

export const defaultSpan = (w: WidgetDef, c: DashCtx): Span => (typeof w.span === 'function' ? w.span(c) : w.span)

/**
 * Where each widget stands when everything is stacked (phones, tablets), in the standard arrangement: the drawn order, except that a
 * widget with `phoneBefore` moves to just before that widget (the next best action above today's plan, as it always was).
 * A saved arrangement is never reordered: it stacks in the order it was saved in.
 */
export function stackedOrder(ids: string[]): Map<string, number> {
  const out = [...ids]
  for (const id of ids) {
    const before = widgetById(id)?.phoneBefore
    const to = before ? out.indexOf(before) : -1
    if (to < 0) continue
    out.splice(out.indexOf(id), 1)
    out.splice(out.indexOf(before as string), 0, id)
  }
  return new Map(out.map((id, n) => [id, n]))
}
