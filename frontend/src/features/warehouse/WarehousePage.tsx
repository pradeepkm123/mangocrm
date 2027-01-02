import { Suspense, lazy, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Boxes, ChartColumn, Info, PackageSearch, PlugZap, ShieldCheck, Truck, Unplug, Warehouse } from 'lucide-react'
import { del, get } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Empty, ErrorState, PageHeader, Panel, SkeletonRows, StatTabs } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { ConnectDialog, ConnectForm } from './Connect'
import { ImportProducts } from './ImportProducts'
import { KEY, useInventoryConnection, type Connection } from './types'

const StockTab = lazy(() => import('./tabs/StockTab'))
const ProductsTab = lazy(() => import('./tabs/ProductsTab'))
const DispatchesTab = lazy(() => import('./tabs/DispatchesTab'))
const ReportsTab = lazy(() => import('./tabs/ReportsTab'))
const WarrantyTab = lazy(() => import('./tabs/WarrantyTab'))

const TABS = [
  { key: 'stock', label: 'Stock details', color: '#0f8a6a', icon: Boxes },
  { key: 'products', label: 'Products', color: '#4a6fd1', icon: PackageSearch },
  { key: 'dispatches', label: 'Invoices & dispatches', color: '#2f6fe4', icon: Truck },
  { key: 'reports', label: 'Reports', color: '#5b5bd6', icon: ChartColumn },
  { key: 'warranty', label: 'Warranty check', color: '#2e9e6a', icon: ShieldCheck },
] as const
type TabKey = (typeof TABS)[number]['key']

const source = (c: Connection) => (c.demo ? 'Sample inventory data' : [c.database && `Database ${c.database}`, c.host].filter(Boolean).join(' on '))

/**
 * Inventory: the company's inventory software, read straight from its database (never changed here).
 * Stock by warehouse account, the products catalogue, invoices & dispatches, inward / outward / store
 * sales reports and the warranty of any unit by its serial number.
 */
export default function WarehousePage() {
  const can = useCan()
  const manage = can('warehouse.manage')
  const qc = useQueryClient()
  const confirm = useConfirm()
  const conn = useInventoryConnection()
  const [sp, setSp] = useSearchParams()
  const [changing, setChanging] = useState(false)
  const asked = sp.get('tab')
  const tab: TabKey = TABS.find((t) => t.key === asked)?.key || 'stock'
  useEffect(() => {
    if (asked && asked !== tab) setSp(new URLSearchParams({ tab }), { replace: true })
  }, [asked, tab, setSp])

  const disconnect = useMutation({
    mutationFn: async () => {
      await del('/warehouse/connection')
      return get<Connection>('/warehouse/connection')
    },
    onSuccess: (next) => {
      toast.success(next.server ? 'Disconnected. The address in the server settings is used now.' : 'Inventory disconnected')
      qc.invalidateQueries({ queryKey: [KEY] })
    },
    onError: errMsg,
  })
  const askDisconnect = async () => {
    const c = conn.data
    const body = c?.demo
      ? 'The sample inventory data stops showing here. Connect your inventory software to see your own.'
      : 'The Inventory Sales page and the warranty check stop showing its data until you connect again. Nothing in the inventory software changes.'
    if ((await confirm({ title: 'Disconnect the inventory software?', body, confirm: 'Disconnect', danger: true })).ok) disconnect.mutate()
  }

  const c = conn.data
  const subtitle = c?.connected ? `${source(c)} · read only, nothing is changed in the inventory software` : 'Warehouse stock, products, dispatches, reports and warranty from your inventory software'

  return (
    <div className="page-in">
      <PageHeader
        kicker="Warehouse"
        title="Inventory Sales"
        subtitle={subtitle}
        actions={
          manage &&
          c?.connected && (
            <>
              {!c.demo && <ImportProducts />}
              {!c.server && (
                <Button variant="ghost" className="text-bad" loading={disconnect.isPending} onClick={askDisconnect}>
                  <Unplug className="h-4 w-4" /> Disconnect
                </Button>
              )}
              <Button variant="secondary" onClick={() => setChanging(true)}>
                <PlugZap className="h-4 w-4" /> {c.demo ? 'Connect yours' : 'Change'}
              </Button>
            </>
          )
        }
      />
      {conn.error ? (
        <ErrorState error={conn.error} onRetry={conn.refetch} />
      ) : !c ? (
        <SkeletonRows rows={4} />
      ) : !c.connected ? (
        manage ? (
          <Panel title="Connect the inventory software" className="max-w-2xl">
            <p className="mb-4 text-[13.5px] text-dim">Paste the address of your inventory software’s database. Its stock, products, dispatches, reports and warranty then show here, and the warranty & service desk can check any unit’s warranty by its serial number.</p>
            <ConnectForm />
          </Panel>
        ) : (
          <Panel>
            <Empty title="The inventory software is not connected" icon={<Warehouse className="h-6 w-6" />}>
              Ask the Super Admin to connect it on this page.
            </Empty>
          </Panel>
        )
      ) : (
        <>
          {c.demo && (
            <div className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl border border-info/30 bg-info-d px-4 py-3 text-[13px]">
              <Info className="h-4 w-4 shrink-0 text-info" aria-hidden />
              <span className="min-w-0 flex-1">This is sample data with made-up names, for trying the page. {manage ? 'Connect your inventory software to see your own.' : 'The Super Admin can connect your inventory software.'}</span>
            </div>
          )}
          <StatTabs
            items={TABS.map((t) => ({ key: t.key, label: t.label, color: t.color, value: <t.icon className="h-6 w-6" aria-hidden /> }))}
            active={tab}
            onSelect={(k) => setSp(new URLSearchParams({ tab: k }), { replace: true })}
          />
          <Suspense fallback={<SkeletonRows rows={6} />}>
            {tab === 'stock' ? <StockTab /> : tab === 'products' ? <ProductsTab /> : tab === 'dispatches' ? <DispatchesTab /> : tab === 'reports' ? <ReportsTab /> : <WarrantyTab />}
          </Suspense>
          {manage && c.server && (
            <p className="mt-4 text-xs text-faint">
              Connected through the server settings (INVENTORY_MONGO_URI)
              {c.user ? ` · database user ${c.user}` : ''}
            </p>
          )}
          {manage && !c.demo && !c.server && c.savedAt && (
            <p className="mt-4 text-xs text-faint">
              Connected {fmtDateTime(c.savedAt)}
              {c.savedBy ? ` by ${c.savedBy}` : ''}
              {c.user ? ` · database user ${c.user}` : ''}
            </p>
          )}
        </>
      )}
      {manage && <ConnectDialog open={changing} onOpenChange={setChanging} />}
    </div>
  )
}
