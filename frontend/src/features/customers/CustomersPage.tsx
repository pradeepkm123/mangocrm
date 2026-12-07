import { useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Download, Plus, Search, UserPlus } from 'lucide-react'
import { api, download, qs } from '@/lib/api'
import type { Customer, Page } from '@/lib/types'
import { inr, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Avatar, Badge, Empty, ErrorState, PageHeader, Pagination, Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { CustomerForm } from './CustomerForm'

export default function CustomersPage() {
  const [sp, setSp] = useSearchParams()
  const navigate = useNavigate()
  const can = useCan()
  const f = { q: sp.get('q') || '', page: Number(sp.get('page') || 1), sort: sp.get('sort') || '-updatedAt' }
  const [q, setQ] = useState(f.q)
  const t = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [form, setForm] = useState(false)
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['customers', 'list', f], queryFn: () => api<Page<Customer>>(`/customers${qs({ ...f, limit: 25 })}`), placeholderData: keepPreviousData })
  const set = (p: Record<string, string | number>) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(p)) v ? n.set(k, String(v)) : n.delete(k)
    if (!('page' in p)) n.delete('page')
    setSp(n, { replace: true })
  }
  const columns = useMemo<Column<Customer>[]>(
    () => [
      {
        key: 'name',
        header: 'Customer',
        fixed: true,
        sort: 'name',
        cell: (c) => (
          <div className="flex items-center gap-3">
            <Avatar name={c.name} />
            <div className="min-w-0">
              <b className="block truncate">{c.name}</b>
              {c.company && <span className="block truncate text-xs text-dim">🏢 {c.company}</span>}
            </div>
          </div>
        ),
      },
      { key: 'phone', header: 'Phone', cell: (c) => c.phone || <span className="text-faint">No phone</span> },
      { key: 'email', header: 'Email', cell: (c) => c.email || '—', hidden: true },
      { key: 'city', header: 'City', cell: (c) => c.city || '—' },
      { key: 'gstin', header: 'GSTIN', cell: (c) => c.gstin || '—', hidden: true },
      { key: 'tickets', header: 'Tickets', cell: (c) => <Badge tone="info">{c.tickets} ticket{c.tickets === 1 ? '' : 's'}</Badge> },
      { key: 'due', header: 'Balance due', className: 'text-right', cell: (c) => (c.due ? <b className="text-bad tabular-nums">{inr(c.due)}</b> : <span className="text-faint">—</span>) },
      { key: 'tags', header: 'Tags', cell: (c) => <div className="flex gap-1">{c.tags?.slice(0, 3).map((t) => <Badge key={t}>{t}</Badge>)}</div>, hidden: true },
    ],
    [],
  )
  return (
    <div className="page-in">
      <PageHeader
        kicker="Directory"
        title="Customers"
        subtitle={data ? `${data.meta.total} customers · open one for everything — tickets, payments, money due, leads` : undefined}
        actions={
          <>
            {can('customers.export') && (
              <Button variant="secondary" onClick={() => download(`/customers/export${qs({ q: f.q })}`, `customers-${ymd()}.csv`).catch(errMsg)}>
                <Download className="h-4 w-4" /> Export
              </Button>
            )}
            {can('customers.create') && (
              <Button onClick={() => setForm(true)}>
                <Plus className="h-4 w-4" /> New customer
              </Button>
            )}
          </>
        }
      />
      <Panel>
        {error ? (
          <ErrorState error={error} onRetry={refetch} />
        ) : (
          <>
            <DataTable
              id="customers"
              rows={data?.data}
              columns={columns}
              loading={isLoading}
              onRowClick={(c) => navigate(`/customers/${c.id}`)}
              sort={f.sort}
              onSort={(s) => set({ sort: s })}
              toolbar={
                <div className="relative min-w-52 flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
                  <Input
                    type="search"
                    value={q}
                    className="pl-9"
                    placeholder="Search name, company, phone, email or GSTIN…"
                    onChange={(e) => {
                      setQ(e.target.value)
                      clearTimeout(t.current)
                      t.current = setTimeout(() => set({ q: e.target.value }), 300)
                    }}
                  />
                </div>
              }
              empty={<Empty title={f.q ? 'No customers match your search' : 'No customers yet'} action={can('customers.create') && !f.q ? <Button onClick={() => setForm(true)}><UserPlus className="h-4 w-4" /> Add a customer</Button> : undefined}>Customers are also created when you convert a lead or open a service ticket.</Empty>}
            />
            {data && <Pagination page={data.meta.page} pages={data.meta.pages} total={data.meta.total} onPage={(p) => set({ page: p })} />}
          </>
        )}
      </Panel>
      <CustomerForm open={form} onOpenChange={setForm} onSaved={(c) => navigate(`/customers/${c.id}`)} />
    </div>
  )
}
