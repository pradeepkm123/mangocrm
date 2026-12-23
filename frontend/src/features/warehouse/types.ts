import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { useCan } from '@/store/auth'
import type { Tone } from '@/components/ui/misc'

/** The link to the inventory software. Host, database and user are only for those who see the Inventory page. */
export type Connection = {
  connected: boolean
  demo?: boolean
  /** Through the address in the server's settings (INVENTORY_MONGO_URI); nothing saved for the company. */
  server?: boolean
  host?: string | null
  database?: string | null
  user?: string | null
  savedAt?: string | null
  /** The name of who connected it. */
  savedBy?: string | null
  counts?: { products: number; warehouses: number; dispatches: number; warranties: number }
}

export type Account = { id: string; name: string; account: string | null; place: string | null; active: boolean; by: 'account' | 'store' }
export type OverallGroup = { name: string; stock: number; products: number; general: boolean }
export type AccountGroup = { name: string; received: number; sold: number; balance: number; general: boolean }
export type StockView =
  | { id: 'all'; groups: OverallGroup[]; stock: number; products: number }
  | { id: string; groups: AccountGroup[]; received: number; sold: number; balance: number; entries: number }
export type Stock = { accounts: Account[]; view: StockView }

export type StockState = 'in' | 'low' | 'out'
export type Tile = { total: number; inStock: number; low: number; out: number }
export type Product = {
  id: string
  brand: string
  model: string
  description: string
  category: string
  subCategory: string
  warranty: string | null
  stock: number
  unit: string
  dealerPrice: number
  mrp: number
  state: StockState
  spare: boolean
  accessory: boolean
  disposed: boolean
}
export type Products = { categories: (Tile & { name: string })[]; all: Tile; items: Product[]; total: number; page: number; limit: number }

export type Dispatch = {
  id: string
  invoiceNumber: string
  customerName: string
  customerAddress: string
  phone: string
  email: string
  gstNo: string
  storeName: string
  model: string
  category: string
  subCategory: string
  quantity: number
  price: number
  value: number
  salesPerson: string
  barcodes: string[]
  dispatchDate: string | null
  status: string
}
export type Option = { name: string; count: number }
export type Dispatches = {
  totals: { invoices: number; value: number; units: number; customers: number }
  customers: Option[]
  salesPeople: Option[]
  items: Dispatch[]
  total: number
  page: number
  limit: number
}

export type ReportKind = 'inward' | 'outward' | 'sales'
export type ReportRow = {
  id: string
  at: string | null
  location: string
  party: string
  ref: string
  brand: string
  model: string
  category: string
  subCategory: string
  quantity: number
  stock: number | null
  price: number
  value: number | null
  person: string
  odd: boolean
}
export type Report = {
  totals: { entries: number; quantity: number; value: number; left: number }
  odd: ReportRow[]
  brands: string[]
  categories: string[]
  items: ReportRow[]
  total: number
  page: number
  limit: number
}

export type SalesTotals = { entries: number; units: number; value: number }
/** GET /warehouse/store-sales: one store's sales (store sales) or, with no store, the company's dispatches. */
export type StoreSales =
  | { found: false; store: string; choices?: string[]; known: string[] }
  | {
      found: true
      basis: 'store' | 'company'
      store: { name: string; account: string | null; place: string | null; id: string | null } | null
      from: string | null
      to: string | null
      sales: SalesTotals
      people: { name: string; units: number; value: number }[]
      /** The products that sold most (moving fastest); from all its sales when `topAllTime`. */
      top: { model: string; brand: string | null; subCategory: string; category: string; units: number; value: number; entries: number }[]
      topAllTime: boolean
      first: string | null
      last: string | null
      received?: { entries: number; units: number }
      dispatched?: SalesTotals
    }

export type WarrantyState = 'active' | 'expired' | 'replaced' | 'not_started' | 'unknown'
export type WarrantyEvent = { at: string; kind: 'inward' | 'dispatch' | 'store' | 'sale' | 'replacement' | 'service' | 'rma'; title: string; detail: string | null }
export type WarrantyCheck =
  | { code: string; found: false }
  | {
      code: string
      found: true
      product: { model: string | null; brand: string | null; description: string | null; category: string | null; subCategory: string | null }
      warranty: { state: WarrantyState; months: number | null; start: string | null; end: string | null; from: 'record' | 'sale' | 'dispatch' | null; daysLeft: number | null }
      unit: { status: string | null; location: string | null } | null
      customer: { name: string; phone?: string | null; address?: string | null } | null
      dispatch: { invoice: string | null; date: string | null; customer: string | null; store: string | null; price?: number } | null
      sale: { date: string | null; store: string | null; customer: string | null } | null
      events: WarrantyEvent[]
    }

export const WARRANTY_STATE: Record<WarrantyState, { label: string; tone: Tone }> = {
  active: { label: 'In warranty', tone: 'ok' },
  expired: { label: 'Warranty ended', tone: 'bad' },
  replaced: { label: 'Replaced', tone: 'info' },
  not_started: { label: 'Not sold yet', tone: 'neutral' },
  unknown: { label: 'Warranty length not known', tone: 'warn' },
}

/** Every inventory query shares this prefix, so connecting or disconnecting refreshes them all. */
export const KEY = 'warehouse'

/** Whether the inventory software is connected; asked only by those who may use it. */
export function useInventoryConnection() {
  const can = useCan()
  const allowed = can('warehouse.view') || can('warranty.view')
  return useQuery({ queryKey: [KEY, 'connection'], queryFn: () => get<Connection>('/warehouse/connection'), enabled: allowed, staleTime: 60_000, retry: false })
}

/** Months → "2 years" / "18 months". */
export const monthsText = (m?: number | null) => (!m ? null : m % 12 === 0 ? `${m / 12} year${m === 12 ? '' : 's'}` : `${m} months`)
export const count = (n: number) => n.toLocaleString('en-IN')
/** [sub-category, category]; one name when both are the same. */
export const groupParts = (sub?: string | null, cat?: string | null) =>
  [sub, cat].filter((x, i, all): x is string => !!x && all.findIndex((y) => y?.toLowerCase() === x.toLowerCase()) === i)
/** "IP (Color) · IP Camera". */
export const groupText = (sub?: string | null, cat?: string | null) => groupParts(sub, cat).join(' · ')
