import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckCheck, Clock, HandCoins, IndianRupee, Wallet } from 'lucide-react'
import { get, post } from '@/lib/api'
import { ago, fmtDateTime, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Avatar, Badge, Empty, ErrorState, Panel, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../shared'

type Overview = {
  collectors: { userId: string; name: string; phone?: string; amount: number; cash: number; count: number; oldest: string }[]
  items: { id: string; userId: string; collector?: string; amount: number; mode: string; reference?: string; ticketNo: number; serviceId: string; open?: boolean; customer?: string; receivedAt: string }[]
  today: { total: number; count: number }
  month: { total: number; count: number }
  awaiting: { serviceId: string; ticketNo: number; customer?: string; phone?: string; technician?: string; due: number; since: string; billed: boolean; open?: boolean }[]
  awaitingTotal: number
}

function Stat({ icon, label, value, sub }: { icon: ReactNode; label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-panel border border-card-line bg-surface p-4 shadow-panel">
      <p className="flex items-center gap-2 text-xs font-bold text-dim"><span className="grid h-7 w-7 place-items-center rounded-lg bg-tint text-accent">{icon}</span>{label}</p>
      <p className="mt-2 text-[22px] font-extrabold leading-none tabular-nums">{value}</p>
      {sub && <p className="mt-1 text-xs text-faint">{sub}</p>}
    </div>
  )
}

/** Service collections: money technicians collected on site until accounts confirm it, and tickets awaiting payment. */
export function CollectionsPanel() {
  const can = useCan()
  const qc = useQueryClient()
  const { data, error, refetch } = useQuery({ queryKey: ['collections'], queryFn: () => get<Overview>('/collections'), refetchInterval: 60_000 })
  const confirm = useMutation({
    mutationFn: (ids: string[]) => post<{ confirmed: number; total: number }>('/collections/confirm', { ids }),
    onSuccess: (r) => { toast.success(`Hand-over of ${inr(r.total)} confirmed`); qc.invalidateQueries({ queryKey: ['collections'] }); qc.invalidateQueries({ queryKey: ['services'] }) },
    onError: errMsg,
  })
  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return <div className="grid gap-3 sm:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div>
  const withTech = data.collectors.reduce((a, c) => a + c.amount, 0)
  // Accounts roles see the money without the service desk: the job number is then a plain number.
  const job = (id: string, no: number, open?: boolean) => (can('services.view') && open !== false ? <Link className="font-bold text-accent" to={`/services/${id}`}>#{no}</Link> : <b>#{no}</b>)
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat icon={<HandCoins className="h-4 w-4" />} label="Collected on site today" value={inr(data.today.total)} sub={`${data.today.count} collection(s)`} />
        <Stat icon={<IndianRupee className="h-4 w-4" />} label="Service payments this month" value={inr(data.month.total)} sub={`${data.month.count} payment(s)`} />
        <Stat icon={<Wallet className="h-4 w-4" />} label="With technicians" value={inr(withTech)} sub={`${data.items.length} not yet handed over`} />
        <Stat icon={<Clock className="h-4 w-4" />} label="Awaiting payment" value={inr(data.awaitingTotal)} sub={`${data.awaiting.length} ticket(s)`} />
      </div>

      <Panel title="Pending hand-over by technician">
        {!data.collectors.length ? (
          <Empty title="Nothing pending" icon={<CheckCheck className="h-6 w-6" />}>Every on-site collection has been handed over to accounts.</Empty>
        ) : (
          <div className="space-y-4">
            {data.collectors.map((c) => {
              const items = data.items.filter((i) => i.userId === c.userId)
              return (
                <section key={c.userId} className="rounded-2xl border border-line">
                  <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
                    <Avatar name={c.name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <b className="block truncate text-[13.5px]">{c.name}</b>
                      <span className="text-xs text-dim">{c.count} collection(s){c.cash ? ` · cash ${inr(c.cash)}` : ''} · oldest {ago(c.oldest)}</span>
                    </div>
                    <b className="text-lg tabular-nums">{inr(c.amount)}</b>
                    {can('payments.create') && <Button size="sm" loading={confirm.isPending && confirm.variables?.length === items.length && confirm.variables?.[0] === items[0]?.id} onClick={() => confirm.mutate(items.map((i) => i.id))}>Confirm all</Button>}
                  </header>
                  <ul className="divide-y divide-line">
                    {items.map((i) => (
                      <li key={i.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-[13px]">
                        <Badge>{i.mode}</Badge>
                        <span className="min-w-0 flex-1 truncate">{job(i.serviceId, i.ticketNo, i.open)} {i.customer}<span className="text-xs text-faint"> · {fmtDateTime(i.receivedAt)}{i.reference ? ` · ${i.reference}` : ''}</span></span>
                        <b className="tabular-nums">{inr(i.amount)}</b>
                        {can('payments.create') && <Button size="sm" variant="ghost" loading={confirm.isPending && confirm.variables?.length === 1 && confirm.variables[0] === i.id} onClick={() => confirm.mutate([i.id])}>Confirm</Button>}
                      </li>
                    ))}
                  </ul>
                </section>
              )
            })}
          </div>
        )}
      </Panel>

      <Panel title="Tickets awaiting payment">
        {!data.awaiting.length ? <Empty title="No dues on finished work" /> : (
          <ul className="divide-y divide-line text-[13px]">
            {data.awaiting.map((a) => (
              <li key={a.serviceId} className="flex flex-wrap items-center gap-2 py-2">
                <span className="min-w-0 flex-1 truncate">{job(a.serviceId, a.ticketNo, a.open)} {a.customer}<span className="text-xs text-dim"> · {a.technician || 'no technician'} · done {ago(a.since)}</span>{a.billed && <Badge className="ml-1.5" tone="info">Invoiced</Badge>}</span>
                <b className="tabular-nums text-bad">{inr(a.due)}</b>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}
