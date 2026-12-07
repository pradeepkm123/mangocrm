import { lazy } from 'react'
import { MapPinned } from 'lucide-react'
import type { ModuleDef } from '@/modules'

export default {
  nav: [{ order: 120, to: '/field-visits', label: 'Field Visits', icon: MapPinned, kicker: 'Field sales', perm: ['field.use', 'field.view_team'], feature: 'field' }],
  routes: [{ path: '/field-visits', perm: ['field.use', 'field.view_team'], feature: 'field', element: lazy(() => import('./FieldVisitsPage')) }],
} satisfies ModuleDef
