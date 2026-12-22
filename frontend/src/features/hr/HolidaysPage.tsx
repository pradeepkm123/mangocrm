import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Cake, CalendarHeart, CalendarRange, Copy, Gift, Plus, Trash2 } from 'lucide-react'
import { del, get, patch, post, put, qs } from '@/lib/api'
import { cn, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { BranchChip, useBranches } from '../settings/Branches'
import { errMsg, useOrgSettings } from '../shared'
import type { Holiday, PersonRef } from './types'
import { GiveDialog, SpecialLeaveDialog } from './attendance-admin'
import { dayLabel, daysUntil, inDaysText, monthLabel, useServerErrors } from './ui'

type ListRes = { year: number; today: string; items: Holiday[]; next: Holiday | null }
type Bday = { user: PersonRef; date: string; inDays: number; me: boolean }
type BdayRes = { today: string; todayList: Bday[]; upcoming: Bday[] }
type Filter = 'all' | 'office' | 'festival' | 'special'

const KIND: Record<Holiday['kind'], { label: string; color: string }> = {
  government: { label: 'Government holiday', color: '#2f6fe4' },
  festival: { label: 'Festival', color: '#c2410c' },
  special: { label: 'Special day', color: '#7c4dff' },
}
const FILTERS: Record<Filter, (h: Holiday) => boolean> = {
  all: () => true,
  office: (h) => h.isHoliday,
  festival: (h) => h.kind === 'festival',
  special: (h) => h.kind === 'special',
}

export default function HolidaysPage() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const state = useOrgSettings()?.state
  const attendance = useAuth((s) => !!s.profile && (s.profile.platformRole === 'superadmin' || s.profile.features.includes('attendance')))
  const thisYear = Number(ymd().slice(0, 4))
  const [year, setYear] = useState(thisYear)
  const [filter, setFilter] = useState<Filter>('all')
  const [edit, setEdit] = useState<Holiday | 'new' | null>(null)
  const [saturdays, setSaturdays] = useState(false)
  const [give, setGive] = useState(false)
  const [special, setSpecial] = useState(false)
  const manage = can('holidays.manage')
  const grants = attendance && can('attendance.manage')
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
  const d = q.data
  const all = d?.items || []
  const items = all.filter(FILTERS[filter])
  const byMonth = new Map<string, Holiday[]>()
  for (const h of items) byMonth.set(h.date.slice(0, 7), [...(byMonth.get(h.date.slice(0, 7)) || []), h])
  const count = (f: Filter) => (d ? ` (${all.filter(FILTERS[f]).length})` : '')
  return (
    <div className="page-in">
      <PageHeader
        kicker="HR"
        title="Holidays & festivals"
        subtitle={`${state ? `${state} ` : ''}government holidays, festivals and special days. Everyone gets the wish on the day; office holidays also get a reminder the evening before.`}
        actions={(manage || grants) && (
          <>
            {grants && <Button variant="secondary" onClick={() => setSpecial(true)}><CalendarHeart className="h-4 w-4" /> Who got special leave</Button>}
            {grants && <Button variant="secondary" onClick={() => setGive(true)}><Gift className="h-4 w-4" /> Give leave / permission</Button>}
            {manage && year === thisYear && (
              <Button variant="ghost" loading={copy.isPending} disabled={!d?.items.length} onClick={async () => (await confirm({ title: `Copy ${year} to ${year + 1}?`, body: 'Each day is copied to the same date next year. Festivals follow the lunar calendar, so check and edit their dates afterwards.', confirm: 'Copy' })).ok && copy.mutate()}>
                <Copy className="h-4 w-4" /> Copy to {year + 1}
              </Button>
            )}
            {manage && <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Add day</Button>}
          </>
        )}
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          {d?.next && (
            <div className="flex items-center gap-4 rounded-panel border border-line bg-tint p-4">
              <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-surface text-[28px]" aria-hidden>{d.next.emoji || '🎉'}</span>
              <div className="min-w-0 flex-1">
                <small className="block text-xs font-bold text-accent">Next office holiday</small>
                <b className="block break-words text-[19px] font-extrabold tracking-tight">{d.next.name}</b>
                <span className="text-[13px] text-dim">{dayLabel(d.next.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
              </div>
              <Badge tone="accent" className="text-[13px]">{inDaysText(daysUntil(d.today, d.next.date))}</Badge>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Segmented value={String(year)} onChange={(v) => setYear(Number(v))} options={[thisYear, thisYear + 1].map((y) => ({ value: String(y), label: String(y) }))} />
            <Segmented
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: `All${count('all')}` },
                { value: 'office', label: `Office holidays${count('office')}` },
                { value: 'festival', label: `Festivals${count('festival')}` },
                { value: 'special', label: `Special days${count('special')}` },
              ]}
            />
            {manage && <Button size="sm" variant="secondary" className="ml-auto" disabled={!d} onClick={() => setSaturdays(true)}><CalendarRange className="h-4 w-4" /> Last Saturdays off</Button>}
          </div>
          {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows /> : !items.length ? (
            <Empty title={`Nothing listed for ${year}`} action={manage ? <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Add day</Button> : undefined}>
              {manage ? 'Add your office holidays; they are not counted as working days in attendance and payroll.' : 'Your admin has not published the list yet.'}
            </Empty>
          ) : (
            [...byMonth.entries()].map(([m, list]) => (
              <Panel key={m} title={monthLabel(m)} pad={false}>
                <ul className="divide-y divide-line">
                  {list.map((h) => {
                    const past = h.date < d.today
                    const n = daysUntil(d.today, h.date)
                    const body = (
                      <>
                        <span className="flex w-12 shrink-0 flex-col items-center rounded-xl border border-line py-1">
                          <b className="text-[17px] leading-none">{Number(h.date.slice(8))}</b>
                          <small className="text-[10.5px] font-bold uppercase text-faint">{dayLabel(h.date, { weekday: 'short' })}</small>
                        </span>
                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-s2 text-[22px]" aria-hidden>{h.emoji || '📅'}</span>
                        <span className="min-w-0 flex-1">
                          <b className="block break-words text-[13.5px]">{h.name}</b>
                          <span className="mt-0.5 flex flex-wrap gap-1">
                            {h.isHoliday && <Badge tone="ok">Office holiday</Badge>}
                            {h.repeat === 'last-saturday' && <Badge>Every last Saturday</Badge>}
                            <Badge color={KIND[h.kind].color}>{KIND[h.kind].label}</Badge>
                            <BranchChip id={h.branchId} />
                            {!past && <Badge tone={n === 0 ? 'accent' : 'neutral'}>{inDaysText(n)}</Badge>}
                          </span>
                          {h.greeting && <span className="mt-1 block break-words text-xs text-dim">{h.greeting}</span>}
                        </span>
                      </>
                    )
                    return (
                      <li key={h.id} className={cn(past && 'opacity-60')}>
                        {manage ? (
                          <button type="button" className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-hover" onClick={() => setEdit(h)} aria-label={`Edit ${h.name}`}>{body}</button>
                        ) : (
                          <div className="flex items-center gap-3 px-5 py-3">{body}</div>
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
      {saturdays && d && <LastSaturdaysDialog year={year} today={d.today} items={all} onClose={() => setSaturdays(false)} />}
      {give && <GiveDialog onClose={() => setGive(false)} />}
      {special && <SpecialLeaveDialog onClose={() => setSpecial(false)} />}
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

/** The last Saturday of each month of a year (the server works these out the same way). */
const lastSaturdays = (y: number) => Array.from({ length: 12 }, (_, i) => {
  const end = new Date(Date.UTC(y, i + 1, 0))
  end.setUTCDate(end.getUTCDate() - ((end.getUTCDay() + 1) % 7))
  return end.toISOString().slice(0, 10)
})
type LastSatRes = { added: number; skipped: number; dates: string[] }

/**
 * "Last Saturdays off": every month's last Saturday of the year becomes an office holiday, from
 * today on. Days that are already office holidays are left as they are. Each one is an ordinary
 * day on the list afterwards (rename, move or delete it), and "Copy to next year" puts them on
 * next year's last Saturdays.
 */
function LastSaturdaysDialog({ year, today, items, onClose }: { year: number; today: string; items: Holiday[]; onClose: () => void }) {
  const qc = useQueryClient()
  const branches = (useBranches().data || []).filter((b) => b.active)
  const [f, setF] = useState({ name: 'Last Saturday holiday', branchId: '' })
  const { errors, onError } = useServerErrors()
  const dates = lastSaturdays(year).filter((d) => d >= today)
  const off = (d: string) => items.some((h) => h.date === d && ((h.isHoliday && (!h.branchId || h.branchId === f.branchId)) || (h.name.trim().toLowerCase() === f.name.trim().toLowerCase() && (h.branchId || '') === f.branchId)))
  const fresh = dates.filter((d) => !off(d))
  const save = useMutation({
    mutationFn: () => post<LastSatRes>('/holidays/last-saturdays', { year, name: f.name, branchId: f.branchId || null }),
    onSuccess: (r) => {
      toast.success(r.added ? `${r.added === 1 ? 'Added 1 last Saturday as an office holiday' : `Added ${r.added} last Saturdays as office holidays`}${r.skipped ? ` · ${r.skipped} already off` : ''}` : 'Every last Saturday is already off')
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
      title={`Last Saturdays off · ${year}`}
      description="The last Saturday of every month becomes an office holiday: attendance shows Holiday, and payroll does not count it as a working day."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="last-saturdays-form" type="submit" loading={save.isPending} disabled={!fresh.length}>
            {fresh.length ? `Add ${fresh.length} day${fresh.length === 1 ? '' : 's'}` : 'Nothing to add'}
          </Button>
        </>
      }
    >
      <form id="last-saturdays-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div>
          <b className="block text-xs font-bold uppercase tracking-wider text-faint">{dates.length ? 'Days' : 'No last Saturdays left this year'}</b>
          {dates.length > 0 && (
            <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Last Saturdays">
              {dates.map((d) => (
                <li key={d} title={off(d) ? 'Already an office holiday' : undefined}>
                  <Badge tone={off(d) ? 'neutral' : 'ok'} className={cn(off(d) && 'line-through opacity-60')}>
                    {dayLabel(d, { day: 'numeric', month: 'short' })}
                    {off(d) && <span className="sr-only"> (already an office holiday)</span>}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1.5 text-xs text-dim">
            {year === Number(today.slice(0, 4)) ? 'From today on; earlier months stay as they are. ' : ''}
            Each day can be renamed, moved to another date or deleted later, like any other day on the list.
          </p>
        </div>
        <Field label="Name" error={errors.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={100} /></Field>
        {branches.length > 0 && (
          <Field label="Applies to" error={errors.branchId} hint={f.branchId ? "Only this branch's staff get the days." : undefined}>
            <Select value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}>
              <option value="">All branches</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        )}
      </form>
    </Dialog>
  )
}

/** Add or edit a day: date, emoji, name, branch, type, office holiday and the wish. */
function HolidayDialog({ holiday, year, onClose }: { holiday: Holiday | null; year: number; onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const branches = (useBranches().data || []).filter((b) => b.active || b.id === holiday?.branchId)
  const today = ymd()
  const [f, setF] = useState({
    date: holiday?.date || (String(year) === today.slice(0, 4) ? today : `${year}-01-01`),
    emoji: holiday?.emoji || '',
    name: holiday?.name || '',
    branchId: holiday?.branchId || '',
    kind: holiday?.kind || ('festival' as Holiday['kind']),
    isHoliday: holiday?.isHoliday ?? true,
    greeting: holiday?.greeting || '',
  })
  const { errors, onError } = useServerErrors()
  const done = (msg: string) => {
    toast.success(msg)
    qc.invalidateQueries({ queryKey: ['holidays'] })
    qc.invalidateQueries({ queryKey: ['attendance'] })
    onClose()
  }
  const body = { ...f, branchId: f.branchId || null }
  const save = useMutation({
    mutationFn: () => (holiday ? patch(`/holidays/${holiday.id}`, body) : post('/holidays', body)),
    onSuccess: () => done(holiday ? 'Saved' : 'Added'),
    onError,
  })
  const remove = useMutation({ mutationFn: () => del(`/holidays/${holiday!.id}`), onSuccess: () => done('Deleted'), onError: errMsg })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={holiday ? 'Edit day' : 'Add a day'}
      footer={
        <>
          {holiday && (
            <Button
              variant="ghost"
              className="mr-auto text-bad"
              disabled={remove.isPending}
              onClick={async () => (await confirm({ title: `Delete ${holiday.name}?`, body: holiday.isHoliday ? 'The day becomes a normal working day in attendance.' : undefined, confirm: 'Delete', danger: true })).ok && remove.mutate()}
            >
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="holiday-form" type="submit" loading={save.isPending}>Save</Button>
        </>
      }
    >
      <form id="holiday-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
          <Field label="Date" error={errors.date}><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Emoji" error={errors.emoji}><Input value={f.emoji} onChange={(e) => setF({ ...f, emoji: e.target.value })} maxLength={16} placeholder="🪔" className="text-center text-lg" /></Field>
        </div>
        <Field label="Name" error={errors.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={100} placeholder="e.g. Pongal" /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          {branches.length > 0 && (
            <Field label="Applies to" error={errors.branchId} hint={f.branchId ? "Only this branch's staff get the day." : undefined}>
              <Select value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}>
                <option value="">All branches</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Type" error={errors.kind}>
            <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Holiday['kind'] })}>
              {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
          </Field>
        </div>
        <Checkbox checked={f.isHoliday} onChange={(isHoliday) => setF({ ...f, isHoliday })} label={<span><b>Office holiday</b> — office closed; attendance shows Holiday, not absent</span>} />
        <Field label="Wish shown to everyone" error={errors.greeting} hint="Sent as a notification on the day.">
          <Textarea rows={2} value={f.greeting} onChange={(e) => setF({ ...f, greeting: e.target.value })} maxLength={300} placeholder="e.g. Happy Pongal to you and your family!" />
        </Field>
      </form>
    </Dialog>
  )
}
