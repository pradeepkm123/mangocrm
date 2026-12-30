import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BarChart3, Gauge, Landmark, Network, Plus, Settings2, ShoppingCart, TrendingUp } from 'lucide-react'
import { get } from '@/lib/api'
import { DOC_TYPES, type DocType } from '@/lib/types'
import { inrShort } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { PageHeader, SkeletonRows, StatTabs, type Tone } from '@/components/ui/misc'
import { CreateNewDialog } from './CreateNew'

export const statusTone = (s: string): Tone =>
  s === 'Paid' || s === 'Approved' || s === 'Converted' || s === 'Issued'
    ? 'ok'
    : s === 'Unpaid' || s === 'Rejected'
      ? 'bad'
      : s === 'Partially Paid' || s === 'Sent'
        ? 'warn'
        : s === 'Cancelled'
          ? 'neutral'
          : 'info'

const DocsTab = lazy(() => import('./tabs/DocsTab'))
const OverviewTab = lazy(() => import('./tabs/OverviewTab'))
const InsightsTab = lazy(() => import('./tabs/InsightsTab'))
const PurchasesTab = lazy(() => import('./tabs/PurchasesTab'))
const BuyingTab = lazy(() => import('./tabs/BuyingTab'))
const ExpensesTab = lazy(() => import('./tabs/ExpensesTab'))
const ProductsTab = lazy(() => import('./tabs/ProductsTab'))
const InventoryTab = lazy(() => import('./tabs/InventoryTab'))
const CustomersTab = lazy(() => import('./tabs/CustomersTab'))
const VendorsTab = lazy(() => import('./tabs/VendorsTab'))
const ReportsTab = lazy(() => import('./tabs/ReportsTab'))
const SettingsTab = lazy(() => import('./tabs/SettingsTab'))
const PartnersTab = lazy(() => import('../partners/PartnersTab'))
const ChecksTab = lazy(() => import('../payproof/ChecksTab'))

type TabKey = 'overview' | 'insights' | DocType | 'purchases' | 'buying' | 'expenses' | 'products' | 'inventory' | 'customers' | 'vendors' | 'partners' | 'checks' | 'reports' | 'settings'
/** perm: every one is needed, or any one of them with `any` (the tab's own views check theirs). */
type TabDef = { key: TabKey; label: string; perm: string[]; any?: boolean; color: string; count?: string; icon?: typeof Gauge }

/** Tabs in the reference product's order; each one is shown only with its permission. */
const TABS: TabDef[] = [
  { key: 'overview', label: 'Overview', perm: ['billing.view'], color: '#6d4aff', icon: Gauge },
  { key: 'insights', label: 'Insights', perm: ['billing.view'], color: '#2f6fe4', icon: TrendingUp },
  { key: 'invoice', label: 'Invoices', perm: ['billing.view'], color: '#2e9e6a', count: 'invoice' },
  { key: 'quotation', label: 'Quotations', perm: ['billing.view'], color: '#8a63d2', count: 'quotation' },
  { key: 'proforma', label: 'Proforma', perm: ['billing.view'], color: '#2f6fe4', count: 'proforma' },
  { key: 'challan', label: 'Challans', perm: ['billing.view'], color: '#b07d0e', count: 'challan' },
  { key: 'credit_note', label: 'Credit notes', perm: ['billing.view'], color: '#d9363e', count: 'credit_note' },
  { key: 'purchases', label: 'Purchases', perm: ['purchases.view'], color: '#e07b2e', count: 'purchases' },
  { key: 'buying', label: 'Buying', perm: ['purchases.view'], color: '#b45309', icon: ShoppingCart },
  { key: 'expenses', label: 'Expenses', perm: ['expenses.view'], color: '#c2410c', count: 'expenses' },
  { key: 'products', label: 'Products', perm: ['products.view'], color: '#4a6fd1', count: 'products' },
  { key: 'inventory', label: 'Inventory', perm: ['inventory.view'], color: '#0f8a6a', count: 'inventoryAlerts' },
  { key: 'customers', label: 'Customers', perm: ['customers.view'], color: '#2fa38a', count: 'customers' },
  { key: 'vendors', label: 'Vendors', perm: ['vendors.view'], color: '#7c5c2e', count: 'vendors' },
  { key: 'partners', label: 'Partners', perm: ['customers.view', 'vendors.view', 'billing.view', 'warranty.view'], any: true, color: '#0e7490', icon: Network },
  { key: 'checks', label: 'Payment checks', perm: ['payments.verify'], color: '#0f766e', count: 'paymentChecks' },
  { key: 'reports', label: 'Reports', perm: ['reports.view'], color: '#5b5bd6', icon: BarChart3 },
  { key: 'settings', label: 'Settings', perm: ['settings.manage'], color: '#64748b', icon: Settings2 },
]

