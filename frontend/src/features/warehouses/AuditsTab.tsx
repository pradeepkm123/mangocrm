import { useEffect, useMemo, useRef, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Download, Plus, Printer } from 'lucide-react'
import { download, get, patch, post, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, KV, Pagination, SkeletonRows } from '@/components/ui/misc'
import { Table, money, th, type List } from '@/features/portal/ui'
import { ProductSearch, staffProducts } from '@/features/partners/trade'
import { SerialTextarea } from '@/features/billing/product/scan'
import { errMsg } from '@/features/shared'
import { AUDIT_STATE, serialsIn, type Audit, type AuditLine, type WarehouseList } from './types'

const num = (n: number) => n.toLocaleString('en-IN')
const signed = (n: number) => (n > 0 ? `+${num(n)}` : num(n))
const FILTERS = [{ value: 'open', label: 'Open' }, { value: '', label: 'All' }, { value: 'approved', label: 'Approved' }, { value: 'rejected', label: 'Rejected' }]
const AuditBadge = ({ s }: { s: Audit['state'] }) => <Badge tone={AUDIT_STATE[s][1]}>{AUDIT_STATE[s][0]}</Badge>
const scopeText = (a: Audit) => (a.scope.kind === 'all' ? 'Everything' : `${a.scope.kind === 'brand' ? 'Brand' : 'Category'}: ${a.scope.value}`)

/** Stock audits (5.7): count a warehouse, reconcile the serial numbers, a supervisor approves. */
export default function AuditsTab() {
  const can = useCan()
  const [state, setState] = useState('open')
  const [page, setPage] = useState(1)
  const [starting, setStarting] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const r = useQuery({ queryKey: ['warehouses', 'audits', state, page], queryFn: () => get<List<Audit>>(`/warehouses/audits${qs({ state: state || undefined, page })}`), placeholderData: keepPreviousData })
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Audits" value={state} onChange={(v) => { setState(v); setPage(1) }} options={FILTERS} />
        <span className="flex-1" />
        {can('inventory.adjust') && <Button onClick={() => setStarting(true)}><Plus className="h-4 w-4" /> Start an audit</Button>}
      </div>
      {r.isError ? <ErrorState error={r.error} onRetry={() => r.refetch()} /> : !r.data ? <SkeletonRows rows={6} /> : !r.data.items.length ? <Empty title="No audits here">An audit counts a warehouse against what it should hold, and its differences become stock adjustments once a supervisor approves.</Empty> : (
        <>
          <Table min={760} head={<tr><th className={th}>Audit</th><th className={th}>Warehouse</th><th className={`${th} text-right`}>Counted</th><th className={`${th} text-right`}>Over · short</th><th className={th}>Status</th></tr>}>
            {r.data.items.map((a) => (
              <tr key={a.id} className="cursor-pointer border-t border-line hover:bg-hover" onClick={() => setOpen(a.id)}>
                <td className={th}><span className="font-semibold">{a.number}</span><span className="block text-xs text-dim">{fmtDate(a.startedAt)} · {a.startedByName}</span></td>
                <td className={th}>{a.warehouse?.name}<span className="block text-xs text-dim">{scopeText(a)}</span></td>
                <td className={`${th} text-right tabular-nums`}>{a.totals.counted} of {a.totals.products}</td>
                <td className={`${th} text-right tabular-nums`}>{a.totals.excess || a.totals.shortage ? <><span className="text-ok">+{num(a.totals.excess)}</span> · <span className="text-bad">−{num(a.totals.shortage)}</span></> : '—'}</td>
                <td className={th}><AuditBadge s={a.state} /></td>
              </tr>
            ))}
          </Table>
          <Pagination page={r.data.page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
        </>
      )}
      {starting && <StartAudit onClose={() => setStarting(false)} onStarted={(id) => { setStarting(false); setOpen(id) }} />}
      <AuditSheet id={open} onClose={() => setOpen(null)} />
    </div>
  )
}

