import { useQuery } from '@tanstack/react-query'
import { Boxes, CalendarClock, CalendarDays, ClipboardCheck, FileBarChart, FileText, FolderLock, HandCoins, History, IdCard, ListChecks, MessageSquarePlus, MessagesSquare, Newspaper, Package, Receipt, ScrollText, ShieldAlert, ShieldCheck, Undo2, UserMinus, UserRoundCheck, Wrench } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { ErrorState, PageHeader } from '@/components/ui/misc'
import { can } from '@/store/auth'
import type { Dashboard as AssetDashboard } from './assets/types'
import { useExitMeta } from './exit/util'
import { useSettlementMeta } from './settlement/util'
import type { Overview } from './types'
import { plural } from './util'
import { AreaLanding, AreasSkeleton, type Area, type Stat } from './AreaCards'

/** The server counted from a capped number of records (its answer says so with `truncated` and the `cap`): say so in words, so a count is never read as complete. */
const countedFrom = (truncated: boolean | undefined, cap: number | undefined, what = 'the first {n} records') => (truncated && cap ? ` Counted from ${what.replace('{n}', cap.toLocaleString('en-IN'))}.` : '')

/**
 * The Human Resources landing page (HR and the Super Admin): one card for every HR page in the menu, each with the numbers that need a look,
 * all counted from the data when the page opens. A page whose numbers were not returned (or that has none to give) is still a card, with no tiles:
 * nothing is counted here that the server did not count, and no page can be left without a way in from this page.
 */