export default function BillingPage() {
  const [sp, setSp] = useSearchParams()
  const can = useCan()
  const tabs = TABS.filter((t) => (t.any ? t.perm.some(can) : t.perm.every(can)))
  const asked = sp.get('tab') as TabKey | null
  const tab = tabs.find((t) => t.key === asked)?.key || tabs[0]?.key || 'invoice'
  useEffect(() => {
    if (asked && asked !== tab) setSp(new URLSearchParams({ tab }), { replace: true })
  }, [asked, tab, setSp])
  const counts = useQuery({ queryKey: ['billing', 'tab-counts'], queryFn: () => get<Record<string, number>>('/billing/tab-counts') })
  const sums = useQuery({ queryKey: ['billing', 'counts'], queryFn: () => get<Record<string, { n: number; total: number; paid: number; net?: number; due?: number }>>('/billing/counts') })
  const inv = sums.data?.invoice
  const docType = (DOC_TYPES as readonly string[]).includes(tab) ? (tab as DocType) : null
  const [creating, setCreating] = useState(false)
  const canCreate = ['billing.create', 'purchases.create', 'expenses.create', 'products.create', 'customers.create', 'vendors.create'].some(can)

  return (
    <div className="page-in">
      <div className="no-print">
        <PageHeader
          kicker="Accounts"
          title="Billing Desk"
          subtitle={inv ? `${inrShort(inv.net ?? inv.total)} invoiced · ${inrShort(inv.due ?? inv.total - inv.paid)} not yet paid` : 'Invoices, purchases, expenses, stock and books'}
          actions={
            <>
              {can('accounts.view') && (
                <Link to="/billing/accounts" className={buttonClass({ variant: 'secondary' })}>
                  <Landmark className="h-4 w-4" /> Cash & bank
                </Link>
              )}
              {canCreate && (
                <Button onClick={() => setCreating(true)}>
                  <Plus className="h-4 w-4" /> New
                </Button>
              )}
            </>
          }
        />
        <StatTabs
          items={tabs.map((t) => {
            const Icon = t.icon
            return { key: t.key, label: t.label, color: t.color, value: Icon ? <Icon className="h-6 w-6" aria-hidden /> : (counts.data ? (counts.data[t.count!] ?? 0) : '–') }
          })}
          active={tab}
          onSelect={(k) => setSp(new URLSearchParams({ tab: k }), { replace: true })}
        />
      </div>
      <Suspense fallback={<SkeletonRows rows={6} />}>
        {docType ? (
          <DocsTab key={docType} type={docType} />
        ) : tab === 'overview' ? (
          <OverviewTab />
        ) : tab === 'insights' ? (
          <InsightsTab />
        ) : tab === 'purchases' ? (
          <PurchasesTab />
        ) : tab === 'buying' ? (
          <BuyingTab />
        ) : tab === 'expenses' ? (
          <ExpensesTab />
        ) : tab === 'products' ? (
          <ProductsTab />
        ) : tab === 'inventory' ? (
          <InventoryTab />
        ) : tab === 'customers' ? (
          <CustomersTab />
        ) : tab === 'vendors' ? (
          <VendorsTab />
        ) : tab === 'partners' ? (
          <PartnersTab />
        ) : tab === 'checks' ? (
          <ChecksTab />
        ) : tab === 'reports' ? (
          <ReportsTab />
        ) : (
          <SettingsTab />
        )}
      </Suspense>
      <CreateNewDialog open={creating} onOpenChange={setCreating} />
    </div>
  )
}