function StartAudit({ onClose, onStarted }: { onClose: () => void; onStarted: (id: string) => void }) {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['warehouses', 'list'], queryFn: () => get<WarehouseList>('/warehouses') })
  const [warehouseId, setW] = useState('')
  const [kind, setKind] = useState<'all' | 'brand' | 'category'>('all')
  const [value, setValue] = useState('')
  const [note, setNote] = useState('')
  const m = useMutation({
    mutationFn: () => post<Audit>('/warehouses/audits', { warehouseId, note, scope: { kind, value } }),
    onSuccess: (a) => { toast.success(`Audit ${a.number} started`, { description: `${a.totals.products} products to count` }); qc.invalidateQueries({ queryKey: ['warehouses'] }); onStarted(a.id) },
    onError: errMsg,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Start a stock audit" description="What the warehouse should hold is taken now. Count it, scan the serial numbers, and submit for a supervisor to approve."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={m.isPending} disabled={!warehouseId || (kind !== 'all' && !value.trim())} onClick={() => m.mutate()}>Start counting</Button></>}>
      <div className="space-y-3">
        <Field label="Warehouse">
          <Select value={warehouseId} onChange={(e) => setW(e.target.value)}>
            <option value="">Pick a warehouse</option>
            {list.data?.items.filter((w) => w.status === 'active').map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        </Field>
        <Field label="Count"><Segmented<typeof kind> label="Count" value={kind} onChange={setKind} options={[{ value: 'all', label: 'Everything' }, { value: 'brand', label: 'A brand' }, { value: 'category', label: 'A category' }]} /></Field>
        {kind !== 'all' && <Field label={kind === 'brand' ? 'Brand' : 'Category'}><Input value={value} onChange={(e) => setValue(e.target.value)} /></Field>}
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Quarterly count" /></Field>
      </div>
    </Dialog>
  )
}

type Entry = { counted: string; scanned: string; note: string }

function AuditSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const r = useQuery({ queryKey: ['warehouses', 'audit', id], queryFn: () => get<Audit>(`/warehouses/audits/${id}`), enabled: !!id })
  const a = r.data
  const [entries, setEntries] = useState<Record<string, Entry>>({})
  const [dirty, setDirty] = useState(false)
  // Each change on screen moves the revision on: a save clears "changed" only if nothing changed while it
  // was on its way. `adding`: products a scan put on the audit whose save is still on its way.
  const rev = useRef(0)
  const adding = useRef(new Set<string>())
  const changed = () => { rev.current += 1; setDirty(true) }
  useEffect(() => {
    if (!a?.lines || dirty) return
    setEntries(Object.fromEntries(a.lines.map((l) => [l.productId, { counted: l.counted == null ? '' : String(l.counted), scanned: l.scanned.join('\n'), note: l.note }])))
  }, [a, dirty])
  useEffect(() => { setDirty(false); adding.current = new Set() }, [id])
  const refresh = () => qc.invalidateQueries({ queryKey: ['warehouses'] })
  const lineOut = (productId: string) => {
    const e = entries[productId]
    const scanned = serialsIn(e?.scanned || '')
    return { productId, ...(e?.counted !== '' && e?.counted != null ? { counted: Number(e.counted) } : {}), ...(scanned.length || a?.lines?.find((l) => l.productId === productId)?.scanned.length ? { scanned } : {}), note: e?.note || '' }
  }
  /**
   * A scanned product whose add was refused (another brand, no stock kept) or did not come back on the
   * audit: its count on screen goes, so later saves and the submit do not send it again.
   */
  const notAdded = (productId: string, lines?: { productId: string }[]) => {
    adding.current.delete(productId)
    if (lines?.some((l) => l.productId === productId)) return
    setEntries((e) => {
      if (!(productId in e)) return e
      const next = { ...e }
      delete next[productId]
      return next
    })
  }
  const save = useMutation({
    mutationFn: ({ extra }: { extra?: { productId: string; counted?: number }; rev: number }) => patch<Audit>(`/warehouses/audits/${id}/count`, { lines: [...Object.keys(entries).map(lineOut), ...(extra ? [extra] : [])] }),
    onSuccess: (saved, x) => {
      toast.success('Count saved')
      // The saved audit at once (a product just added is on it before the list is read again).
      qc.setQueryData(['warehouses', 'audit', id], saved)
      if (x.extra) notAdded(x.extra.productId, saved.lines)
      if (rev.current === x.rev) setDirty(false)
      refresh()
    },
    onError: (e, x) => { if (x.extra) notAdded(x.extra.productId, a?.lines); errMsg(e) },
  })
  const submit = useMutation({
    mutationFn: async () => { if (dirty) await patch(`/warehouses/audits/${id}/count`, { lines: Object.keys(entries).map(lineOut) }); return post(`/warehouses/audits/${id}/submit`, {}) },
    onSuccess: () => { toast.success('Submitted', { description: 'A supervisor who did not count approves it.' }); setDirty(false); refresh() },
    onError: errMsg,
  })
  const decide = useMutation({
    mutationFn: (x: { approve: boolean; note?: string }) => post(`/warehouses/audits/${id}/decide`, x),
    onSuccess: (_d, x) => { toast.success(x.approve ? 'Approved: the stock is adjusted' : 'Rejected'); refresh() },
    onError: errMsg,
  })
  const set = (productId: string, p: Partial<Entry>) => { changed(); setEntries((e) => ({ ...e, [productId]: { ...(e[productId] || { counted: '', scanned: '', note: '' }), ...p } })) }
  const oneMore = (productId: string) => {
    changed()
    setEntries((e) => {
      const cur = e[productId] || { counted: '', scanned: '', note: '' }
      return { ...e, [productId]: { ...cur, counted: String((Number(cur.counted) || 0) + 1) } }
    })
  }
  /**
   * A product's barcode scanned at the search: one more counted when its units have no serial numbers
   * (those are counted by scanning each serial in its row); a product not on the audit is added, 1 found
   * (scanned again while that is saved: one more on screen, saved with the count).
   */
  const scannedAtSearch = (p: { id: string; name: string }) => {
    const l = a?.lines?.find((x) => x.productId === p.id)
    if (!l) {
      if (adding.current.has(p.id)) return oneMore(p.id)
      if (save.isPending) return void toast.info(`Still saving: scan ${p.name} again in a moment`)
      adding.current.add(p.id)
      oneMore(p.id)
      return save.mutate({ extra: { productId: p.id, counted: 1 }, rev: rev.current })
    }
    if (l.expectedSerials.length || l.scanned.length || serialsIn(entries[p.id]?.scanned || '').length) return void toast.info(`${p.name} has serial numbers: scan each unit's serial number in its row`)
    oneMore(p.id)
  }
  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()} title={a ? `Stock audit ${a.number}` : 'Stock audit'} description={a ? `${a.warehouse?.name} · ${scopeText(a)}` : undefined} className="max-w-5xl"
      footer={a && (
        <div className="flex flex-wrap gap-2 print:hidden">
          {can('reports.export') && <Button variant="secondary" onClick={() => download(`/warehouses/audits/${a.id}/export?format=xlsx`, `${a.number.replace(/\//g, '-')}.xlsx`).catch(errMsg)}><Download className="h-4 w-4" /> Excel</Button>}
          {can('reports.export') && <Button variant="secondary" onClick={() => download(`/warehouses/audits/${a.id}/export`, `${a.number.replace(/\//g, '-')}.csv`).catch(errMsg)}>CSV</Button>}
          <Button variant="ghost" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</Button>
          <span className="flex-1" />
          {a.can.count && <Button variant="secondary" loading={save.isPending} disabled={!dirty} onClick={() => save.mutate({ rev: rev.current })}>Save count</Button>}
          {a.can.submit && <Button loading={submit.isPending} onClick={() => submit.mutate()}>Submit for approval</Button>}
          {a.can.decide && <Button variant="secondary" loading={decide.isPending} onClick={async () => { const c = await confirm({ title: `Reject ${a.number}?`, body: 'Nothing changes in the stock. Count again on a new audit.', confirm: 'Reject', danger: true, reason: { label: 'Why it is rejected', required: true } }); if (c.ok) decide.mutate({ approve: false, note: c.reason }) }}>Reject</Button>}
          {a.can.decide && <Button loading={decide.isPending} onClick={async () => { if ((await confirm({ title: `Approve ${a.number}?`, body: `Each difference becomes a stock adjustment: +${num(a.totals.excess)} over, −${num(a.totals.shortage)} short, ${money(a.totals.value)} at purchase price.`, confirm: 'Approve' })).ok) decide.mutate({ approve: true }) }}>Approve</Button>}
        </div>
      )}>
      {r.isError ? <ErrorState error={r.error} onRetry={() => r.refetch()} /> : !a || !a.lines ? <SkeletonRows rows={6} /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <KV k="Status" v={<AuditBadge s={a.state} />} />
            <KV k="Started" v={`${a.startedByName}, ${fmtDate(a.startedAt)}`} />
            <KV k="Submitted" v={a.submittedAt ? `${a.submittedByName}, ${fmtDate(a.submittedAt)}` : '—'} />
            <KV k="Decided" v={a.decidedAt ? `${a.decidedByName}, ${fmtDate(a.decidedAt)}` : '—'} />
            <KV k="Counted" v={`${a.totals.counted} of ${a.totals.products} products`} />
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <KV k="Expected" v={num(a.totals.expected)} />
            <KV k="Found" v={num(a.totals.found)} />
            <KV k="Over" v={<span className="text-ok">+{num(a.totals.excess)}</span>} />
            <KV k="Short" v={<span className="text-bad">−{num(a.totals.shortage)}</span>} />
            <KV k="Difference value" v={money(a.totals.value)} />
          </div>
          {a.decisionNote && <p className="text-sm"><b>{a.state === 'rejected' ? 'Rejected' : 'Note'}:</b> {a.decisionNote}</p>}
          {a.result && (
            <p className="rounded-xl border border-line bg-s2 p-3 text-sm">
              Stock {a.result.stockChange >= 0 ? 'raised' : 'lowered'} by {num(Math.abs(a.result.stockChange))} unit{Math.abs(a.result.stockChange) === 1 ? '' : 's'}.
              {a.result.missingSerials.length > 0 && <> Marked missing: {a.result.missingSerials.join(', ')}.</>}
              {a.result.movedSerials.length > 0 && <> Moved here from where they were recorded: {a.result.movedSerials.join(', ')}.</>}
            </p>
          )}
          {a.can.count && <ProductSearch search={staffProducts} onPick={(p) => (a.lines!.some((l) => l.productId === p.id) ? toast.info(`${p.name} is already on the audit`) : save.mutate({ extra: { productId: p.id }, rev: rev.current }))} onScan={scannedAtSearch} />}
          <Table min={820} head={<tr><th className={th}>Product</th><th className={`${th} text-right`}>Expected</th><th className={`${th} w-32 text-right`}>Counted</th><th className={`${th} text-right`}>Difference</th><th className={th}>Serial numbers</th></tr>}>
            {a.lines.map((l) => <AuditRow key={l.productId} l={l} edit={a.can.count} e={entries[l.productId]} onChange={(p) => set(l.productId, p)} />)}
          </Table>
          {!a.lines.length && <Empty title="Nothing expected here">Add the products you find with the search above.</Empty>}
        </div>
      )}
    </Sheet>
  )
}