export default function HrmsHome() {
  const q = useQuery({ queryKey: ['hrms', 'overview'], queryFn: () => get<Overview>('/hrms/overview') })
  const o = q.data
  // The asset counts come from the asset dashboard (the overview has none), and only for the people who may see it.
  const assets = useQuery({ queryKey: ['hrms', 'assets', 'dashboard', { branch: '' }], queryFn: () => get<AssetDashboard>('/hrms/assets/dashboard'), enabled: can('hrms.manage') })
  const ad = assets.data
  // The exit counts are the ones the resignations list returns (it counts the cases the person may see), and only for the people who may see it.
  const exits = useExitMeta(can('hrms.manage'))
  const ec = exits.data?.counts
  // The settlement counts are the ones the settlements list returns, and only for the people who may see it.
  const settlements = useSettlementMeta(can('hrms.manage'))
  const sc = settlements.data?.counts
  const areas: Area[] = o
    ? [
        {
          to: '/hrms/updates', icon: Newspaper, section: 'Employee Engagement', title: 'Company News & Announcements',
          text: `Write news and notices for everyone, a branch or chosen people. See who has read them and who still has to acknowledge.${countedFrom(o.announcements.awaitingTruncated, o.announcements.awaitingCap, 'the newest {n} posts that ask for acknowledgement')}`,
          stats: [
            { label: 'Live', value: o.announcements.published },
            { label: 'Pinned', value: o.announcements.pinned },
            { label: 'Waiting for acknowledgement', value: o.announcements.awaitingAcknowledgement, tone: o.announcements.awaitingAcknowledgement ? 'warn' : 'ok' },
            { label: 'Scheduled', value: o.announcements.scheduled },
            { label: 'Drafts', value: o.announcements.draft },
          ],
        },
        {
          to: '/hrms/events', icon: CalendarDays, section: 'Employee Engagement', title: 'Company Events',
          text: `Set up lunches, training days and get-togethers. Invite people, see who is coming, mark who came and add photographs.${countedFrom(o.events.awaitingTruncated, o.events.awaitingCap, 'the nearest {n} events')}`,
          stats: [
            { label: 'Coming up', value: o.events.upcoming },
            { label: 'Answers still missing', value: o.events.awaitingReplies, tone: o.events.awaitingReplies ? 'warn' : 'ok' },
            { label: 'Scheduled', value: o.events.scheduled },
            { label: 'Drafts', value: o.events.draft },
            { label: 'Held so far', value: o.events.past },
          ],
        },
        {
          to: '/hrms/feedback', icon: MessageSquarePlus, section: 'Employee Engagement', title: 'Feedback & Complaints',
          text: 'Send feedback or a confidential complaint yourself, as any employee can, and follow the tickets you sent. Everyone else\'s are in Complaints & Grievances.',
          stats: [],
        },
        // Only the counts the overview really returns, and only for the tickets the person may read.
        ...(o.grievances
          ? [{
              to: '/hrms/grievances', icon: ShieldAlert, section: 'Employee Engagement' as const, title: 'Complaints & Grievances',
              text: 'Feedback and complaints from employees: who is handling each, what waits for an answer, and what the employee has asked to reopen.',
              stats: [
                { label: 'Open', value: o.grievances.open },
                { label: 'Not assigned', value: o.grievances.unassigned, tone: o.grievances.unassigned ? 'warn' : 'ok' },
                { label: 'Urgent', value: o.grievances.urgent, tone: o.grievances.urgent ? 'warn' : 'ok' },
                { label: 'Reopening asked for', value: o.grievances.reopenRequests, tone: o.grievances.reopenRequests ? 'warn' : 'ok' },
              ] satisfies Stat[],
            }]
          : []),
        {
          to: '/hrms/employees', icon: IdCard, section: 'Employee Management', title: 'Employee Directory',
          text: 'Find anyone in the company and open their page: the details HR owns, their documents, what they hold and their leaving process.',
          stats: [{ label: 'Active employees', value: o.employees.active }],
        },
        // The documents and policies counts come from the overview itself (the server counts them when it answers); without them the card has no tiles.
        {
          to: '/hrms/documents?tab=missing', icon: FolderLock, section: 'Employee Management', title: 'Employee Documents',
          text: `The papers every employee must have, the ones that are still missing, and the letters and certificates issued to people.${countedFrom(o.documents?.truncated, o.documents?.cap)}`,
          stats: o.documents
            ? [
                { label: 'Employees with a paper missing', value: o.documents.employeesMissing, tone: o.documents.employeesMissing ? 'warn' : 'ok' },
                { label: 'Papers missing in all', value: o.documents.missing, tone: o.documents.missing ? 'warn' : 'ok' },
                { label: 'Papers required of everyone', value: o.documents.required },
              ]
            : [],
        },
        {
          to: '/hrms/templates', icon: FileText, section: 'Employee Management', title: 'Document Templates',
          text: 'The wording of the letters HR makes: offer, appointment, agreement, salary revision, relieving and experience. Only an approved template makes a letter.',
          stats: [],
        },
        {
          to: '/hrms/payslips', icon: Receipt, section: 'Employee Management', title: 'Payslip Files',
          text: 'One PDF payslip per employee, made from a finalised payroll month and filed in each person\'s vault.',
          stats: [],
        },
        // Only what the resignations list really returns: without it the cards of the exit pages have no tiles.
        {
          to: '/hrms/exits', icon: UserMinus, section: 'Exit Management', title: 'Exit Management',
          text: 'Resignations from the first record to the last day: review and approval, notice, handover, clearance, the exit interview and the letters.',
          stats: ec
            ? [
                { label: 'Open resignations', value: ec.open },
                { label: 'Waiting for review', value: ec.recorded, tone: ec.recorded ? 'warn' : 'ok' },
                { label: 'Waiting for approval', value: ec.under_review, tone: ec.under_review ? 'warn' : 'ok' },
                { label: 'Serving notice', value: ec.approved },
                { label: 'Past the last working day', value: ec.overdue, tone: ec.overdue ? 'warn' : 'ok' },
              ]
            : [],
        },
        {
          to: '/hrms/exits/notice', icon: CalendarClock, section: 'Exit Management', title: 'Notice Period Tracking',
          text: 'Who is serving notice, whose last working day is today, and whose has passed.',
          stats: ec ? [{ label: 'Serving notice', value: ec.approved }, { label: 'Past the last working day', value: ec.overdue, tone: ec.overdue ? 'warn' : 'ok' }] : [],
        },
        {
          to: '/hrms/exits/clearance', icon: ListChecks, section: 'Exit Management', title: 'Exit Clearance',
          text: 'The things that must be cleared before an exit can be completed: the work, the customers, the assets, the accounts and the interview.',
          stats: [],
        },
        {
          to: '/hrms/exits/interviews', icon: MessagesSquare, section: 'Exit Management', title: 'Exit Interviews',
          text: 'Schedule the interview and record what was said and the answer on hiring them again. The employee is told nothing.',
          stats: [],
        },
        // Only what the settlements list really returns: without it the card has no tiles.
        {
          to: '/hrms/settlements', icon: HandCoins, section: 'Exit Management', title: 'Full & Final Settlement',
          text: 'What each leaver is owed and owes: the lines and their sources, three confirmations, HR and Super Admin approval, the payment record and the statement.',
          stats: sc
            ? [
                { label: 'Drafts', value: sc.draft },
                { label: 'Waiting for HR approval', value: sc.verified, tone: sc.verified ? 'warn' : 'ok' },
                { label: 'Waiting for the Super Admin', value: sc.hr_approved, tone: sc.hr_approved ? 'warn' : 'ok' },
                { label: 'Waiting for payment', value: sc.approved, tone: sc.approved ? 'warn' : 'ok' },
                { label: 'Paid', value: sc.paid },
              ]
            : [],
        },
        {
          to: '/hrms/exits/letters', icon: FileText, section: 'Exit Management', title: 'Relieving & Experience Letters',
          text: 'Make the relieving letter and the experience certificate once the resignation is approved and the clearance is complete.',
          stats: [],
        },
        // Only what the asset dashboard really returns: without it the cards of the asset pages have no tiles.
        {
          to: '/hrms/assets', icon: Boxes, section: 'Asset Management', title: 'Asset Management',
          text: 'The company\'s laptops, phones and tools: who holds each one, what is being repaired, what is due back and which warranties are ending.',
          stats: ad
            ? [
                { label: 'Assets', value: ad.counts.total },
                { label: 'With employees', value: ad.holding },
                { label: 'Returns waiting for approval', value: ad.attention.returnsWaitingApproval, tone: ad.attention.returnsWaitingApproval ? 'warn' : 'ok' },
                { label: 'Overdue for return', value: ad.attention.overdueReturns, tone: ad.attention.overdueReturns ? 'warn' : 'ok' },
                { label: 'Warranty ending soon', value: ad.warranty.expiring, tone: ad.warranty.expiring ? 'warn' : 'ok' },
                { label: 'Missing', value: ad.counts.missing, tone: ad.counts.missing ? 'warn' : 'ok' },
              ]
            : [],
        },
        {
          to: '/hrms/assets/inventory', icon: Package, section: 'Asset Management', title: 'Asset Inventory',
          text: 'Every asset the company owns, what state it is in and who holds it.',
          stats: ad ? [{ label: 'Assets', value: ad.counts.total }, { label: 'Available', value: ad.counts.available }, { label: 'Missing', value: ad.counts.missing, tone: ad.counts.missing ? 'warn' : 'ok' }] : [],
        },
        {
          to: '/hrms/assets/assignments', icon: UserRoundCheck, section: 'Asset Management', title: 'Asset Assignment',
          text: 'Give an asset to an employee, print its handover form, and record the employee\'s signed acknowledgment.',
          stats: ad ? [{ label: 'With employees', value: ad.holding }, { label: 'Handovers not acknowledged', value: ad.attention.handoversNotAcknowledged, tone: ad.attention.handoversNotAcknowledged ? 'warn' : 'ok' }] : [],
        },
        {
          to: '/hrms/assets/returns', icon: Undo2, section: 'Asset Management', title: 'Asset Returns',
          text: 'Take an asset back, inspect it against the condition it was handed over in, and have a second person approve the return.',
          stats: ad
            ? [
                { label: 'Returns waiting for approval', value: ad.attention.returnsWaitingApproval, tone: ad.attention.returnsWaitingApproval ? 'warn' : 'ok' },
                { label: 'Overdue for return', value: ad.attention.overdueReturns, tone: ad.attention.overdueReturns ? 'warn' : 'ok' },
              ]
            : [],
        },
        {
          to: '/hrms/assets/repairs', icon: Wrench, section: 'Asset Management', title: 'Repair & Maintenance',
          text: 'Repair requests for company assets: the service provider, warranty service, temporary replacements and what each repair cost.',
          stats: ad ? [{ label: 'Open repairs', value: ad.attention.openRepairs }] : [],
        },
        {
          to: '/hrms/assets/audits', icon: ClipboardCheck, section: 'Asset Management', title: 'Asset Audit',
          text: 'Check that the assets are where the register says they are, and compare what an employee holds with what they have.',
          stats: ad ? [{ label: 'Open audits', value: ad.attention.openAudits }] : [],
        },
        {
          to: '/hrms/reports', icon: FileBarChart, section: 'Administration', title: 'HR Reports',
          text: 'Choose a report, set its filters and run it, or download it as a CSV. Every export is recorded in the audit history.',
          stats: [],
        },
        {
          to: '/hrms/policies', icon: ScrollText, section: 'Administration', title: 'Policies',
          text: 'The company\'s HR policies and every version of each. Employees read one only through a Company News announcement you write.',
          stats: o.policies ? [{ label: 'Current', value: o.policies.current }, { label: 'Drafts', value: o.policies.draft }] : [],
        },
        {
          to: '/hrms/access', icon: ShieldCheck, section: 'Administration', title: 'Roles & Permissions',
          text: 'Who holds the HR rights, and why nobody else does. This page only reads: it changes nothing.',
          stats: [],
        },
        {
          to: '/hrms/audit', icon: History, section: 'Administration', title: 'Audit History',
          text: 'Every action taken in the HR area: who did it, when, and what changed.',
          stats: [{ label: 'Latest action', value: o.recent[0] ? fmtDateTime(o.recent[0].createdAt) : 'None yet' }],
        },
      ]
    : []
  // The cards of exits, settlements and assets come from requests of their own. Wait for them (whether they answer or fail), so the cards do not arrive one by one and push the page down.
  const ready = !!o && !assets.isLoading && !exits.isLoading && !settlements.isLoading
  return (
    <div className="page-in @container mx-auto w-full max-w-[1680px]">
      <PageHeader
        kicker="HR"
        title="Human Resources"
        subtitle={ready ? `${plural(o.employees.active, 'active employee')} in the company. Only HR and the Super Admin see this page.` : 'Only HR and the Super Admin see this page.'}
      />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !ready ? <AreasSkeleton /> : <AreaLanding areas={areas} recent={o.recent} />}
    </div>
  )
}
