import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import { inr, toRupees } from '@/lib/utils'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { errMsg } from '../shared'
import { AccountSelect } from './kit'

const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other']

/** Records a (partial) payment against an invoice or a service ticket. */
export function PaymentDialog({ open, onOpenChange, docId, serviceId, max, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; docId?: string; serviceId?: string; max: number; onDone?: () => void }) {
  const qc = useQueryClient()
  const [amount, setAmount] = useState('')
  const [mode, setMode] = useState('UPI')
  const [reference, setReference] = useState('')
  const [date, setDate] = useState('')
  const [accountId, setAccountId] = useState('')
  useEffect(() => {
    if (open) {
      setAmount(toRupees(max))
      setReference('')
      setAccountId('')
      setDate(new Date().toISOString().slice(0, 10))
    }
  }, [open, max])
  const value = Math.round(Number(amount) * 100)
  const invalid = !amount || !(value > 0) || value > max
  const m = useMutation({
    mutationFn: () => post('/payments', { docId, serviceId, amount: Number(amount), mode, accountId: accountId || undefined, reference: reference || undefined, receivedAt: date ? new Date(`${date}T12:00:00+05:30`).toISOString() : undefined }),
    onSuccess: () => {
      toast.success(`Payment of ${inr(value)} recorded`)
      qc.invalidateQueries({ queryKey: ['dashboard'] })
      qc.invalidateQueries({ queryKey: ['payments'] })
      qc.invalidateQueries({ queryKey: ['billing'] })
      onDone?.()
      onOpenChange(false)
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Record payment"
      description={`Balance due: ${inr(max, { decimals: true })}`}
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={invalid} loading={m.isPending} onClick={() => m.mutate()}>Record {amount && !invalid ? inr(value, { decimals: true }) : ''}</Button></>}
    >
      <div className="grid grid-cols-2 gap-4">
        <Field label="Amount (₹)" error={value > max ? 'More than the balance due' : undefined} className="col-span-2">
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} autoFocus aria-invalid={value > max} />
        </Field>
        <Field label="Mode">
          <Select value={mode} onChange={(e) => setMode(e.target.value)}>{MODES.map((x) => <option key={x}>{x}</option>)}</Select>
        </Field>
        <Field label="Date received">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <AccountSelect value={accountId} onChange={setAccountId} mode={mode} label="Received into" className="col-span-2" />
        <Field label="Reference" hint="UPI txn id, cheque no., etc." className="col-span-2">
          <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} />
        </Field>
      </div>
    </Dialog>
  )
}
