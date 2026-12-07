import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { patch, post } from '@/lib/api'
import type { Task } from '@/lib/types'
import { ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { applyServerErrors, usePeople } from '../shared'

const schema = z.object({
  title: z.string().trim().min(1, 'What needs to be done?').max(300),
  description: z.string().max(4000),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date'),
  time: z.string(),
  type: z.enum(['Task', 'Call', 'Meeting', 'Follow-up']),
  priority: z.enum(['Low', 'Normal', 'High']),
  assigneeId: z.string(),
  recurrence: z.enum(['none', 'daily', 'weekly', 'monthly']),
})
type F = z.infer<typeof schema>
export type Related = { kind: 'lead' | 'customer' | 'service'; id: string; label?: string }

export function TaskForm({ open, onOpenChange, task, date, related }: { open: boolean; onOpenChange: (o: boolean) => void; task?: Task; date?: string; related?: Related }) {
  const qc = useQueryClient()
  const me = useAuth((s) => s.profile?.user.id)
  const can = useCan()
  const { data: people } = usePeople()
  const def = (): F => ({
    title: task?.title || '',
    description: task?.description || '',
    date: task?.date || date || ymd(),
    time: task?.time || '',
    type: task?.type || (related ? 'Follow-up' : 'Task'),
    priority: task?.priority || 'Normal',
    assigneeId: (typeof task?.assigneeId === 'object' ? task?.assigneeId?.id : task?.assigneeId) || me || '',
    recurrence: task?.recurrence || 'none',
  })
  const { register, handleSubmit, reset, setError, formState: { errors } } = useForm<F>({ resolver: zodResolver(schema), defaultValues: def() })
  useEffect(() => {
    if (open) reset(def())
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const m = useMutation({
    mutationFn: (v: F) => {
      const body = { ...v, time: v.time || undefined, description: v.description || undefined, assigneeId: v.assigneeId || undefined }
      return task ? patch<Task>(`/tasks/${task.id}`, body) : post<Task>('/tasks', { ...body, related: related ? { kind: related.kind, id: related.id } : undefined })
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] })
      toast.success(task ? 'Updated' : 'Added to the to-do list')
      onOpenChange(false)
    },
    onError: (e) => applyServerErrors(e, setError),
  })
  const submit = handleSubmit((v) => m.mutate(v))
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={task ? 'Edit to-do' : 'New to-do'}
      description={related?.label ? `Linked to ${related.label}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={m.isPending} onClick={submit}>
            {task ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <form className="grid grid-cols-2 gap-4" onSubmit={submit}>
        <Field label="Title" error={errors.title?.message} className="col-span-2">
          <Input {...register('title')} autoFocus aria-invalid={!!errors.title} placeholder="Call back about the quotation" />
        </Field>
        <Field label="Date" error={errors.date?.message}>
          <Input {...register('date')} type="date" />
        </Field>
        <Field label="Time">
          <Input {...register('time')} type="time" />
        </Field>
        <Field label="Type">
          <Select {...register('type')}>
            {['Task', 'Call', 'Meeting', 'Follow-up'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </Field>
        <Field label="Priority">
          <Select {...register('priority')}>
            {['Low', 'Normal', 'High'].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </Field>
        {can('tasks.assign') && (
          <Field label="For">
            <Select {...register('assigneeId')}>
              {people?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === me ? `${p.name} (me)` : p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Repeat">
          <Select {...register('recurrence')}>
            <option value="none">Does not repeat</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </Select>
        </Field>
        <Field label="Details" className="col-span-2">
          <Textarea {...register('description')} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
