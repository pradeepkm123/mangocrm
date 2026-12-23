import { lazy } from 'react'
import { Briefcase } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** Job Vacancies: everyone sees the open jobs; HR and the Super Admin post, edit and delete them. */
export default {
  nav: [{ order: 248, to: '/vacancies', label: 'Job Vacancies', icon: Briefcase, kicker: 'HR', perm: 'vacancies.view' }],
  routes: [{ path: '/vacancies', perm: 'vacancies.view', element: lazy(() => import('./VacanciesPage')) }],
} satisfies ModuleDef
