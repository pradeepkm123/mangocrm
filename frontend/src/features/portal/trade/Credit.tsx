import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Paperclip, Plus, Send, Undo2, X } from 'lucide-react'
import { api, get, post } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import type { FileRef } from '@/lib/types'
import { rupeeInput } from '@/features/billing/kit'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '@/features/shared'
import { DecideCredit } from '@/features/finance/Decide'
import { ChangeRow, UseBar, asked } from '@/features/finance/kit'
import { REQ_STATE, type Change, type CreditReq, type PendingBrief } from '@/features/finance/types'
import { Can, Table, Tile, money, th } from '../ui'

type MyAccount = {
  provider: { id: string; name: string; kind: 'company' | 'distributor' }
  limit: number
  /** 'monthly': the limit is the most bought on credit in a calendar month; `used` is what was bought this month. */
  period?: 'total' | 'monthly'
  days: number
  outstanding: number
  used: number
  available: number | null
  usedPct: number | null
  over: boolean
  near: boolean
  overdue: { n: number; amount: number }
  pendingRequest: PendingBrief | null
  canAsk: boolean
  why: string
  /** A dealer the company has approved no credit for: it pays in full, and may ask for credit. */
  firstRequest?: boolean
}
type CreditPage = { kind: 'distributor' | 'dealer'; accounts: MyAccount[]; requests: CreditReq[]; toMe: CreditReq[]; history: Change[] }
const KEY = ['portal', 'trade', 'credit']

/**
 * Credit (docs/CHANNEL_NETWORK_PLAN.md G1): the credit this partner gets, from the company and, for a
 * dealer, from its distributor: limit, owed, available, overdue; its requests for more, with the
 * reason and documents; for a distributor, its dealers' requests to decide; and every change.
 */
