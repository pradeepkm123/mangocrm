import { addDays, cn, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Field, Input, Select } from '@/components/ui/form'
import { usePeople } from '../shared'

/** Current time in India as HH:MM. */
export const nowHm = () => new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })

/** Default date + time for a new reminder: the next full hour today, or tomorrow 10 AM late in the evening. */
export function nextSlot(date?: string): { date: string; time: string } {
  const today = ymd()
  if (date && date > today) return { date, time: '10:00' }
  const h = Number(nowHm().slice(0, 2)) + 1
  return h >= 22 ? { date: addDays(today, 1), time: '10:00' } : { date: today, time: `${String(h).padStart(2, '0')}:00` }
}

const CHIPS = [
  { label: '9 AM', time: '09:00' },
  { label: '11 AM', time: '11:00' },
  { label: '2 PM', time: '14:00' },
  { label: '5 PM', time: '17:00' },
  { label: '7 PM', time: '19:00' },
]

/** Quick times under Date / Time: 9 AM … 7 PM keep the date; "Tomorrow 10 AM" sets both. */
export function QuickTimes({ date, time, onPick }: { date: string; time: string; onPick: (v: { date: string; time: string }) => void }) {
  const tomorrow = addDays(ymd(), 1)
  const chip = (on: boolean) => cn('h-8 rounded-full border px-3 text-xs font-bold transition', on ? 'border-accent bg-tint text-accent' : 'border-line bg-s2 text-fg hover:border-accent/40')
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick times">
      {CHIPS.map((c) => (
        <button key={c.time} type="button" className={chip(time === c.time && date !== tomorrow)} aria-pressed={time === c.time} onClick={() => onPick({ date, time: c.time })}>{c.label}</button>
      ))}
      <button type="button" className={chip(date === tomorrow && time === '10:00')} aria-pressed={date === tomorrow && time === '10:00'} onClick={() => onPick({ date: tomorrow, time: '10:00' })}>Tomorrow 10 AM</button>
    </div>
  )
}

/** Date, Time and the quick chips, as one block. */
export function WhenFields({ date, time, onChange, dateError }: { date: string; time: string; onChange: (v: { date: string; time: string }) => void; dateError?: string }) {
  return (
    <div className="grid gap-2">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date" error={dateError}><Input type="date" value={date} onChange={(e) => e.target.value && onChange({ date: e.target.value, time })} /></Field>
        <Field label="Time"><Input type="time" value={time} onChange={(e) => onChange({ date, time: e.target.value })} /></Field>
      </div>
      <QuickTimes date={date} time={time} onPick={onChange} />
    </div>
  )
}

/**
 * "For": me, or anyone else for people allowed to send voice messages & to-dos to other staff
 * (tasks.assign). Everyone else sees only themselves. The API enforces the same rule.
 */
export function ForSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const can = useCan()
  const me = useAuth((s) => s.profile?.user)
  const { data: people } = usePeople()
  // Without the permission only "me" can be picked (an existing item for someone else keeps its person).
  const others = (people || []).filter((p) => p.id !== me?.id && (can('tasks.assign') || p.id === value))
  return (
    <Field label="For" hint={can('tasks.assign') ? undefined : 'Only you. Ask your administrator to send to other staff.'}>
      <Select value={value || me?.id || ''} onChange={(e) => onChange(e.target.value === me?.id ? '' : e.target.value)} disabled={!can('tasks.assign')}>
        <option value={me?.id || ''}>{me?.name} (me)</option>
        {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>
    </Field>
  )
}