function AuditRow({ l, edit, e, onChange }: { l: AuditLine; edit: boolean; e?: Entry; onChange: (p: Partial<Entry>) => void }) {
  const scannedNow = serialsIn(e?.scanned || '')
  const serialGoods = l.expectedSerials.length > 0 || l.scanned.length > 0
  const known = useMemo(() => [...l.expectedSerials, ...l.scanned], [l])
  return (
    <tr className="border-t border-line align-top">
      <td className={th}>
        <span className="font-semibold">{l.name}</span>
        <span className="block text-xs text-dim">{[l.brand, l.category].filter(Boolean).join(' · ')}</span>
        {edit ? <Input className="mt-1 h-8 text-xs" value={e?.note || ''} onChange={(x) => onChange({ note: x.target.value })} placeholder="Note" aria-label={`Note on ${l.name}`} /> : l.note && <span className="block text-xs text-dim">{l.note}</span>}
      </td>
      <td className={`${th} text-right tabular-nums`}>{num(l.expected)}</td>
      <td className={`${th} text-right`}>
        {edit ? <Input className="h-9 text-right" value={e?.counted ?? ''} onChange={(x) => onChange({ counted: x.target.value.replace(/\D/g, '') })} inputMode="numeric" aria-label={`Counted ${l.name}`} placeholder={serialGoods && scannedNow.length ? String(scannedNow.length) : '—'} /> : <span className="tabular-nums">{l.counted == null ? '—' : num(l.counted)}</span>}
      </td>
      <td className={`${th} text-right font-bold tabular-nums ${l.diff ? (l.diff > 0 ? 'text-ok' : 'text-bad') : 'text-faint'}`}>{l.diff == null ? '—' : signed(l.diff)}{l.diff ? <span className="block text-xs font-normal text-dim">{money(l.value)}</span> : null}</td>
      <td className={`${th} text-xs`}>
        {edit && (serialGoods || (e?.scanned ?? '') !== '') ? (
          <Field label={`Scanned ${scannedNow.length}${l.expectedSerials.length ? ` of ${l.expectedSerials.length} expected` : ''}`}><SerialTextarea rows={2} value={e?.scanned || ''} onValue={(v) => onChange({ scanned: v })} known={known} placeholder="Scan here" /></Field>
        ) : edit ? (
          <button type="button" className="text-accent hover:underline" onClick={() => onChange({ scanned: ' ' })}>Scan serial numbers</button>
        ) : null}
        {l.missingSerials.length > 0 && <p className="mt-1 text-bad">Not found: {l.missingSerials.join(', ')}</p>}
        {l.extraSerials.length > 0 && <p className="mt-1 text-warn">Not expected: {l.extraSerials.map((x) => `${x.serial} (${x.where}${x.otherProduct ? ', another product' : ''})`).join(', ')}</p>}
        {!edit && !l.missingSerials.length && !l.extraSerials.length && l.expectedSerials.length > 0 && <span className="text-ok">All {l.expectedSerials.length} found</span>}
      </td>
    </tr>
  )
}
