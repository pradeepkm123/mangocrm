import { useEffect, useRef, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckCircle2, Paperclip, Send, XCircle } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
import { cn, fmtDate, fmtDateTime, ymd } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { MODES, isoOf, rupeeInput } from '@/features/billing/kit'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, KV, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { ProofFields, emptyProof, proofBody, type Proof } from '@/features/payproof/ProofFields'
import { FlagList, ProofGallery, STATE_LABEL, STATE_TONE, type CheckDetail, type CheckRow } from '@/features/payproof/ChecksTab'
import type { Transfer } from '@/features/partners/trade'
import { Can, Table, money, th, usePage, type List } from '../ui'

/**
 * Payments with proof, in the partner portal (docs/CHANNEL_NETWORK_PLAN.md, phase B). A distributor or
 * dealer reports a payment it made, with its proof: to the company or (a dealer) to its distributor.
 * It counts once the side that was paid verifies it. A distributor verifies or rejects those made to it.
 */

const fail = (e: unknown) => toast.error((e as Error).message)
type PortalCheck = Omit<CheckRow, 'recordedBy'> & { to: { id: string | null; name: string }; from: { id: string; name: string }; side: 'mine' | 'to_me' }
type PortalDetail = Omit<CheckDetail, 'recordedBy'> & PortalCheck & { files: CheckDetail['files'] }
type Supplier = { id: string; name: string }
type Bill = { id: string; type: string; number: string; date: string; dueDate: string | null; balance: number; overdue: boolean }

export function PaymentChecksView() {
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const [side, setSide] = useState<'mine' | 'to_me'>(kind === 'distributor' ? 'to_me' : 'mine')
  const [reporting, setReporting] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const { page, setPage } = usePage()
  const q = useQuery({
    queryKey: ['portal', 'trade', 'payment-checks', side, page],
    queryFn: () => get<{ data: PortalCheck[]; meta: { page: number; pages: number; total: number; open: number } }>(`/portal/trade/payment-checks${qs({ side, page, limit: 25 })}`),
    placeholderData: keepPreviousData,
  })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {kind === 'distributor' && (
          <Segmented label="Whose payments" value={side} onChange={(v) => { setSide(v); setPage(1) }} options={[{ value: 'to_me', label: 'Paid to me by dealers' }, { value: 'mine', label: 'Paid by me' }]} />
        )}
        <span className="flex-1" />
        <Can perm="money.manage"><Button onClick={() => setReporting(true)}><Send className="h-4 w-4" /> Report a payment I made</Button></Can>
      </div>
      <Panel title={side === 'to_me' ? 'Payments to you' : 'Payments you made'}>
        <p className="mb-3 text-[13px] text-dim">
          {side === 'to_me'
            ? 'Payments your dealers reported, and those you recorded: check the proof against your bank, then verify or reject. A reported payment counts on the dealer’s account once you verify it.'
            : 'Payments you reported with their proof, and those recorded for you. A reported payment counts once the side you paid verifies it.'}
        </p>
        {q.error ? (
          <ErrorState error={q.error} onRetry={q.refetch} />
        ) : !q.data ? (
          <SkeletonRows rows={4} />
        ) : !q.data.data.length ? (
          <Empty title="No payments here yet." />
        ) : (
          <>
            <Table
              min={720}
              head={
                <tr>
                  <th className={th}>Paid on</th>
                  <th className={th}>{side === 'to_me' ? 'From' : 'To'}</th>
                  <th className={th}>Mode · reference</th>
                  <th className={th}>Found</th>
                  <th className={`${th} text-right`}>Amount</th>
                  <th className={th}>State</th>
                </tr>
              }
            >
              {q.data.data.map((x) => (
                <tr key={x.id} className="cursor-pointer border-t border-line hover:bg-hover" onClick={() => setOpen(x.id)}>
                  <td className={`${th} text-dim`}>{fmtDate(x.paidAt)}</td>
                  <td className={th}><b>{side === 'to_me' ? x.from.name : x.to.name}</b>{!x.applied && x.state !== 'rejected' && <span className="block text-xs text-warn">Reported, not counted yet</span>}</td>
                  <td className={th}>{x.mode}{x.reference && <span className="block font-mono text-xs text-faint">{x.reference}</span>}</td>
                  <td className={th}><FlagList flags={x.flags} compact /></td>
                  <td className={`${th} text-right font-bold tabular-nums`}>{money(x.amount)}</td>
                  <td className={th}><Badge tone={STATE_TONE[x.state]}>{STATE_LABEL[x.state]}</Badge></td>
                </tr>
              ))}
            </Table>
            {q.data.meta.pages > 1 && <Pagination page={page} pages={q.data.meta.pages} total={q.data.meta.total} onPage={setPage} />}
          </>
        )}
      </Panel>
      <ReportPayment open={reporting} onOpenChange={setReporting} />
      <PortalCheckDialog id={open} onClose={() => setOpen(null)} />
    </div>
  )
}

