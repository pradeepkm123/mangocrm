import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ShieldAlert } from 'lucide-react'
import { post } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { errMsg } from '../../shared'
import { money } from '../kit'
import type { CreditCheck } from '../types'

/** Credit control warning for an invoice (the server enforces it when the invoice is saved, not for drafts). */
export function CreditBanner({ c, customerId, amount, onChanged }: { c: CreditCheck; customerId: string; amount: number; onChanged: () => void }) {
  const can = useCan()
  const [note, setNote] = useState('')
  const request = useMutation({
    mutationFn: () => post<{ notNeeded?: boolean; already?: boolean }>('/billing/credit-approvals', { customerId, amount: amount / 100, note: note || undefined }),
    onSuccess: (r) => {
      toast.success(r.notNeeded ? 'No approval needed' : r.already ? 'A request is already waiting' : 'Approval requested; approvers have been notified')
      onChanged()
    },
    onError: errMsg,
  })
  return (
    <div className="mb-4 rounded-2xl border border-warn/30 bg-warn-d p-4 text-[13.5px]">
      <div className="flex items-start gap-3">
        <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warn" />
        <div className="min-w-0 flex-1">
          <p className="font-bold">{c.overLimit ? `This invoice takes ${c.customerName} over the credit limit` : `${c.customerName} has overdue invoices`}</p>
          <p className="text-dim">
            Outstanding {money(c.outstanding)}
            {c.creditLimit ? ` · limit ${money(c.creditLimit)} · available ${money(Math.max(0, c.available || 0))}` : ''}
            {c.overdue.n ? ` · ${c.overdue.n} overdue (${money(c.overdue.amount)})` : ''}
          </p>
          {c.overdue.bills.length > 0 && <p className="mt-1 text-xs text-dim">{c.overdue.bills.map((b) => `${b.number} (due ${fmtDate(b.dueDate)}, ${money(b.balance)})`).join(' · ')}</p>}
          {can('billing.approve') ? (
            <p className="mt-2 font-semibold">You can approve credit, so saving will go ahead and be recorded in the audit log.</p>
          ) : c.approved ? (
            <p className="mt-2 font-semibold text-ok">
              Approved by {c.approved.decidedByName || 'an approver'} until {fmtDateTime(c.approved.expiresAt)}. You can save this invoice.
            </p>
          ) : c.pending ? (
            <p className="mt-2 font-semibold">
              Approval requested {c.pending.requestedByName ? `by ${c.pending.requestedByName} ` : ''}
              {fmtDateTime(c.pending.createdAt)} — waiting for a decision. You can save it as a draft meanwhile.
            </p>
          ) : (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <Field label="Reason for the approver" className="min-w-0 flex-1 sm:min-w-52">
                <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Regular customer, payment promised Friday" />
              </Field>
              <Button loading={request.isPending} onClick={() => request.mutate()}>
                Request approval
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
