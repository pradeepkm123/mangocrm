import { lazy } from 'react'
import { FolderArchive } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/**
 * Old Data (docs/modules/olddata.md): every staff login sends in the company's old papers and spreadsheets (payment receipts, invoices,
 * customer and vendor details, ledgers) and sees only what they sent. Finance and the Super Admin (`olddata.manage`) receive them: the
 * inbox, the archive of filed papers and the register of old records are tabs that only they are given, on the same page. Vendor,
 * distributor and dealer logins and customers never reach it: the menu does not list it and the API answers them as if it did not exist.
 */
export default {
  nav: [{ order: 91.5, to: '/old-data', label: 'Old Data', icon: FolderArchive, kicker: 'Old papers & ledgers', perm: 'olddata.upload', feature: 'billing' }],
  routes: [{ path: '/old-data', perm: 'olddata.upload', feature: 'billing', element: lazy(() => import('./OldDataPage')) }],
} satisfies ModuleDef
