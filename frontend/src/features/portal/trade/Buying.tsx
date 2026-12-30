import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FileDown, Plus, X } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { openPdf } from '@/features/billing/kit'
import { Button } from '@/components/ui/button'
import { Field, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Pagination, SkeletonRows } from '@/components/ui/misc'
import { LinesEditor, linesOut, linesProblem, portalCatalog, type Draft, type OrderV, type ReturnV, type Transfer } from '@/features/partners/trade'
import { ReturnBadge, Table, TradeOrderBadge, money, th, usePage, useTab, type List } from '../ui'
import { TransferRows } from './Overview'

const fail = (e: unknown) => toast.error((e as Error).message)
const TABS = ['purchases', 'orders', 'returns', 'bills'] as const

type Supplier = { id: string; name: string; owed: number; creditLimit: number; creditDays: number; available: number | null; overdue: { count: number; amount: number } }
type CompanyBill = { id: string; type: 'invoice' | 'credit_note'; number: string; date: string; dueDate: string | null; status: string; total: number; paid: number; credited: number; balance: number; overdue: boolean; transferId: string | null }

/** What the partner buys: shipments to it, its orders and returns, and the company's bills. */
export function TradeBuying() {
  const [tab, setTab] = useTab(TABS, 'purchases')
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Buying" subtitle="Stock billed to you, what you ordered, what you sent back and the company's bills." />
      <Segmented
        className="mb-4"
        label="Buying"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'purchases', label: 'Purchases' },
          { value: 'orders', label: 'My orders' },
          { value: 'returns', label: 'Returns' },
          { value: 'bills', label: 'Company bills' },
        ]}
      />
      {tab === 'purchases' ? <Purchases /> : tab === 'orders' ? <MyOrders /> : tab === 'returns' ? <MyReturns side="mine" /> : <CompanyBills />}
    </div>
  )
}

