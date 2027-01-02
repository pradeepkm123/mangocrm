import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, X } from 'lucide-react'
import { ApiError, get, post } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { CreditMeter, REQUEST_STATUS, type CreditAccount, type CreditRequest } from '../billing/party/VendorCredit'
import { Table, Tile, money, th, usePortalCan } from './ui'

/**
 * The credit this vendor gives us (docs/VENDOR_SCM_PLAN.md, phase 2): its limit, what we owe and have
 * ordered on credit, what is overdue; our requests for more credit, which it approves, approves in
 * part or rejects (the limit changes only then); and the debit and credit notes on its bills.
 * Said to the vendor: "you" is the vendor, "we" the company.
 */
export function PortalCredit() {
  const q = useQuery({ queryKey: ['portal', 'credit'], queryFn: () => get<CreditAccount>('/portal/vendor/credit') })
  const [deciding, setDeciding] = useState<CreditRequest | null>(null)
  const approve = usePortalCan()('money.approve') // answering a request (the API refuses without it)
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows />
  const c = q.data
  const r = c.pendingRequest
  const before = c.advance.onAccount + c.advance.onOrders // paid with no bill yet
  const ahead = Math.max(0, -c.outstanding) // paid beyond what we owe: the same figure on the overview and the statement
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Credit" subtitle="The credit you give us: what we owe, what we have ordered on credit, and our requests for more." />
      {r && (
        <Panel className="mb-4" title="We ask for more credit" actions={approve ? <Badge tone="warn">Waiting for you</Badge> : <Badge>Waiting for an approver</Badge>}>
          <p className="text-[13px]">
            <b>{r.number}</b> · {fmtDate(r.date)}: from {money(r.currentLimit)} to <b>{money(r.requestedLimit)}</b> ({money(r.additional)} more). {r.outstanding < 0 ? `We had paid ${money(-r.outstanding)} ahead` : `We owed ${money(r.outstanding)}`} when we asked.
          </p>
          {r.reason && <p className="mt-1 text-[13px] text-dim">“{r.reason}”</p>}
          {approve ? (
            <div className="mt-3">
              <Button onClick={() => setDeciding(r)}>Answer</Button>
            </div>
          ) : (
            <p className="mt-2 text-xs text-dim">Your role cannot answer it: someone in your business who may approve money does.</p>
          )}
        </Panel>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Credit limit" value={c.limit ? money(c.limit) : 'No limit'} sub={[c.isDefault && 'Starting limit: you have not set your own', c.days ? `${c.days} days to pay` : ''].filter(Boolean).join(' · ') || undefined} />
        <Tile label="We owe you" value={money(Math.max(0, c.outstanding))} sub={[c.outstanding < 0 && `${money(-c.outstanding)} paid ahead`, c.committed > 0 && `+ ${money(c.committed)} ordered on credit`].filter(Boolean).join(' · ') || undefined} to="/portal/bills" />
        <Tile label="Available" value={c.available == null ? '–' : money(c.available)} tone={c.available != null && c.available < 0 ? 'bad' : c.near ? 'warn' : undefined} sub={c.usedPct != null ? `${c.usedPct}% used` : undefined} />
        <Tile label="Overdue" value={money(c.overdue.amount)} tone={c.overdue.amount > 0 ? 'bad' : undefined} sub={c.overdue.count ? `${c.overdue.count} bill${c.overdue.count === 1 ? '' : 's'}` : c.nextDue ? `Next due ${fmtDate(c.nextDue)}` : 'None'} />
      </div>
      {c.limit > 0 && (
        <Panel className="mt-4">
          <CreditMeter c={c} />
          {/* Paid ahead is what we paid beyond what we owe you (the tile above and your statement); what we paid before a bill is more when some of it covers what we owed. */}
          {before > 0 && (
            <p className="mt-1 text-xs text-dim">
              {ahead < before ? (ahead ? `Of the ${money(before)} we paid before a bill, ${money(before - ahead)} covers what we owed you, so ${money(ahead)} is paid ahead.` : `The ${money(before)} we paid before a bill is already taken off what we owe you.`) : `We paid ahead ${money(ahead)}.`}
            </p>
          )}
        </Panel>
      )}

      <h2 className="mb-2 mt-6 text-sm font-extrabold">Open bills</h2>
      {!c.bills.length ? (
        <Empty title="Nothing open">We owe nothing on your bills.</Empty>
      ) : (
        <Table
          stack
          head={
            <tr>
              <th className={th}>Bill</th>
              <th className={th}>Due</th>
              <th className={`${th} text-right`}>Total</th>
              <th className={`${th} text-right`}>Left to pay</th>
            </tr>
          }
        >
          {c.bills.map((b) => (
            <tr key={b.id} className="border-t border-line">
              <td className={th}>
                <Link to={`/portal/bills/${b.id}`} className="font-bold hover:text-accent">{b.billNo || b.number}</Link>
                <span className="block text-xs text-faint">{fmtDate(b.date)}</span>
              </td>
              <td className={th} data-label="Due">{b.dueDate ? (b.overdue ? <Badge tone="bad">Overdue {fmtDate(b.dueDate)}</Badge> : fmtDate(b.dueDate)) : '—'}</td>
              <td className={`${th} text-right tabular-nums`} data-label="Total">{money(b.total)}</td>
              <td className={`${th} text-right font-bold tabular-nums`} data-label="Left to pay">{money(b.balance)}</td>
            </tr>
          ))}
        </Table>
      )}

      <h2 className="mb-2 mt-6 text-sm font-extrabold">Debit and credit notes</h2>
      {!c.notes.length ? (
        <Empty title="No notes">Debit notes we raise and your credit notes we record show here.</Empty>
      ) : (
        <Table
          stack
          head={
            <tr>
              <th className={th}>Note</th>
              <th className={th}>Against</th>
              <th className={th}>Reason</th>
              <th className={`${th} text-right`}>Amount</th>
            </tr>
          }
        >
          {c.notes.map((n) => (
            <tr key={n.id} className="border-t border-line">
              <td className={th}>
                <b>{n.number}</b> <span className="text-xs text-faint">{n.label}{n.vendorRef ? ` ${n.vendorRef}` : ''}</span>
                <span className="block text-xs text-faint">{fmtDate(n.date)}</span>
              </td>
              <td className={`${th} text-dim`} data-label="Against">{n.billNumber || 'On account'}</td>
              <td className={`${th} text-dim`} data-label="Reason">{n.reason}</td>
              <td className={`${th} text-right tabular-nums`} data-label="Amount">{money(n.amount)}</td>
            </tr>
          ))}
        </Table>
      )}

      {c.requests.some((x) => x.status !== 'pending') && (
        <>
          <h2 className="mb-2 mt-6 text-sm font-extrabold">Earlier requests</h2>
          <Table
            stack
            head={
              <tr>
                <th className={th}>Request</th>
                <th className={th}>Asked</th>
                <th className={th}>Answer</th>
                <th className={`${th} text-right`}>Limit after</th>
              </tr>
            }
          >
            {c.requests.filter((x) => x.status !== 'pending').map((x) => (
              <tr key={x.id} className="border-t border-line">
                <td className={th}><b>{x.number}</b><span className="block text-xs text-faint">{fmtDate(x.date)}</span></td>
                <td className={`${th} tabular-nums`} data-label="Asked">{money(x.requestedLimit)}</td>
                <td className={th} data-label="Answer">
                  <Badge tone={REQUEST_STATUS[x.status][1]}>{REQUEST_STATUS[x.status][0]}</Badge>
                  {x.vendorNote && <span className="block text-xs text-dim">{x.vendorNote}</span>}
                </td>
                <td className={`${th} text-right tabular-nums`} data-label="Limit after">{money(x.status === 'approved' || x.status === 'partly_approved' ? x.approvedLimit : x.currentLimit)}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
      <DecideDialog r={deciding} onClose={() => setDeciding(null)} />
    </div>
  )
}

type Decision = 'approve' | 'partial' | 'reject'

function DecideDialog({ r, onClose }: { r: CreditRequest | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [decision, setDecision] = useState<Decision>('approve')
  const [limit, setLimit] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const m = useMutation({
    mutationFn: () => post(`/portal/vendor/credit-requests/${r!.id}/decide`, { decision, approvedLimit: decision === 'partial' ? Number(limit) : undefined, note: note.trim() || undefined }),
    onSuccess: () => {
      toast.success(decision === 'reject' ? 'Rejected: the limit stays as it is' : 'Approved: your credit limit is changed')
      qc.invalidateQueries({ queryKey: ['portal'] })
      setDecision('approve'); setLimit(''); setNote('')
      onClose()
    },
    onError: (e) => {
      if (e instanceof ApiError) setErrors(e.fieldErrors())
      toast.error((e as Error).message)
    },
  })
  const part = Math.round(Number(limit || 0) * 100)
  const partOk = !!r && part > r.currentLimit && part < r.requestedLimit
  return (
    <Dialog
      open={!!r}
      onOpenChange={(o) => !o && onClose()}
      title={`Answer ${r?.number || ''}`}
      description={r ? `We ask for ${money(r.requestedLimit)} (now ${money(r.currentLimit)}).` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant={decision === 'reject' ? 'danger' : 'primary'} disabled={decision === 'partial' && !partOk} loading={m.isPending} onClick={() => m.mutate()}>
            {decision === 'reject' ? <X className="h-4 w-4" /> : <Check className="h-4 w-4" />}
            {decision === 'approve' ? `Approve ${r ? money(r.requestedLimit) : ''}` : decision === 'partial' ? 'Approve this limit' : 'Reject'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Segmented<Decision>
          label="Your answer"
          value={decision}
          onChange={setDecision}
          options={[
            { value: 'approve', label: 'Approve' },
            { value: 'partial', label: 'Approve part' },
            { value: 'reject', label: 'Reject' },
          ]}
        />
        {decision === 'partial' && r && (
          <Field label="The limit you approve (₹)" error={errors.approvedLimit} hint={`Above ${money(r.currentLimit)} and below ${money(r.requestedLimit)}`}>
            <Input inputMode="decimal" autoFocus value={limit} onChange={(e) => setLimit(e.target.value.replace(/[^0-9.]/g, ''))} />
          </Field>
        )}
        <Field label="Note to us (optional)" error={errors.note}>
          <Textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={decision === 'reject' ? 'Clear the overdue bills first…' : ''} />
        </Field>
      </div>
    </Dialog>
  )
}
