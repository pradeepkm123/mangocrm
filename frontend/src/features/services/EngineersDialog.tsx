import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, ArrowLeft, ChevronRight, Phone, UserPlus } from 'lucide-react'
import { api, post, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { ago, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Segmented } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useTicketSheet } from './sheet-store'
import { STAGE, type DeskTicket, type Engineer } from './ops'
import { useEngineers } from './use-engineers'

type Group = 'free' | 'busy' | 'away' | 'all'
const STATUS_LABEL: Record<string, string> = { Assigned: 'Assigned', 'In Progress': 'On-process', 'Work Pending': 'Pending' }
const time = (d: string) => new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })

/**
 * Service engineers right now: who is free, busy (with their open jobs) or away today, when they
 * checked in, and the last job they finished. "Assign" picks one of the not-assigned tickets for
 * that engineer, with a warning when they already have open jobs.
 */
export function EngineersDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [group, setGroup] = useState<Group>('free')
  const [assignTo, setAssignTo] = useState<Engineer | null>(null)
  const q = useEngineers(open)
  const close = (o: boolean) => { onOpenChange(o); if (!o) setAssignTo(null) }
  const c = q.data?.counts
  const rows = (q.data?.engineers || []).filter((e) => group === 'all' || e.state === group)
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      className="max-w-2xl"
      title={assignTo ? `Assign to ${assignTo.name}` : 'Service engineers'}
      description={assignTo ? 'Not assigned tickets' : q.data?.attendance === false ? 'Free and busy right now. Turn on attendance to see check-in times.' : 'Who is free right now, who is busy and who is away today.'}
    >
      {assignTo ? (
        <AssignPicker engineer={assignTo} onBack={() => setAssignTo(null)} onDone={() => setAssignTo(null)} />
      ) : (
        <>
          <Segmented<Group>
            className="mb-4 flex w-full flex-wrap [&>button]:flex-1"
            value={group}
            onChange={setGroup}
            options={[
              { value: 'free', label: <>Free now <b className="tabular-nums">{c?.free ?? '·'}</b></> },
              { value: 'busy', label: <>Busy <b className="tabular-nums">{c?.busy ?? '·'}</b></> },
              { value: 'away', label: <>Away today <b className="tabular-nums">{c?.away ?? '·'}</b></> },
              { value: 'all', label: <>All engineers <b className="tabular-nums">{c?.all ?? '·'}</b></> },
            ]}
          />
          {q.error ? (
            <ErrorState error={q.error} onRetry={q.refetch} />
          ) : q.isLoading ? (
            <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}</div>
          ) : !rows.length ? (
            <Empty title={group === 'free' ? 'Nobody is free right now' : group === 'away' ? 'Nobody is away today' : group === 'busy' ? 'Nobody is busy' : 'No service engineers yet'}>
              {group === 'free' ? 'Everyone has open jobs or is away. Check the Busy list for the lightest load.' : group === 'all' ? 'People with a technician role appear here.' : null}
            </Empty>
          ) : (
            <ul className="space-y-2.5" aria-label="Engineers">
              {rows.map((e) => <EngineerRow key={e.id} e={e} attendance={q.data?.attendance ?? false} onAssign={() => setAssignTo(e)} onOpenJob={(id) => { close(false); useTicketSheet.getState().open(id) }} />)}
            </ul>
          )}
        </>
      )}
    </Dialog>
  )
}

