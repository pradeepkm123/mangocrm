import { lazy } from 'react'
import { CalendarClock, FileText, ListChecks, MessagesSquare, UserMinus } from 'lucide-react'
import { api } from '@/lib/api'
import type { NavItem } from '@/components/layout/nav'
import type { ModuleRoute } from '@/modules'
import type { ExitList, InterviewList, Listed, NoticeList } from './types'

/**
 * The pages of "Exit Management" (docs/HRMS_PLAN.md, phase H4): resignations, notice periods, exit clearance, exit interviews, and the relieving
 * and experience letters. Every one is HR's and the Super Admin's (`hrms.manage`): the menu shows them to nobody else, and the route says "This page
 * is for HR only" to anyone who opens one by its address. The employee whose exit it is has no page, and vendors, distributors, dealers and customers
 * have none either. The Human Resources module (../module.ts) adds these to its own lists. The slot 249.45 is kept for the settlement page (phase H5).
 */
const feature = 'attendance'
const at = { parent: '/hrms', kicker: 'HR', feature, perm: 'hrms.manage', section: 'Exit Management' } as const

export const exitNav: NavItem[] = [
  {
    ...at,
    order: 249.41,
    to: '/hrms/exits',
    label: 'Resignations',
    icon: UserMinus,
    // Resignations that wait for a person to act: recorded ones wait for a review, reviewed ones for the Super Admin's approval.
    badge: {
      queryKey: ['hrms', 'badge', 'exits'],
      fetch: async () => {
        const { counts } = (await api<Listed<ExitList>>('/hrms/exits?limit=1')).data
        return counts.recorded + counts.under_review
      },
      label: (n) => `${n} waiting for review or approval`,
    },
  },
  {
    ...at,
    order: 249.42,
    to: '/hrms/exits/notice',
    label: 'Notice Period Tracking',
    icon: CalendarClock,
    // Cases whose last working day is today or has passed.
    badge: {
      queryKey: ['hrms', 'badge', 'exit-notice'],
      fetch: async () => {
        const { counts } = (await api<Listed<NoticeList>>('/hrms/exits/notice?limit=1')).data
        return counts.lastDay + counts.overdue
      },
      label: (n) => `${n} at or past the last working day`,
    },
  },
  // No count on Exit Clearance: the server counts pending items by reading every open case, which is too much work for a menu that refreshes.
  { ...at, order: 249.43, to: '/hrms/exits/clearance', label: 'Exit Clearance', icon: ListChecks },
  {
    ...at,
    order: 249.44,
    to: '/hrms/exits/interviews',
    label: 'Exit Interviews',
    icon: MessagesSquare,
    // Interviews that are fixed and not yet held.
    badge: {
      queryKey: ['hrms', 'badge', 'exit-interviews'],
      fetch: async () => (await api<Listed<InterviewList>>('/hrms/exits/interviews?limit=1')).data.counts.scheduled,
      label: (n) => `${n} not held yet`,
    },
  },
  { ...at, order: 249.46, to: '/hrms/exits/letters', label: 'Relieving & Experience Letters', icon: FileText },
]

export const exitRoutes: ModuleRoute[] = [
  { path: '/hrms/exits', perm: 'hrms.manage', feature, element: lazy(() => import('./ResignationsPage')) },
  { path: '/hrms/exits/notice', perm: 'hrms.manage', feature, element: lazy(() => import('./NoticePage')) },
  { path: '/hrms/exits/clearance', perm: 'hrms.manage', feature, element: lazy(() => import('./ClearancePage')) },
  { path: '/hrms/exits/interviews', perm: 'hrms.manage', feature, element: lazy(() => import('./InterviewsPage')) },
  { path: '/hrms/exits/letters', perm: 'hrms.manage', feature, element: lazy(() => import('./LettersPage')) },
]
