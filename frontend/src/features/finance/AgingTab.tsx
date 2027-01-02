import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Download, ListPlus, Search } from 'lucide-react'
import { download, get, post, qs } from '@/lib/api'
import { cn, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg, usePeople } from '@/features/shared'
import { Table, money, th } from '@/features/portal/ui'
import type { AgingPage, AgingRow, AgingSide, BucketKey } from './types'

const LIMIT = 25
const SIDE_LABEL: Record<AgingSide, string> = { receivable: 'Receivables', payable: 'Payables', network: 'Network' }
const ledgerOf = (r: AgingRow) => (r.open === false ? null : r.customerId ? `/billing/ledger/customer/${r.customerId}` : r.vendorId ? `/billing/ledger/vendor/${r.vendorId}` : null)
/** Money in an older bucket reads stronger: past due in the bad ink, not due in the faint one. */
const cellTone = (k: BucketKey, v: number) => (!v ? 'text-faint' : k === 'notDue' ? 'text-dim' : k === 'd61_90' || k === 'd90' ? 'font-bold text-bad' : 'text-fg')

/**
 * Outstanding aging (G2): unpaid bills by party in the buckets not due, 1–30, 31–60, 61–90 and 90+
 * days past due, the most overdue first; receivables (the company's), payables (to vendors, with
 * purchases.view) and the network (dealers to their distributors, theirs to collect). Each row opens
 * the party's statement; a receivable can be given to someone as a collection to-do. Reminders
 * come from the Mango AI rules ("Invoice due soon", "Overdue payment", "Supplier bill due", "Partner bill due").
 */