function EngineerRow({ e, attendance, onAssign, onOpenJob }: { e: Engineer; attendance: boolean; onAssign: () => void; onOpenJob: (id: string) => void }) {
  const state = e.state === 'free'
    ? <Badge tone="ok">Free</Badge>
    : e.state === 'busy'
      ? <Badge tone="warn">Busy · {e.jobs.length} job{e.jobs.length === 1 ? '' : 's'}</Badge>
      : <Badge>{e.leave?.kind === 'weekoff' ? 'Week-off' : e.leave?.half ? `On leave (${e.leave.half} half)` : 'On leave'}</Badge>
  const last = e.lastDone ? `last job done ${ago(e.lastDone.at)} (#${e.lastDone.ticketNo})` : 'no job finished yet'
  const presence = !attendance
    ? last.charAt(0).toUpperCase() + last.slice(1)
    : e.checkIn
      ? `Checked in ${time(e.checkIn)}${e.checkOut ? ` · out ${time(e.checkOut)}` : ''}`
      : e.state === 'away' ? last.charAt(0).toUpperCase() + last.slice(1) : `Not checked in yet · ${last}`
  return (
    <li className="rounded-2xl border border-line bg-surface p-3.5" data-testid="engineer-row" data-state={e.state}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Avatar name={e.name} />
        <div className="min-w-[10rem] flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1"><b>{e.name}</b>{state}</p>
          <p className="text-xs text-dim">{presence}</p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {e.phone && (
            <a href={`tel:${e.phone}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-line text-accent hover:bg-hover" aria-label={`Call ${e.name}`}>
              <Phone className="h-4 w-4" />
            </a>
          )}
          <Button size="sm" variant={e.state === 'free' ? 'primary' : 'secondary'} onClick={onAssign}><UserPlus className="h-4 w-4" /> Assign</Button>
        </div>
      </div>
      {!!e.jobs.length && (
        <div className="mt-2.5 flex flex-wrap gap-1.5 sm:pl-[52px]">
          {e.jobs.map((j) => (
            <button
              key={`${j.id}-${j.role}`}
              type="button"
              onClick={() => onOpenJob(j.id)}
              className="inline-flex max-w-full items-center gap-1 rounded-lg bg-s2 px-2 py-1 text-left text-[11.5px] font-bold text-dim hover:bg-hover hover:text-fg"
            >
              <span className="text-fg">#{j.ticketNo}</span>
              <span>· {STATUS_LABEL[j.status] || j.status}</span>
              {j.role === 'helper' ? <span>· helping {j.partner || ''}</span> : j.partner ? <span>· with {j.partner}</span> : null}
              {j.customer && <span className="truncate">· {j.customer}</span>}
              <ChevronRight className="h-3 w-3 shrink-0" />
            </button>
          ))}
        </div>
      )}
    </li>
  )
}

function AssignPicker({ engineer, onBack, onDone }: { engineer: Engineer; onBack: () => void; onDone: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({
    queryKey: ['services', 'list', { tab: 'unassigned', picker: true }],
    queryFn: () => api<Page<DeskTicket>>(`/services${qs({ tab: 'unassigned', limit: 50 })}`),
    placeholderData: keepPreviousData,
  })
  const assign = useMutation({
    mutationFn: (id: string) => post(`/services/${id}/assign`, { technicianId: engineer.id }),
    onSuccess: (_d, id) => {
      const t = q.data?.data.find((x) => x.id === id)
      toast.success(`#${t?.ticketNo ?? ''} assigned to ${engineer.name}`)
      qc.invalidateQueries({ queryKey: ['services'] })
      qc.invalidateQueries({ queryKey: ['service', id] })
      onDone()
    },
    onError: (e) => toast.error(errMsg(e)),
  })
  const rows = q.data?.data || []
  return (
    <div className="space-y-3">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-xs font-bold text-accent hover:underline"><ArrowLeft className="h-3.5 w-3.5" /> All engineers</button>
      {engineer.jobs.length > 0 && (
        <p className="flex items-start gap-2 rounded-2xl border border-warn/30 bg-warn-d px-3.5 py-2.5 text-[13px] text-warn" role="status">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {engineer.name} already has {engineer.jobs.length} open job{engineer.jobs.length === 1 ? '' : 's'}.
        </p>
      )}
      {engineer.state === 'away' && (
        <p className="flex items-start gap-2 rounded-2xl border border-bad/30 bg-bad-d px-3.5 py-2.5 text-[13px] text-bad" role="status">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {engineer.name} is away today.
        </p>
      )}
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : q.isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 rounded-2xl" />)}</div>
      ) : !rows.length ? (
        <Empty title="No tickets waiting">Every ticket has a technician.</Empty>
      ) : (
        <ul className="space-y-2" aria-label="Not assigned tickets">
          {rows.map((t) => (
            <li key={t.id} className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-3">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2 text-[13.5px]"><b>#{t.ticketNo}</b><b className="truncate">{t.customerId?.name}</b>{t.kind === 'Job' && <Badge tone="info">Job</Badge>}</p>
                <p className="truncate text-xs text-dim">{[t.issueType, t.description].filter(Boolean).join(' · ') || STAGE[t.stage].label}</p>
                <p className="text-[11px] text-faint">Opened {fmtDateTime(t.createdAt)}{t.scheduledAt ? ` · visit ${fmtDateTime(t.scheduledAt)}` : ''}</p>
              </div>
              <Button size="sm" loading={assign.isPending && assign.variables === t.id} disabled={assign.isPending} onClick={() => assign.mutate(t.id)}>Assign</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
