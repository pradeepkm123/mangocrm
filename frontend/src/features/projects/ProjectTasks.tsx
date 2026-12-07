import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { toast } from 'sonner'
import { CalendarDays, Columns3, List, MoreVertical, Pencil, Plus, Trash2 } from 'lucide-react'
import { del, get, patch, post } from '@/lib/api'
import { cn, fmtYmd, ymd } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Avatar, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { applyServerErrors, errMsg } from '../shared'
import { projectKeys, TASK_COLOR, TASK_LABEL, TASK_STATUSES, type Project, type ProjectTask, type TaskStatus } from './api'

const schema = z.object({
  title: z.string().trim().min(1, 'Describe the task').max(200),
  notes: z.string().max(2000),
  assigneeId: z.string(),
  dueDate: z.string(),
  status: z.enum(TASK_STATUSES),
})
type F = z.infer<typeof schema>
const taskForm = (task?: ProjectTask | null): F => ({ title: task?.title || '', notes: task?.notes || '', assigneeId: task?.assigneeId?.id || '', dueDate: task?.dueDate || '', status: task?.status || 'todo' })

function TaskDialog({ open, onOpenChange, project, task, onDelete }: { open: boolean; onOpenChange: (o: boolean) => void; project: Project; task?: ProjectTask | null; onDelete: (t: ProjectTask) => void }) {
  const qc = useQueryClient()
  const { register, handleSubmit, reset, setError, formState: { errors } } = useForm<F>({ resolver: zodResolver(schema), defaultValues: taskForm(task) })
  useEffect(() => {
    if (open) reset(taskForm(task))
  }, [open, task, reset])
  const m = useMutation({
    mutationFn: (v: F) => (task ? patch<ProjectTask>(`/project-tasks/${task.id}`, v) : post<ProjectTask>(`/projects/${project.id}/tasks`, v)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: projectKeys.detail(project.id) })
      toast.success(task ? 'Task updated' : 'Task added')
      onOpenChange(false)
    },
    onError: (e) => applyServerErrors(e, setError),
  })
  const submit = handleSubmit((v) => m.mutate(v))
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={task ? 'Edit task' : 'New task'}
      footer={
        <>
          {task && (
            <Button variant="ghost" className="mr-auto text-bad" onClick={() => onDelete(task)}>
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          )}
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={m.isPending} onClick={submit}>{task ? 'Save' : 'Add task'}</Button>
        </>
      }
    >
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={submit}>
        <Field label="Task" error={errors.title?.message} className="sm:col-span-2">
          <Input {...register('title')} autoFocus placeholder="e.g. Run cabling to the first floor" aria-invalid={!!errors.title} />
        </Field>
        <Field label="Assigned to" hint="People on the project team">
          <Select {...register('assigneeId')}>
            <option value="">Anyone on the team</option>
            {project.members.filter((u) => u.active || u.id === task?.assigneeId?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </Select>
        </Field>
        <Field label="Due date" error={errors.dueDate?.message}>
          <Input {...register('dueDate')} type="date" />
        </Field>
        <Field label="Status">
          <Select {...register('status')}>
            {TASK_STATUSES.map((s) => <option key={s} value={s}>{TASK_LABEL[s]}</option>)}
          </Select>
        </Field>
        <Field label="Notes" error={errors.notes?.message} className="sm:col-span-2">
          <Textarea {...register('notes')} rows={3} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

function Due({ t }: { t: ProjectTask }) {
  if (!t.dueDate) return null
  const late = t.status !== 'done' && t.dueDate < ymd()
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold', late ? 'bg-bad-d text-bad' : 'bg-s2 text-dim')}>
      <CalendarDays className="h-3 w-3" /> {fmtYmd(t.dueDate)}
    </span>
  )
}

function TaskCard({ t, dragging }: { t: ProjectTask; dragging?: boolean }) {
  return (
    <div className={cn('rounded-2xl border border-line bg-surface p-3 shadow-panel', dragging && 'rotate-2 shadow-pop', t.status === 'done' && !dragging && 'opacity-75')}>
      <p className={cn('text-[13.5px] font-bold leading-snug', t.status === 'done' && 'line-through decoration-faint')}>{t.title}</p>
      {t.notes && <p className="mt-1 line-clamp-2 text-xs text-dim">{t.notes}</p>}
      <div className="mt-2 flex items-center gap-2">
        <Due t={t} />
        <span className="flex-1" />
        {t.assigneeId ? (
          <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-dim" title={t.assigneeId.name}>
            <Avatar name={t.assigneeId.name} size="sm" />
          </span>
        ) : (
          <span className="text-[11px] text-faint">Anyone</span>
        )}
      </div>
    </div>
  )
}

function DraggableTask({ t, canMove, onOpen }: { t: ProjectTask; canMove: boolean; onOpen?: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: t.id, data: { t }, disabled: !canMove })
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onClick={onOpen}
      className={cn(canMove && 'cursor-grab touch-none active:cursor-grabbing', onOpen && !canMove && 'cursor-pointer', isDragging && 'opacity-30')}
      aria-roledescription={canMove ? 'Draggable task' : undefined}
      aria-label={`${t.title}, ${TASK_LABEL[t.status]}`}
    >
      <TaskCard t={t} />
    </div>
  )
}

