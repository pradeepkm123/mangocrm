import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bell, ChevronDown, ChevronRight } from 'lucide-react'
import { patch, post } from '@/lib/api'
import type { Task } from '@/lib/types'
import { fmtYmd } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { applyServerErrors } from '../shared'
import { ForSelect, WhenFields, nextSlot } from './when'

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

/** New task · "Add to the list" (and editing a to-do): task, notes, date + time with quick chips, for whom (`assignee`: who a new one is for, default me). */
export function TaskForm({ open, onOpenChange, task, date, related, assignee }: { open: boolean; onOpenChange: (o: boolean) => void; task?: Task; date?: string; related?: Related; assignee?: string }) {
  const qc = useQueryClient()
  const me = useAuth((s) => s.profile?.user.id)
  const [more, setMore] = useState(false)
  const def = (): F => {
    const slot = nextSlot(date)
    return {
      title: task?.title || '',
      description: task?.description || '',
      date: task?.date || slot.date,
      time: task ? task.time || '' : slot.time,
      type: task?.type || (related ? 'Follow-up' : 'Task'),
      priority: task?.priority || 'Normal',
      assigneeId: (typeof task?.assigneeId === 'object' ? task?.assigneeId?.id : task?.assigneeId) || (task ? '' : assignee) || me || '',
      recurrence: task?.recurrence || 'none',
    }
  }
  const { register, handleSubmit, reset, setError, watch, setValue, formState: { errors } } = useForm<F>({ resolver: zodResolver(schema), defaultValues: def() })
  useEffect(() => {
    if (open) { reset(def()); setMore(false) }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const m = useMutation({
    mutationFn: (v: F) => {
      const body = { ...v, time: v.time || undefined, description: v.description || undefined, assigneeId: v.assigneeId || undefined }
      return task ? patch<Task>(`/tasks/${task.id}`, body) : post<Task>('/tasks', { ...body, related: related ? { kind: related.kind, id: related.id } : undefined })
    },
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['tasks'] })
      const forOther = (typeof t.assigneeId === 'object' ? t.assigneeId?.id : t.assigneeId) !== me
      toast.success(task ? 'Updated' : forOther ? 'Added to their list' : 'Added — you’ll get a reminder', { description: task ? undefined : `${fmtYmd(t.date)}${t.time ? ` · ${t.time}` : ''}` })
      onOpenChange(false)
    },
    onError: (e) => applyServerErrors(e, setError),
  })
  const submit = handleSubmit((v) => m.mutate(v))
  const [d, t, who] = [watch('date'), watch('time'), watch('assigneeId')]
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={task ? 'Edit to-do' : 'Add to the list'}
      description={related?.label ? `New task · linked to ${related.label}` : task ? undefined : 'New task'}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={m.isPending} onClick={submit}>{task ? 'Save' : <><Bell className="h-4 w-4" /> Save &amp; remind me</>}</Button>
        </>
      }
    >
      <form className="grid gap-4" onSubmit={submit}>
        <Field label="Task" error={errors.title?.message}>
          <Input {...register('title')} autoFocus aria-invalid={!!errors.title} placeholder="e.g. Call Mr. Sharma about the quotation" />
        </Field>
        <Field label="Notes (optional)">
          <Textarea {...register('description')} rows={2} placeholder="Details…" />
        </Field>
        <WhenFields date={d} time={t} dateError={errors.date?.message} onChange={(v) => { setValue('date', v.date, { shouldDirty: true }); setValue('time', v.time, { shouldDirty: true }) }} />
        <ForSelect value={who === me ? '' : who} onChange={(id) => setValue('assigneeId', id || me || '', { shouldDirty: true })} />
        <div>
          <button type="button" onClick={() => setMore(!more)} aria-expanded={more} className="inline-flex items-center gap-1 text-xs font-bold text-dim hover:text-fg">
            {more ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />} Type, priority & repeat
          </button>
          {more && (
            <div className="mt-3 grid grid-cols-3 gap-3">
              <Field label="Type">
                <Select {...register('type')}>{['Task', 'Call', 'Meeting', 'Follow-up'].map((x) => <option key={x}>{x}</option>)}</Select>
              </Field>
              <Field label="Priority">
                <Select {...register('priority')}>{['Low', 'Normal', 'High'].map((x) => <option key={x}>{x}</option>)}</Select>
              </Field>
              <Field label="Repeat">
                <Select {...register('recurrence')}>
                  <option value="none">Does not repeat</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </Select>
              </Field>
            </div>
          )}
        </div>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