function Purchases() {
  const { page, setPage } = usePage()
  const [state, setState] = useState('')
  const q = useQuery({ queryKey: ['portal', 'trade', 'purchases', state, page], queryFn: () => get<List<Transfer>>(`/portal/trade/purchases${qs({ state: state || undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  return (
    <>
      <Segmented
        className="mb-3"
        label="Shipment"
        value={state || 'all'}
        onChange={(v) => { setState(v === 'all' ? '' : v); setPage(1) }}
        options={[
          { value: 'all', label: 'All' },
          { value: 'dispatched', label: 'On the way' },
          { value: 'packed', label: 'Being packed' },
          { value: 'received', label: 'Received' },
        ]}
      />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No purchases here" /> : (
        <>
          <TransferRows list={q.data.items} side="buy" base="/portal/buying" />
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </>
  )
}

export function OrderRows({ list, actions, who }: { list: OrderV[]; actions?: (o: OrderV) => React.ReactNode; who: 'seller' | 'buyer' }) {
  return (
    <Table
      min={640}
      head={
        <tr>
          <th className={th}>Order</th>
          <th className={th}>{who === 'seller' ? 'To' : 'From'}</th>
          <th className={th}>Items</th>
          <th className={th}>Status</th>
          <th className={`${th} text-right`} />
        </tr>
      }
    >
      {list.map((o) => (
        <tr key={o.id} className="border-t border-line align-top">
          <td className={th}>
            <b>{o.number}</b>
            <span className="block text-xs text-faint">{fmtDate(o.createdAt)}</span>
          </td>
          <td className={th}>{who === 'seller' ? o.seller.name : o.buyer.name}</td>
          <td className={th}>
            <span className="text-[12.5px]">{o.lines.map((l) => `${l.name} × ${l.qty}`).join(', ')}</span>
            {o.note && <span className="block text-xs text-dim">“{o.note}”</span>}
            {o.decidedNote && <span className="block text-xs font-semibold text-bad">{o.decidedNote}</span>}
          </td>
          <td className={th}>
            <TradeOrderBadge s={o.state} />
          </td>
          <td className={`${th} text-right`}>{actions?.(o)}</td>
        </tr>
      ))}
    </Table>
  )
}

function MyOrders() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { page, setPage } = usePage()
  const [adding, setAdding] = useState(false)
  const q = useQuery({ queryKey: ['portal', 'trade', 'orders', 'mine', page], queryFn: () => get<List<OrderV>>(`/portal/trade/orders${qs({ side: 'mine', page, limit: 25 })}`), placeholderData: keepPreviousData })
  const cancel = useMutation({ mutationFn: (o: OrderV) => post(`/portal/trade/orders/${o.id}/cancel`), onSuccess: () => { toast.success('Order cancelled'); qc.invalidateQueries({ queryKey: ['portal', 'trade'] }) }, onError: fail })
  return (
    <>
      <div className="mb-3 flex justify-end">
        <Button onClick={() => setAdding(true)}>
          <Plus className="h-4 w-4" /> New order
        </Button>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No orders yet">Ask for stock with a new order; you are told when it is billed.</Empty> : (
        <>
          <OrderRows
            list={q.data.items}
            who="seller"
            actions={(o) =>
              o.state === 'sent' ? (
                <Button size="sm" variant="ghost" onClick={async () => { if ((await confirm({ title: `Cancel order ${o.number}?`, confirm: 'Cancel order', danger: true })).ok) cancel.mutate(o) }}>
                  <X className="h-4 w-4" /> Cancel
                </Button>
              ) : o.transferId ? (
                <Link to={`/portal/buying/${o.transferId}`} className="text-xs font-bold text-accent">
                  Open the bill
                </Link>
              ) : null
            }
          />
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
      <NewOrderDialog open={adding} onOpenChange={setAdding} />
    </>
  )
}

/** A distributor orders from the company; a dealer from the company or one of its distributors. */
function NewOrderDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const sup = useQuery({ queryKey: ['portal', 'trade', 'suppliers'], queryFn: () => get<{ items: Supplier[] }>('/portal/trade/suppliers'), enabled: open })
  const [seller, setSeller] = useState('company')
  const [rows, setRows] = useState<Draft[]>([])
  const [note, setNote] = useState('')
  useEffect(() => {
    if (open) {
      setSeller('company')
      setRows([])
      setNote('')
    }
  }, [open])
  const problem = linesProblem(rows, { rates: false, serials: false })
  const m = useMutation({
    mutationFn: () => post<OrderV>('/portal/trade/orders', { ...(seller !== 'company' ? { sellerId: seller } : {}), lines: linesOut(rows, { rates: false, serials: false }), note: note || undefined }),
    onSuccess: (o) => {
      toast.success(`Order ${o.number} sent to ${o.seller.name}`)
      qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
      onOpenChange(false)
    },
    onError: fail,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-2xl"
      title="New order"
      description="Ask for stock. Your supplier bills it from its own stock, at its own prices, and you are told."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!!problem} loading={m.isPending} onClick={() => m.mutate()}>
            Send order
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {kind === 'dealer' && (sup.data?.items.length || 0) > 1 && (
          <Field label="Order from">
            <Select value={seller} onChange={(e) => setSeller(e.target.value)}>
              {sup.data!.items.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <LinesEditor rows={rows} onChange={setRows} search={portalCatalog} rates={false} serials={false} />
        <Field label="Note (optional)">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="When you need it, delivery address, anything else" />
        </Field>
        {problem && rows.length > 0 && <p className="text-xs font-semibold text-warn">{problem}</p>}
      </div>
    </Dialog>
  )
}

export function ReturnRows({ list, actions, who }: { list: ReturnV[]; actions?: (r: ReturnV) => React.ReactNode; who: 'seller' | 'buyer' }) {
  return (
    <Table
      min={660}
      head={
        <tr>
          <th className={th}>Return</th>
          <th className={th}>{who === 'seller' ? 'To' : 'From'}</th>
          <th className={th}>Items</th>
          <th className={th}>Status</th>
          <th className={`${th} text-right`}>Value</th>
          <th className={`${th} text-right`} />
        </tr>
      }
    >
      {list.map((r) => (
        <tr key={r.id} className="border-t border-line align-top">
          <td className={th}>
            <b>{r.number}</b>
            <span className="block text-xs text-faint">
              {fmtDate(r.createdAt)} · against {r.transfer.number}
            </span>
          </td>
          <td className={th}>{who === 'seller' ? r.seller.name : r.buyer.name}</td>
          <td className={th}>
            <span className="text-[12.5px]">{r.lines.map((l) => `${l.name} × ${l.qty}`).join(', ')}</span>
            {r.lines.some((l) => l.serials.length) && <span className="block font-mono text-[11px] text-dim">{r.lines.flatMap((l) => l.serials).join(', ')}</span>}
            <span className="block text-xs text-dim">“{r.reason}”</span>
            {r.decidedNote && <span className="block text-xs font-semibold">{r.decidedNote}</span>}
          </td>
          <td className={th}>
            <ReturnBadge s={r.state} />
            {r.hasCreditNote && <span className="mt-1 block text-xs text-ok">Credit note issued</span>}
          </td>
          <td className={`${th} text-right tabular-nums`}>{money(r.amount)}</td>
          <td className={`${th} text-right`}>{actions?.(r)}</td>
        </tr>
      ))}
    </Table>
  )
}

export function MyReturns({ side }: { side: 'mine' | 'to_me' }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { page, setPage } = usePage()
  const q = useQuery({ queryKey: ['portal', 'trade', 'returns', side, page], queryFn: () => get<List<ReturnV>>(`/portal/trade/returns${qs({ side, page, limit: 25 })}`), placeholderData: keepPreviousData })
  const decide = useMutation({
    mutationFn: ({ r, accept, note }: { r: ReturnV; accept: boolean; note?: string }) => post(`/portal/trade/returns/${r.id}/decide`, { accept, note }),
    onSuccess: (_x, v) => { toast.success(v.accept ? 'Return accepted: the goods are back in your stock' : 'Return declined'); qc.invalidateQueries({ queryKey: ['portal', 'trade'] }) },
    onError: fail,
  })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows />
  if (!q.data.items.length) return <Empty title="No returns">{side === 'mine' ? 'Open a purchase you received and choose Return goods.' : 'Returns your dealers ask for show here.'}</Empty>
  return (
    <>
      <ReturnRows
        list={q.data.items}
        who={side === 'mine' ? 'seller' : 'buyer'}
        actions={(r) =>
          side === 'to_me' && r.state === 'requested' ? (
            <div className="flex justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={async () => { const c = await confirm({ title: `Decline return ${r.number}?`, reason: { label: 'Reason (the dealer sees it)', required: true }, confirm: 'Decline', danger: true }); if (c.ok) decide.mutate({ r, accept: false, note: c.reason }) }}>
                Decline
              </Button>
              <Button size="sm" onClick={async () => { if ((await confirm({ title: `Accept return ${r.number}?`, body: `${money(r.amount)} is credited to ${r.buyer.name} and the goods come back into your stock.`, confirm: 'Accept' })).ok) decide.mutate({ r, accept: true }) }}>
                Accept
              </Button>
            </div>
          ) : null
        }
      />
      <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
    </>
  )
}

function CompanyBills() {
  const { page, setPage } = usePage()
  const [open, setOpen] = useState(false)
  const q = useQuery({ queryKey: ['portal', 'trade', 'bills', open, page], queryFn: () => get<List<CompanyBill>>(`/portal/trade/bills${qs({ status: open ? 'open' : undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  return (
    <>
      <Segmented className="mb-3" label="Bills" value={open ? 'open' : 'all'} onChange={(v) => { setOpen(v === 'open'); setPage(1) }} options={[{ value: 'all', label: 'All' }, { value: 'open', label: 'Still to pay' }]} />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No bills here" /> : (
        <>
          <Table
            min={660}
            head={
              <tr>
                <th className={th}>Bill</th>
                <th className={th}>Date</th>
                <th className={th}>Pay by</th>
                <th className={th}>Status</th>
                <th className={`${th} text-right`}>Total</th>
                <th className={`${th} text-right`}>Balance</th>
                <th className={th} />
              </tr>
            }
          >
            {q.data.items.map((b) => (
              <tr key={b.id} className="border-t border-line">
                <td className={th}>
                  {b.transferId ? <Link to={`/portal/buying/${b.transferId}`} className="font-bold hover:text-accent">{b.number}</Link> : <b>{b.number}</b>}
                  {b.type === 'credit_note' && <span className="block text-xs text-faint">Credit note</span>}
                </td>
                <td className={`${th} text-dim`}>{fmtDate(b.date)}</td>
                <td className={`${th} text-dim`}>{b.dueDate ? fmtDate(b.dueDate) : '—'}</td>
                <td className={th}>{b.overdue ? <Badge tone="bad">Overdue</Badge> : <Badge tone={b.status === 'Paid' ? 'ok' : b.status === 'Unpaid' ? 'warn' : 'info'}>{b.status}</Badge>}</td>
                <td className={`${th} text-right tabular-nums`}>{money(b.total)}</td>
                <td className={`${th} text-right tabular-nums ${b.balance > 0 ? 'font-bold text-warn' : ''}`}>{money(b.balance)}</td>
                <td className={`${th} text-right`}>
                  <Button size="icon" variant="ghost" aria-label={`PDF of ${b.number}`} onClick={() => openPdf(`/portal/trade/bills/${b.id}/pdf`)}>
                    <FileDown className="h-4 w-4" />
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </>
      )}
    </>
  )
}
