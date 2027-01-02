import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { BookOpen, IndianRupee, Plus, Trash2 } from 'lucide-react'
import { api, del, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Pagination, Panel } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../../shared'
import { ExportButton, ImportButton, SearchBox, Stat, money, refreshBilling } from '../kit'
import { VendorForm } from '../VendorForm'
import { VendorPayDialog } from '../VendorPayDialog'
import { SpreadPayDialog } from '../SpreadPayDialog'
import { VendorDetail, type VendorTab } from '../vendor/VendorDetail'
import { STATUS_LABEL, STATUS_TONE, statusOf, type VendorProfile } from '../vendor/types'

type Meta = Page<VendorProfile>['meta'] & { payable: number }
const TABS: VendorTab[] = ['overview', 'orders', 'bills', 'payments', 'claims', 'quotes', 'documents', 'statement']

/**
 * Suppliers with GSTIN/state, what was bought and paid, and what is still payable; their standing and
 * papers at a glance. A vendor opens its page (Overview, Orders, Bills, Payments, Claims, Quotes,
 * Documents, Statement); ?vendor=<id> (a notice's link) opens it too, at ?view=<tab>.
 */
export default function VendorsTab() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [f, setF] = useState({ q: '', status: 'active', page: 1 })
  const [edit, setEdit] = useState<VendorProfile | 'new' | null>(null)
  const [pay, setPay] = useState<VendorProfile | null>(null)
  // A vendor with bills to pay: one payment over them (oldest first, or the ones ticked).
  const [spread, setSpread] = useState<VendorProfile | null>(null)
  const [open, setOpen] = useState<{ id: string; tab: VendorTab } | null>(null)
  const [sp, setSp] = useSearchParams()
  // ?add=1 (Create new › Vendor) opens the new-vendor form once; ?vendor=<id> opens that vendor's page.
  // It depends on a value, not on `can` (a new function on every render): the address is replaced while this runs, and an effect that
  // ran again on every render, before the new address arrived, replaced it again and again, over any link the person then followed.
  const mayAdd = can('vendors.create')
  useEffect(() => {
    const vendor = sp.get('vendor')
    if (sp.get('add') !== '1' && !vendor) return
    if (sp.get('add') === '1' && mayAdd) setEdit('new')
    if (vendor && /^[a-f\d]{24}$/i.test(vendor)) {
      const view = sp.get('view') as VendorTab | null
      setOpen({ id: vendor, tab: view && TABS.includes(view) ? view : 'overview' })
    }
    setSp(new URLSearchParams({ tab: 'vendors' }), { replace: true })
  }, [sp, setSp, mayAdd])
  const list = useQuery({ queryKey: ['billing', 'vendors', f], queryFn: () => api<{ data: VendorProfile[]; meta: Meta }>(`/billing/vendors${qs({ ...f, limit: 50 })}`), placeholderData: keepPreviousData })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/billing/vendors/${id}`),
    onSuccess: () => {
      toast.success('Vendor archived')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  const columns: Column<VendorProfile>[] = [
    {
      key: 'name',
      header: 'Vendor',
      fixed: true,
      cell: (v) => {
        const st = statusOf(v)
        return (
          <div className="min-w-0">
            <b className="flex min-w-0 flex-wrap items-center gap-1.5">
              <button type="button" title={v.name} className="max-w-full cursor-pointer truncate text-left hover:underline" onClick={(e) => { e.stopPropagation(); setOpen({ id: v.id, tab: 'overview' }) }}>{v.name}</button>
              {st !== 'active' && <Badge tone={STATUS_TONE[st]}>{STATUS_LABEL[st]}</Badge>}
              {v.docs?.expired ? <Badge tone="bad">{v.docs.expired} document{v.docs.expired === 1 ? '' : 's'} expired</Badge> : v.docs?.expiring ? <Badge tone="warn">{v.docs.expiring} expiring</Badge> : null}
            </b>
            <span className="block truncate text-xs text-dim">{[v.company, v.phone, v.city, v.brands?.length ? v.brands.join(', ') : ''].filter(Boolean).join(' · ')}</span>
          </div>
        )
      },
    },
    { key: 'gstin', header: 'GSTIN / State', cell: (v) => <span className="text-xs">{[v.gstin, v.state].filter(Boolean).join(' · ') || '—'}</span> },
    { key: 'pan', header: 'PAN', cell: (v) => <span className="text-xs">{v.pan || '—'}</span>, hidden: true, added: true },
    { key: 'bank', header: 'Bank account', cell: (v) => <span className="text-xs">{v.bank ? [v.bank.accountMasked, v.bank.ifsc].filter(Boolean).join(' · ') : '—'}</span>, hidden: true, added: true },
    { key: 'purchased', header: 'Purchased', className: 'text-right', cell: (v) => <span className="tabular-nums">{money(v.purchased)}</span> },
    { key: 'paid', header: 'Paid', className: 'text-right', cell: (v) => <span className="tabular-nums text-dim">{money(v.paid)}</span>, hidden: true },
    { key: 'balance', header: 'Payable', className: 'text-right', cell: (v) => <b className={`tabular-nums ${(v.balance || 0) > 0 ? 'text-warn' : ''}`}>{money(v.balance)}</b> },
    {
      key: 'x',
      header: '',
      fixed: true,
      cell: (v) => (
        <div className="flex justify-end gap-1">
          <Link to={`/billing/ledger/vendor/${v.id}`} onClick={(e) => e.stopPropagation()} className={buttonClass({ variant: 'ghost', size: 'sm' })}>
            <BookOpen className="h-4 w-4" /> Ledger
          </Link>
          {can('purchases.edit') && (
            <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); if ((v.balance || 0) > 0) setSpread(v); else setPay(v) }}>
              <IndianRupee className="h-4 w-4" /> Pay
            </Button>
          )}
          {can('vendors.delete') && (
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Archive ${v.name}`}
              onClick={async (e) => {
                e.stopPropagation()
                if ((await confirm({ title: `Archive ${v.name}?`, body: 'Vendors with unpaid bills cannot be archived.', confirm: 'Archive', danger: true })).ok) remove.mutate(v.id)
              }}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      ),
    },
  ]
  const m = list.data?.meta
  return (
    <div className="space-y-3">
      {m && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Stat label="Total payable" value={money(m.payable)} tone={m.payable ? 'warn' : undefined} sub="Across all vendors" />
        </div>
      )}
      <Panel>
        {list.error ? (
          <ErrorState error={list.error} onRetry={list.refetch} />
        ) : (
          <>
            <DataTable
              id="billing-vendors"
              rows={list.data?.data}
              columns={columns}
              loading={list.isLoading}
              onRowClick={(v) => setOpen({ id: v.id, tab: 'overview' })}
              toolbar={
                <div className="flex w-full flex-wrap items-center gap-2">
                  <Segmented
                    label="Vendors shown"
                    value={f.status || 'all'}
                    onChange={(v) => setF({ ...f, status: v === 'all' ? '' : v, page: 1 })}
                    options={[
                      { value: 'active', label: 'In use' },
                      { value: 'on_hold', label: 'On hold' },
                      { value: 'blocked', label: 'Blocked' },
                      { value: 'all', label: 'All' },
                    ]}
                  />
                  <SearchBox value={f.q} onChange={(q) => setF({ ...f, q, page: 1 })} placeholder="Search name, phone, GSTIN, PAN, brand, city…" />
                  {can('vendors.create') && <ImportButton kind="vendors" />}
                  {can('billing.export') && <ExportButton path="/billing/vendors/export" filename="vendors.csv" />}
                  {can('vendors.create') && (
                    <Button onClick={() => setEdit('new')}>
                      <Plus className="h-4 w-4" /> Vendor
                    </Button>
                  )}
                </div>
              }
              empty={
                f.status === 'on_hold' || f.status === 'blocked'
                  ? <Empty title={`No vendors ${f.status === 'on_hold' ? 'on hold' : 'blocked'}`}>A vendor's standing is set on its page.</Empty>
                  : <Empty title="No vendors yet">Add the suppliers you buy from to record purchases and payments.</Empty>
              }
            />
            {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(page) => setF({ ...f, page })} />}
          </>
        )}
      </Panel>
      <VendorForm vendor={edit === 'new' ? null : edit} open={edit !== null} onOpenChange={(o) => !o && setEdit(null)} />
      <VendorDetail vendorId={open?.id || null} initialTab={open?.tab} onClose={() => setOpen(null)} />
      <VendorPayDialog open={!!pay} onOpenChange={(o) => !o && setPay(null)} vendorId={pay?.id} vendorName={pay?.name} />
      <SpreadPayDialog party={spread ? { kind: 'vendor', id: spread.id, name: spread.name } : null} onOpenChange={(o) => !o && setSpread(null)} />
    </div>
  )
}
