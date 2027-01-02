import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { IndianRupee } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { cn, fmtDate, ymd } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { MODES, isoOf, rupeeInput } from '@/features/billing/kit'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import type { Balance, Statement, Transfer } from '@/features/partners/trade'
import { LedgerPanel } from '@/features/billing/ledger/LedgerSheet'
import { Owed, Table, money, th, usePage, useTab, type List } from '../ui'
import { ProofFields, emptyProof, proofBody, type Proof } from '@/features/payproof/ProofFields'
import { PaymentChecksView } from './PaymentChecks'
import { PortalMonths } from './Months'

const fail = (e: unknown) => toast.error((e as Error).message)
const TABS = ['balances', 'statement', 'months', 'payments', 'checks'] as const
/** `assigned`: a dealer's distributor (the company has none): false for one it bought from before and still owes, whose link has ended. */
type Supplier = { id: string; name: string; owed: number; billed: number; overdue: { count: number; amount: number }; creditLimit: number; creditDays: number; available: number | null; assigned?: boolean }
type TradePay = { id: string; amount: number; mode: string; reference: string; paidAt: string; unallocated: number; note: string; reversedAt: string | null; reverseReason: string; allocations: { transferId: string | null; number: string; amount: number }[]; direction: 'in' | 'out'; other: string }
type Payments = { trade: TradePay[]; total: number; page: number; limit: number; company: { id: string; amount: number; mode: string; reference: string; paidAt: string; against: string | null }[] }
type DealerRow = { id: string; dealer: { id: string; name: string }; active: boolean }

/** Money with the company and the partners on the other side: balances, the ledger, payments and their proof. The tab's address value stays `statement`, so old links keep working. */
export function TradeMoney() {
  const [tab, setTab] = useTab(TABS, 'balances')
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Money" subtitle="What you owe, what you are owed, your ledger and payments." />
      <Segmented className="mb-4" label="Money" value={tab} onChange={setTab} options={[{ value: 'balances', label: 'Balances' }, { value: 'statement', label: 'Ledger' }, { value: 'months', label: 'Month by month' }, { value: 'payments', label: 'Payments' }, { value: 'checks', label: 'Proof & reports' }]} />
      {tab === 'balances' ? <Balances /> : tab === 'statement' ? <LedgerView /> : tab === 'months' ? <PortalMonths base="/portal/trade/ledger/months" title="Your ledger with the company, month by month" ledger={{ base: '/portal/trade/ledger', withId: 'company' }} /> : tab === 'payments' ? <PaymentsView /> : <PaymentChecksView />}
    </div>
  )
}

