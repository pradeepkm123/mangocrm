import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, FileText, RefreshCw, Star } from 'lucide-react'
import { api, get } from '@/lib/api'
import { fmtDate, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { RenewDialog } from './RenewDialog'
import { KIND_LABEL, fmtDay, monthsLabel, type PlanOverview } from './plan'

/** Plan & billing: what is on, until when, prices, renewals and subscription invoices. */
export default function PlanPage() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [params, setParams] = useSearchParams()
  const [renew, setRenew] = useState(false)
  const { data, error, refetch, isLoading } = useQuery({ queryKey: ['plan'], queryFn: () => get<PlanOverview>('/subscription') })
  useEffect(() => {
    if (data && params.get('renew')) { setRenew(true); setParams({}, { replace: true }) }
  }, [data, params, setParams])
  const cancel = useMutation({
    mutationFn: (id: string) => api(`/subscription/request/${id}`, { method: 'DELETE' }),
    onSuccess: () => { toast.success('Request cancelled'); qc.invalidateQueries({ queryKey: ['plan'] }) },
    onError: errMsg,
  })

  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !data) return <SkeletonRows />
  const e = data.entitlement
  const p = data.pricing
  const ended = e.expired
  const r = data.request

  return (
    <div className="page-in">
      <PageHeader
        kicker="Organization"
        title="Plan & billing"
        subtitle={`${data.users} of ${e.seats} users`}
        actions={<Button onClick={() => setRenew(true)}>{e.kind === 'paid' ? <><RefreshCw className="h-4 w-4" /> Renew / add users</> : <><Star className="h-4 w-4" /> Choose plan</>}</Button>}
      />
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Panel
          title={<>{KIND_LABEL[e.kind]}{e.kind === 'none' && data.planName ? ` · ${data.planName}` : ''}</>}
          actions={e.until ? <Badge tone={ended ? 'bad' : e.kind === 'trial' ? 'warn' : 'ok'}>{ended ? 'Ended' : e.kind === 'trial' ? 'Trial till' : 'Paid till'} {fmtDay(e.until)}</Badge> : e.kind === 'none' ? <Badge tone="ok">No end date</Badge> : null}
        >
          {ended ? (
            <p className="mb-3 text-[13.5px]"><b className="text-bad">{e.was === 'paid' ? 'Your plan has ended.' : 'Your free trial has ended.'}</b> Only the free plan is on: attendance for up to {e.seats} users. Your data is safe — renew to switch everything back on.</p>
          ) : e.kind === 'trial' ? (
            <p className="mb-3 text-[13.5px]">Everything is on during the trial{e.daysLeft != null ? <> · <b>{e.daysLeft ? `${e.daysLeft} day${e.daysLeft === 1 ? '' : 's'} left` : 'last day today'}</b></> : ''}.</p>
          ) : e.daysLeft != null && e.daysLeft <= 7 ? (
            <p className="mb-3 text-[13.5px]"><b className="text-warn">{e.daysLeft ? `Ends in ${e.daysLeft} day${e.daysLeft === 1 ? '' : 's'}` : 'Ends today'}.</b> Renew so your team keeps working without a break.</p>
          ) : null}
          <ul className="grid gap-2 sm:grid-cols-2">
            {data.modules.map((m) => {
              const on = e.modules.includes(m.key)
              return (
                <li key={m.key} className={`flex items-start gap-2 rounded-xl border px-3 py-2 ${on ? 'border-accent/40 bg-tint' : 'border-line opacity-60'}`}>
                  <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full ${on ? 'bg-accent text-white' : 'bg-s2'}`}>{on && <Check className="h-3 w-3" />}</span>
                  <span className="min-w-0"><b className="block text-[13px]">{m.label}</b><small className="text-xs text-dim">{m.detail}</small></span>
                </li>
              )
            })}
          </ul>
        </Panel>

        <div className="grid content-start gap-4">
          {r && (
            <Panel title="Renewal requested" actions={<Badge tone="warn">Waiting</Badge>}>
              <p className="text-[13.5px]"><b>{r.label}</b> · {r.seats} users · {monthsLabel(r.months)}{r.quote ? ` · ${inr(r.quote.total)}` : ''}</p>
              <p className="mt-1 text-xs text-faint">Sent {fmtDate(r.createdAt)}. The platform owner switches the plan on once payment is received.</p>
              <Button variant="ghost" size="sm" className="mt-2" loading={cancel.isPending} onClick={async () => (await confirm({ title: 'Cancel this request?', confirm: 'Cancel request' })).ok && cancel.mutate(r.id)}>Cancel request</Button>
            </Panel>
          )}
          <Panel title="Prices">
            {p.set ? (
              <ul className="grid gap-1.5 text-[13.5px]">
                <li className="flex justify-between gap-2"><span>Whole CRM</span><b>{inr(p.wholeCrm)} <small className="font-normal text-faint">/ user / month</small></b></li>
                <li className="flex justify-between gap-2"><span>Each module</span><b>{inr(p.perModule)} <small className="font-normal text-faint">/ user / month</small></b></li>
                {p.attendance > 0 && <li className="flex justify-between gap-2"><span>Attendance & payroll</span><b>{inr(p.attendance)} <small className="font-normal text-faint">/ user / month</small></b></li>}
                <li className="text-xs text-faint">GST {p.gstRate}% extra. After a trial or plan ends, attendance stays free for up to {p.freeUsers} users.</li>
              </ul>
            ) : (
              <p className="text-[13.5px] text-dim">Prices are not set up yet. Send a renewal request and the platform owner will confirm the amount.</p>
            )}
            {!data.online && <p className="mt-3 text-xs text-faint">Online payment is not set up on this server, so renewals go to the platform owner as a request.</p>}
          </Panel>
        </div>
      </div>

      <Panel title="Invoices" className="mt-4">
        {!data.payments.length ? (
          <Empty title="No invoices yet" icon={<FileText className="h-6 w-6" />}>Invoices for plan payments appear here.</Empty>
        ) : (
          <ul className="divide-y divide-line">
            {data.payments.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <b className="text-[13.5px]">{x.invoiceNo}</b>
                  <small className="block text-xs text-dim">{fmtDate(x.paidAt)} · {x.label} · {x.seats} users · {monthsLabel(x.months)} · till {fmtDay(x.paidUntil)}</small>
                </div>
                <b className="tabular-nums">{inr(x.quote?.total)}</b>
                <Link to={`/plan/invoices/${x.id}`} className="rounded-lg border border-line px-3 py-1.5 text-xs font-bold hover:bg-hover">View</Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <RenewDialog open={renew} onOpenChange={setRenew} data={data} />
    </div>
  )
}