function Column({ status, tasks, canMove, onOpen }: { status: TaskStatus; tasks: ProjectTask[]; canMove: (t: ProjectTask) => boolean; onOpen?: (t: ProjectTask) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: status })
  return (
    <div ref={setNodeRef} className={cn('flex w-[260px] shrink-0 flex-col rounded-[20px] border border-line bg-s2/70 transition sm:w-auto sm:min-w-0 sm:flex-1', isOver && 'border-accent bg-tint')}>
      <div className="flex items-center gap-2 px-3.5 pb-2 pt-3">
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: TASK_COLOR[status] }} />
        <b className="flex-1 text-[13px]">{TASK_LABEL[status]}</b>
        <span className="text-xs font-bold text-dim">{tasks.length}</span>
      </div>
      <div className="flex min-h-24 flex-col gap-2 px-2.5 pb-3">
        {tasks.map((t) => <DraggableTask key={t.id} t={t} canMove={canMove(t)} onOpen={onOpen ? () => onOpen(t) : undefined} />)}
        {!tasks.length && <p className="py-6 text-center text-xs text-faint">No tasks</p>}
      </div>
    </div>
  )
}

/** Project tasks as a Kanban board (drag between columns) or a list. Editors manage tasks; assignees move their own. */
export function ProjectTasks({ project }: { project: Project }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const me = useAuth((s) => s.profile?.user.id)
  const editor = project.can.edit
  const [view, setView] = useState<'board' | 'list'>(() => (localStorage.getItem('project-tasks-view') === 'list' ? 'list' : 'board'))
  const [mine, setMine] = useState(false)
  const [dialog, setDialog] = useState<{ task?: ProjectTask | null } | null>(null)
  const [dragging, setDragging] = useState<ProjectTask | null>(null)
  const key = projectKeys.tasks(project.id)
  const q = useQuery({ queryKey: key, queryFn: () => get<ProjectTask[]>(`/projects/${project.id}/tasks`) })
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor))
  const canMove = (t: ProjectTask) => editor || (!!t.assigneeId && t.assigneeId.id === me)

  const move = useMutation({
    mutationFn: ({ t, status }: { t: ProjectTask; status: TaskStatus }) => patch<ProjectTask>(`/project-tasks/${t.id}`, { status }),
    onMutate: async ({ t, status }) => {
      await qc.cancelQueries({ queryKey: key })
      const prev = qc.getQueryData<ProjectTask[]>(key)
      qc.setQueryData<ProjectTask[]>(key, (old) => old?.map((x) => (x.id === t.id ? { ...x, status, order: Number.MAX_SAFE_INTEGER } : x)))
      return { prev }
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev)
      errMsg(e)
    },
    onSuccess: (_t, v) => v.status === 'done' && toast.success('Task done'),
    onSettled: () => qc.invalidateQueries({ queryKey: projectKeys.detail(project.id) }),
  })
  const remove = useMutation({
    mutationFn: (t: ProjectTask) => del(`/project-tasks/${t.id}`),
    onSuccess: () => { toast.success('Task deleted'); qc.invalidateQueries({ queryKey: projectKeys.detail(project.id) }) },
    onError: errMsg,
  })
  const askDelete = async (t: ProjectTask) => (await confirm({ title: 'Delete this task?', body: t.title, confirm: 'Delete', danger: true })).ok && remove.mutate(t)
  const onEnd = (e: DragEndEvent) => {
    setDragging(null)
    const t = (e.active.data.current as { t: ProjectTask }).t
    const status = e.over?.id as TaskStatus | undefined
    if (status && status !== t.status) move.mutate({ t, status })
  }
  const setViewSaved = (v: 'board' | 'list') => {
    setView(v)
    localStorage.setItem('project-tasks-view', v)
  }

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={4} />
  const tasks = (mine ? q.data.filter((t) => t.assigneeId?.id === me) : q.data).slice().sort((a, b) => a.order - b.order)
  const open = editor ? (t: ProjectTask) => setDialog({ task: t }) : undefined

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented value={view} onChange={setViewSaved} options={[{ value: 'board', label: <><Columns3 className="h-3.5 w-3.5" /> Board</> }, { value: 'list', label: <><List className="h-3.5 w-3.5" /> List</> }]} />
        <Segmented value={mine ? 'mine' : 'all'} onChange={(v) => setMine(v === 'mine')} options={[{ value: 'all', label: 'All tasks' }, { value: 'mine', label: 'Assigned to me' }]} />
        <span className="flex-1" />
        {editor && <Button size="sm" onClick={() => setDialog({})}><Plus className="h-4 w-4" /> Add task</Button>}
      </div>

      {!q.data.length ? (
        <Empty title="No tasks yet" action={editor ? <Button size="sm" onClick={() => setDialog({})}><Plus className="h-4 w-4" /> Add the first task</Button> : undefined}>
          Break the work into steps and assign them to the team.
        </Empty>
      ) : view === 'board' ? (
        <DndContext sensors={sensors} onDragStart={(e) => setDragging((e.active.data.current as { t: ProjectTask }).t)} onDragEnd={onEnd} onDragCancel={() => setDragging(null)}>
          <div className="scrollbar-thin -mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
            {TASK_STATUSES.map((s) => <Column key={s} status={s} tasks={tasks.filter((t) => t.status === s)} canMove={canMove} onOpen={open} />)}
          </div>
          <DragOverlay>{dragging && <TaskCard t={dragging} dragging />}</DragOverlay>
          <p className="mt-1 text-xs text-faint">{editor ? 'Drag cards between columns, or tap a card to edit it.' : 'Drag your own tasks between columns to update them.'}</p>
        </DndContext>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line">
          {tasks.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: TASK_COLOR[t.status] }} />
              <div className="min-w-0 flex-1 basis-48">
                <p className={cn('text-[13.5px] font-bold', t.status === 'done' && 'text-dim line-through decoration-faint')}>{t.title}</p>
                <p className="flex flex-wrap items-center gap-2 text-xs text-dim">
                  {t.assigneeId?.name || 'Anyone'}
                  <Due t={t} />
                  {t.status === 'done' && t.doneBy && <span className="text-faint">Done by {t.doneBy.name}</span>}
                </p>
              </div>
              {canMove(t) ? (
                <Field label={<span className="sr-only">Status of {t.title}</span>} className="[&>label]:mb-0">
                  <Select value={t.status} onChange={(e) => move.mutate({ t, status: e.target.value as TaskStatus })} className="h-9 w-28 text-xs">
                    {TASK_STATUSES.map((s) => <option key={s} value={s}>{TASK_LABEL[s]}</option>)}
                  </Select>
                </Field>
              ) : (
                <span className="text-xs font-bold text-dim">{TASK_LABEL[t.status]}</span>
              )}
              {editor && (
                <Menu>
                  <MenuTrigger asChild>
                    <Button size="icon" variant="ghost" aria-label={`Actions for ${t.title}`}><MoreVertical className="h-4 w-4" /></Button>
                  </MenuTrigger>
                  <MenuContent>
                    <MenuItem onSelect={() => setDialog({ task: t })}><Pencil className="h-4 w-4" /> Edit</MenuItem>
                    <MenuItem danger onSelect={() => askDelete(t)}><Trash2 className="h-4 w-4" /> Delete</MenuItem>
                  </MenuContent>
                </Menu>
              )}
            </li>
          ))}
          {!tasks.length && <li className="px-3 py-6 text-center text-sm text-faint">No tasks assigned to you.</li>}
        </ul>
      )}
      <TaskDialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)} project={project} task={dialog?.task} onDelete={(t) => { setDialog(null); askDelete(t) }} />
    </div>
  )
}