function Balances() {
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const sup = useQuery({ queryKey: ['portal', 'trade', 'suppliers'], queryFn: () => get<{ items: Supplier[] }>('/portal/trade/suppliers') })
  const sum = useQuery({ queryKey: ['portal', 'trade', 'summary'], queryFn: () => get<{ receivables: Balance[] }>('/portal/trade/summary'), enabled: kind === 'distributor' })
  if (sup.error) return <ErrorState error={sup.error} onRetry={sup.refetch} />
  if (!sup.data) return <SkeletonRows />
  return (
    <div className="grid grid-cols-1 gap-4 2xl:grid-cols-2">
      <Panel title="You owe">
        <Table
          min={480}
          stack
          head={
            <tr>
              <th className={th}>To</th>
              <th className={`${th} text-right`}>Owed</th>
              <th className={`${th} text-right`}>Overdue</th>
              <th className={`${th} text-right`}>Credit left</th>
            </tr>
          }
        >
          {sup.data.items.map((s) => (
            <tr key={s.id} className="border-t border-line">
              <td className={th}>
                <Link to={`/portal/money?tab=statement&with=${s.id}`} className="font-bold hover:text-accent">
                  {s.name}
                </Link>
                <span className="block text-xs text-faint">{[s.creditDays ? `${s.creditDays} days to pay` : '', s.creditLimit ? `limit ${money(s.creditLimit)}` : ''].filter(Boolean).join(' · ') || 'No credit terms'}</span>
              </td>
              <td className={`${th} text-right font-bold tabular-nums`} data-label="Owed"><Owed p={s.owed} /></td>
              <td className={`${th} text-right tabular-nums ${s.overdue.amount ? 'font-bold text-bad' : 'text-faint'}`} data-label="Overdue">{s.overdue.amount ? money(s.overdue.amount) : '—'}</td>
              <td className={cn(th, 'text-right tabular-nums', s.available !== null && s.available < 0 && 'font-bold text-bad')} data-label="Credit left">{s.available === null ? '—' : money(s.available)}</td>
            </tr>
          ))}
        </Table>
      </Panel>
      {kind === 'distributor' && (
        <Panel title="Your dealers owe you">
          {!sum.data ? (
            <SkeletonRows rows={3} />
          ) : !sum.data.receivables.length ? (
            <p className="text-[13px] text-dim">No sales to dealers yet.</p>
          ) : (
            <Table
              min={480}
              stack
              head={
                <tr>
                  <th className={th}>Dealer</th>
                  <th className={`${th} text-right`}>Billed</th>
                  <th className={`${th} text-right`}>Owes</th>
                  <th className={`${th} text-right`}>Overdue</th>
                </tr>
              }
            >
              {sum.data.receivables.map((r) => (
                <tr key={r.partnerId} className="border-t border-line">
                  <td className={th}>
                    <Link to={`/portal/money?tab=statement&with=${r.partnerId}`} className="font-bold hover:text-accent">
                      {r.name}
                    </Link>
                    {r.advance > 0 && <span className="block text-xs text-ok">Advance {money(r.advance)}</span>}
                  </td>
                  <td className={`${th} text-right tabular-nums text-dim`} data-label="Billed">{money(r.billed)}</td>
                  <td className={`${th} text-right font-bold tabular-nums`} data-label="Owes"><Owed p={r.balance} /></td>
                  <td className={`${th} text-right tabular-nums ${r.overdue ? 'font-bold text-bad' : 'text-faint'}`} data-label="Overdue">{r.overdue ? money(r.overdue) : '—'}</td>
                </tr>
              ))}
            </Table>
          )}
        </Panel>
      )}
    </div>
  )
}

/**
 * Everyone this partner may look at an account with: the company, its distributor (a dealer) or its dealers (a distributor), each only while the
 * link is active (the ledger routes answer 404 for an ended one). A distributor a dealer bought from before and still owes is not among them.
 */
function useCounterparts() {
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const sup = useQuery({ queryKey: ['portal', 'trade', 'suppliers'], queryFn: () => get<{ items: Supplier[] }>('/portal/trade/suppliers') })
  const dl = useQuery({ queryKey: ['portal', 'trade', 'dealers'], queryFn: () => get<{ items: DealerRow[] }>('/portal/trade/dealers'), enabled: kind === 'distributor' })
  const live = useMemo(() => (sup.data?.items || []).filter((s) => s.id === 'company' || s.assigned), [sup.data])
  const people = useMemo(() => [...live.map((s) => ({ id: s.id, name: s.name })), ...(dl.data?.items || []).filter((d) => d.active).map((d) => ({ id: d.dealer.id, name: `${d.dealer.name} (dealer)` }))], [live, dl.data])
  // `first`: the first supplier with anything on its account (a dealer that buys from its distributor has nothing with the company).
  return {
    people,
    ready: !sup.isPending && (kind !== 'distributor' || !dl.isPending),
    error: sup.error || dl.error,
    retry: () => void Promise.all([sup.refetch(), kind === 'distributor' ? dl.refetch() : null]),
    first: live.find((s) => s.billed || s.owed)?.id,
  }
}

