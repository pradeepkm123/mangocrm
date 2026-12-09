import { lazy } from 'react'
import { HardHat, PackageX, ShieldCheck } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** Service operations: My Jobs (technicians), Warranty & Service, material Issues, service settings and crew stats. */
export default {
  nav: [
    { order: 30, to: '/jobs', label: 'My Jobs', icon: HardHat, kicker: 'Field work', perm: 'services.view', feature: 'service', mobile: true, when: (p) => p.role.key === 'technician' || p.role.worksLike === 'technician' },
    { order: 200, to: '/warranty', label: 'Warranty & Service', icon: ShieldCheck, kicker: 'After-sales', perm: 'warranty.view', feature: 'service' },
    { order: 210, to: '/issues', label: 'Issues', icon: PackageX, kicker: 'Materials', perm: ['materials.use', 'materials.approve'], feature: 'service' },
  ],
  routes: [
    { path: '/jobs', perm: 'services.view', feature: 'service', element: lazy(() => import('./JobsPage')) },
    { path: '/warranty', perm: 'warranty.view', feature: 'service', element: lazy(() => import('./WarrantyPage')) },
    { path: '/warranty/:id', perm: 'warranty.view', feature: 'service', element: lazy(() => import('./WarrantyDetail')) },
    { path: '/issues', perm: ['materials.use', 'materials.approve'], feature: 'service', element: lazy(() => import('./IssuesPage')) },
    { path: '/services/settings', perm: 'settings.manage', feature: 'service', element: lazy(() => import('./ServiceSettingsPage')) },
    { path: '/services/crew', perm: 'services.assign', feature: 'service', element: lazy(() => import('./CrewPage')) },
    { path: '/services/:id/print', perm: 'services.view', feature: 'service', element: lazy(() => import('./ServiceBillPrint')) },
  ],
} satisfies ModuleDef
