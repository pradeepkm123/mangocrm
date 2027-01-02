import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { BadgeCheck, Boxes, CheckCircle2, IndianRupee, MessageSquareText, PackageCheck } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDateTime, inr, toRupees } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Panel, Skeleton, StatTabs } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { ISSUE_STATUS, REASON_LABEL, qty, type IssueReason, type JobMaterial, type MaterialIssue } from './ops'

type List = { data: MaterialIssue[]; counts: { open: number; closed: number }; canDecide: boolean }
type Req = { serviceId: string; ticketNo: number; status: string; customer?: string; technician?: string; line: JobMaterial; open?: boolean }

export default function IssuesPage() {
  const can = useCan()
  const [status, setStatus] = useState<'open' | 'closed'>('open')
  const list = useQuery({ queryKey: ['materials', 'issues', status], queryFn: () => get<List>(`/mat-issues${qs({ status })}`) })
  const requests = useQuery({ queryKey: ['materials', 'requests'], queryFn: () => get<Req[]>('/mat-requests'), enabled: can('materials.approve') })
  return (
    <div className="page-in">
      <PageHeader kicker="Materials" title="Material Issues" subtitle="Material that did not come back after a job. The ticket is resolved only after the issue is closed." />
      {can('materials.approve') && !!requests.data?.length && (
        <Panel className="mb-4" title={`Material requests waiting · ${requests.data.length}`}>
          <ul className="divide-y divide-line text-[13px]">
            {requests.data.map((r) => (
              <li key={r.line.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0"><b>{r.line.name}</b> × {qty(r.line.requested)} {r.line.unit}{r.line.bought ? ' (bought on site)' : ''} <span className="text-dim">· {r.technician || r.line.requestedByName} · {r.customer}</span></span>
                {r.open === false ? <span className="text-xs text-faint">#{r.ticketNo} is not open to you</span> : <Link to={`/services/${r.serviceId}`} className="text-xs font-bold text-accent">Open #{r.ticketNo} to issue</Link>}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <StatTabs
        items={[
          { key: 'open', label: 'Open', value: list.data?.counts.open ?? '·', color: '#d9363e' },
          { key: 'closed', label: 'Closed', value: list.data?.counts.closed ?? '·', color: '#2e9e6a' },
        ]}
        active={status}
        onSelect={(k) => setStatus(k as 'open' | 'closed')}
      />
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : !list.data ? (
        <div className="grid gap-3 md:grid-cols-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-36" />)}</div>
      ) : !list.data.data.length ? (
        <Panel><Empty title={status === 'open' ? 'No open issues' : 'Nothing closed yet'} icon={<Boxes className="h-6 w-6" />}>{status === 'open' ? 'All job material is accounted for.' : 'Closed issues appear here with their outcome.'}</Empty></Panel>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">{list.data.data.map((i) => <IssueCard key={i.id} i={i} canDecide={list.data.canDecide} />)}</div>
      )}
    </div>
  )
}

function IssueCard({ i, canDecide }: { i: MaterialIssue; canDecide: boolean }) {
  const me = useAuth((s) => s.profile?.user.id)
  const [dialog, setDialog] = useState<null | 'reason' | 'receive' | 'deduct' | 'write_off'>(null)
  const crew = [i.technicianId?.id, i.helperId?.id].includes(me)
  const missing = Math.round((i.qty - i.receivedQty) * 1000) / 1000
  const st = ISSUE_STATUS[i.status]
  const open = i.status !== 'closed'
  const by = (name?: string, at?: string) => [name, at && fmtDateTime(at)].filter(Boolean).join(' · ')
  return (
    <article className="flex flex-col rounded-panel border border-card-line bg-surface p-4 shadow-panel">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[14px]">{i.name} × {qty(open ? missing : i.qty)} {i.unit} {open ? 'missing' : ''}</b>
        <Badge color={st.color}>{st.label}</Badge>
      </div>
      <p className="mt-1 text-xs text-dim">
        {i.serviceId && i.serviceId.open !== false ? <Link className="font-bold text-accent" to={`/services/${i.serviceId.id}`}>Ticket #{i.ticketNo}</Link> : `Ticket #${i.ticketNo}`}
        {i.customerId ? ` · ${i.customerId.name}` : ''}
      </p>
      <p className="mt-1 text-xs text-dim">Engineer: <b>{i.technicianId?.name || '—'}</b>{i.helperId ? <> · Helper: <b>{i.helperId.name}</b></> : null}</p>
      <p className="text-xs text-faint">Found by {i.foundByName || 'the system'} · {fmtDateTime(i.createdAt)}</p>
      {i.unitCost > 0 && <p className="text-xs text-faint">Value about {inr(Math.round(i.unitCost * (open ? missing : i.qty)))}</p>}
      {i.reason && (
        <p className="mt-2 rounded-xl bg-s2 px-3 py-2 text-[13px]">
          <b>{REASON_LABEL[i.reason.kind]}</b> · {i.reason.byName || 'staff'}: “{i.reason.note}”
          <span className="block text-xs text-faint">{fmtDateTime(i.reason.at)}</span>
        </p>
      )}
      {(!!i.receipts?.length || !open) && (
        <ul className="mt-2 space-y-1 text-[13px]">
          {i.receipts?.map((r, k) => (
            <li key={k} className="flex items-start gap-1.5 text-ok"><PackageCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>Received {qty(r.qty)} {i.unit} on {fmtDateTime(r.at)}{r.byName ? ` · ${r.byName}` : ''}{r.note ? ` — ${r.note}` : ''}</span></li>
          ))}
          {!open && i.outcome === 'returned' && <li className="flex items-start gap-1.5"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" /><span>Material received back · {by(i.decidedByName, i.decidedAt)}</span></li>}
          {!open && i.outcome === 'deducted' && i.deductions?.map((d) => (
            <li key={d.userId} className="flex items-start gap-1.5"><IndianRupee className="mt-0.5 h-3.5 w-3.5 shrink-0 text-bad" /><span>Salary cut: <b>{d.name || 'staff'}</b> {inr(d.amount, { decimals: true })} · {by(i.decidedByName, i.decidedAt)}</span></li>
          ))}
          {!open && i.outcome === 'written_off' && <li className="flex items-start gap-1.5"><BadgeCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" /><span>Approved by {i.decidedByName || 'a manager'} (no salary cut) · {i.decidedAt ? fmtDateTime(i.decidedAt) : ''}</span></li>}
          {!open && i.decisionNote && <li className="text-xs text-faint">“{i.decisionNote}”</li>}
        </ul>
      )}
      {open && (crew || canDecide) && (
        <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
          <Button size="sm" variant="secondary" onClick={() => setDialog('reason')}><MessageSquareText className="h-4 w-4" /> {i.reason ? 'Change explanation' : 'Explain'}</Button>
          {canDecide && <Button size="sm" variant="secondary" onClick={() => setDialog('receive')}><PackageCheck className="h-4 w-4" /> Received back</Button>}
          {canDecide && <Button size="sm" variant="secondary" onClick={() => setDialog('deduct')}><IndianRupee className="h-4 w-4" /> Salary cut</Button>}
          {canDecide && <Button size="sm" variant="secondary" onClick={() => setDialog('write_off')}><BadgeCheck className="h-4 w-4" /> Approve (no cut)</Button>}
        </div>
      )}
      {open && !canDecide && i.status === 'awaiting_decision' && <p className="mt-2 text-xs font-semibold text-dim">Waiting for the manager’s decision.</p>}
      {dialog === 'reason' && <ReasonDialog i={i} onClose={() => setDialog(null)} />}
      {dialog === 'receive' && <ReceiveDialog i={i} missing={missing} onClose={() => setDialog(null)} />}
      {(dialog === 'deduct' || dialog === 'write_off') && <DecideDialog i={i} missing={missing} action={dialog} onClose={() => setDialog(null)} />}
    </article>
  )
}

function useIssueMutation<B>(fn: (b: B) => Promise<unknown>, msg: string, onDone: () => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => { toast.success(msg); qc.invalidateQueries({ queryKey: ['materials'] }); qc.invalidateQueries({ queryKey: ['service'] }); onDone() },
    onError: errMsg,
  })
}

function ReasonDialog({ i, onClose }: { i: MaterialIssue; onClose: () => void }) {
  const [kind, setKind] = useState<IssueReason>(i.reason?.kind || 'will_return')
  const [note, setNote] = useState(i.reason?.note || '')
  const m = useIssueMutation(() => post(`/mat-issues/${i.id}/reason`, { kind, note: note.trim() }), 'Reason saved', onClose)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`What happened to ${i.name}?`} description={kind === 'will_return' ? 'Hand it back to the store; the issue closes when it is received.' : 'The manager decides: write it off or recover it from salary.'} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={note.trim().length < 3} loading={m.isPending} onClick={() => m.mutate(undefined)}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Reason">
          <Segmented value={kind} onChange={setKind} className="flex-wrap" options={(Object.keys(REASON_LABEL) as IssueReason[]).map((k) => ({ value: k, label: REASON_LABEL[k] }))} />
        </Field>
        <Field label="Details"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} autoFocus className="min-h-16" /></Field>
      </div>
    </Dialog>
  )
}

function ReceiveDialog({ i, missing, onClose }: { i: MaterialIssue; missing: number; onClose: () => void }) {
  const [n, setN] = useState(String(missing))
  const [note, setNote] = useState('')
  const m = useIssueMutation(() => post(`/mat-issues/${i.id}/receive`, { qty: Number(n), note: note.trim() || undefined }), 'Received; stock updated', onClose)
  const over = Number(n) > missing
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Receive ${i.name} back`} description={`Missing ${qty(missing)} ${i.unit || ''}. Received quantity goes back into stock.`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!(Number(n) > 0) || over} loading={m.isPending} onClick={() => m.mutate(undefined)}>Record</Button></>}>
      <div className="space-y-4">
        <Field label="Quantity received" error={over ? 'More than is missing' : Number(n) < missing && Number(n) > 0 ? `${qty(missing - Number(n))} will stay open` : undefined}><Input inputMode="decimal" value={n} onChange={(e) => setN(e.target.value.replace(/[^0-9.]/g, ''))} autoFocus /></Field>
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
      </div>
    </Dialog>
  )
}

function DecideDialog({ i, missing, action, onClose }: { i: MaterialIssue; missing: number; action: 'write_off' | 'deduct'; onClose: () => void }) {
  const crew = [i.technicianId, i.helperId].filter((x): x is { id: string; name: string } => !!x)
  const value = Math.round(i.unitCost * missing)
  const split = crew.length ? Math.floor(value / crew.length) : 0
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(crew.map((u, k) => [u.id, value ? toRupees(k === 0 ? value - split * (crew.length - 1) : split) : ''])))
  const [note, setNote] = useState('')
  const deductions = crew.filter((u) => Number(amounts[u.id]) > 0).map((u) => ({ userId: u.id, amount: Number(amounts[u.id]) }))
  const bad = crew.some((u) => amounts[u.id] && !/^\d+(\.\d{1,2})?$/.test(amounts[u.id]))
  const cut = action === 'deduct'
  const m = useIssueMutation(() => post(`/mat-issues/${i.id}/decide`, { action, deductions: cut ? deductions : undefined, note: note.trim() || undefined }), cut ? 'Salary cut saved; issue closed' : 'Approved; issue closed', onClose)
  const what = `${i.name} × ${qty(missing)} ${i.unit || ''}`.trim()
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={cut ? `Salary cut: ${what}` : `Approve without a salary cut`}
      description={cut ? `Value about ${inr(value)}. Each amount is recovered from that person’s salary this month and they are notified.` : `${what} from ticket #${i.ticketNo} is accepted as a loss. Nobody’s salary is cut.`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={cut && (!deductions.length || bad)} loading={m.isPending} onClick={() => m.mutate(undefined)}>{cut ? 'Save salary cut & close' : 'Approve & close'}</Button></>}
    >
      <div className="space-y-4">
        {cut && (
          crew.length ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {crew.map((u) => (
                <Field key={u.id} label={`${u.name} (${u.id === i.technicianId?.id ? 'engineer' : 'helper'}) — ₹`}>
                  <Input inputMode="decimal" value={amounts[u.id] ?? ''} onChange={(e) => setAmounts((a) => ({ ...a, [u.id]: e.target.value.replace(/[^0-9.]/g, '') }))} />
                </Field>
              ))}
              <p className="text-xs text-dim sm:col-span-2">Leave an amount empty to skip that person. The cut shows under their advances in HR.</p>
            </div>
          ) : (
            <p className="rounded-xl bg-s2 px-3 py-2 text-[13px] text-dim">Nobody was on this job, so there is no one to recover it from.</p>
          )
        )}
        <Field label="Note"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="min-h-14" /></Field>
      </div>
    </Dialog>
  )
}
