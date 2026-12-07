import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Mic, MicOff } from 'lucide-react'
import { post } from '@/lib/api'
import { cn, fmtYmd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { errMsg, usePeople } from '../shared'

// Minimal Web Speech API typing (Chrome/Edge/Safari expose it as webkitSpeechRecognition).
type Recognition = {
  lang: string
  interimResults: boolean
  continuous: boolean
  start: () => void
  stop: () => void
  abort: () => void
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}
const SpeechRecognition = (window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition
  || (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition

const LANGS = [
  { value: 'en-IN', label: 'English' },
  { value: 'ta-IN', label: 'தமிழ்' },
  { value: 'hi-IN', label: 'हिन्दी' },
] as const

type Parsed = { title: string; date: string; time: string | null }

/** "Speak a reminder": voice (or typed) → parsed title/date/time → check → saved as a to-do. */
export function SpeakReminder({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const me = useAuth((s) => s.profile?.user)
  const { data: people } = usePeople()
  const [lang, setLang] = useState<(typeof LANGS)[number]['value']>(() => (localStorage.getItem('reminder:lang') as 'en-IN') || 'en-IN')
  const [text, setText] = useState('')
  const [listening, setListening] = useState(false)
  const [status, setStatus] = useState('')
  const [parsed, setParsed] = useState<Parsed | null>(null)
  const [assignee, setAssignee] = useState('')
  const [busy, setBusy] = useState(false)
  const rec = useRef<Recognition | null>(null)

  useEffect(() => {
    if (open) {
      setText(''); setParsed(null); setStatus(''); setAssignee('')
    } else rec.current?.abort()
  }, [open])

  const listen = () => {
    if (!SpeechRecognition) return
    if (listening) return rec.current?.stop()
    const r = new SpeechRecognition()
    r.lang = lang
    r.interimResults = true
    r.continuous = false
    r.onresult = (e) => setText(Array.from(e.results).map((x) => x[0].transcript).join(' '))
    r.onerror = (e) => setStatus(e.error === 'not-allowed' ? 'Microphone is blocked — allow it, or type below.' : 'Didn’t catch that. Tap the mic and try again.')
    r.onend = () => { setListening(false); setStatus((s) => (s === 'Listening…' ? 'Got it — check the text and tap Next.' : s)) }
    rec.current = r
    setStatus('Listening…')
    setListening(true)
    r.start()
  }

  const next = async () => {
    if (!text.trim()) return setStatus('Say or type the reminder.')
    setBusy(true)
    try {
      setParsed(await post<Parsed>('/reminders/parse', { text }))
    } catch (e) {
      setStatus((e as Error).message || 'Could not understand that.')
    } finally {
      setBusy(false)
    }
  }

  const save = async () => {
    if (!parsed?.title.trim()) return
    setBusy(true)
    try {
      await post('/tasks', { title: parsed.title.trim(), date: parsed.date, time: parsed.time || undefined, type: 'Task', priority: 'Normal', assigneeId: assignee || undefined })
      qc.invalidateQueries({ queryKey: ['tasks'] })
      toast.success(`Reminder set · ${fmtYmd(parsed.date)}${parsed.time ? ` ${parsed.time}` : ''}`)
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
      onOpenChange={onOpenChange}
      title={parsed ? 'Check & save' : 'Speak a reminder'}
      description={parsed ? `You said: “${text.trim()}”` : 'For example: “tomorrow at 5 pm call Suresh about the quotation”.'}
      footer={
        parsed ? (
          <>
            <Button variant="secondary" onClick={() => setParsed(null)}>Back</Button>
            <Button loading={busy} disabled={!parsed.title.trim() || !parsed.date} onClick={save}>Save reminder</Button>
          </>
        ) : (
          <Button loading={busy} onClick={next} disabled={!text.trim()}>Next</Button>
        )
      }
    >
      {!parsed ? (
        <div className="grid gap-4">
          <Segmented
            value={lang}
            onChange={(v) => { setLang(v); localStorage.setItem('reminder:lang', v) }}
            options={LANGS.map((l) => ({ value: l.value, label: l.label }))}
          />
          {SpeechRecognition ? (
            <div className="flex flex-col items-center gap-2 py-2">
              <button
                type="button"
                onClick={listen}
                className={cn('grid h-20 w-20 place-items-center rounded-full text-white shadow-lg transition', listening ? 'animate-pulse bg-bad' : 'bg-accent hover:brightness-110')}
                aria-label={listening ? 'Stop listening' : 'Start speaking'}
              >
                {listening ? <MicOff className="h-8 w-8" /> : <Mic className="h-8 w-8" />}
              </button>
              <p className="min-h-5 text-center text-[13px] text-dim" role="status">{status || 'Tap the mic and speak'}</p>
            </div>
          ) : (
            <p className="text-[13px] text-dim">Voice input isn’t available in this browser — type the reminder instead.</p>
          )}
          <Field label="Reminder">
            <Textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="tomorrow at 10 call the bank" />
          </Field>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Reminder" className="sm:col-span-2">
            <Input value={parsed.title} onChange={(e) => setParsed({ ...parsed, title: e.target.value })} />
          </Field>
          <Field label="Date">
            <Input type="date" value={parsed.date} onChange={(e) => setParsed({ ...parsed, date: e.target.value })} />
          </Field>
          <Field label="Time" hint="Leave empty for any time that day">
            <Input type="time" value={parsed.time || ''} onChange={(e) => setParsed({ ...parsed, time: e.target.value || null })} />
          </Field>
          {can('tasks.assign') && people && people.length > 1 && (
            <Field label="For" className="sm:col-span-2">
              <Select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                <option value="">Me</option>
                {people.filter((p) => p.id !== me?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          )}
        </div>
      )}
    </Dialog>
  )
}
