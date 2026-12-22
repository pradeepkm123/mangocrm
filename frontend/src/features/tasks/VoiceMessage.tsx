import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bell, Trash2 } from 'lucide-react'
import { api, post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { fmtYmd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/form'
import { VoiceRecorder } from '@/components/media'
import { errMsg } from '../shared'
import { ForSelect, WhenFields, nextSlot } from './when'

/**
 * Voice message · Record & schedule. Records up to 5 minutes, then saves a to-do carrying the
 * recording for me or (with "send voice messages & tasks to other staff") someone else. The reminder
 * job delivers it as an in-app notification at the chosen date and time; it plays in the to-do list.
 * `date` (the day picked on the To-do page) is the default day when it is in the future.
 */
export function VoiceMessage({ open, onOpenChange, date, assignee }: { open: boolean; onOpenChange: (o: boolean) => void; date?: string; assignee?: string }) {
  const qc = useQueryClient()
  const [clip, setClip] = useState<{ file: FileRef; seconds: number } | null>(null)
  const [title, setTitle] = useState('')
  const [when, setWhen] = useState(nextSlot(date))
  const [forId, setFor] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setClip(null); setTitle(''); setWhen(nextSlot(date)); setFor(assignee || '')
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  // A recording that is thrown away (re-recorded or dialog closed without saving) is deleted again.
  const discard = (f?: FileRef | null) => { if (f) api(`/files/${f.id}`, { method: 'DELETE' }).catch(() => undefined) }
  const close = (o: boolean) => { if (!o && clip && !busy) discard(clip.file); onOpenChange(o) }

  const save = async () => {
    if (!clip) return
    setBusy(true)
    try {
      await post('/tasks', { title: title.trim() || 'Voice message', date: when.date, time: when.time || undefined, type: 'Task', priority: 'Normal', assigneeId: forId || undefined, voiceFileId: clip.file.id, voiceSeconds: clip.seconds })
      qc.invalidateQueries({ queryKey: ['tasks'] })
      toast.success(forId ? 'Voice message scheduled' : 'Voice reminder saved', { description: `Delivered ${fmtYmd(when.date)}${when.time ? ` at ${when.time}` : ''}` })
      setClip(null)
      onOpenChange(false)
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title="Record & schedule"
      description="Voice message"
      footer={<Button className="w-full" loading={busy} disabled={!clip} onClick={save}><Bell className="h-4 w-4" /> Save voice message</Button>}
    >
      <div className="grid gap-4">
        <div className="rounded-2xl bg-s2 p-5">
          {clip ? (
            <div className="grid gap-3">
              <audio controls src={clip.file.url} className="w-full" aria-label="Your recording" />
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-dim">
                <span>{Math.floor(clip.seconds / 60)}:{String(clip.seconds % 60).padStart(2, '0')} recorded</span>
                <Button size="sm" variant="ghost" onClick={() => { discard(clip.file); setClip(null) }}><Trash2 className="h-4 w-4" /> Record again</Button>
              </div>
            </div>
          ) : (
            <VoiceRecorder purpose="task.voice" maxSeconds={300} hero={{ title: 'Tap to record', hint: 'Speak your message — up to 5 minutes' }} onRecorded={(file, { seconds }) => setClip({ file, seconds })} />
          )}
        </div>
        <Field label="Title (optional)">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is this about?" maxLength={300} />
        </Field>
        <WhenFields date={when.date} time={when.time} onChange={setWhen} />
        <ForSelect value={forId} onChange={setFor} />
      </div>
    </Dialog>
  )
}
