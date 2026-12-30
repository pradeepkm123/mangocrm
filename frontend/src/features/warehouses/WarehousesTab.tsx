import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { get, patch, post } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import { Table, money, th } from '@/features/portal/ui'
import { errMsg, usePeople } from '@/features/shared'
import { useBranches } from '@/features/settings/Branches'
import { MOVE_LABEL, type Bin, type WarehouseDetail, type WarehouseList, type WarehouseRow } from './types'

const num = (n: number) => n.toLocaleString('en-IN')

/** The warehouses (5.1): each one's stock quantity and value, capacity used, open transfers, last audit. */
export default function WarehousesTab() {
  const can = useCan()
  const r = useQuery({ queryKey: ['warehouses', 'list'], queryFn: () => get<WarehouseList>('/warehouses') })
  const [open, setOpen] = useState<string | null>(null)
  const [edit, setEdit] = useState<WarehouseRow | 'new' | null>(null)
  if (r.isError) return <ErrorState error={r.error} onRetry={() => r.refetch()} />
  if (!r.data) return <SkeletonRows rows={5} />
  const d = r.data
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-dim">{d.items.length} warehouse{d.items.length === 1 ? '' : 's'}{d.transit ? ` · ${num(d.transit)} units on the way between them` : ''}{d.missing ? ` · ${num(d.missing)} short on transfers` : ''}</p>
        <span className="flex-1" />
        {can('inventory.approve') && <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Add warehouse</Button>}
      </div>
      <Table min={860} head={<tr><th className={th}>Warehouse</th><th className={th}>Branch · manager</th><th className={`${th} text-right`}>Units</th><th className={`${th} text-right`}>Value</th><th className={`${th} text-right`}>Capacity used</th><th className={th}>Transfers · last audit</th><th className={th} /></tr>}>
        {d.items.map((w) => (
          <tr key={w.id} className="cursor-pointer border-t border-line hover:bg-hover" onClick={() => setOpen(w.id)}>
            <td className={th}>
              <span className="font-semibold">{w.name}</span> <span className="text-xs text-dim">{w.code}</span>
              {w.main && <Badge tone="accent" className="ml-1">Main</Badge>}
              {w.status === 'inactive' && <Badge tone="neutral" className="ml-1">Inactive</Badge>}
              <span className="block text-xs text-dim">{[w.city, `${w.products} product${w.products === 1 ? '' : 's'}`, w.bins.length ? `${w.bins.length} bins` : ''].filter(Boolean).join(' · ')}</span>
            </td>
            <td className={`${th} text-dim`}>{[w.branch?.name, w.manager?.name].filter(Boolean).join(' · ') || '—'}</td>
            <td className={`${th} text-right font-bold tabular-nums`}>{num(w.qty)}{w.serials > 0 && <span className="block text-xs font-normal text-dim">{num(w.serials)} serial-numbered</span>}</td>
            <td className={`${th} text-right tabular-nums`}>{money(w.value)}</td>
            <td className={`${th} text-right tabular-nums`}>{w.utilisation == null ? <span className="text-faint">No capacity set</span> : <span className={w.utilisation > 100 ? 'font-bold text-bad' : w.utilisation > 90 ? 'text-warn' : ''}>{w.utilisation}% of {num(w.capacity)}</span>}</td>
            <td className={`${th} text-xs text-dim`}>
              {w.openTransfers ? <span className="font-semibold text-fg">{w.openTransfers} open</span> : 'None open'}
              <span className="block">{w.lastAudit ? `Audit ${w.lastAudit.number}, ${w.lastAudit.state}` : 'Never audited'}</span>
            </td>
            <td className={`${th} text-right`} onClick={(e) => e.stopPropagation()}>
              {can('inventory.approve') && <Button size="sm" variant="ghost" onClick={() => setEdit(w)} aria-label={`Edit ${w.name}`}><Pencil className="h-4 w-4" /></Button>}
            </td>
          </tr>
        ))}
      </Table>
      <WarehouseSheet id={open} onClose={() => setOpen(null)} />
      {edit && <Editor w={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  )
}

function WarehouseSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const r = useQuery({ queryKey: ['warehouses', 'one', id], queryFn: () => get<WarehouseDetail>(`/warehouses/${id}`), enabled: !!id })
  const setBin = useMutation({
    mutationFn: (x: { productId: string; bin: string }) => post(`/warehouses/${id}/bins`, x),
    onSuccess: () => { toast.success('Bin saved'); qc.invalidateQueries({ queryKey: ['warehouses'] }) },
    onError: errMsg,
  })
  const w = r.data
  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()} title={w ? `${w.name} (${w.code})` : 'Warehouse'} description={w ? [w.main ? 'Main warehouse: holds the stock not in another one' : null, w.address, w.city, w.pincode].filter(Boolean).join(' · ') : undefined} className="max-w-4xl">
      {r.isError ? <ErrorState error={r.error} onRetry={() => r.refetch()} /> : !w ? <SkeletonRows rows={6} /> : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <KV k="Units" v={num(w.totals.qty)} />
            <KV k="Value at purchase price" v={money(w.totals.value)} />
            <KV k="Branch" v={w.branch?.name || '—'} />
            <KV k="Manager" v={w.manager?.name || '—'} />
          </div>
          {w.negative.length > 0 && <p className="rounded-xl border border-bad/30 bg-bad-d p-3 text-sm">Below zero here: {w.negative.join(', ')}. Bills took stock that is in another warehouse; count it or transfer stock here.</p>}
          <section>
            <h3 className="mb-2 text-sm font-bold">Stock</h3>
            {!w.stock.length ? <Empty title="Nothing here" /> : (
              <Table min={640} head={<tr><th className={th}>Product</th><th className={`${th} text-right`}>Units</th><th className={`${th} text-right`}>Value</th><th className={th}>Bin</th></tr>}>
                {w.stock.map((s) => (
                  <tr key={s.productId} className="border-t border-line">
                    <td className={th}><span className="font-semibold">{s.name}</span><span className="block text-xs text-dim">{[s.sku, s.brand, s.serials ? `${s.serials} serial-numbered` : ''].filter(Boolean).join(' · ')}</span></td>
                    <td className={`${th} text-right tabular-nums ${s.qty < 0 ? 'font-bold text-bad' : ''}`}>{num(s.qty)} {s.unit}</td>
                    <td className={`${th} text-right tabular-nums`}>{money(s.value)}</td>
                    <td className={th}>
                      {can('inventory.adjust') && w.bins.length ? (
                        <Select aria-label={`Bin of ${s.name}`} value={s.bin} onChange={(e) => setBin.mutate({ productId: s.productId, bin: e.target.value })} className="h-8 w-36 text-xs">
                          <option value="">No bin</option>
                          {w.bins.map((b) => <option key={b.code} value={b.code}>{b.code}</option>)}
                        </Select>
                      ) : s.bin || <span className="text-faint">—</span>}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </section>
          {w.bins.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-bold">Racks, shelves and bins</h3>
              <div className="flex flex-wrap gap-2">{w.bins.map((b) => <Badge key={b.code} tone="neutral">{b.code}{b.note ? ` · ${b.note}` : ''}</Badge>)}</div>
            </section>
          )}
          <section>
            <h3 className="mb-2 text-sm font-bold">Last changes</h3>
            {!w.moves.length ? <p className="text-sm text-dim">{w.main ? 'The main warehouse changes with every bill, purchase and adjustment: see Billing › Inventory for those.' : 'Nothing moved yet.'}</p> : (
              <ul className="divide-y divide-line text-[13px]">
                {w.moves.map((m, i) => (
                  <li key={i} className="flex flex-wrap gap-x-3 py-2">
                    <span className="w-36 text-dim">{fmtDateTime(m.at)}</span>
                    <span className="min-w-[10rem] flex-1">{m.name}</span>
                    <span className={`w-16 text-right font-bold tabular-nums ${m.qty < 0 ? 'text-bad' : 'text-ok'}`}>{m.qty > 0 ? '+' : ''}{num(m.qty)}</span>
                    <span className="w-full text-xs text-dim md:w-auto">{MOVE_LABEL[m.kind]}{m.ref ? ` · ${m.ref}` : ''}{m.byName ? ` · ${m.byName}` : ''}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Sheet>
  )
}

type Form = { name: string; code: string; address: string; city: string; pincode: string; branchId: string; managerId: string; capacity: string; status: 'active' | 'inactive'; note: string; bins: Bin[] }

function Editor({ w, onClose }: { w: WarehouseRow | null; onClose: () => void }) {
  const qc = useQueryClient()
  const people = usePeople()
  const branches = useBranches()
  const [f, setF] = useState<Form>(() => ({
    name: w?.name || '', code: w?.code || '', address: w?.address || '', city: w?.city || '', pincode: w?.pincode || '',
    branchId: w?.branch?.id || '', managerId: w?.manager?.id || '', capacity: w?.capacity ? String(w.capacity) : '', status: w?.status || 'active', note: w?.note || '',
    bins: w?.bins || [],
  }))
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }))
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name, code: f.code, address: f.address, city: f.city, pincode: f.pincode, note: f.note,
        branchId: f.branchId || null, managerId: f.managerId || null, capacity: Number(f.capacity) || 0, status: f.status,
        bins: f.bins.map((b) => ({ code: b.code, rack: b.rack, shelf: b.shelf, bin: b.bin, note: b.note })),
      }
      return w ? patch(`/warehouses/${w.id}`, body) : post('/warehouses', body)
    },
    onSuccess: () => { toast.success(w ? 'Warehouse saved' : 'Warehouse added'); qc.invalidateQueries({ queryKey: ['warehouses'] }); onClose() },
    onError: errMsg,
  })
  const bin = (i: number, p: Partial<Bin>) => set({ bins: f.bins.map((b, k) => (k === i ? { ...b, ...p } : b)) })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={w ? `Edit ${w.name}` : 'Add a warehouse'} className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={() => save.mutate()} disabled={!f.name.trim() || !f.code.trim()}>Save</Button></>}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="Chennai store" /></Field>
        <Field label="Code" hint="Short, unique: CHN, BLR-2"><Input value={f.code} onChange={(e) => set({ code: e.target.value.toUpperCase() })} /></Field>
        <Field label="Address" className="md:col-span-2"><Input value={f.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        <Field label="City"><Input value={f.city} onChange={(e) => set({ city: e.target.value })} /></Field>
        <Field label="Pincode"><Input value={f.pincode} onChange={(e) => set({ pincode: e.target.value })} inputMode="numeric" /></Field>
        <Field label="Branch">
          <Select value={f.branchId} onChange={(e) => set({ branchId: e.target.value })}>
            <option value="">No branch</option>
            {branches.data?.filter((b) => b.active || b.id === f.branchId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Manager">
          <Select value={f.managerId} onChange={(e) => set({ managerId: e.target.value })}>
            <option value="">No one</option>
            {people.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Capacity (units)" hint="Leave empty if not counted"><Input value={f.capacity} onChange={(e) => set({ capacity: e.target.value.replace(/\D/g, '') })} inputMode="numeric" /></Field>
        {!w?.main && (
          <Field label="Status">
            <Select value={f.status} onChange={(e) => set({ status: e.target.value as Form['status'] })}>
              <option value="active">Active</option>
              <option value="inactive">Inactive: no transfers or audits</option>
            </Select>
          </Field>
        )}
        <Field label="Note" className="md:col-span-2"><Textarea value={f.note} onChange={(e) => set({ note: e.target.value })} rows={2} /></Field>
      </div>
      <div className="mt-4">
        <div className="mb-2 flex items-center gap-2">
          <h3 className="text-sm font-bold">Racks, shelves and bins</h3>
          <span className="flex-1" />
          <Button size="sm" variant="secondary" onClick={() => set({ bins: [...f.bins, { code: '', rack: '', shelf: '', bin: '', note: '' }] })}><Plus className="h-4 w-4" /> Add bin</Button>
        </div>
        {!f.bins.length ? <p className="text-sm text-dim">No bins. The code is made from the rack, shelf and bin (R1-S2-B3) if left empty.</p> : (
          <div className="space-y-2">
            {f.bins.map((b, i) => (
              <div key={i} className="flex flex-wrap items-end gap-2">
                <Field label="Rack" className="w-20"><Input value={b.rack} onChange={(e) => bin(i, { rack: e.target.value.toUpperCase() })} /></Field>
                <Field label="Shelf" className="w-20"><Input value={b.shelf} onChange={(e) => bin(i, { shelf: e.target.value.toUpperCase() })} /></Field>
                <Field label="Bin" className="w-20"><Input value={b.bin} onChange={(e) => bin(i, { bin: e.target.value.toUpperCase() })} /></Field>
                <Field label="Code" className="w-32"><Input value={b.code} onChange={(e) => bin(i, { code: e.target.value.toUpperCase() })} placeholder={[b.rack, b.shelf, b.bin].filter(Boolean).join('-')} /></Field>
                <Field label="Note" className="min-w-[8rem] flex-1"><Input value={b.note} onChange={(e) => bin(i, { note: e.target.value })} /></Field>
                <Button size="icon" variant="ghost" aria-label="Remove the bin" onClick={() => set({ bins: f.bins.filter((_, k) => k !== i) })}><Trash2 className="h-4 w-4" /></Button>
              </div>
            ))}
          </div>
        )}
      </div>
      {w?.main && <Panel className="mt-4" pad><p className="text-xs text-dim">The main warehouse holds the stock not in another warehouse: it is always active.</p></Panel>}
    </Dialog>
  )
}
