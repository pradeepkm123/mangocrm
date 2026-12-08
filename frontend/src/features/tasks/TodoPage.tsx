import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AudioLines, CalendarClock, Mic, Phone, Plus, Repeat, Trash2, Users } from 'lucide-react'
import { del, get, patch, qs } from '@/lib/api'
import { STAGE_COLOR, type Lead, type Task } from '@/lib/types'
import { addDays, cn, fmtYmd, greet, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg, usePeople } from '../shared'
import { TaskForm } from './TaskForm'
import { DayNotes } from './Notes'
import { SpeakReminder } from './SpeakReminder'
import { VoiceMessage } from './VoiceMessage'

type Day = { date: string; today: string; items: Task[]; leads: Lead[] }
const TYPE_ICON = { Task: '✓', Call: '📞', Meeting: '👥', 'Follow-up': '↩' }

export default function TodoPage() {
  const [sp, setSp] = useSearchParams()
  const today = ymd()
  const date = sp.get('date') || today
  const say = sp.get('say') === '1'
  const [userId, setUserId] = useState('')
  const can = useCan()
  const me = useAuth((s) => s.profile?.user)
  const qc = useQueryClient()
  const { data: people } = usePeople()
  const [form, setForm] = useState<{ open: boolean; task?: Task }>({ open: false })
  const [speak, setSpeak] = useState(false)
  const [voice, setVoice] = useState(false)
  // "/?say=1" and the app icon's "Say a reminder" shortcut land here (see App.tsx and the PWA manifest).
  useEffect(() => {
    if (!say) return
    if (can('tasks.create')) setSpeak(true)
    setSp((p) => { const n = new URLSearchParams(p); n.delete('say'); return n }, { replace: true })
  }, [say]) // eslint-disable-line react-hooks/exhaustive-deps
  const from = addDays(today, -3), to = addDays(today, 27)
  const day = useQuery({ queryKey: ['tasks', 'day', date, userId], queryFn: () => get<Day>(`/tasks${qs({ date, userId })}`) })
  const strip = useQuery({ queryKey: ['tasks', 'days', from, to], queryFn: () => get<Record<string, { n: number; open: number }>>(`/tasks/days${qs({ from, to })}`) })
  const toggle = useMutation({
    mutationFn: (t: Task) => patch(`/tasks/${t.id}`, { done: !t.done }),
    onMutate: async (t) => {
      const key = ['tasks', 'day', date, userId]
      const prev = qc.getQueryData<Day>(key)
      qc.setQueryData<Day>(key, (d) => d && { ...d, items: d.items.map((i) => (i.id === t.id ? { ...i, done: !t.done } : i)) })
      return { prev, key }
    },
    onError: (e, _t, c) => { if (c?.prev) qc.setQueryData(c.key, c.prev); errMsg(e) },
    onSuccess: (_r, t) => { if (!t.done && t.recurrence !== 'none') toast.success('Done — next occurrence scheduled') },
    onSettled: () => qc.invalidateQueries({ queryKey: ['tasks'] }),
  })
  const remove = useMutation({ mutationFn: (id: string) => del(`/tasks/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks'] }), onError: errMsg })

  const open = day.data?.items.filter((i) => !i.done).length ?? 0
  const days = Array.from({ length: 31 }, (_, i) => addDays(from, i))

  return (
    <div className="page-in">
      <div className="mb-5 mt-2 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="kick">To-do list</div>
          <h1 className="page-title text-[28px] font-extrabold leading-tight tracking-tight">
            {greet()}, {me?.name.split(' ')[0]}. <em>{date === today ? 'Here’s your day.' : date < today ? 'Looking back.' : 'Plan ahead.'}</em>
          </h1>
          <p className="mt-1 text-[13.5px] text-dim">{date === today ? `${open} open item(s) · ${day.data?.leads.length ?? 0} lead follow-up(s)` : new Date(`${date}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can('tasks.assign') && people && people.length > 1 && (
            <Select className="w-auto" value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Whose list">
              <option value="">My list</option>
              {people.filter((p) => p.id !== me?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          )}
          {can('tasks.create') && <Button variant="secondary" onClick={() => setSpeak(true)}><Mic className="h-4 w-4" /> Speak a reminder</Button>}
          {can('tasks.create') && <Button variant="secondary" onClick={() => setVoice(true)}><AudioLines className="h-4 w-4" /> Voice message</Button>}
          {can('tasks.create') && <Button onClick={() => setForm({ open: true })}><Plus className="h-4 w-4" /> Add to-do</Button>}
        </div>
      </div>

      <div className="scrollbar-thin -mx-1 mb-4 flex gap-2 overflow-x-auto px-1 pb-2" role="tablist" aria-label="Pick a day">
        {days.map((d) => {
          const c = strip.data?.[d]
          const dt = new Date(`${d}T12:00:00Z`)
          return (
            <button key={d} role="tab" aria-selected={d === date} onClick={() => setSp(d === today ? {} : { date: d }, { replace: true })}
              className={cn('flex w-14 shrink-0 flex-col items-center rounded-2xl border border-line bg-surface py-2 transition', d === date ? 'border-accent bg-accent text-white' : d < today ? 'opacity-60' : 'hover:border-accent/40', d === today && d !== date && 'border-accent/50')}>
              <small className={cn('text-[10.5px] font-bold', d === date ? 'text-white/80' : 'text-faint')}>{d === today ? 'Today' : dt.toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</small>
              <b className="text-lg leading-tight">{dt.getUTCDate()}</b>
              <span className="flex h-1.5 gap-0.5">{c?.open ? <i className={cn('h-1.5 w-1.5 rounded-full', d === date ? 'bg-white' : 'bg-accent')} /> : null}</span>
            </button>
          )
        })}
      </div>

      {day.error ? <ErrorState error={day.error} onRetry={day.refetch} /> : !day.data ? <SkeletonRows /> : (
        <div className="grid gap-4 lg:grid-cols-3">
          <Panel title="To-do" className="lg:col-span-2">
            {day.data.items.length === 0 ? (
              <Empty title={date === today ? 'Nothing on your list today' : 'Nothing planned for this day'} icon={<CalendarClock className="h-6 w-6" />} action={can('tasks.create') ? <Button onClick={() => setForm({ open: true })}><Plus className="h-4 w-4" /> Add to-do</Button> : undefined} />
            ) : (
              <ul className="space-y-2">
                {day.data.items.map((t) => {
                  const overdue = !t.done && t.date < today
                  return (
                    <li key={t.id} className={cn('group flex flex-wrap items-start gap-3 rounded-2xl border border-line px-3 py-2.5 sm:flex-nowrap', t.done && 'opacity-55')}>
                      <input type="checkbox" checked={t.done} onChange={() => toggle.mutate(t)} className="mt-1 h-[18px] w-[18px] cursor-pointer accent-[var(--accent)]" aria-label={`Mark "${t.title}" ${t.done ? 'not done' : 'done'}`} disabled={!can('tasks.edit')} />
                      <button className="min-w-0 flex-1 text-left" onClick={() => can('tasks.edit') && setForm({ open: true, task: t })}>
                        <span className={cn('block font-semibold', t.done && 'line-through')}>{TYPE_ICON[t.type]} {t.title}</span>
                        <span className="flex flex-wrap items-center gap-1.5 text-xs text-dim">
                          {t.time && <Badge tone="accent">{t.time}</Badge>}
                          {overdue && <Badge tone="bad">Overdue · {fmtYmd(t.date)}</Badge>}
                          {t.priority === 'High' && <Badge tone="warn">High</Badge>}
                          {t.recurrence !== 'none' && <span className="inline-flex items-center gap-0.5"><Repeat className="h-3 w-3" />{t.recurrence}</span>}
                          {t.related && <Link onClick={(e) => e.stopPropagation()} className="text-accent" to={`/${t.related.kind === 'service' ? 'services' : t.related.kind + 's'}/${t.related.id}`}>{t.related.label}</Link>}
                          {typeof t.assigneeId === 'object' && t.assigneeId && t.assigneeId.id !== me?.id && <span className="inline-flex items-center gap-0.5"><Users className="h-3 w-3" />{t.assigneeId.name}</span>}
                          {t.voiceUrl && typeof t.createdBy === 'object' && t.createdBy && t.createdBy.id !== me?.id && <span>from {t.createdBy.name}</span>}
                        </span>
                      </button>
                      {t.voiceUrl && <audio controls preload="none" src={t.voiceUrl} className="order-last h-9 w-full sm:order-none sm:w-56 sm:shrink-0" aria-label={`Voice message: ${t.title}`} />}
                      {can('tasks.delete') && <button onClick={() => remove.mutate(t.id)} className="rounded-lg p-1.5 text-faint opacity-0 hover:bg-hover hover:text-bad group-hover:opacity-100 focus:opacity-100" aria-label="Delete"><Trash2 className="h-4 w-4" /></button>}
                    </li>
                  )
                })}
              </ul>
            )}
          </Panel>
          <div className="grid content-start gap-4">
          <Panel title="Lead follow-ups" actions={<Link to="/leads?due=today" className="text-xs font-bold text-accent">All</Link>}>
            {day.data.leads.length === 0 ? <p className="text-[13px] text-faint">No follow-ups due.</p> : (
              <ul className="space-y-2">
                {day.data.leads.map((l) => (
                  <li key={l.id} className="flex items-center gap-1 rounded-xl border border-line pr-1.5 hover:bg-hover/60">
                    <Link to={`/leads/${l.id}`} className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2">
                      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: STAGE_COLOR[l.stage] }} />
                      <span className="min-w-0 flex-1">
                        <b className="block truncate text-[13px]">{l.firstName} {l.lastName}</b>
                        <span className="block truncate text-xs text-dim">{l.stage}{l.followUp && l.followUp < today ? ` · since ${fmtYmd(l.followUp)}` : ''}</span>
                      </span>
                    </Link>
                    {l.phone && <a href={`tel:${l.phone}`} className="rounded-lg p-1.5 text-faint hover:text-accent" aria-label={`Call ${l.firstName}`}><Phone className="h-4 w-4" /></a>}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          {!userId && <DayNotes date={date} />}
          </div>
        </div>
      )}
      <SpeakReminder open={speak} onOpenChange={setSpeak} />
      <VoiceMessage open={voice} onOpenChange={setVoice} />
      <TaskForm open={form.open} onOpenChange={(o) => setForm({ open: o })} task={form.task} date={date} />
    </div>
  )
}
