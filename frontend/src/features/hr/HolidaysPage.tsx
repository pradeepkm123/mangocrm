import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Cake, Copy, Pencil, Plus, Trash2 } from 'lucide-react'
import { del, get, patch, post, put, qs } from '@/lib/api'
import { cn, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import type { Holiday, PersonRef } from './types'
import { dayLabel, monthLabel, useServerErrors } from './ui'

type ListRes = { year: number; today: string; items: Holiday[]; next: Holiday | null }
type Bday = { user: PersonRef; date: string; inDays: number; me: boolean }
type BdayRes = { today: string; todayList: Bday[]; upcoming: Bday[] }

const KIND: Record<Holiday['kind'], { label: string; color: string }> = {
  government: { label: 'Government', color: '#2f6fe4' },
  festival: { label: 'Festival', color: '#c2410c' },
  special: { label: 'Special day', color: '#7c4dff' },
}
const daysUntil = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5)

export default function HolidaysPage() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const thisYear = Number(ymd().slice(0, 4))
  const [year, setYear] = useState(thisYear)
  const [filter, setFilter] = useState<'all' | 'off' | 'special'>('all')
  const [edit, setEdit] = useState<Holiday | 'new' | null>(null)
  const manage = can('holidays.manage')
  const q = useQuery({ queryKey: ['holidays', year], queryFn: () => get<ListRes>(`/holidays${qs({ year })}`) })
  const copy = useMutation({
    mutationFn: () => post<{ copied: number }>('/holidays/copy', { from: year, to: year + 1 }),
    onSuccess: (r) => {
      toast.success(r.copied ? `Copied ${r.copied} day${r.copied === 1 ? '' : 's'} to ${year + 1}. Check festival dates; they move every year.` : `Nothing new to copy — ${year + 1} already has these days.`)
      qc.invalidateQueries({ queryKey: ['holidays'] })
      if (r.copied) setYear(year + 1)
    },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: (h: Holiday) => del(`/holidays/${h.id}`),
    onSuccess: () => {
      toast.success('Removed')
      qc.invalidateQueries({ queryKey: ['holidays'] })
      qc.invalidateQueries({ queryKey: ['attendance'] })
    },
    onError: errMsg,
  })
  const d = q.data
  const items = (d?.items || []).filter((h) => (filter === 'all' ? true : filter === 'off' ? h.isHoliday : !h.isHoliday))
  const byMonth = new Map<string, Holiday[]>()
  for (const h of items) byMonth.set(h.date.slice(0, 7), [...(byMonth.get(h.date.slice(0, 7)) || []), h])
  const offCount = (d?.items || []).filter((h) => h.isHoliday).length
  return (
    <div className="page-in">
      <PageHeader
        kicker="HR"
        title="Holidays"
        subtitle="Office holidays, festivals and special days, and team birthdays"
        actions={manage && (
          <>
            <Button variant="secondary" loading={copy.isPending} disabled={!d?.items.length} onClick={async () => (await confirm({ title: `Copy ${year} to ${year + 1}?`, body: 'Each day is copied to the same date next year. Festivals follow the lunar calendar, so check and edit their dates afterwards.', confirm: 'Copy' })).ok && copy.mutate()}>
              <Copy className="h-4 w-4" /> Copy to {year + 1}
            </Button>
            <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Add day</Button>
          </>
        )}
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          {d?.next && (
            <div className="rounded-panel border border-line bg-tint p-4">
              <small className="block text-xs font-bold text-accent">Next holiday</small>
              <b className="block text-[19px] font-extrabold tracking-tight">{d.next.name}</b>
              <span className="text-[13px] text-dim">
                {dayLabel(d.next.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · {daysUntil(d.today, d.next.date) === 0 ? 'today' : daysUntil(d.today, d.next.date) === 1 ? 'tomorrow' : `in ${daysUntil(d.today, d.next.date)} days`}
              </span>
              {d.next.greeting && <p className="mt-1 text-[13px]">{d.next.greeting}</p>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Segmented value={String(year)} onChange={(v) => setYear(Number(v))} options={[thisYear - 1, thisYear, thisYear + 1].map((y) => ({ value: String(y), label: String(y) }))} />
            <Segmented value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'off', label: `Office closed${d ? ` (${offCount})` : ''}` }, { value: 'special', label: 'Special days' }]} />
          </div>
          {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows /> : !items.length ? (
            <Empty title={`No days listed for ${year}`} action={manage ? <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Add day</Button> : undefined}>
              {manage ? 'Add your office holidays; they are excluded from attendance and payroll working days.' : 'Your admin has not published the holiday list yet.'}
            </Empty>
          ) : (
            [...byMonth.entries()].map(([m, list]) => (
              <Panel key={m} title={monthLabel(m)} pad={false}>
                <ul className="divide-y divide-line">
                  {list.map((h) => {
                    const past = h.date < d.today
                    return (
                      <li key={h.id} className={cn('flex items-center gap-3 px-5 py-3', past && 'opacity-60')}>
                        <div className="flex w-12 shrink-0 flex-col items-center rounded-xl border border-line py-1">
                          <b className="text-[17px] leading-none">{Number(h.date.slice(8))}</b>
                          <small className="text-[10.5px] font-bold uppercase text-faint">{dayLabel(h.date, { weekday: 'short' })}</small>
                        </div>
                        <div className="min-w-0 flex-1">
                          <b className="block break-words text-[13.5px]">{h.name}</b>
                          <span className="mt-0.5 flex flex-wrap gap-1">
                            <Badge color={KIND[h.kind].color}>{KIND[h.kind].label}</Badge>
                            {h.isHoliday ? <Badge tone="ok">Office closed</Badge> : <Badge>Working day</Badge>}
                            {h.date === d.today && <Badge tone="accent">Today</Badge>}
                          </span>
                          {h.greeting && <p className="mt-1 break-words text-xs text-dim">{h.greeting}</p>}
                        </div>
                        {manage && (
                          <div className="flex shrink-0">
                            <Button size="icon" variant="ghost" aria-label={`Edit ${h.name}`} onClick={() => setEdit(h)}><Pencil className="h-4 w-4" /></Button>
                            <Button size="icon" variant="ghost" aria-label={`Delete ${h.name}`} disabled={remove.isPending} onClick={async () => (await confirm({ title: `Delete ${h.name}?`, body: h.isHoliday ? 'The day becomes a normal working day in attendance.' : undefined, confirm: 'Delete', danger: true })).ok && remove.mutate(h)}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </Panel>
            ))
          )}
        </div>
        <div className="min-w-0 space-y-4">
          <Birthdays />
          <MyBirthday />
        </div>
      </div>
      {edit && <HolidayDialog holiday={edit === 'new' ? null : edit} year={year} onClose={() => setEdit(null)} />}
    </div>
  )
}

function Birthdays() {
  const q = useQuery({ queryKey: ['holidays', 'birthdays'], queryFn: () => get<BdayRes>('/birthdays') })
  return (
    <Panel title={<span className="inline-flex items-center gap-2"><Cake className="h-4 w-4 text-accent" /> Birthdays</span>}>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={3} /> : (
        <>
          {q.data.todayList.map((b) => (
            <div key={b.user.id} className="mb-2 flex items-center gap-3 rounded-2xl bg-tint p-3">
              <Avatar name={b.user.name} />
              <div className="min-w-0">
                <b className="block truncate">{b.me ? 'Happy birthday to you!' : `Happy birthday, ${b.user.name}!`}</b>
                <span className="text-xs text-dim">{b.me ? 'Have a wonderful day.' : b.user.title || 'Wish them today'}</span>
              </div>
            </div>
          ))}
          {!q.data.todayList.length && !q.data.upcoming.length && <p className="text-[13px] text-dim">No birthdays in the next 30 days.</p>}
          {q.data.upcoming.length > 0 && (
            <ul className="divide-y divide-line">
              {q.data.upcoming.map((b) => (
                <li key={b.user.id} className="flex items-center gap-2 py-2 text-[13px]">
                  <span className="min-w-0 flex-1 truncate">{b.user.name}{b.me && <span className="text-faint"> (you)</span>}</span>
                  <span className="text-dim">{dayLabel(b.date, { day: 'numeric', month: 'short' })}</span>
                  <Badge>{b.inDays === 1 ? 'Tomorrow' : `in ${b.inDays} days`}</Badge>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Panel>
  )
}

function MyBirthday() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['holidays', 'dob'], queryFn: () => get<{ dob: string | null }>('/birthdays/me') })
  const [value, setValue] = useState<string | null>(null)
  const { errors, onError } = useServerErrors()
  const save = useMutation({
    mutationFn: (dob: string) => put<{ dob: string | null }>('/birthdays/me', { dob }),
    onSuccess: (r) => {
      toast.success(r.dob ? 'Birthday saved' : 'Birthday removed')
      setValue(null)
      qc.invalidateQueries({ queryKey: ['holidays'] })
    },
    onError,
  })
  if (q.error) return null
  const current = value ?? q.data?.dob ?? ''
  return (
    <Panel title="My birthday">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(current) }}>
        <Field label="Date of birth" error={errors.dob} hint="Only the day and month are shown to colleagues.">
          <Input type="date" value={current} max={ymd()} onChange={(e) => setValue(e.target.value)} disabled={!q.data} />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" size="sm" loading={save.isPending} disabled={!q.data || current === (q.data?.dob ?? '')}>Save</Button>
          {q.data?.dob && <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate('')}>Remove</Button>}
        </div>
      </form>
    </Panel>
  )
}

function HolidayDialog({ holiday, year, onClose }: { holiday: Holiday | null; year: number; onClose: () => void }) {
  const qc = useQueryClient()
  const today = ymd()
  const [f, setF] = useState({
    date: holiday?.date || (String(year) === today.slice(0, 4) ? today : `${year}-01-01`),
    name: holiday?.name || '',
    kind: holiday?.kind || ('festival' as Holiday['kind']),
    isHoliday: holiday?.isHoliday ?? true,
    greeting: holiday?.greeting || '',
  })
  const { errors, onError } = useServerErrors()
  const save = useMutation({
    mutationFn: () => (holiday ? patch(`/holidays/${holiday.id}`, f) : post('/holidays', f)),
    onSuccess: () => {
      toast.success(holiday ? 'Saved' : 'Added')
      qc.invalidateQueries({ queryKey: ['holidays'] })
      qc.invalidateQueries({ queryKey: ['attendance'] })
      onClose()
    },
    onError,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={holiday ? `Edit ${holiday.name}` : 'Add a holiday or special day'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="holiday-form" type="submit" loading={save.isPending}>Save</Button></>}
    >
      <form id="holiday-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date" error={errors.date}><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Kind" error={errors.kind}>
            <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Holiday['kind'] })}>
              {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Name" error={errors.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={100} placeholder="e.g. Pongal" /></Field>
        <Field hint={f.isHoliday ? 'Nobody is marked absent; payroll pays the day.' : 'Shown on the calendar only; a normal working day.'}>
          <Checkbox checked={f.isHoliday} onChange={(isHoliday) => setF({ ...f, isHoliday })} label="Office is closed on this day" />
        </Field>
        <Field label="Greeting (optional)" error={errors.greeting}><Textarea rows={2} value={f.greeting} onChange={(e) => setF({ ...f, greeting: e.target.value })} maxLength={300} /></Field>
      </form>
    </Dialog>
  )
}
