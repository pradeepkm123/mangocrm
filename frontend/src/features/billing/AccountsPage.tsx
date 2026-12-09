import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowDownLeft, ArrowLeft, ArrowRightLeft, ArrowUpRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { ApiError, del, get, patch, post } from '@/lib/api'
import { toRupees, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { Stat, isoOf, money, refreshBilling, rupeeInput, signedInput } from './kit'
import type { Account, AccountsList } from './types'

/** Cash and bank accounts: balances computed from payments, vendor payments, expenses and entries. */
export default function AccountsPage() {
  const can = useCan()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [edit, setEdit] = useState<Account | 'new' | null>(null)
  const [entry, setEntry] = useState<'receipt' | 'payment' | 'contra' | null>(null)
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['billing', 'accounts', 'list'], queryFn: () => get<AccountsList>('/billing/accounts') })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/billing/accounts/${id}`),
    onSuccess: () => {
      toast.success('Account deleted')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  const manage = can('accounts.manage')
  return (
    <div className="page-in">
      <Link to="/billing" className="mb-1 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> Billing
      </Link>
      <PageHeader
        kicker="Accounts"
        title="Cash & bank"
        subtitle="Balances follow every payment received, payment made, expense and transfer."
        actions={
          manage && (
            <>
              <Button variant="secondary" onClick={() => setEntry('receipt')} disabled={!data?.accounts.length}>
                <ArrowDownLeft className="h-4 w-4" /> Money in
              </Button>
              <Button variant="secondary" onClick={() => setEntry('payment')} disabled={!data?.accounts.length}>
                <ArrowUpRight className="h-4 w-4" /> Money out
              </Button>
              <Button variant="secondary" onClick={() => setEntry('contra')} disabled={(data?.accounts.length || 0) < 2}>
                <ArrowRightLeft className="h-4 w-4" /> Transfer
              </Button>
              <Button onClick={() => setEdit('new')}>
                <Plus className="h-4 w-4" /> Account
              </Button>
            </>
          )
        }
      />
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading || !data ? (
        <SkeletonRows rows={5} />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <Stat label="Total" value={money(data.total)} />
            <Stat label="Cash" value={money(data.cash)} />
            <Stat label="Bank" value={money(data.bank)} />
          </div>
          {data.unassigned.n + (data.unassigned.nOut || 0) > 0 && (
            <p className="rounded-2xl border border-line bg-s2 px-4 py-3 text-[13px] text-dim">
              {[
                data.unassigned.n > 0 && `${data.unassigned.n} payment${data.unassigned.n === 1 ? '' : 's'} received (${money(data.unassigned.amount)})`,
                (data.unassigned.nOut || 0) > 0 && `${data.unassigned.nOut} payment${data.unassigned.nOut === 1 ? '' : 's'} out (${money(data.unassigned.out)})`,
              ].filter(Boolean).join(' and ')}{' '}
              {data.unassigned.n + (data.unassigned.nOut || 0) === 1 ? 'is' : 'are'} not linked to any account, so {data.unassigned.n + (data.unassigned.nOut || 0) === 1 ? 'it is' : 'they are'} not in these balances. New payments go to the default account for their mode.{' '}
              <Link className="font-bold text-accent hover:underline" to="/payments?account=none">
                Choose their account →
              </Link>
            </p>
          )}
          <Panel pad={false}>
            {data.accounts.length ? (
              <ul className="divide-y divide-line">
                {data.accounts.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => navigate(`/billing/accounts/${a.id}`)}>
                      <b className="block truncate text-[14.5px] hover:text-accent">
                        {a.name} {a.isDefault && <Badge tone="accent">Default</Badge>} {!a.active && <Badge>Inactive</Badge>}
                      </b>
                      <span className="block truncate text-xs text-dim">
                        {a.kind === 'cash' ? 'Cash' : [a.bankName, a.accountNo && `A/c ${a.accountNo}`, a.ifsc].filter(Boolean).join(' · ') || 'Bank'} · in {money(a.in)} · out {money(a.out)}
                      </span>
                    </button>
                    <b className={`text-lg tabular-nums ${(a.balance || 0) < 0 ? 'text-bad' : ''}`}>{money(a.balance)}</b>
                    {manage && (
                      <div className="flex gap-1">
                        <Button size="icon" variant="ghost" aria-label={`Edit ${a.name}`} onClick={() => setEdit(a)}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button size="icon" variant="ghost" aria-label={`Delete ${a.name}`} onClick={async () => (await confirm({ title: `Delete ${a.name}?`, body: 'Only accounts without any transactions can be deleted; otherwise mark it inactive.', confirm: 'Delete', danger: true })).ok && remove.mutate(a.id)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No accounts yet" action={manage ? <Button onClick={() => setEdit('new')}>Add cash or bank account</Button> : undefined}>
                Add your cash box and bank accounts with their opening balances.
              </Empty>
            )}
          </Panel>
        </div>
      )}
      <AccountForm account={edit === 'new' ? null : edit} open={edit !== null} onOpenChange={(o) => !o && setEdit(null)} />
      <EntryDialog kind={entry} accounts={data?.accounts.filter((a) => a.active) || []} onOpenChange={(o) => !o && setEntry(null)} />
    </div>
  )
}

const blank = { name: '', kind: 'bank' as 'cash' | 'bank', bankName: '', accountNo: '', ifsc: '', openingBalance: '', isDefault: false, active: true }

function AccountForm({ account, open, onOpenChange }: { account: Account | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [v, setV] = useState(blank)
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!open) return
    setErrors({})
    setV(account ? { name: account.name, kind: account.kind, bankName: account.bankName || '', accountNo: account.accountNo || '', ifsc: account.ifsc || '', openingBalance: account.openingBalance ? toRupees(account.openingBalance) : '', isDefault: account.isDefault, active: account.active } : blank)
  }, [open, account])
  const m = useMutation({
    mutationFn: () => {
      const body = { name: v.name, bankName: v.bankName || undefined, accountNo: v.accountNo || undefined, ifsc: v.ifsc || undefined, openingBalance: Number(v.openingBalance || 0), isDefault: v.isDefault, active: v.active }
      return account ? patch(`/billing/accounts/${account.id}`, body) : post('/billing/accounts', { ...body, kind: v.kind })
    },
    onSuccess: () => {
      toast.success('Account saved')
      refreshBilling(qc)
      onOpenChange(false)
    },
    onError: (e) => {
      if (e instanceof ApiError) setErrors(e.fieldErrors())
      errMsg(e)
    },
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={account ? `Edit ${account.name}` : 'New account'}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!v.name.trim()} loading={m.isPending} onClick={() => m.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" error={errors.name} className="sm:col-span-2">
          <Input value={v.name} maxLength={80} placeholder={v.kind === 'cash' ? 'Cash in hand' : 'HDFC current account'} onChange={(e) => setV({ ...v, name: e.target.value })} autoFocus />
        </Field>
        {!account && (
          <Field label="Type">
            <Select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as 'cash' | 'bank' })}>
              <option value="bank">Bank</option>
              <option value="cash">Cash</option>
            </Select>
          </Field>
        )}
        <Field label="Opening balance (₹)" error={errors.openingBalance} hint="Balance on the day you start using this">
          <Input inputMode="decimal" value={v.openingBalance} onChange={(e) => setV({ ...v, openingBalance: signedInput(e.target.value) })} />
        </Field>
        {v.kind === 'bank' && (
          <>
            <Field label="Bank" error={errors.bankName}>
              <Input value={v.bankName} maxLength={80} onChange={(e) => setV({ ...v, bankName: e.target.value })} />
            </Field>
            <Field label="Account number" error={errors.accountNo}>
              <Input value={v.accountNo} maxLength={34} onChange={(e) => setV({ ...v, accountNo: e.target.value })} />
            </Field>
            <Field label="IFSC" error={errors.ifsc}>
              <Input value={v.ifsc} maxLength={11} onChange={(e) => setV({ ...v, ifsc: e.target.value.toUpperCase() })} />
            </Field>
          </>
        )}
        <Field className="sm:col-span-2" hint={`Payments in ${v.kind === 'cash' ? 'cash' : 'UPI, card, bank transfer or cheque'} go here when no account is chosen.`}>
          <Checkbox checked={v.isDefault} onChange={(isDefault) => setV({ ...v, isDefault })} label={`Default ${v.kind} account`} />
        </Field>
        {account && (
          <Field className="sm:col-span-2">
            <Checkbox checked={v.active} onChange={(active) => setV({ ...v, active })} label="Active" />
          </Field>
        )}
      </div>
    </Dialog>
  )
}

const ENTRY_TITLE = { receipt: 'Money in', payment: 'Money out', contra: 'Transfer between accounts' }

export function EntryDialog({ kind, accounts, onOpenChange }: { kind: 'receipt' | 'payment' | 'contra' | null; accounts: Account[]; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [v, setV] = useState({ accountId: '', toAccountId: '', amount: '', date: ymd(), party: '', note: '' })
  useEffect(() => {
    if (kind) setV({ accountId: accounts[0]?.id || '', toAccountId: accounts[1]?.id || '', amount: '', date: ymd(), party: '', note: '' })
  }, [kind]) // eslint-disable-line react-hooks/exhaustive-deps
  const m = useMutation({
    mutationFn: () => post('/billing/account-entries', { kind, accountId: v.accountId, toAccountId: kind === 'contra' ? v.toAccountId : undefined, amount: Number(v.amount), date: v.date === ymd() ? new Date().toISOString() : isoOf(v.date), party: v.party || undefined, note: v.note || undefined }),
    onSuccess: () => {
      toast.success('Entry recorded')
      refreshBilling(qc)
      onOpenChange(false)
    },
    onError: errMsg,
  })
  const amount = Number(v.amount || 0)
  return (
    <Dialog
      open={!!kind}
      onOpenChange={onOpenChange}
      title={kind ? ENTRY_TITLE[kind] : ''}
      description={kind === 'receipt' ? 'Money received that is not a customer payment (e.g. capital, loan, interest).' : kind === 'payment' ? 'Money paid out that is not a vendor payment or expense (e.g. drawings, loan repayment).' : 'Cash deposited in the bank, withdrawn, or moved between accounts.'}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!(amount > 0) || !v.accountId || (kind === 'contra' && (!v.toAccountId || v.toAccountId === v.accountId))} loading={m.isPending} onClick={() => m.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={kind === 'contra' ? 'From account' : kind === 'receipt' ? 'Into account' : 'From account'}>
          <Select value={v.accountId} onChange={(e) => setV({ ...v, accountId: e.target.value })}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
        {kind === 'contra' && (
          <Field label="To account" error={v.toAccountId === v.accountId ? 'Choose a different account' : undefined}>
            <Select value={v.toAccountId} onChange={(e) => setV({ ...v, toAccountId: e.target.value })}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Amount (₹)">
          <Input inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: rupeeInput(e.target.value) })} />
        </Field>
        <Field label="Date">
          <Input type="date" value={v.date} max={ymd()} onChange={(e) => setV({ ...v, date: e.target.value })} />
        </Field>
        {kind !== 'contra' && (
          <Field label={kind === 'receipt' ? 'Received from' : 'Paid to'}>
            <Input value={v.party} maxLength={140} onChange={(e) => setV({ ...v, party: e.target.value })} />
          </Field>
        )}
        <Field label="Note" className="sm:col-span-2">
          <Textarea value={v.note} maxLength={500} onChange={(e) => setV({ ...v, note: e.target.value })} />
        </Field>
      </div>
    </Dialog>
  )
}
