import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { patch, post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { useServerErrors } from '../hr/ui'
import { AudiencePicker } from './AudiencePicker'
import { FilePicker } from './FilePicker'
import type { AudienceInput, ManageEvent } from './types'
import { PICTURE_FILES, REMINDER_CHOICES, EVERYONE, audienceInputOf, eventToldText, fromInput, nowInput, reminderLabel, toInput, useReturnFocus } from './util'

type When = 'draft' | 'now' | 'later'


const sameList = (a: number[], b: number[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join()
const sameAudience = (a: AudienceInput, b: AudienceInput) =>
  a.mode === b.mode && (a.mode === 'all' || [...(a.mode === 'branches' ? a.branchIds : a.userIds)].sort().join() === [...(b.mode === 'branches' ? b.branchIds : b.userIds)].sort().join())

/** Set up or change an event (HR and the Super Admin): when, where, who is invited, the invitation picture and the reminders. */
export function EventForm({ event: edit, onClose, onSaved }: { event: ManageEvent | null; onClose: () => void; onSaved: (e: ManageEvent) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const { errors, onError, clear } = useServerErrors()
  const firstReminders = edit ? edit.reminders.map((r) => r.minutes) : [1440]
  const [f, setF] = useState({
    name: edit?.name || '',
    description: edit?.description || '',
    place: edit?.place || '',
    startsAt: toInput(edit?.startsAt),
    endsAt: toInput(edit?.endsAt),
  })
  const [audience, setAudience] = useState<AudienceInput>(() => (edit ? audienceInputOf(edit.audience) : EVERYONE))
  const [image, setImage] = useState<FileRef[]>(edit?.image ? [edit.image] : [])
  const [reminders, setReminders] = useState<number[]>(firstReminders)
  const [when, setWhen] = useState<When>('draft')
  const [at, setAt] = useState('')
  const [uploading, setUploading] = useState(false)
  const [local, setLocal] = useState<Record<string, string>>({})
  const dropLocal = (k: string) => setLocal((l) => { if (!l[k]) return l; const n = { ...l }; delete n[k]; return n })
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setF((x) => ({ ...x, [k]: v }))
    dropLocal(k)
  }
  const choices = [...new Set([...REMINDER_CHOICES.map((r) => r.minutes), ...firstReminders])].sort((a, b) => a - b)

  const save = useMutation({
    mutationFn: () => {
      const starts = fromInput(f.startsAt)
      const ends = fromInput(f.endsAt)
      if (!edit) {
        return post<ManageEvent>('/hrms/events', {
          name: f.name.trim(), description: f.description.trim(), place: f.place.trim(), startsAt: starts, ...(ends ? { endsAt: ends } : {}),
          audience, imageFileId: image[0]?.id ?? null, remindMinutes: reminders,
          publish: when, ...(when === 'later' ? { publishAt: fromInput(at) } : {}),
        })
      }
      // Only what changed is sent: moving the time or the reminders of a live event tells people, and rebuilds the reminders.
      const body: Record<string, unknown> = {}
      if (f.name.trim() !== edit.name) body.name = f.name.trim()
      if (f.description.trim() !== edit.description) body.description = f.description.trim()
      if (f.place.trim() !== edit.place) body.place = f.place.trim()
      if (f.startsAt !== toInput(edit.startsAt)) body.startsAt = starts
      if (f.endsAt !== toInput(edit.endsAt)) body.endsAt = ends
      if (!sameAudience(audience, audienceInputOf(edit.audience))) body.audience = audience
      if ((image[0]?.id ?? null) !== (edit.image?.id ?? null)) body.imageFileId = image[0]?.id ?? null
      if (!sameList(reminders, firstReminders)) body.remindMinutes = reminders
      return patch<ManageEvent>(`/hrms/events/${edit.id}`, body)
    },
    onSuccess: (saved) => {
      const said = edit ? 'Saved your changes' : when === 'now' ? 'Published' : when === 'later' ? 'Invitations scheduled' : 'Saved as a draft'
      toast.success(eventToldText(said, saved.told))
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onSaved(saved)
    },
    onError,
  })

  const submit = () => {
    const bad: Record<string, string> = {}
    const starts = fromInput(f.startsAt)
    const ends = fromInput(f.endsAt)
    if (f.name.trim().length < 3) bad.name = 'Name the event'
    if (!starts) bad.startsAt = 'Choose when it starts'
    else if (new Date(starts).getTime() <= Date.now() && (!edit || f.startsAt !== toInput(edit.startsAt))) bad.startsAt = 'Choose a start time in the future'
    if (f.endsAt && !ends) bad.endsAt = 'Choose when it ends'
    else if (starts && ends && new Date(ends).getTime() <= new Date(starts).getTime()) bad.endsAt = 'The end must be after the start'
    if (!edit && when === 'later') {
      const t = fromInput(at)
      if (!t) bad.publishAt = 'Choose the time to send the invitations'
      else if (new Date(t).getTime() <= Date.now()) bad.publishAt = 'Choose a time in the future, or publish the event now'
      else if (starts && new Date(t).getTime() >= new Date(starts).getTime()) bad.publishAt = 'The invitations must go out before the event starts'
    }
    setLocal(bad)
    clear()
    if (!Object.keys(bad).length) save.mutate()
  }
  const err = (k: string) => local[k] || errors[k]
  const label = edit ? 'Save changes' : when === 'now' ? 'Publish and invite' : when === 'later' ? 'Schedule the invitations' : 'Save draft'
  const toggleReminder = (m: number, on: boolean) => setReminders((r) => (on ? [...r, m] : r.filter((x) => x !== m)))

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-2xl"
      title={edit ? 'Edit event' : 'New event'}
      description={edit?.status === 'published' ? 'It is live: moving the time or the place tells the people invited.' : 'Invite everyone, some branches or chosen people.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="event-form" type="submit" loading={save.isPending} disabled={uploading}>{uploading ? 'Uploading the picture…' : label}</Button>
        </>
      }
    >
      <form id="event-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Field label="Event name" error={err('name')}>
          <Input value={f.name} onChange={(e) => set('name', e.target.value)} maxLength={150} placeholder="e.g. Team lunch at the Head Office" autoFocus />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Starts (India time)" error={err('startsAt')}>
            <Input type="datetime-local" value={f.startsAt} min={edit ? undefined : nowInput()} onChange={(e) => set('startsAt', e.target.value)} />
          </Field>
          <Field label="Ends (optional)" error={err('endsAt')} hint="Without an end the event runs to the end of its day.">
            <Input type="datetime-local" value={f.endsAt} min={f.startsAt || undefined} onChange={(e) => set('endsAt', e.target.value)} />
          </Field>
        </div>
        <Field label="Place" error={err('place')}>
          <Input value={f.place} onChange={(e) => set('place', e.target.value)} maxLength={200} placeholder="e.g. Head Office terrace, Anna Salai" />
        </Field>
        <Field label="Description" error={err('description')} hint={`${f.description.length}/8000`}>
          <Textarea rows={4} value={f.description} onChange={(e) => set('description', e.target.value)} maxLength={8000} />
        </Field>
        <Field label="Invitation picture (optional)" error={err('imageFileId')}>
          <FilePicker label="Choose the invitation picture" purpose="news.event" value={image} onChange={setImage} kinds={PICTURE_FILES} max={1} onBusy={setUploading} />
        </Field>
        <AudiencePicker value={audience} onChange={setAudience} error={err('audience')} />
        <Field label="Reminders" error={err('remindMinutes')} hint="Sent to the people who have not said they are not coming. Up to three.">
          <ul className="grid gap-1.5 sm:grid-cols-2" aria-label="Reminders">
            {choices.map((m) => (
              <li key={m}>
                <Checkbox
                  className="w-full py-1.5"
                  checked={reminders.includes(m)}
                  onChange={(on) => (on && reminders.length >= 3 ? toast.error('Up to three reminders') : toggleReminder(m, on))}
                  label={reminderLabel(m)}
                />
              </li>
            ))}
          </ul>
        </Field>
        {!edit && (
          <Field label="When should the invitations go out?" error={err('publish')}>
            <Segmented
              label="When the invitations go out"
              value={when}
              onChange={(v) => { setWhen(v); if (v === 'later' && !at) setAt(nowInput()) }}
              options={[{ value: 'draft', label: 'Save as a draft' }, { value: 'now', label: 'Publish now' }, { value: 'later', label: 'Schedule' }]}
            />
            {when === 'now' && <p className="mt-1.5 text-xs text-faint">Everyone invited is told in the app straight away.</p>}
            {when === 'draft' && <p className="mt-1.5 text-xs text-faint">Nobody sees a draft. Send the invitations from its page when it is ready.</p>}
            {when === 'later' && (
              <div className="mt-2">
                <Field label="Send the invitations at (India time)" error={err('publishAt')}>
                  <Input type="datetime-local" value={at} min={nowInput()} onChange={(e) => { setAt(e.target.value); dropLocal('publishAt') }} className="sm:max-w-64" />
                </Field>
              </div>
            )}
          </Field>
        )}
      </form>
    </Dialog>
  )
}
