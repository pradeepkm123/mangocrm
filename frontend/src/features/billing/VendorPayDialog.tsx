import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import { toRupees, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { AccountSelect, MODES, isoOf, money, refreshBilling, rupeeInput } from './kit'
import { ProofFields, emptyProof, proofBody, useProofRule, type Proof } from '../payproof/ProofFields'

/** Pay a vendor against a purchase bill (max = its balance) or on account. */
export function VendorPayDialog({ open, onOpenChange, purchaseId, vendorId, vendorName, max }: { open: boolean; onOpenChange: (o: boolean) => void; purchaseId?: string; vendorId?: string; vendorName?: string; max?: number }) {
  const qc = useQueryClient()
  const [amount, setAmount] = useState('')
  const [mode, setMode] = useState('Bank transfer')
  const [accountId, setAccountId] = useState('')
  const [proof, setProof] = useState<Proof>(emptyProof)
  const [date, setDate] = useState(ymd())
  const [note, setNote] = useState('')
  useEffect(() => {
    if (open) {
      setAmount(max ? toRupees(max) : '')
      setProof(emptyProof())
      setNote('')
      setAccountId('')
      setDate(ymd())
    }
  }, [open, max])
  const value = Math.round(Number(amount || 0) * 100)
  const tooMuch = max !== undefined && value > max
  const rule = useProofRule(mode)
  const m = useMutation({
    mutationFn: () => {
      const body = { amount: Number(amount), mode, accountId: accountId || undefined, ...proofBody(proof), paidAt: isoOf(date), note: note || undefined }
      return purchaseId ? post(`/billing/purchases/${purchaseId}/payments`, body) : post('/billing/vendor-payments', { ...body, vendorId })
    },
    onSuccess: () => {
      toast.success(`Payment of ${money(value)} recorded`)
      refreshBilling(qc)
      onOpenChange(false)
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={purchaseId ? 'Pay this bill' : `Pay ${vendorName || 'vendor'} on account`}
      description={max !== undefined ? `Balance on the bill: ${money(max)}` : 'Recorded against the vendor, not a specific bill.'}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!(value > 0) || tooMuch || (rule.required && !proof.files.length)} loading={m.isPending} onClick={() => m.mutate()}>
            Record payment
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Amount (₹)" error={tooMuch ? 'More than the balance on the bill' : undefined} className="sm:col-span-2">
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(rupeeInput(e.target.value))} autoFocus />
        </Field>
        <Field label="Mode">
          <Select value={mode} onChange={(e) => setMode(e.target.value)}>
            {MODES.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </Select>
        </Field>
        <Field label="Date paid">
          <Input type="date" value={date} max={ymd()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <AccountSelect value={accountId} onChange={setAccountId} mode={mode} label="Paid from" className="sm:col-span-2" />
        <ProofFields mode={mode} value={proof} onChange={setProof} />
        <Field label="Note" className="sm:col-span-2">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
      </div>
    </Dialog>
  )
}