/** The ledger of the account with the company, or (a distributor, a dealer) with one partner whose link is active, as the paper the server makes (Tally layout). */
function LedgerView() {
  const { people, ready, error, retry, first } = useCounterparts()
  // ?with= and what is picked win; else the first account with anything on it, else the company's.
  const [picked, setWith] = useState(() => new URLSearchParams(window.location.search).get('with') || '')
  if (error) return <ErrorState error={error} onRetry={retry} />
  if (!ready) return <SkeletonRows />
  // An account whose link has ended is not offered here: a link to it (from Balances) shows what was recorded, as the statement always did.
  if (picked && !people.some((p) => p.id === picked)) return <ClosedStatement withId={picked} onBack={() => setWith('')} />
  const withId = picked || first || 'company'
  return (
    <div className="space-y-3">
      <LedgerPanel
        base="/portal/trade/ledger"
        extra={{ with: withId }}
        pdf
        fileName="Ledger.pdf"
        controls={
          people.length > 1 ? (
            <Field label="With" className="w-full min-[460px]:w-60">
              <Select value={withId} onChange={(e) => setWith(e.target.value)}>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : undefined
        }
      />
      <p className="text-xs text-dim">
        Debit is what was billed; credit is what was paid or credited (receipts, returns, credit notes). When more was billed than paid, the difference is the <b>By Closing Balance</b> line: what the buyer still owes. A credit note for goods sent back works the discount and GST out again on those goods, so it can differ from the return’s value by a few paise.
      </p>
    </div>
  )
}

/** The statement of an account whose link has ended (a distributor this dealer still owes): what was recorded, for reading. It is not one of the ledger's choices. */
function ClosedStatement({ withId, onBack }: { withId: string; onBack: () => void }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const q = useQuery({ queryKey: ['portal', 'trade', 'statement', withId, from, to], queryFn: () => get<Statement>(`/portal/trade/statement${qs({ with: withId, from: from || undefined, to: to || undefined })}`) })
  return (
    <Panel
      pad={false}
      title={q.data ? `Statement with ${q.data.with.name} (account closed)` : 'Statement (account closed)'}
      actions={
        <div className="flex flex-wrap items-end gap-2">
          <Button variant="secondary" onClick={onBack}>
            Back to your ledger
          </Button>
          <Field label="From">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
      }
    >
      <div className="p-4 pt-0">
        {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : (
          <>
            <p className="mb-2 text-xs text-dim">Bills add to what is owed; payments, returns and credit notes take it down. A positive balance is owed by the buyer; a credit is in the buyer’s favour and comes off what they owe next.{q.data.rows.some((r) => r.kind === 'credit_note' && r.note.startsWith('Return ')) && ' A credit note for a return works the discount and GST out again on the goods sent back, so it can differ from the return’s value by a few paise.'}</p>
            <Table
              min={640}
              stack
              head={
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Entry</th>
                  <th className={`${th} text-right`}>Billed</th>
                  <th className={`${th} text-right`}>Paid / credited</th>
                  <th className={`${th} text-right`}>Balance</th>
                </tr>
              }
            >
              <tr className="border-t border-line bg-s2/50">
                <td className={`${th} text-dim`}>{q.data.from ? fmtDate(q.data.from) : ''}</td>
                <td className={`${th} font-semibold`}>Opening balance</td>
                <td className={th} />
                <td className={th} />
                <td className={`${th} text-right font-semibold tabular-nums`} data-label="Balance"><Owed p={q.data.opening} /></td>
              </tr>
              {q.data.rows.map((r, n) => (
                <tr key={n} className="border-t border-line">
                  <td className={`${th} text-dim`}>{fmtDate(r.date)}</td>
                  <td className={th}>
                    <span className="font-semibold">{r.ref}</span>
                    {r.note && <span className="block text-xs text-faint">{r.note}</span>}
                  </td>
                  <td className={`${th} text-right tabular-nums`} data-label="Billed">{r.debit ? money(r.debit) : ''}</td>
                  <td className={`${th} text-right tabular-nums`} data-label="Paid / credited">{r.credit ? money(r.credit) : ''}</td>
                  <td className={`${th} text-right tabular-nums`} data-label="Balance"><Owed p={r.balance} /></td>
                </tr>
              ))}
              <tr className="border-t border-line font-extrabold">
                <td className={th} />
                <td className={th}>Closing balance</td>
                <td className={`${th} text-right tabular-nums`} data-label="Billed">{money(q.data.totals.debit)}</td>
                <td className={`${th} text-right tabular-nums`} data-label="Paid / credited">{money(q.data.totals.credit)}</td>
                <td className={`${th} text-right tabular-nums`} data-label="Balance"><Owed p={q.data.closing} /></td>
              </tr>
            </Table>
          </>
        )}
      </div>
    </Panel>
  )
}

function PaymentsView() {
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const { page, setPage } = usePage()
  const [adding, setAdding] = useState(false)
  const q = useQuery({ queryKey: ['portal', 'trade', 'payments', page], queryFn: () => get<Payments>(`/portal/trade/payments${qs({ page, limit: 25 })}`), placeholderData: keepPreviousData })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows />
  const p = q.data
  return (
    <div className="space-y-4">
      {kind === 'distributor' && (
        <div className="flex justify-end">
          <Button onClick={() => setAdding(true)}>
            <IndianRupee className="h-4 w-4" /> Record a dealer's payment
          </Button>
        </div>
      )}
      <Panel title="Between partners">
        {!p.trade.length ? (
          <p className="text-[13px] text-dim">No payments between you and other partners yet.</p>
        ) : (
          <>
            <Table
              min={640}
              stack
              head={
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>From / to</th>
                  <th className={th}>Against</th>
                  <th className={th}>Mode</th>
                  <th className={`${th} text-right`}>Amount</th>
                </tr>
              }
            >
              {p.trade.map((x) => (
                <tr key={x.id} className={cn('border-t border-line', x.reversedAt && 'opacity-60')}>
                  <td className={`${th} text-dim`}>{fmtDate(x.paidAt)}</td>
                  <td className={th}>
                    <span className={x.direction === 'in' ? 'font-bold text-ok' : 'font-bold'}>{x.direction === 'in' ? `From ${x.other}` : `To ${x.other}`}</span>
                    {x.reversedAt && <span className="block text-xs font-semibold text-bad">Reversed: {x.reverseReason || 'not accepted'}</span>}
                  </td>
                  <td className={`${th} text-[12.5px]`} data-label="Against">
                    {x.allocations.map((a) => `${a.number} (${money(a.amount)})`).join(', ') || 'On account'}
                    {x.unallocated > 0 && x.allocations.length > 0 && <span className="block text-xs text-dim">{money(x.unallocated)} as an advance</span>}
                  </td>
                  <td className={th} data-label="Mode">
                    {x.mode}
                    {x.reference && <span className="block text-xs text-faint">{x.reference}</span>}
                  </td>
                  <td className={cn(th, 'text-right font-bold tabular-nums', x.reversedAt && 'line-through')} data-label="Amount">{money(x.amount)}</td>
                </tr>
              ))}
            </Table>
            <Pagination page={page} pages={Math.ceil(p.total / p.limit)} total={p.total} onPage={setPage} />
          </>
        )}
      </Panel>
      {page === 1 && (
        <Panel title="To the company">
          {!p.company.length ? (
            <p className="text-[13px] text-dim">No payments to the company recorded yet.</p>
          ) : (
            <Table
              stack
              head={
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Against</th>
                  <th className={th}>Mode</th>
                  <th className={`${th} text-right`}>Amount</th>
                </tr>
              }
            >
              {p.company.map((x) => (
                <tr key={x.id} className="border-t border-line">
                  <td className={`${th} text-dim`}>{fmtDate(x.paidAt)}</td>
                  <td className={th} data-label="Against">{x.against || <span className="text-dim">On account</span>}</td>
                  <td className={th} data-label="Mode">
                    {x.mode}
                    {x.reference && <span className="block text-xs text-faint">{x.reference}</span>}
                  </td>
                  <td className={`${th} text-right font-bold tabular-nums`} data-label="Amount">{money(x.amount)}</td>
                </tr>
              ))}
            </Table>
          )}
        </Panel>
      )}
      {kind === 'distributor' && <RecordPayment open={adding} onOpenChange={setAdding} />}
    </div>
  )
}

/** A distributor records money a dealer paid it: over the sales ticked, else the oldest due first; the rest is an advance. */
function RecordPayment({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const dealers = useQuery({ queryKey: ['portal', 'trade', 'dealers'], queryFn: () => get<{ items: DealerRow[] }>('/portal/trade/dealers'), enabled: open })
  const [buyer, setBuyer] = useState('')
  const [amount, setAmount] = useState('')
  const [mode, setMode] = useState('Bank transfer')
  const [proof, setProof] = useState<Proof>(emptyProof)
  const [date, setDate] = useState(ymd())
  const [picked, setPicked] = useState<string[]>([])
  useEffect(() => {
    if (!open) return
    setBuyer('')
    setAmount('')
    setMode('Bank transfer')
    setProof(emptyProof())
    setDate(ymd())
    setPicked([])
  }, [open])
  const sales = useQuery({ queryKey: ['portal', 'trade', 'sales', 'open', buyer], queryFn: () => get<List<Transfer>>(`/portal/trade/sales${qs({ buyer, limit: 100 })}`), enabled: open && !!buyer })
  const due = (sales.data?.items || []).filter((t) => t.balance > 0 && t.state !== 'cancelled')
  const value = Math.round(Number(amount || 0) * 100)
  const m = useMutation({
    mutationFn: () => post('/portal/trade/payments', { buyerId: buyer, amount: Number(amount), mode, ...proofBody(proof), date: isoOf(date), ...(picked.length ? { transferIds: picked } : {}) }),
    onSuccess: () => {
      toast.success(`${money(value)} recorded; the dealer is told`)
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
      title="Record a dealer's payment"
      description="Tick the sales it pays, or leave them unticked to clear the oldest due first. Anything left over is kept as an advance."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!buyer || !(value > 0)} loading={m.isPending} onClick={() => m.mutate()}>
            Record payment
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Dealer" className="sm:col-span-2">
          <Select value={buyer} onChange={(e) => { setBuyer(e.target.value); setPicked([]) }}>
            <option value="">Choose a dealer…</option>
            {(dealers.data?.items || []).map((d) => (
              <option key={d.dealer.id} value={d.dealer.id}>
                {d.dealer.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Amount (₹)">
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(rupeeInput(e.target.value))} />
        </Field>
        <Field label="Mode">
          <Select value={mode} onChange={(e) => setMode(e.target.value)}>
            {MODES.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </Select>
        </Field>
        <Field label="Date received">
          <Input type="date" value={date} max={ymd()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <ProofFields mode={mode} value={proof} onChange={setProof} portal />
      </div>
      {buyer && (
        <div className="mt-4">
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Open sales</p>
          {sales.isLoading ? (
            <SkeletonRows rows={2} />
          ) : !due.length ? (
            <p className="text-[13px] text-dim">Nothing due from this dealer: the payment is kept as an advance.</p>
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {due.map((t) => (
                <li key={t.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                  <Checkbox checked={picked.includes(t.id)} onChange={(on) => setPicked(on ? [...picked, t.id] : picked.filter((x) => x !== t.id))} />
                  <span className="min-w-0 flex-1">
                    <b>{t.number}</b>
                    <span className={cn('block text-xs', t.overdue ? 'font-semibold text-bad' : 'text-dim')}>{t.dueDate ? `due ${fmtDate(t.dueDate)}` : fmtDate(t.date)}</span>
                  </span>
                  <b className="tabular-nums">{money(t.balance)}</b>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Dialog>
  )
}
