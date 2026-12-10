import { Suspense, lazy, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Box, FileMinus2, FileSpreadsheet, FileText, Receipt, ShoppingCart, Truck, UserPlus, Users, Wallet, ScrollText, type LucideIcon } from 'lucide-react'
import { useCan } from '@/store/auth'
import { Dialog } from '@/components/ui/dialog'

const ImportCenter = lazy(() => import('./ImportCenter').then((m) => ({ default: m.ImportCenter })))

type Tile = { key: string; label: string; hint: string; icon: LucideIcon; color: string; perm: string[]; to?: string; importer?: true }

/** Same colours as the Billing Desk tabs, so a tile and its tab read as one thing. */
const GROUPS: { title: string; tiles: Tile[] }[] = [
  {
    title: 'Sales',
    tiles: [
      { key: 'invoice', label: 'Invoice', hint: 'Bill a customer and collect payment', icon: Receipt, color: '#2e9e6a', perm: ['billing.create'], to: '/billing/new?type=invoice' },
      { key: 'quotation', label: 'Quotation', hint: 'Send prices; turn it into an invoice when won', icon: FileText, color: '#8a63d2', perm: ['billing.create'], to: '/billing/new?type=quotation' },
      { key: 'proforma', label: 'Proforma invoice', hint: 'Ask for an advance before the sale', icon: ScrollText, color: '#2f6fe4', perm: ['billing.create'], to: '/billing/new?type=proforma' },
      { key: 'challan', label: 'Delivery challan', hint: 'Send goods without a bill', icon: Truck, color: '#b07d0e', perm: ['billing.create'], to: '/billing/new?type=challan' },
      { key: 'credit_note', label: 'Credit note', hint: 'Returns or a reduction on an invoice', icon: FileMinus2, color: '#d9363e', perm: ['billing.create'], to: '/billing/new?type=credit_note' },
    ],
  },
  {
    title: 'Buying and spending',
    tiles: [
      { key: 'purchase', label: 'Purchase', hint: "Record a vendor's bill; stock comes in", icon: ShoppingCart, color: '#e07b2e', perm: ['purchases.create'], to: '/billing/purchases/new' },
      { key: 'expense', label: 'Expense', hint: 'Rent, fuel, salaries and other spending', icon: Wallet, color: '#c2410c', perm: ['expenses.create'], to: '/billing?tab=expenses&add=1' },
    ],
  },
  {
    title: 'Lists',
    tiles: [
      { key: 'product', label: 'Product or service', hint: 'Prices, GST and stock', icon: Box, color: '#4a6fd1', perm: ['products.create'], to: '/billing?tab=products&add=1' },
      { key: 'customer', label: 'Customer', hint: 'Who you bill, with GSTIN and credit terms', icon: UserPlus, color: '#2fa38a', perm: ['customers.create'], to: '/billing?tab=customers&add=1' },
      { key: 'vendor', label: 'Vendor', hint: 'Who you buy from', icon: Users, color: '#7c5c2e', perm: ['vendors.create'], to: '/billing?tab=vendors&add=1' },
      { key: 'import', label: 'Import from Excel', hint: 'Products, customers or vendors from a file', icon: FileSpreadsheet, color: '#0f8a6a', perm: [], importer: true },
    ],
  },
]
const IMPORT_PERMS = ['products.create', 'customers.create', 'vendors.create']

/** The Billing Desk's "Create new" window: every document and record this person may create. */
export function CreateNewDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const can = useCan()
  const navigate = useNavigate()
  const [importing, setImporting] = useState(false)
  const allowed = (t: Tile) => (t.importer ? IMPORT_PERMS.some(can) : t.perm.every(can))
  const groups = GROUPS.map((g) => ({ ...g, tiles: g.tiles.filter(allowed) })).filter((g) => g.tiles.length)

  const go = (t: Tile) => {
    onOpenChange(false)
    if (t.importer) setImporting(true)
    else if (t.to) navigate(t.to)
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange} title="Create new" description="Pick what you want to make." className="max-w-2xl">
        {!groups.length && <p className="text-sm text-dim">You do not have permission to create anything in billing.</p>}
        <div className="space-y-5">
          {groups.map((g) => (
            <section key={g.title}>
              <h3 className="mb-2 text-[11px] font-extrabold uppercase tracking-wider text-faint">{g.title}</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {g.tiles.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => go(t)}
                    className="group flex items-center gap-3 rounded-2xl border border-line bg-surface p-3 text-left transition hover:border-accent hover:bg-hover focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]"
                  >
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl" style={{ background: `${t.color}1a`, color: t.color }}>
                      <t.icon className="h-5 w-5" aria-hidden />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[14px] font-extrabold">{t.label}</span>
                      <span className="block truncate text-xs text-dim">{t.hint}</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </Dialog>
      {importing && (
        <Suspense fallback={null}>
          <ImportCenter open={importing} onOpenChange={setImporting} />
        </Suspense>
      )}
    </>
  )
}

