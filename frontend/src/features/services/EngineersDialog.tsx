import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, CalendarOff, ChevronRight, Loader2, Moon, Phone, UserPlus } from 'lucide-react'
import { api, post, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Avatar, Badge, Empty, ErrorState, Skeleton, StatTabs } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useTicketSheet } from './sheet-store'
import { STAGE, type DeskTicket, type Engineer } from './ops'
import { useEngineers } from './use-engineers'

type Group = 'free' | 'busy' | 'away' | 'all'
const STATE_COLOR = { free: '#0f9d8a', busy: 'var(--info)', away: '#8b8a9b' } as const
const GROUPS: { key: Group; label: string; color: string }[] = [
  { key: 'free', label: 'Free now', color: STATE_COLOR.free },
  { key: 'busy', label: 'Busy', color: STATE_COLOR.busy },
  { key: 'away', label: 'Away today', color: STATE_COLOR.away },
  { key: 'all', label: 'All engineers', color: 'var(--accent)' },
]
/** What an open job means for the engineer holding it. */
const JOB_LABEL: Record<string, string> = { Assigned: 'Work not started', 'In Progress': 'On-process', 'Work Pending': 'Work pending' }
const time = (d: string) => new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })

/** Tickets waiting for an engineer (the desk's "Not assigned" list), shared by the count and the picker. */
const useNotAssigned = (enabled: boolean) =>
  useQuery({
    queryKey: ['services', 'list', { tab: 'unassigned', picker: true }],
    queryFn: () => api<Page<DeskTicket>>(`/services${qs({ tab: 'unassigned', limit: 50 })}`),
    placeholderData: keepPreviousData,
    enabled,
  })

/**
 * Service engineers right now: who is free, busy (with their open jobs) or away today, when they
 * checked in, and the last job they finished. "Assign" opens the not-assigned tickets on top; a tap
 * on a ticket gives it to that engineer, with a warning when they already have open jobs.
 */
export function EngineersDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [group, setGroup] = useState<Group>('free')
  const [assignTo, setAssignTo] = useState<Engineer | null>(null)
  const q = useEngineers(open)
  const waiting = useNotAssigned(open)
  const close = (o: boolean) => { onOpenChange(o); if (!o) setAssignTo(null) }
  const c = q.data?.counts
  const rows = (q.data?.engineers || []).filter((e) => group === 'all' || e.state === group)
  const n = waiting.data?.meta.total
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      className="max-w-3xl"
      title="Service engineers"
      description={
        <>
          <b className="text-fg">Free</b> = {q.data?.needsCheckIn ? 'checked in, with ' : ''}no job assigned right now (Assigned / On-process / Pending).{' '}
          {n == null ? null : n > 0 ? (
            <><b className="text-bad">{n} ticket{n === 1 ? '' : 's'} not assigned</b> — tap Assign on a free engineer.</>
          ) : 'Every ticket has an engineer.'}
          {q.data?.attendance === false && ' Check-in times show when attendance is on.'}
        </>
      }
    >
      <StatTabs
        items={GROUPS.map((g) => ({ ...g, value: c?.[g.key] ?? '·' }))}
        active={group}
        onSelect={(k) => setGroup(k as Group)}
      />
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : q.isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}</div>
      ) : !rows.length ? (
        <Empty title={group === 'free' ? 'Nobody is free right now' : group === 'away' ? 'Nobody is away today' : group === 'busy' ? 'Nobody is busy' : 'No service engineers yet'}>
          {group === 'free' ? `Everyone has open jobs or is away${q.data?.needsCheckIn ? ' (on leave, or not checked in)' : ''}. Check the Busy list for the lightest load.` : group === 'all' ? 'People with a technician role appear here.' : null}
        </Empty>
      ) : (
        <ul className="space-y-2.5" aria-label="Engineers">
          {rows.map((e) => (
            <EngineerRow
              key={e.id}
              e={e}
              attendance={q.data?.attendance ?? false}
              onAssign={() => setAssignTo(e)}
              onOpenJob={(id) => { close(false); useTicketSheet.getState().open(id) }}
            />
          ))}
        </ul>
      )}
      <AssignPicker engineer={assignTo} onClose={() => setAssignTo(null)} />
    </Dialog>
  )
}

