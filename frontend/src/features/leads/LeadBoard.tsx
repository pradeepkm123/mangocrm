import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { DndContext, DragOverlay, PointerSensor, KeyboardSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { toast } from 'sonner'
import { Phone } from 'lucide-react'
import { post } from '@/lib/api'
import { LEAD_STAGES, STAGE_COLOR, type Lead, type LeadStage } from '@/lib/types'
import { cn, inrShort, fmtYmd, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { useConfirm } from '@/components/ui/dialog'
import { Badge, Avatar } from '@/components/ui/misc'

const PRI = { Hot: 'bad', Warm: 'warn', Cold: 'info' } as const

function Card({ lead, dragging }: { lead: Lead; dragging?: boolean }) {
  const due = lead.followUp && lead.followUp <= ymd() && !lead.stage.startsWith('Closed')
  return (
    <div className={cn('rounded-2xl border border-line bg-surface p-3 shadow-panel', dragging && 'rotate-2 shadow-pop')}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[13.5px]">{[lead.title, lead.firstName, lead.lastName].filter(Boolean).join(' ')}</b>
          <span className="block truncate text-xs text-dim">{lead.company || lead.location || `#${lead.leadNo}`}</span>
        </div>
        <Badge tone={PRI[lead.priority]}>{lead.priority}</Badge>
      </div>
      <div className="mt-2.5 flex items-center gap-2 text-xs">
        <b className="tabular-nums">{inrShort(lead.value)}</b>
        {lead.followUp && <span className={cn('rounded-md px-1.5 py-0.5 font-bold', due ? 'bg-bad-d text-bad' : 'bg-s2 text-dim')}>📅 {fmtYmd(lead.followUp)}</span>}
        <span className="flex-1" />
        {lead.phone && (
          <a href={`tel:${lead.phone}`} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} className="rounded-lg p-1 text-faint hover:bg-hover hover:text-accent" aria-label={`Call ${lead.firstName}`}>
            <Phone className="h-3.5 w-3.5" />
          </a>
        )}
        {lead.assigneeId && <Avatar name={lead.assigneeId.name} size="sm" />}
      </div>
    </div>
  )
}

function Draggable({ lead, disabled }: { lead: Lead; disabled: boolean }) {
  const navigate = useNavigate()
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: lead.id, data: { lead }, disabled })
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} onClick={() => navigate(`/leads/${lead.id}`)} className={cn('cursor-grab touch-none active:cursor-grabbing', isDragging && 'opacity-30')} aria-roledescription="Draggable lead">
      <Card lead={lead} />
    </div>
  )
}

function Column({ stage, leads, canDrag }: { stage: LeadStage; leads: Lead[]; canDrag: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage })
  const total = leads.reduce((a, l) => a + (l.value || 0), 0)
  return (
    <div ref={setNodeRef} className={cn('flex w-[272px] shrink-0 flex-col rounded-[20px] border border-line bg-s2/70 transition', isOver && 'border-accent bg-tint')}>
      <div className="flex items-center gap-2 px-3.5 pb-2 pt-3">
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: STAGE_COLOR[stage] }} />
        <b className="flex-1 truncate text-[13px]">{stage}</b>
        <span className="text-xs font-bold text-dim">{leads.length}</span>
      </div>
      <div className="px-3.5 pb-2 text-[11px] font-bold text-faint">{inrShort(total)}</div>
      <div className="scrollbar-thin flex max-h-[calc(100vh-330px)] min-h-24 flex-col gap-2 overflow-y-auto px-2.5 pb-3">
        {leads.map((l) => (
          <Draggable key={l.id} lead={l} disabled={!canDrag} />
        ))}
        {!leads.length && <p className="py-6 text-center text-xs text-faint">Drop leads here</p>}
      </div>
    </div>
  )
}

/**
 * Kanban pipeline. Moves are applied optimistically to the cache, persisted immediately,
 * and rolled back (with an error toast) if the server rejects them.
 */
export function LeadBoard({ leads, queryKey }: { leads: Lead[]; queryKey: QueryKey }) {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const [active, setActive] = useState<Lead | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor))

  const move = useMutation({
    mutationFn: ({ id, stage, lostReason }: { id: string; stage: LeadStage; lostReason?: string }) => post<Lead>(`/leads/${id}/stage`, { stage, lostReason }),
    onMutate: async ({ id, stage }) => {
      await qc.cancelQueries({ queryKey })
      const prev = qc.getQueryData<{ data: Lead[] }>(queryKey)
      qc.setQueryData<{ data: Lead[] }>(queryKey, (old) => old && { ...old, data: old.data.map((l) => (l.id === id ? { ...l, stage } : l)) })
      return { prev }
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(queryKey, ctx.prev)
      toast.error(`Could not move the lead: ${(e as Error).message}`)
    },
    onSuccess: (_l, v) => toast.success(`Moved to ${v.stage}`),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['leads'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
  })

  const onStart = (e: DragStartEvent) => setActive((e.active.data.current as { lead: Lead }).lead)
  const onEnd = async (e: DragEndEvent) => {
    setActive(null)
    const lead = (e.active.data.current as { lead: Lead }).lead
    const stage = e.over?.id as LeadStage | undefined
    if (!stage || stage === lead.stage) return
    let lostReason: string | undefined
    if (stage === 'Closed Lost') {
      const r = await confirm({ title: `Mark ${lead.firstName} as lost?`, reason: { label: 'Why was this lead lost?', required: true }, confirm: 'Mark lost', danger: true })
      if (!r.ok) return
      lostReason = r.reason
    }
    move.mutate({ id: lead.id, stage, lostReason })
  }

  return (
    <DndContext sensors={sensors} onDragStart={onStart} onDragEnd={onEnd} onDragCancel={() => setActive(null)}>
      <div className="scrollbar-thin -mx-1 flex gap-3 overflow-x-auto px-1 pb-3">
        {LEAD_STAGES.map((s) => (
          <Column key={s} stage={s} leads={leads.filter((l) => l.stage === s)} canDrag={can('leads.edit')} />
        ))}
      </div>
      <DragOverlay>{active && <Card lead={active} dragging />}</DragOverlay>
    </DndContext>
  )
}
