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
import { VendorWindow } from '../party/PartyWindows'
import type { Vendor } from '../types'

type Meta = Page<Vendor>['meta'] & { payable: number }

/** Suppliers with GSTIN/state, what was bought and paid, and what is still payable. */
export default function VendorsTab() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [f, setF] = useState({ q: '', status: 'active', page: 1 })
  const [edit, setEdit] = useState<Vendor | 'new' | null>(null)
  const [pay, setPay] = useState<Vendor | null>(null)
  // A vendor with bills to pay: one payment over them (oldest first, or the ones ticked).
  const [spread, setSpread] = useState<Vendor | null>(null)
  const [open, setOpen] = useState<Vendor | null>(null)
  const [sp, setSp] = useSearchParams()
  // ?add=1 (Create new › Vendor) opens the new-vendor form once
  useEffect(() => {
    if (sp.get('add') !== '1') return
    if (can('vendors.create')) setEdit('new')
    setSp(new URLSearchParams({ tab: 'vendors' }), { replace: true })
  }, [sp, setSp, can])
  const list = useQuery({ queryKey: ['billing', 'vendors', f], queryFn: () => api<{ data: Vendor[]; meta: Meta }>(`/billing/vendors${qs({ ...f, limit: 50 })}`), placeholderData: keepPreviousData })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/billing/vendors/${id}`),
    onSuccess: () => {
      toast.success('Vendor archived')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  const columns: Column<Vendor>[] = [
    {
      key: 'name',
      header: 'Vendor',
      fixed: true,
      cell: (v) => (
        <div className="min-w-0">
          <b className="block truncate">
            {v.name} {!v.active && <Badge>Inactive</Badge>}
          </b>
          <span className="block truncate text-xs text-dim">{[v.company, v.phone, v.city].filter(Boolean).join(' · ')}</span>
        </div>
      ),
    },
    { key: 'gstin', header: 'GSTIN / State', cell: (v) => <span className="text-xs">{[v.gstin, v.state].filter(Boolean).join(' · ') || '—'}</span> },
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
              onRowClick={setOpen}
              toolbar={
                <div className="flex w-full flex-wrap items-center gap-2">
                  <Segmented
                    value={f.status || 'all'}
                    onChange={(v) => setF({ ...f, status: v === 'all' ? '' : v, page: 1 })}
                    options={[
                      { value: 'active', label: 'Active' },
                      { value: 'all', label: 'All' },
                    ]}
                  />
                  <SearchBox value={f.q} onChange={(q) => setF({ ...f, q, page: 1 })} placeholder="Search name, phone, GSTIN, city…" />
                  {can('vendors.create') && <ImportButton kind="vendors" />}
                  {can('billing.export') && <ExportButton path="/billing/vendors/export" filename="vendors.csv" />}
                  {can('vendors.create') && (
                    <Button onClick={() => setEdit('new')}>
                      <Plus className="h-4 w-4" /> Vendor
                    </Button>
                  )}
                </div>
              }
              empty={<Empty title="No vendors yet">Add the suppliers you buy from to record purchases and payments.</Empty>}
            />
            {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(page) => setF({ ...f, page })} />}
          </>
        )}
      </Panel>
      <VendorForm vendor={edit === 'new' ? null : edit} open={edit !== null} onOpenChange={(o) => !o && setEdit(null)} />
      <VendorWindow vendor={open} onClose={() => setOpen(null)} />
      <VendorPayDialog open={!!pay} onOpenChange={(o) => !o && setPay(null)} vendorId={pay?.id} vendorName={pay?.name} />
      <SpreadPayDialog party={spread ? { kind: 'vendor', id: spread.id, name: spread.name } : null} onOpenChange={(o) => !o && setSpread(null)} />
    </div>
  )
}
