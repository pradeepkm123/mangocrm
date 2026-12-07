import { lazy } from 'react'
import { FolderKanban } from 'lucide-react'
import type { ModuleDef } from '@/modules'

const feature = 'leads'
const perm = 'projects.view'

export default {
  nav: [{ order: 190, to: '/projects', label: 'Projects', icon: FolderKanban, kicker: 'Delivery', perm, feature }],
  routes: [
    { path: '/projects', perm, feature, element: lazy(() => import('./ProjectsPage')) },
    { path: '/projects/:id', perm, feature, element: lazy(() => import('./ProjectDetail')) },
    { path: '/projects/:id/report', perm, feature, element: lazy(() => import('./ProjectReport')) },
  ],
} satisfies ModuleDef
