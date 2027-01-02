import { lazy } from 'react'
import { CalendarDays, History, MessageSquareText, Newspaper, ShieldAlert, UsersRound } from 'lucide-react'
import { api, get } from '@/lib/api'
import { can } from '@/store/auth'
import type { ModuleDef } from '@/modules'
import { docsNav, docsRoutes } from './docs/pages'
import { assetsNav, assetsRoutes } from './assets/pages'
import { exitNav, exitRoutes } from './exit/pages'
import { settlementNav, settlementRoutes } from './settlement/pages'
import { reportsNav, reportsRoutes } from './reports/pages'
import { policiesNav, policiesRoutes } from './policies/pages'
import { accessNav, accessRoutes } from './access/pages'

/**
 * Human Resources (docs/HRMS_PLAN.md, phases H0 and H1). The group, its landing page and the audit history are HR's and the
 * Super Admin's (`hrms.manage`). The two pages inside "Employee Engagement" are every employee's (`hrms.self`): HR sees them
 * as part of the group, with the management tools on the same pages; an ordinary employee, who cannot see the group, gets
 * "Company Updates" and "Company Events" as plain entries of their own. Partner logins never reach any of it.
 * Later phases add their pages under the other headings of the group (NAV_SECTIONS in components/layout/nav.ts).
 */
const feature = 'attendance'
const group = { parent: '/hrms', kicker: 'HR', feature } as const

export default {
  nav: [
    { order: 249, to: '/hrms', label: 'Human Resources', icon: UsersRound, kicker: 'HR', perm: 'hrms.manage', feature },
    {
      ...group,
      order: 249.1,
      to: '/hrms/updates',
      label: 'Company Updates',
      labelFor: (p) => (p.permissions.includes('hrms.manage') ? 'Company News' : 'Company Updates'),
      icon: Newspaper,
      perm: 'hrms.self',
      section: 'Employee Engagement',
      // Updates the person has not opened yet. HR works from the manage tab (and the landing page counts what is waiting), so no badge for HR.
      badge: {
        queryKey: ['hrms', 'badge', 'updates'],
        fetch: async () => (can('hrms.manage') ? 0 : (await get<{ counts: { unread: number } }>('/hrms/my/updates?limit=1')).counts.unread),
        label: (n) => `${n} unread`,
      },
    },
    {
      ...group,
      order: 249.2,
      to: '/hrms/events',
      label: 'Company Events',
      icon: CalendarDays,
      perm: 'hrms.self',
      section: 'Employee Engagement',
      // Coming events the person has not answered.
      badge: {
        queryKey: ['hrms', 'badge', 'events'],
        fetch: async () => (can('hrms.manage') ? 0 : (await api<{ meta: { total: number } }>('/hrms/my/events?state=upcoming&response=pending&limit=1')).meta.total),
        label: (n) => `${n} to answer`,
      },
    },
    {
      ...group,
      order: 249.3,
      to: '/hrms/feedback',
      label: 'Feedback & Complaints',
      icon: MessageSquareText,
      perm: 'hrms.self',
      section: 'Employee Engagement',
      // The person's own tickets that wait for them: an answer HR asked for, or an answer to check and accept. HR sends tickets too, so it counts for them as well.
      badge: {
        queryKey: ['hrms', 'badge', 'feedback'],
        fetch: async () => {
          const waiting = (status: string) => api<{ meta: { total: number } }>(`/hrms/my/feedback?status=${status}&limit=1`).then((r) => r.meta.total)
          return (await waiting('waiting_employee')) + (await waiting('resolved'))
        },
        label: (n) => `${n} waiting for you`,
      },
    },
    {
      ...group,
      order: 249.4,
      to: '/hrms/grievances',
      label: 'Complaints & Grievances',
      icon: ShieldAlert,
      perm: 'hrms.manage',
      section: 'Employee Engagement',
      // Tickets that need an officer: new ones nobody has looked at, and requests to reopen. Counted by the server under the visibility rule, so a ticket the person may not read is never in the number.
      badge: {
        queryKey: ['hrms', 'badge', 'grievances'],
        fetch: async () => {
          const { counts } = await get<{ counts: { byStatus: { submitted: number; reopen_requested: number } } }>('/hrms/grievances?limit=1')
          return counts.byStatus.submitted + counts.byStatus.reopen_requested
        },
        label: (n) => `${n} need attention`,
      },
    },
    ...docsNav, // Employee Management: directory, documents, templates, payslip files (docs/pages.ts)
    ...exitNav, // Exit Management: resignations, notice, clearance, interviews, letters (exit/pages.ts)
    ...settlementNav, // Exit Management: full and final settlement (settlement/pages.ts)
    ...assetsNav, // Asset Management: dashboard, inventory, assignment, returns, repairs, audit (assets/pages.ts)
    ...reportsNav, // Administration: HR Reports (reports/pages.ts)
    ...policiesNav, // Administration: Policies (policies/pages.ts)
    ...accessNav, // Administration: Roles & Permissions (access/pages.ts)
    { ...group, order: 249.9, to: '/hrms/audit', label: 'Audit History', icon: History, perm: 'hrms.manage', section: 'Administration' },
  ],
  routes: [
    { path: '/hrms', perm: 'hrms.manage', feature, element: lazy(() => import('./HrmsHome')) },
    { path: '/hrms/updates', perm: 'hrms.self', feature, element: lazy(() => import('./UpdatesPage')) },
    { path: '/hrms/events', perm: 'hrms.self', feature, element: lazy(() => import('./EventsPage')) },
    { path: '/hrms/feedback', perm: 'hrms.self', feature, element: lazy(() => import('./feedback/FeedbackPage')) },
    { path: '/hrms/grievances', perm: 'hrms.manage', feature, element: lazy(() => import('./feedback/GrievancesPage')) },
    ...docsRoutes,
    ...exitRoutes,
    ...settlementRoutes,
    ...assetsRoutes,
    ...reportsRoutes,
    ...policiesRoutes,
    ...accessRoutes,
    { path: '/hrms/audit', perm: 'hrms.manage', feature, element: lazy(() => import('./AuditPage')) },
  ],
} satisfies ModuleDef