export function TradeCredit() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const q = useQuery({ queryKey: KEY, queryFn: () => get<CreditPage>('/portal/finance/credit') })
  const [asking, setAsking] = useState<MyAccount | null>(null)
  const [deciding, setDeciding] = useState<CreditReq | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
  const withdraw = useMutation({
    mutationFn: (r: CreditReq) => post(`/portal/finance/credit-requests/${r.id}/withdraw`, {}),
    onSuccess: () => { toast.success('Withdrawn'); refresh() },
    onError: (e) => errMsg(e),
  })
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <SkeletonRows />
  const d = q.data
  const waitingToMe = d.toMe.filter((r) => r.state === 'pending')
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Credit" subtitle={d.kind === 'dealer' ? 'The credit you get from the company and from your distributor, and your requests for more.' : 'The credit you get from the company, your requests for more, and your dealers’ requests to you.'} />

      {waitingToMe.length > 0 && (
        <Panel className="mb-4" title="Your dealers ask for more credit" actions={<Badge tone="warn">{waitingToMe.length} waiting for you</Badge>}>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {waitingToMe.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-[13px]">
                <div className="min-w-0 flex-1">
                  <b>{r.buyer.name}</b> · {asked(r)}
                  <span className="block text-xs text-dim">{r.number} · {fmtDate(r.date)} · owes you {money(r.now?.outstanding ?? r.outstanding)}{r.now?.overdue ? `, ${money(r.now.overdue)} overdue` : ''}</span>
                  <span className="block truncate text-xs text-faint">“{r.reason}”</span>
                </div>
                <Button size="sm" onClick={() => setDeciding(r)}>Answer</Button>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {!d.accounts.length ? (
        <Empty title="No credit account yet">The company has not opened an account for you. Ask them to set your billing terms.</Empty>
      ) : (
        <div className="grid gap-4">
          {d.accounts.map((a) => (
            <Panel
              key={a.provider.id}
              title={`Credit from ${a.provider.name}`}
              actions={
                <Can perm="money.manage">
                  <Button size="sm" disabled={!a.canAsk} title={a.why || undefined} onClick={() => setAsking(a)}>
                    <Plus className="h-4 w-4" /> {a.firstRequest ? 'Ask for credit' : 'Ask for more credit'}
                  </Button>
                </Can>
              }
            >
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Tile label={a.period === 'monthly' ? 'Credit limit a month' : 'Credit limit'} value={a.limit ? money(a.limit) : a.firstRequest ? 'No credit yet' : 'No limit'} sub={a.firstRequest ? 'You pay in full' : `${a.days} day${a.days === 1 ? '' : 's'} to pay`} />
                <Tile label="You owe" value={money(Math.max(0, a.outstanding))} sub={a.outstanding < 0 ? `${money(-a.outstanding)} paid ahead` : undefined} />
                <Tile label={a.period === 'monthly' ? 'Left to buy on credit this month' : 'Available'} value={a.available == null ? '—' : money(a.available)} tone={a.over ? 'bad' : a.near ? 'warn' : undefined} sub={a.usedPct != null ? (a.period === 'monthly' ? `${money(a.used)} bought this month · ${a.usedPct}% used` : `${a.usedPct}% used`) : undefined} />
                <Tile label="Overdue" value={money(a.overdue.amount)} tone={a.overdue.amount ? 'bad' : undefined} sub={a.overdue.n ? `${a.overdue.n} bill${a.overdue.n === 1 ? '' : 's'}` : 'None'} />
              </div>
              {a.limit > 0 && <UseBar className="mt-3" limit={a.limit} used={a.used} over={a.over} near={a.near} />}
              {a.pendingRequest && (
                <p className="mt-3 rounded-xl border border-warn/30 bg-warn-d px-3 py-2 text-[13px] text-warn">
                  <b>{a.pendingRequest.number}</b>: you asked for {a.firstRequest ? `credit of ${money(a.pendingRequest.additional)}` : `${money(a.pendingRequest.additional)} more`} on {fmtDate(a.pendingRequest.date)}; waiting for {a.provider.name}.
                </p>
              )}
              {a.limit > 0 && a.period === 'monthly' && <p className="mt-3 text-xs text-dim">The limit starts again on the 1st of each month. A purchase paid in full does not use it. Need more? Ask for more credit.</p>}
              {!a.limit && a.firstRequest && <p className="mt-3 text-xs text-dim">You buy from {a.provider.name} by paying the full amount. Ask for credit: if {a.provider.name} approves it, you can buy on credit up to the limit it sets. Until then, every purchase is paid in full.</p>}
              {!a.limit && !a.firstRequest && <p className="mt-3 text-xs text-dim">{a.provider.name} sets no limit on your credit, so there is no limit to raise.</p>}
            </Panel>
          ))}
        </div>
      )}

      <h2 className="mb-2 mt-6 text-sm font-extrabold">Your requests</h2>
      {!d.requests.length ? (
        <Empty title="No requests yet">Ask for credit, or for a higher limit, from an account above: say why, and add documents if they help (photos or PDFs).</Empty>
      ) : (
        <RequestTable rows={d.requests} who="to" actions={(r) => r.state === 'pending' && (
          <Button
            size="sm"
            variant="ghost"
            loading={withdraw.isPending && withdraw.variables?.id === r.id}
            onClick={async () => { if ((await confirm({ title: `Withdraw ${r.number}?`, body: `${r.provider.name} is told. You can ask again later.`, confirm: 'Withdraw' })).ok) withdraw.mutate(r) }}
          >
            <Undo2 className="h-4 w-4" /> Withdraw
          </Button>
        )} />
      )}

      {d.kind === 'distributor' && d.toMe.some((r) => r.state !== 'pending') && (
        <>
          <h2 className="mb-2 mt-6 text-sm font-extrabold">Your dealers’ earlier requests</h2>
          <RequestTable rows={d.toMe.filter((r) => r.state !== 'pending')} who="from" />
        </>
      )}

      <h2 className="mb-2 mt-6 text-sm font-extrabold">Changes</h2>
      {!d.history.length ? (
        <Empty title="No changes yet">Every change of a limit or of the days to pay shows here.</Empty>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {d.history.map((c) => <ChangeRow key={c.id} c={c} account={c.account ? `${c.account.from} → ${c.account.to}` : undefined} />)}
        </ul>
      )}

      <AskDialog a={asking} onClose={() => setAsking(null)} onDone={refresh} />
      <DecideCredit r={deciding} path={`/portal/finance/credit-requests/${deciding?.id}/decide`} onClose={() => setDeciding(null)} onDone={refresh} />
    </div>
  )
}

function RequestTable({ rows, who, actions }: { rows: CreditReq[]; who: 'to' | 'from'; actions?: (r: CreditReq) => React.ReactNode }) {
  return (
    <Table
      min={640}
      head={
        <tr>
          <th className={th}>Request</th>
          <th className={th}>{who === 'to' ? 'To' : 'From'}</th>
          <th className={th}>Limit asked</th>
          <th className={th}>Answer</th>
          {actions && <th className={th}><span className="sr-only">Actions</span></th>}
        </tr>
      }
    >
      {rows.map((r) => {
        const [label, tone] = REQ_STATE[r.state]
        return (
          <tr key={r.id} className="border-t border-line align-top">
            <td className={th}><b>{r.number}</b><span className="block text-xs text-faint">{fmtDate(r.date)}</span></td>
            <td className={th}>{who === 'to' ? r.provider.name : r.buyer.name}<span className="block max-w-64 truncate text-xs text-faint" title={r.reason}>“{r.reason}”</span></td>
            <td className={`${th} tabular-nums`}>{asked(r)}</td>
            <td className={th}>
              <Badge tone={tone}>{label}</Badge>
              {r.approvedLimit != null && r.state !== 'rejected' && <span className="block text-xs tabular-nums text-dim">Limit {money(r.approvedLimit)}</span>}
              {r.decisionNote && <span className="block text-xs text-dim">{r.decisionNote}</span>}
              {r.decidedAt && r.decidedByName && <span className="block text-xs text-faint">{fmtDate(r.decidedAt)} · {r.decidedByName}</span>}
            </td>
            {actions && <td className={`${th} text-right`}>{actions(r)}</td>}
          </tr>
        )
      })}
    </Table>
  )
}

/** Ask for a higher limit: how much more, why, and documents that help (uploaded as they are chosen). */
function AskDialog({ a, onClose, onDone }: { a: MyAccount | null; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [files, setFiles] = useState<Pick<FileRef, 'id' | 'name'>[]>([])
  const [uploading, setUploading] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const reset = () => { setAmount(''); setReason(''); setFiles([]) }
  const close = () => { reset(); onClose() }
  const m = useMutation({
    mutationFn: () => post('/portal/finance/credit-requests', { provider: a!.provider.id, additional: Number(amount), reason: reason.trim(), fileIds: files.map((f) => f.id) }),
    onSuccess: () => { toast.success(`Sent: ${a!.provider.name} is told`); onDone(); close() },
    onError: (e) => errMsg(e),
  })
  const add = async (list: FileList | null) => {
    if (!list?.length) return
    setUploading(true)
    try {
      for (const f of Array.from(list).slice(0, 5 - files.length)) {
        const form = new FormData()
        form.append('file', f, f.name)
        const up = (await api<{ data: { id: string; name: string } }>('/portal/finance/files', { method: 'POST', form })).data
        setFiles((x) => [...x, { id: up.id, name: up.name }])
      }
    } catch (e) {
      errMsg(e)
    } finally {
      setUploading(false)
      if (input.current) input.current.value = ''
    }
  }
  const more = Math.round(Number(amount || 0) * 100)
  const first = !!a?.firstRequest
  const ok = more > 0 && reason.trim().length >= 3 && !uploading
  return (
    <Dialog
      open={!!a}
      onOpenChange={(o) => !o && close()}
      title={`Ask ${a?.provider.name || ''} for ${first ? 'credit' : 'more credit'}`}
      description={a ? (first ? `You pay in full now. Say how much credit you need: ${a.provider.name} decides, and until it approves you keep paying in full.` : `Your limit is ${money(a.limit)}; you owe ${money(Math.max(0, a.outstanding))}${a.overdue.amount ? `, ${money(a.overdue.amount)} overdue` : ''}.`) : undefined}
      footer={<><Button variant="secondary" onClick={close}>Cancel</Button><Button disabled={!ok} loading={m.isPending} onClick={() => m.mutate()}><Send className="h-4 w-4" /> Send request</Button></>}
    >
      {a && (
        <div className="grid gap-4">
          <Field label={first ? 'How much credit (₹)' : 'How much more (₹)'} hint={more > 0 ? (first ? `Credit asked: ${money(more)}` : `New limit asked: ${money(a.limit + more)}`) : undefined}>
            <Input inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(rupeeInput(e.target.value))} />
          </Field>
          <Field label="Why you need it">
            <Textarea value={reason} maxLength={500} rows={3} onChange={(e) => setReason(e.target.value)} placeholder={first ? 'Shop size, what you sell in a month, how long you have traded…' : 'Festival season orders, a new shop, a large project…'} />
          </Field>
          <div>
            <div className="mb-1.5 flex items-center gap-2">
              <span className="text-xs font-bold text-dim">Documents (optional, up to 5)</span>
              <span className="flex-1" />
              <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple className="hidden" onChange={(e) => add(e.target.files)} />
              <Button size="sm" variant="secondary" disabled={files.length >= 5} loading={uploading} onClick={() => input.current?.click()}><Paperclip className="h-3.5 w-3.5" /> Add</Button>
            </div>
            {files.length > 0 ? (
              <ul className="grid gap-1">
                {files.map((f) => (
                  <li key={f.id} className="flex items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-[13px]">
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    <button type="button" className="rounded p-0.5 text-faint hover:bg-hover hover:text-fg" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}><X className="h-4 w-4" /></button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-faint">Bank statements, GST returns or orders in hand: photos or PDFs.</p>
            )}
          </div>
        </div>
      )}
    </Dialog>
  )
}