/** A partner reports a payment it made: with its proof, onto the bills it names (else the oldest due first). */
function ReportPayment({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const sup = useQuery({ queryKey: ['portal', 'trade', 'suppliers'], queryFn: () => get<{ items: Supplier[] }>('/portal/trade/suppliers'), enabled: open })
  const [to, setTo] = useState('company')
  const [amount, setAmount] = useState('')
  const [mode, setMode] = useState('UPI')
  const [date, setDate] = useState(ymd())
  const [note, setNote] = useState('')
  const [proof, setProof] = useState<Proof>(emptyProof)
  const [picked, setPicked] = useState<string[]>([])
  useEffect(() => {
    if (!open) return
    setTo('company'); setAmount(''); setMode('UPI'); setDate(ymd()); setNote(''); setProof(emptyProof()); setPicked([])
  }, [open])
  const bills = useQuery({
    queryKey: ['portal', 'trade', 'report-bills', to],
    enabled: open,
    queryFn: async (): Promise<Bill[]> => {
      if (to === 'company') return (await get<List<Bill>>('/portal/trade/bills?status=open&limit=100')).items.filter((b) => b.type === 'invoice' && b.balance > 0)
      const r = await get<List<Transfer>>(`/portal/trade/purchases${qs({ seller: to, limit: 100 })}`)
      return r.items.filter((t) => t.balance > 0 && t.state !== 'cancelled').map((t) => ({ id: t.id, type: 'sale', number: t.number, date: t.date, dueDate: t.dueDate, balance: t.balance, overdue: Boolean(t.overdue) }))
    },
  })
  const value = Math.round(Number(amount || 0) * 100)
  const needsProof = mode !== 'Cash'
  const m = useMutation({
    mutationFn: () => post('/portal/trade/payment-reports', {
      to, amount: Number(amount), mode, date: isoOf(date), note: note || undefined, ...proofBody(proof),
      ...(picked.length ? (to === 'company' ? { docIds: picked } : { transferIds: picked }) : {}),
    }),
    onSuccess: () => {
      toast.success('Reported. It counts once it is verified; you are told either way.')
      qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
      onOpenChange(false)
    },
    onError: fail,
  })
  const targets = (sup.data?.items || []).filter((s) => s.id === 'company' || kind === 'dealer')
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-2xl"
      title="Report a payment you made"
      description="Attach the proof (a screenshot of the UPI or bank app, a photo of the cheque or receipt). The transaction reference is checked: one used before is refused."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!(value > 0) || (needsProof && !proof.files.length)} loading={m.isPending} onClick={() => m.mutate()}>Report payment</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Paid to" className="sm:col-span-2">
          <Select value={to} onChange={(e) => { setTo(e.target.value); setPicked([]) }}>
            {targets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Amount (₹)"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(rupeeInput(e.target.value))} autoFocus /></Field>
        <Field label="Mode">
          <Select value={mode} onChange={(e) => setMode(e.target.value)}>{MODES.map((x) => <option key={x}>{x}</option>)}</Select>
        </Field>
        <Field label="Date paid"><Input type="date" value={date} max={ymd()} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
        <ProofFields mode={mode} value={proof} onChange={setProof} portal report />
      </div>
      <div className="mt-4">
        <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">What it pays</p>
        {bills.isLoading ? (
          <SkeletonRows rows={2} />
        ) : !bills.data?.length ? (
          <p className="text-[13px] text-dim">Nothing open: it is kept as an advance.</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {bills.data.map((b) => (
              <li key={b.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                <Checkbox checked={picked.includes(b.id)} onChange={(on) => setPicked(on ? [...picked, b.id] : picked.filter((x) => x !== b.id))} label={<span className="sr-only">{b.number}</span>} />
                <span className="min-w-0 flex-1"><b>{b.number}</b><span className={cn('block text-xs', b.overdue ? 'font-semibold text-bad' : 'text-dim')}>{b.dueDate ? `due ${fmtDate(b.dueDate)}` : fmtDate(b.date)}</span></span>
                <b className="tabular-nums">{money(b.balance)}</b>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-dim">Tick the bills it is for, or leave them unticked to clear the oldest due first.</p>
      </div>
    </Dialog>
  )
}

function PortalCheckDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['portal', 'trade', 'payment-check', id], queryFn: () => get<PortalDetail>(`/portal/trade/payment-checks/${id}`), enabled: !!id })
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const [release, setRelease] = useState(false)
  const [uploading, setUploading] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => { setRejecting(false); setReason(''); setRelease(false) }, [id])
  const after = (msg: string) => { toast.success(msg); qc.invalidateQueries({ queryKey: ['portal', 'trade'] }) }
  const verify = useMutation({ mutationFn: () => post(`/portal/trade/payment-checks/${id}/verify`, {}), onSuccess: () => after('Verified: it counts on the dealer’s account'), onError: fail })
  const reject = useMutation({ mutationFn: () => post(`/portal/trade/payment-checks/${id}/reject`, { reason, release }), onSuccess: () => { after('Rejected; the dealer is told'); setRejecting(false) }, onError: fail })
  const addProof = async (list: FileList | null) => {
    if (!list?.length) return
    setUploading(true)
    try {
      const ids: string[] = []
      for (const f of Array.from(list).slice(0, 5)) {
        const form = new FormData()
        form.append('file', f, f.name)
        ids.push((await api<{ data: { id: string } }>('/portal/trade/files', { method: 'POST', form })).data.id)
      }
      await post(`/portal/trade/payment-checks/${id}/proof`, { fileIds: ids })
      after('Proof added')
    } catch (e) {
      fail(e)
    } finally {
      setUploading(false)
      if (file.current) file.current.value = ''
    }
  }
  const d = q.data
  const toMe = d?.side === 'to_me'
  const undecided = d && (d.state === 'waiting' || d.state === 'flagged')
  return (
    <Dialog
      open={!!id}
      onOpenChange={(o) => !o && onClose()}
      className="max-w-2xl"
      title={d ? `${money(d.amount)} ${toMe ? `from ${d.from.name}` : `to ${d.to.name}`}` : 'Payment'}
      description={d ? `${d.mode}${d.reference ? ` · ${d.reference}` : ''} on ${fmtDate(d.paidAt)}` : undefined}
      footer={
        d && toMe && d.state !== 'rejected' ? (
          rejecting ? (
            <>
              <Button variant="secondary" onClick={() => setRejecting(false)}>Back</Button>
              <Button variant="danger" disabled={reason.trim().length < 3} loading={reject.isPending} onClick={() => reject.mutate()}>{d.applied ? 'Reject and reverse' : 'Reject'}</Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setRejecting(true)}><XCircle className="h-4 w-4" /> Reject</Button>
              {undecided && <Button loading={verify.isPending} onClick={() => verify.mutate()}><CheckCircle2 className="h-4 w-4" /> {d.applied ? 'Verify' : 'Verify and record'}</Button>}
            </>
          )
        ) : undefined
      }
    >
      {!d ? (
        <SkeletonRows rows={4} />
      ) : (
        <div className="grid gap-5">
          <div className="flex flex-wrap gap-2">
            <Badge tone={STATE_TONE[d.state]}>{STATE_LABEL[d.state]}</Badge>
            {!d.applied && d.state !== 'rejected' && <Badge tone="warn">Reported, not counted yet</Badge>}
          </div>
          <FlagList flags={d.flags} />
          <section aria-label="Proof">
            <div className="mb-2 flex items-center gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-faint">Proof</h3>
              <span className="flex-1" />
              {d.state !== 'rejected' && (
                <>
                  <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple className="hidden" onChange={(e) => addProof(e.target.files)} />
                  <Button size="sm" variant="secondary" loading={uploading} onClick={() => file.current?.click()}><Paperclip className="h-3.5 w-3.5" /> Add proof</Button>
                </>
              )}
            </div>
            <ProofGallery files={d.files} />
          </section>
          <section className="grid gap-1">
            <KV k="Reported" v={fmtDateTime(d.createdAt)} />
            {d.docs.length > 0 && <KV k="For" v={d.docs.map((x) => x.number).join(', ')} />}
            {d.money.length > 0 && <KV k="Counted" v={d.money.map((m) => `${money(m.amount)} ${m.against ? `on ${m.against}` : 'as an advance'}${m.deleted ? ' (reversed)' : ''}`).join(' · ')} />}
            {d.note && <KV k="Note" v={d.note} />}
            {d.decidedAt && <KV k={d.state === 'rejected' ? 'Not accepted' : 'Verified'} v={`${fmtDateTime(d.decidedAt)}${d.decisionNote ? `: ${d.decisionNote}` : ''}`} />}
          </section>
          {rejecting && (
            <div className="grid gap-3 rounded-xl border border-bad/30 p-3">
              <Field label="Why is it not accepted?">
                <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} autoFocus placeholder="e.g. Not in my bank account" />
              </Field>
              {d.applied && <p className="text-[13px] text-bad">It is reversed: the sales it paid are owed again. The dealer is told why.</p>}
              {d.reference && <Checkbox checked={release} onChange={setRelease} label="The reference was mistyped: let the right payment use it" />}
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}
