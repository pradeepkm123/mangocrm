import type { Id } from '@/lib/types'

/** GET /billing/insights: one period against the period of the same length just before it. Money in paise. */
export type Bucket = 'day' | 'week' | 'month'
export type Metric = 'sales' | 'purchases' | 'expenses'

export type OverviewPoint = {
  key: string
  start: string
  end: string
  prevStart: string
  prevEnd: string
  sales: number
  prevSales: number
  purchases?: number
  prevPurchases?: number
  expenses?: number
  prevExpenses?: number
}
type Sums = { sales: number; invoices: number; purchases?: number; bills?: number; expenses?: number; entries?: number; net: number | null }

export type AgeBucket = { key: 'notDue' | 'd1_5' | 'd6_10' | 'd11_20' | 'd20'; label: string; amount: number; count: number }
export type Aging = { total: number; count: number; parties: number; oldestDays: number; overdue: number; overdueCount: number; buckets: AgeBucket[] }

export type FlowRow = { key: string; label: string; kind?: 'cash' | 'bank' | null; in: number; out: number; prevIn: number; prevOut: number }

export type InsightsData = {
  from: string
  to: string
  days: number
  bucket: Bucket
  previous: { from: string; to: string }
  show: { purchases: boolean; expenses: boolean; cash: boolean; accounts: boolean; vendors: boolean; categories: boolean; inventory: boolean }
  overview: {
    series: OverviewPoint[]
    totals: Sums
    previous: Sums
    change: { sales: number | null; purchases?: number | null; expenses?: number | null; net: number | null }
  }
  receivables: Aging
  payables: Aging | null
  cash: {
    totals: { in: number; out: number; net: number; prevIn: number; prevOut: number; prevNet: number }
    byMode: FlowRow[]
    byAccount: FlowRow[] | null
    sources: { payments: boolean; vendorPayments: boolean; expenses: boolean; entries: boolean }
  }
  expenses: {
    total: number
    previous: number
    change: number | null
    entries: number
    heads: number
    top: { name: string; amount: number; entries: number; prevAmount: number; share: number; change: number | null }[]
    other: { heads: number; amount: number }
  } | null
  customers: {
    total: number | null
    new: number | null
    active: number
    repeat: number
    withDues: number
    dues: number
    top: { id: Id; name: string; amount: number; invoices: number; share: number; open?: boolean }[]
  }
  vendors: {
    total: number | null
    active: number
    withDues: number
    dues: number
    top: { id: Id; name: string; amount: number; bills: number; share: number }[]
  } | null
  products: {
    active: number | null
    sold: number
    units: number
    amount: number
    top: { id: Id | null; name: string; amount: number; units: number; orders: number; share: number }[]
  }
  categories: {
    active: number
    sold: number
    revenue: number
    topShare: number
    average: number
    rows: { name: string; revenue: number; units: number; orders: number; share: number }[]
  } | null
  inventory: { tracked: number; out: number; low: number; healthy: number; value: number } | null
  /** Invoiced before credit notes, and payments received. */
  totals: { sales: number; invoices: number; received: number; purchases: number; expenses: number }
  collectionEfficiency: number | null
  dso: number | null
  avgInvoice: number
  receivable: number
}