export default function AgingTab() {
  const can = useCan()
  const [params] = useSearchParams()
  const asked = params.get('side') as AgingSide | null
  const sides: AgingSide[] = ['receivable', ...(can('purchases.view') ? (['payable'] as const) : []), 'network']
  const [side, setSide] = useState<AgingSide>(asked && sides.includes(asked) ? asked : 'receivable')
  const [text, setText] = useState('')
  const [overdue, setOverdue] = useState(false)
  const [page, setPage] = useState(1)
  const [todo, setTodo] = useState<AgingRow | null>(null)
  const [exporting, setExporting] = useState(false)
  const filters = { side, q: text.trim() || undefined, overdue: overdue ? 'true' : undefined }
  const q = useQuery({
    queryKey: ['finance', 'aging', side, text.trim(), overdue, page],
    queryFn: () => get<AgingPage>(`/finance/aging${qs({ ...filters, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const exportCsv = async () => {
    setExporting(true)
    try { await download(`/finance/aging/export${qs(filters)}`, `aging-${side}-${ymd()}.csv`) } catch (e) { errMsg(e) } finally { setExporting(false) }
  }
  const d = q.data
  return (
    <Panel
      title="Outstanding aging"
      actions={<Button size="sm" variant="secondary" loading={exporting} onClick={exportCsv}><Download className="h-4 w-4" /> CSV</Button>}
    >
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Segmented label="Side" value={side} onChange={(s) => { setSide(s); setPage(1) }} options={sides.map((s) => ({ value: s, label: SIDE_LABEL[s] }))} />
        <Field label="Search" className="min-w-48 flex-1 sm:max-w-64">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
            <Input className="pl-8" value={text} onChange={(e) => { setText(e.target.value); setPage(1) }} placeholder={side === 'payable' ? 'Vendor' : side === 'network' ? 'Dealer or distributor' : 'Customer'} maxLength={80} />
          </div>
        </Field>
        <Checkbox checked={overdue} onChange={(v) => { setOverdue(v); setPage(1) }} label="Overdue only" />
      </div>
      {side === 'network' && <p className="mb-3 text-xs text-dim">What dealers owe their distributors: the distributors’ to collect, kept in their own ledgers. Shown here to watch, not to collect.</p>}
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !d ? <SkeletonRows /> : !d.items.length ? (
        <Empty title="Nothing unpaid here">{text || overdue ? 'Nothing matches these filters.' : 'Every bill on this side is paid.'}</Empty>
      ) : (
        <>
          <Table
            min={960}
            head={
              <tr>
                <th className={th}>{side === 'payable' ? 'Vendor' : side === 'network' ? 'Dealer' : 'Customer'}</th>
                {d.buckets.map((b) => <th key={b.key} className={`${th} text-right`}>{b.label}</th>)}
                <th className={`${th} text-right`}>Total</th>
                <th className={`${th} text-right`}>Oldest</th>
                <th className={th}><span className="sr-only">Actions</span></th>
              </tr>
            }
          >
            {d.items.map((r) => {
              const ledger = ledgerOf(r)
              return (
                <tr key={r.key} className="border-t border-line align-top">
                  <td className={th}>
                    <b className="text-[13px]">{r.name}</b>
                    <span className="block text-xs capitalize text-faint">
                      {r.provider ? `from ${r.provider.name}` : r.kind}{` · ${r.bills} bill${r.bills === 1 ? '' : 's'}`}
                      {r.limit ? ` · limit ${money(r.limit)}` : ''}
                    </span>
                    {r.balance != null && r.balance !== r.total && <span className="block text-xs text-dim">Balance {money(r.balance)} (with advances and opening)</span>}
                    {r.archived && <span className="block text-xs text-faint">Archived customer</span>}
                    {r.open === false && r.customerId && <span className="block text-xs text-faint">Customer record not available</span>}
                    {!!r.todos && <Badge tone="info" className="mt-1">{r.todos} open to-do{r.todos === 1 ? '' : 's'}</Badge>}
                  </td>
                  {d.buckets.map((b) => <td key={b.key} className={cn(th, 'text-right tabular-nums', cellTone(b.key, r.buckets[b.key]))}>{r.buckets[b.key] ? money(r.buckets[b.key]) : '—'}</td>)}
                  <td className={`${th} text-right font-bold tabular-nums`}>{money(r.total)}</td>
                  <td className={`${th} text-right tabular-nums ${r.overdue ? '' : 'text-faint'}`}>{r.overdue ? `${r.oldestDays} d` : 'Not due'}</td>
                  <td className={`${th} text-right`}>
                    <div className="flex justify-end gap-1">
                      {side === 'receivable' && can('tasks.create') && r.overdue > 0 && r.open !== false && !r.archived && (
                        <Button size="sm" variant="ghost" onClick={() => setTodo(r)} aria-label={`Collection to-do for ${r.name}`}><ListPlus className="h-4 w-4" /></Button>
                      )}
                      {ledger && <Link to={ledger} className="rounded-lg px-2 py-1 text-xs font-bold text-accent hover:bg-hover">Statement</Link>}
                    </div>
                  </td>
                </tr>
              )
            })}
            <tr className="border-t-2 border-line bg-tint">
              <td className={`${th} text-[13px] font-extrabold`}>All {d.totals.parties} <span className="text-xs font-normal text-faint">· {d.totals.bills} bills</span></td>
              {d.buckets.map((b) => <td key={b.key} className={`${th} text-right font-bold tabular-nums`}>{money(d.totals.buckets[b.key])}</td>)}
              <td className={`${th} text-right font-extrabold tabular-nums`}>{money(d.totals.total)}</td>
              <td className={th} colSpan={2}><span className={`text-xs font-bold ${d.totals.overdue ? 'text-bad' : 'text-ok'}`}>{d.totals.overdue ? `${money(d.totals.overdue)} overdue` : 'None overdue'}</span></td>
            </tr>
          </Table>
          <Pagination page={page} pages={Math.max(1, Math.ceil(d.total / LIMIT))} total={d.total} onPage={setPage} />
        </>
      )}
      <p className="mt-3 text-xs text-faint">
        Days past the due date (a bill with no due date, from its date). Payment reminders come from the Mango AI rules “Invoice due soon”, “Overdue payment”, “Supplier bill due” and “Partner bill due”
        {can('settings.manage') ? <> (<Link to="/mango?tab=rules" className="font-bold text-accent hover:underline">set them up</Link>)</> : null}.
      </p>
      <TodoDialog r={todo} onClose={() => setTodo(null)} />
    </Panel>
  )
}

/** Give an overdue customer to someone as a collection to-do (the Task API, linked to the customer). */
function TodoDialog({ r, onClose }: { r: AgingRow | null; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const me = useAuth((s) => s.profile?.user)
  const people = usePeople()
  const pick = can('tasks.assign') && (people.data?.length || 0) > 1
  const [f, setF] = useState({ title: '', date: '', assigneeId: '', priority: 'Normal', note: '' })
  useEffect(() => {
    if (!r) return
    const old = r.buckets.d61_90 + r.buckets.d90 > 0
    setF({ title: `Collect ${money(r.overdue)} overdue from ${r.name}`, date: ymd(new Date(Date.now() + 86400_000)), assigneeId: me?.id || '', priority: old ? 'High' : 'Normal', note: '' })
  }, [r, me?.id])
  const m = useMutation({
    mutationFn: () => post('/tasks', {
      title: f.title.trim(), date: f.date, type: 'Follow-up', priority: f.priority,
      description: [f.note.trim(), `Unpaid ${money(r!.total)}, ${money(r!.overdue)} overdue; oldest ${r!.oldestDays} days past due.`].filter(Boolean).join('\n\n'),
      ...(pick && f.assigneeId ? { assigneeId: f.assigneeId } : {}),
      related: { kind: 'customer', id: r!.customerId },
    }),
    onSuccess: () => { toast.success('To-do given'); qc.invalidateQueries({ queryKey: ['finance', 'aging'] }); qc.invalidateQueries({ queryKey: ['tasks'] }); onClose() },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog
      open={!!r}
      onOpenChange={(o) => !o && onClose()}
      title={`Collection to-do · ${r?.name || ''}`}
      description="It shows in the person’s to-dos, linked to the customer."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={f.title.trim().length < 1 || !f.date} loading={m.isPending} onClick={() => m.mutate()}>Give to-do</Button></>}
    >
      <div className="grid gap-3">
        <Field label="To-do"><Input value={f.title} maxLength={300} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          {pick && (
            <Field label="For" className="sm:col-span-1">
              <Select value={f.assigneeId} onChange={(e) => setF({ ...f, assigneeId: e.target.value })}>
                {people.data?.map((p) => <option key={p.id} value={p.id}>{p.id === me?.id ? 'Me' : p.name}</option>)}
              </Select>
            </Field>
          )}
          <Field label="By"><Input type="date" value={f.date} min={ymd()} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Priority">
            <Select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>
              {['Low', 'Normal', 'High'].map((p) => <option key={p}>{p}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Note (optional)"><Textarea rows={2} maxLength={1000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
    </Dialog>
  )
}
