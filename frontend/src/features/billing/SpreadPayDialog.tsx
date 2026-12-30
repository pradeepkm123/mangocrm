import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { api, post, qs } from '@/lib/api'
import type { BillingDoc } from '@/lib/types'
import { cn, fmtDate, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { AccountSelect, MODES, isoOf, money, refreshBilling, rupeeInput } from './kit'
import type { Purchase } from './types'
import { ProofFields, emptyProof, proofBody, useProofRule, type Proof } from '../payproof/ProofFields'

type Open = { id: string; label: string; sub: string; date: string; dueDate?: string | null; balance: number }
type Result = { amount: number; onAccount: number; invoices?: { number: string; paid: number }[]; bills?: { number: string; billNo: string; paid: number }[] }

const OPEN = ['Unpaid', 'Partially Paid']

/**
 * One payment over several open invoices (from a customer) or bills (to a vendor): the ones ticked,
 * in the order shown, else the oldest due first; whatever is left stays on account. The server does
 * the split (billing-plus/spread.js); the list here only shows how it will fall.
 */
export function SpreadPayDialog({ party, onOpenChange }: { party: { kind: 'customer' | 'vendor'; id: string; name: string } | null; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const isCustomer = party?.kind === 'customer'
  const [amount, setAmount] = useState('')
  const [mode, setMode] = useState('Bank transfer')
  const [accountId, setAccountId] = useState('')
  const [proof, setProof] = useState<Proof>(emptyProof)
  const [date, setDate] = useState(ymd())
  const [note, setNote] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  useEffect(() => {
    if (!party) return
    setAmount('')
    setMode(party.kind === 'customer' ? 'Cash' : 'Bank transfer')
    setAccountId('')
    setProof(emptyProof())
    setDate(ymd())
    setNote('')
    setPicked([])
  }, [party])
  const list = useQuery({
    queryKey: ['billing', 'spread-open', party?.kind, party?.id],
    enabled: !!party,
    queryFn: async (): Promise<Open[]> => {
      if (party!.kind === 'customer') {
        const r = await api<{ data: BillingDoc[] }>(`/billing/docs${qs({ type: 'invoice', customerId: party!.id, limit: 100 })}`)
        return r.data.filter((d) => OPEN.includes(d.status) && d.balance > 0).map((d) => ({ id: d.id, label: d.number, sub: '', date: d.date, dueDate: d.dueDate, balance: d.balance }))
      }
      const r = await api<{ data: Purchase[] }>(`/billing/purchases${qs({ vendorId: party!.id, limit: 100 })}`)
      return r.data.filter((b) => OPEN.includes(b.status) && b.balance > 0).map((b) => ({ id: b.id, label: b.billNo ? `Bill ${b.billNo}` : b.number, sub: b.billNo ? b.number : '', date: b.date, dueDate: b.dueDate, balance: b.balance }))
    },
  })
  const value = Math.round(Number(amount || 0) * 100)
  // Oldest due first unless some are ticked (then only those, in list order).
  const order = useMemo(() => {
    const all = [...(list.data || [])].sort((a, b) => new Date(a.dueDate || a.date).getTime() - new Date(b.dueDate || b.date).getTime())
    return picked.length ? all.filter((x) => picked.includes(x.id)) : all
  }, [list.data, picked])
  const split = useMemo(() => {
    let left = value
    const m = new Map<string, number>()
    for (const x of order) {
      if (left <= 0) break
      const take = Math.min(left, x.balance)
      m.set(x.id, take)
      left -= take
    }
    return { m, left }
  }, [order, value])
  const m = useMutation({
    mutationFn: () =>
      post<Result>(isCustomer ? `/billing/customers/${party!.id}/receive` : `/billing/vendors/${party!.id}/pay`, {
        amount: Number(amount), mode, accountId: accountId || undefined, ...proofBody(proof), date: isoOf(date), note: note || undefined,
        docIds: picked.length ? order.map((x) => x.id) : undefined,
      }),
    onSuccess: (r) => {
      const n = (r.invoices || r.bills || []).length
      toast.success(`${money(r.amount)} ${isCustomer ? 'received' : 'paid'} over ${n} ${isCustomer ? 'invoice' : 'bill'}${n === 1 ? '' : 's'}${r.onAccount ? `; ${money(r.onAccount)} on account` : ''}`)
      refreshBilling(qc)
      onOpenChange(false)
    },
    onError: errMsg,
  })
  const word = isCustomer ? 'invoice' : 'bill'
  const rule = useProofRule(mode)
  return (
    <Dialog
      open={!!party}
      onOpenChange={onOpenChange}
      className="max-w-2xl"
      title={isCustomer ? `Receive from ${party?.name || ''}` : `Pay ${party?.name || ''}`}
      description={`One payment over several open ${word}s: tick the ones it is for, or leave them all unticked to clear the oldest due first. Anything left over stays on account.`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!(value > 0) || (rule.required && !proof.files.length)} loading={m.isPending} onClick={() => m.mutate()}>
            Record payment
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Amount (₹)" className="sm:col-span-2">
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(rupeeInput(e.target.value))} autoFocus />
        </Field>
        <Field label="Mode">
          <Select value={mode} onChange={(e) => setMode(e.target.value)}>
            {MODES.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </Select>
        </Field>
        <Field label={isCustomer ? 'Date received' : 'Date paid'}>
          <Input type="date" value={date} max={ymd()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <AccountSelect value={accountId} onChange={setAccountId} mode={mode} label={isCustomer ? 'Received into' : 'Paid from'} className="sm:col-span-2" />
        <ProofFields mode={mode} value={proof} onChange={setProof} partyId={isCustomer ? party?.id : undefined} />
        <Field label="Note" className="sm:col-span-2">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
      </div>
      <div className="mt-5">
        <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Open {word}s</p>
        {list.isLoading ? (
          <SkeletonRows rows={3} />
        ) : !list.data?.length ? (
          <p className="text-[13px] text-dim">No open {word}s. The whole amount is recorded on account.</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {[...list.data]
              .sort((a, b) => new Date(a.dueDate || a.date).getTime() - new Date(b.dueDate || b.date).getTime())
              .map((x) => {
                const take = split.m.get(x.id) || 0
                const late = x.dueDate && new Date(x.dueDate) < new Date()
                return (
                  <li key={x.id} className="flex items-center gap-3 px-3 py-2.5 text-[13px]">
                    <Checkbox checked={picked.includes(x.id)} onChange={(on) => setPicked(on ? [...picked, x.id] : picked.filter((p) => p !== x.id))} />
                    <span className="min-w-0 flex-1">
                      <b>{x.label}</b> {x.sub && <span className="text-faint">{x.sub}</span>}
                      <span className={cn('block text-xs', late ? 'font-semibold text-bad' : 'text-dim')}>
                        {fmtDate(x.date)}
                        {x.dueDate ? ` · due ${fmtDate(x.dueDate)}` : ''}
                      </span>
                    </span>
                    <span className="text-right tabular-nums">
                      <span className="block">{money(x.balance)}</span>
                      {take > 0 && <span className="block text-xs font-bold text-ok">− {money(take)}</span>}
                    </span>
                  </li>
                )
              })}
          </ul>
        )}
        {value > 0 && split.left > 0 && <p className="mt-2 text-xs text-dim">{money(split.left)} stays on account.</p>}
      </div>
    </Dialog>
  )
}