function EngineerRow({ e, attendance, onAssign, onOpenJob }: { e: Engineer; attendance: boolean; onAssign: () => void; onOpenJob: (id: string) => void }) {
  const state = e.state === 'free'
    ? <Badge tone="ok">Free</Badge>
    : e.state === 'busy'
      ? <Badge tone="info">Busy · {e.jobs.length} job{e.jobs.length === 1 ? '' : 's'}</Badge>
      : <Badge>{!e.leave ? (e.checkOut ? 'Checked out' : 'Not checked in') : e.leave.kind === 'weekoff' ? 'Week-off' : e.leave.half ? `On leave (${e.leave.half} half)` : 'On leave'}</Badge>
  const last = e.lastDone ? `last job done ${fmtDateTime(e.lastDone.at)}` : null
  // Away by leave shows the leave; away for not being at work (attendance on) shows the punches below.
  const presence = e.state === 'away' && e.leave
    ? { icon: <CalendarOff className="h-3.5 w-3.5 text-faint" />, text: [e.leave.kind === 'weekoff' ? 'Week-off today' : 'On leave today', last].filter(Boolean).join(' · ') }
    : !attendance
      ? { icon: null, text: last ? last.charAt(0).toUpperCase() + last.slice(1) : 'No job finished yet' }
      : e.checkIn
        ? {
            icon: <span className={`h-2 w-2 rounded-full ${e.checkOut ? 'bg-faint' : 'bg-ok'}`} />,
            text: `Checked in ${time(e.checkIn)}${e.checkOut ? ` · out ${time(e.checkOut)}` : ''}`,
          }
        : { icon: <Moon className="h-3.5 w-3.5 text-faint" />, text: ['Not checked in yet', last].filter(Boolean).join(' · ') }
  return (
    <li
      className="rounded-2xl border border-line bg-surface p-3.5"
      style={{ borderLeft: `3px solid ${STATE_COLOR[e.state]}` }}
      data-testid="engineer-row"
      data-state={e.state}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Avatar name={e.name} src={e.photoUrl} />
        <div className="min-w-[10rem] flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1"><b>{e.name}</b>{state}</p>
          <p className="flex items-center gap-1.5 text-xs text-dim">{presence.icon}{presence.text}</p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {e.phone && (
            <a href={`tel:${e.phone}`} className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-line text-accent hover:bg-hover" aria-label={`Call ${e.name}`}>
              <Phone className="h-4 w-4" />
            </a>
          )}
          <Button size="sm" variant={e.state === 'free' ? 'primary' : 'secondary'} onClick={onAssign} aria-label={`Assign a ticket to ${e.name}`}>
            <UserPlus className="h-4 w-4" /> Assign
          </Button>
        </div>
      </div>
      {!!e.jobs.length && (
        <div className="mt-2.5 flex flex-wrap gap-1.5 sm:pl-[52px]">
          {e.jobs.map((j) => (
            <button
              key={`${j.id}-${j.role}`}
              type="button"
              disabled={j.open === false}
              onClick={() => onOpenJob(j.id)}
              title={j.role === 'helper' ? (j.partner ? `Helping ${j.partner}` : 'Helper') : j.partner ? `With ${j.partner} (helper)` : undefined}
              aria-label={j.open === false ? `Ticket #${j.ticketNo}` : `Open ticket #${j.ticketNo}`}
              className="inline-flex max-w-full items-center gap-1 rounded-lg bg-s2 px-2 py-1 text-left text-[11.5px] font-bold text-dim enabled:hover:bg-hover enabled:hover:text-fg"
            >
              <span className="text-fg">#{j.ticketNo}</span>
              <span>· {JOB_LABEL[j.status] || j.status}</span>
              {j.role === 'helper' && <span>· helper</span>}
              {j.customer && <span className="truncate">· {j.customer}</span>}
              {j.open !== false && <ChevronRight className="h-3 w-3 shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </li>
  )
}

/** The not-assigned tickets, on top of the engineers: a tap assigns that ticket to the engineer. */
function AssignPicker({ engineer, onClose }: { engineer: Engineer | null; onClose: () => void }) {
  const qc = useQueryClient()
  const q = useNotAssigned(!!engineer)
  const assign = useMutation({
    mutationFn: (t: DeskTicket) => post(`/services/${t.id}/assign`, { technicianId: engineer!.id }),
    onSuccess: (_d, t) => {
      toast.success(`#${t.ticketNo} assigned to ${engineer?.name}`)
      qc.invalidateQueries({ queryKey: ['services'] })
      qc.invalidateQueries({ queryKey: ['service', t.id] })
      onClose()
    },
    onError: (e) => toast.error(errMsg(e)),
  })
  const rows = q.data?.data || []
  return (
    <Dialog
      open={!!engineer}
      onOpenChange={(o) => { if (!o && !assign.isPending) onClose() }}
      className="max-w-xl"
      title="Not assigned tickets"
      description={engineer ? `Assign to ${engineer.name} — tap a ticket.` : undefined}
    >
      {engineer && (
        <div className="space-y-2.5">
          {engineer.jobs.length > 0 && (
            <p className="flex items-start gap-2 rounded-2xl border border-warn/30 bg-warn-d px-3.5 py-2.5 text-[13px] font-bold text-warn" role="status">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {engineer.name} already has {engineer.jobs.length} open job{engineer.jobs.length === 1 ? '' : 's'}.
            </p>
          )}
          {engineer.state === 'away' && (
            <p className="flex items-start gap-2 rounded-2xl border border-bad/30 bg-bad-d px-3.5 py-2.5 text-[13px] font-bold text-bad" role="status">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {engineer.name} {engineer.leave ? 'is away today' : engineer.checkOut ? 'has checked out for today' : 'has not checked in yet'}.
            </p>
          )}
          {q.error ? (
            <ErrorState error={q.error} onRetry={q.refetch} />
          ) : q.isLoading ? (
            <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 rounded-2xl" />)}</div>
          ) : !rows.length ? (
            <Empty title="No tickets waiting">Every ticket has an engineer.</Empty>
          ) : (
            <ul className="space-y-2" aria-label="Not assigned tickets">
              {rows.map((t) => {
                const where = t.address || t.customerId?.city || t.customerId?.address
                const busy = assign.isPending && assign.variables?.id === t.id
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      disabled={assign.isPending}
                      onClick={() => assign.mutate(t)}
                      aria-label={`Assign #${t.ticketNo} to ${engineer.name}`}
                      className="flex w-full items-center gap-3 rounded-2xl border border-line bg-surface p-3 text-left transition hover:border-accent/40 hover:bg-hover disabled:opacity-60"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-1.5 text-[13.5px]">
                          <b>#{t.ticketNo}</b>
                          <b className="truncate">· {t.customerId?.name}</b>
                          {t.kind === 'Job' && <Badge tone="info">Job</Badge>}
                        </span>
                        <span className="block truncate text-xs text-dim">
                          {[t.issueType, where, t.stage === 'new' ? 'New ticket' : STAGE[t.stage].label].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-accent" /> : <ChevronRight className="h-4 w-4 shrink-0 text-faint" />}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </Dialog>
  )
}
