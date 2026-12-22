import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Boxes } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { Field, Select } from '@/components/ui/form'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Stat } from '../../billing/kit'
import { KEY, count, type AccountGroup, type OverallGroup, type Stock } from '../types'

type Group = OverallGroup | AccountGroup
const isAccount = (g: Group): g is AccountGroup => 'balance' in g

/** A product group: its stock, or for a warehouse account what it received (as the inventory software shows it). */
function GroupCard({ g }: { g: Group }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-surface p-4">
      <div className="truncate text-[11.5px] font-bold uppercase tracking-wider text-faint" title={g.name}>
        {g.name}
      </div>
      <div className="mt-1 truncate text-[22px] font-extrabold tabular-nums tracking-tight">{count(isAccount(g) ? g.received : g.stock)}</div>
      <div className="mt-0.5 truncate text-xs text-dim">
        {isAccount(g) ? `Sold ${count(g.sold)}` : `${g.products} product${g.products === 1 ? '' : 's'}`}
      </div>
    </div>
  )
}

const grid = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'

/** Stock by product group, for the whole company or one warehouse account. */
export default function StockTab() {
  const [account, setAccount] = useState('all')
  const q = useQuery({ queryKey: [KEY, 'stock', account], queryFn: () => get<Stock>(`/warehouse/stock${qs({ account })}`), placeholderData: keepPreviousData, retry: false })
  const d = q.data
  const v = d?.view
  const picked = d?.accounts.find((a) => a.id === account)
  const main = v?.groups.filter((g) => !g.general) || []
  const general = v?.groups.filter((g) => g.general) || []

  // A warehouse that is gone (another database was connected) goes back to all warehouses.
  if (q.error) return <ErrorState error={q.error} onRetry={account === 'all' ? q.refetch : () => setAccount('all')} />
  if (!d || !v) return <SkeletonRows rows={5} />
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Warehouse" className="w-full sm:w-80" hint={picked ? [picked.account && `Account: ${picked.account}`, picked.place].filter(Boolean).join(' · ') || undefined : 'Stock of every product, all warehouses together'}>
          <Select value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Warehouse">
            <option value="all">All warehouses</option>
            {d.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.account ? ` (${a.account})` : ''}
                {a.active ? '' : ' · inactive'}
              </option>
            ))}
          </Select>
        </Field>
        {q.isFetching && <span className="pb-2 text-xs text-faint">Loading…</span>}
      </div>

      {'stock' in v ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <Stat label="Total stock" value={count(v.stock)} sub="Units of every product" />
          <Stat label="Products" value={count(v.products)} sub="In the inventory software" />
          <Stat label="Product groups" value={count(main.length)} sub="By sub-category" className="col-span-2 lg:col-span-1" />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Received" value={count(v.received)} sub={`${count(v.entries)} receipt${v.entries === 1 ? '' : 's'}`} />
          <Stat label="Sold" value={count(v.sold)} sub="Sold on to customers" />
          <Stat label="Balance" value={count(v.balance)} sub="Received less sold" tone={v.balance < 0 ? 'bad' : undefined} />
          <Stat label="Product groups" value={count(main.length)} sub="By sub-category" />
        </div>
      )}

      {!v.groups.length ? (
        <Panel>
          <Empty title={account === 'all' ? 'No products in the inventory software' : 'Nothing received at this warehouse yet'} icon={<Boxes className="h-6 w-6" />} />
        </Panel>
      ) : (
        <>
          {main.length > 0 && (
            <section aria-label="Stock by product group">
              {account !== 'all' && (
                <p className="mb-3 text-xs text-dim">Each group shows what this warehouse received, as the inventory software’s Stock Details does, and what it sold under that group. A sale is counted under the group written on the sale, which is not always the group the stock came in under, so the balance is given for the whole warehouse only.</p>
              )}
              <div className={grid}>
                {main.map((g) => (
                  <GroupCard key={g.name} g={g} />
                ))}
              </div>
            </section>
          )}
          {general.length > 0 && (
            <section aria-labelledby="general-groups">
              <h3 id="general-groups" className="text-[13px] font-extrabold">
                General groups
              </h3>
              <p className="mb-3 text-xs text-dim">Products filed under a general name, such as CAMERA or OTHER, instead of a sub-category.</p>
              <div className={grid}>
                {general.map((g) => (
                  <GroupCard key={g.name} g={g} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}
