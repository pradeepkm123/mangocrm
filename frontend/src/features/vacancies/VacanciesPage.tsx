import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Briefcase, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { del, get, patch, post, qs } from '@/lib/api'
import { cn, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import type { Tone } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { useBranches } from '../settings/Branches'
import { errMsg } from '../shared'
import { dayLabel, useServerErrors } from '../hr/ui'

type JobType = 'full_time' | 'part_time' | 'contract' | 'internship'
type Status = 'open' | 'on_hold' | 'closed'
type Ref = { id: string; name: string }
type Vacancy = {
  id: string
  title: string
  department?: string
  branchId: string | null
  branch: (Ref & { code?: string }) | null
  type: JobType
  openings: number
  experience?: string
  salary?: string
  skills: string[]
  description: string
  howToApply?: string
  closesOn: string | null
  status: Status
  /** What people see: an open job past its last day counts as closed. */
  state: Status
  daysLeft: number | null
  postedBy?: Ref | null
  updatedByUser?: Ref | null
  createdAt: string
  updatedAt: string
}
type ListRes = { today: string; manage: boolean; items: Vacancy[]; counts?: Record<Status, number> }
type Filter = 'all' | Status

const JOB_TYPES: Record<JobType, string> = { full_time: 'Full-time', part_time: 'Part-time', contract: 'Contract', internship: 'Internship' }
const STATE: Record<Status, { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'ok' },
  on_hold: { label: 'On hold', tone: 'warn' },
  closed: { label: 'Closed', tone: 'neutral' },
}
const daysLeftText = (n: number) => (n === 0 ? 'Last day today' : n === 1 ? 'Closes tomorrow' : `Closes in ${n} days`)
const openingsText = (n: number) => `${n} opening${n === 1 ? '' : 's'}`

/**
 * Job Vacancies: the jobs the company is hiring for. Everyone sees the open ones and their details;
 * HR and the Super Admin (vacancies.manage) also see those on hold and closed, and post, edit and
 * delete them.
 */
export default function VacanciesPage() {
  const can = useCan()
  const manage = can('vacancies.manage')
  const [filter, setFilter] = useState<Filter>('open')
  const [search, setSearch] = useState('')
  const [view, setView] = useState<Vacancy | null>(null)
  const [edit, setEdit] = useState<Vacancy | 'new' | null>(null)
  const state = manage && filter !== 'all' ? filter : undefined
  const q = useQuery({ queryKey: ['vacancies', manage ? filter : 'open'], queryFn: () => get<ListRes>(`/vacancies${qs({ state })}`) })
  const d = q.data
  const words = search.trim().toLowerCase()
  const items = (d?.items || []).filter((v) => !words || [v.title, v.department, v.branch?.name, JOB_TYPES[v.type], ...v.skills].some((s) => s?.toLowerCase().includes(words)))
  const counts = d?.counts
  const count = (f: Filter) => (!counts ? '' : ` (${f === 'all' ? counts.open + counts.on_hold + counts.closed : counts[f]})`)
  const opened = view && (d?.items.find((v) => v.id === view.id) || view)
  return (
    <div className="page-in">
      <PageHeader
        kicker="HR"
        title="Job Vacancies"
        subtitle={manage
          ? 'Post the jobs the company is hiring for. Everyone in the company sees the open ones, so they can apply or refer someone they know.'
          : 'Jobs the company is hiring for. Open one to see what it needs and how to apply, or tell HR about someone who fits.'}
        actions={manage && <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Post a vacancy</Button>}
      />
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {manage && (
            <Segmented
              label="Show"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'open', label: `Open${count('open')}` },
                { value: 'on_hold', label: `On hold${count('on_hold')}` },
                { value: 'closed', label: `Closed${count('closed')}` },
                { value: 'all', label: `All${count('all')}` },
              ]}
            />
          )}
          {(d?.items.length || 0) > 0 && (
            <div className="relative ml-auto w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search jobs, skills, branches" aria-label="Search vacancies" className="pl-9" />
            </div>
          )}
        </div>
        {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows /> : !d.items.length ? (
          <Empty
            title={manage && filter !== 'open' ? `No ${filter === 'all' ? '' : `${STATE[filter].label.toLowerCase()} `}vacancies` : 'No open vacancies right now'}
            icon={<Briefcase className="h-6 w-6" />}
            action={manage ? <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Post a vacancy</Button> : undefined}
          >
            {manage ? 'Post a job here and everyone in the company sees it straight away.' : 'When HR posts a job, it shows up here.'}
          </Empty>
        ) : !items.length ? (
          <Empty title="No jobs match your search" icon={<Search className="h-6 w-6" />}>Try another word, or clear the search.</Empty>
        ) : (
          <Panel pad={false}>
            <ul className="divide-y divide-line" aria-label="Vacancies">
              {items.map((v) => (
                <li key={v.id}>
                  <button type="button" className={cn('flex w-full items-start gap-3 px-5 py-3.5 text-left hover:bg-hover', v.state === 'closed' && 'opacity-60')} onClick={() => setView(v)} aria-label={`${v.title}: see details`}>
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-tint text-accent" aria-hidden><Briefcase className="h-5 w-5" /></span>
                    <span className="min-w-0 flex-1">
                      <b className="block break-words text-[14px]">{v.title}</b>
                      <span className="block break-words text-xs text-dim">
                        {[v.department, JOB_TYPES[v.type], v.experience, v.salary].filter(Boolean).join(' · ')}
                      </span>
                      <span className="mt-1 flex flex-wrap gap-1">
                        {(manage || v.state !== 'open') && <Badge tone={STATE[v.state].tone}>{STATE[v.state].label}</Badge>}
                        <Badge tone="accent">{openingsText(v.openings)}</Badge>
                        <Badge>{v.branch?.name || 'Any branch'}</Badge>
                        {v.daysLeft != null && <Badge tone={v.daysLeft <= 3 ? 'warn' : 'neutral'}>{daysLeftText(v.daysLeft)}</Badge>}
                        {v.state === 'closed' && v.status === 'open' && <Badge>Last day passed</Badge>}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
      {opened && <VacancyView vacancy={opened} manage={manage} onEdit={() => { setEdit(opened); setView(null) }} onClose={() => setView(null)} />}
      {edit && <VacancyDialog vacancy={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  )
}

/** A vacancy's details. HR and the Super Admin also get Edit and Delete. */
function VacancyView({ vacancy: v, manage, onEdit, onClose }: { vacancy: Vacancy; manage: boolean; onEdit: () => void; onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const remove = useMutation({
    mutationFn: () => del(`/vacancies/${v.id}`),
    onSuccess: () => {
      toast.success('Vacancy deleted')
      qc.invalidateQueries({ queryKey: ['vacancies'] })
      onClose()
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={v.title}
      description={[v.department, JOB_TYPES[v.type], v.branch?.name || 'Any branch'].filter(Boolean).join(' · ')}
      footer={manage ? (
        <>
          <Button
            variant="ghost"
            className="mr-auto text-bad"
            disabled={remove.isPending}
            onClick={async () => (await confirm({ title: `Delete ${v.title}?`, body: 'Nobody will see this vacancy any more. To keep it on the list, mark it closed instead.', confirm: 'Delete', danger: true })).ok && remove.mutate()}
          >
            <Trash2 className="h-4 w-4" /> Delete
          </Button>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <Button onClick={onEdit}><Pencil className="h-4 w-4" /> Edit</Button>
        </>
      ) : <Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      <div className="space-y-4 text-[13.5px]">
        <div className="flex flex-wrap gap-1">
          <Badge tone={STATE[v.state].tone}>{STATE[v.state].label}</Badge>
          <Badge tone="accent">{openingsText(v.openings)}</Badge>
          {v.daysLeft != null && <Badge tone={v.daysLeft <= 3 ? 'warn' : 'neutral'}>{daysLeftText(v.daysLeft)}</Badge>}
        </div>
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {v.experience && <Detail label="Experience">{v.experience}</Detail>}
          {v.salary && <Detail label="Salary">{v.salary}</Detail>}
          {v.closesOn && <Detail label="Last day to apply">{dayLabel(v.closesOn, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })}</Detail>}
          {manage && v.postedBy && <Detail label="Posted by">{v.postedBy.name} · {dayLabel(v.createdAt.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' })}</Detail>}
        </dl>
        <div>
          <b className="block text-xs font-bold uppercase tracking-wider text-faint">About the job</b>
          <p className="mt-1 whitespace-pre-line break-words">{v.description}</p>
        </div>
        {v.skills.length > 0 && (
          <div>
            <b className="block text-xs font-bold uppercase tracking-wider text-faint">Skills</b>
            <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Skills">
              {v.skills.map((s) => <li key={s}><Badge>{s}</Badge></li>)}
            </ul>
          </div>
        )}
        {v.howToApply && (
          <div className="rounded-2xl bg-tint p-3">
            <b className="block text-xs font-bold text-accent">How to apply</b>
            <p className="mt-0.5 break-words">{v.howToApply}</p>
          </div>
        )}
      </div>
    </Dialog>
  )
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="break-words font-semibold">{children}</dd>
    </div>
  )
}

/** Post or edit a vacancy (HR and the Super Admin). */
function VacancyDialog({ vacancy, onClose }: { vacancy: Vacancy | null; onClose: () => void }) {
  const qc = useQueryClient()
  const branches = (useBranches().data || []).filter((b) => b.active || b.id === vacancy?.branchId)
  const [f, setF] = useState({
    title: vacancy?.title || '',
    department: vacancy?.department || '',
    branchId: vacancy?.branchId || '',
    type: vacancy?.type || ('full_time' as JobType),
    openings: String(vacancy?.openings ?? 1),
    experience: vacancy?.experience || '',
    salary: vacancy?.salary || '',
    skills: vacancy?.skills.join(', ') || '',
    description: vacancy?.description || '',
    howToApply: vacancy?.howToApply || '',
    closesOn: vacancy?.closesOn || '',
    status: vacancy?.status || ('open' as Status),
  })
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }))
  const { errors, onError } = useServerErrors()
  const body = {
    ...f,
    branchId: f.branchId || null,
    openings: Number(f.openings),
    skills: f.skills.split(',').map((s) => s.trim()).filter(Boolean),
    closesOn: f.closesOn || null,
  }
  const save = useMutation({
    mutationFn: () => (vacancy ? patch(`/vacancies/${vacancy.id}`, body) : post('/vacancies', body)),
    onSuccess: () => {
      toast.success(vacancy ? 'Vacancy saved' : 'Vacancy posted: everyone can see it now')
      qc.invalidateQueries({ queryKey: ['vacancies'] })
      onClose()
    },
    onError,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={vacancy ? 'Edit vacancy' : 'Post a vacancy'}
      description={vacancy ? undefined : 'Everyone in the company sees the open vacancies.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="vacancy-form" type="submit" loading={save.isPending}>{vacancy ? 'Save' : 'Post'}</Button>
        </>
      }
    >
      <form id="vacancy-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Field label="Job title" error={errors.title}><Input value={f.title} onChange={(e) => set('title', e.target.value)} maxLength={120} placeholder="e.g. CCTV Installation Technician" autoFocus /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Department" error={errors.department}><Input value={f.department} onChange={(e) => set('department', e.target.value)} maxLength={80} placeholder="e.g. Service" /></Field>
          {branches.length > 0 && (
            <Field label="Branch" error={errors.branchId}>
              <Select value={f.branchId} onChange={(e) => set('branchId', e.target.value)}>
                <option value="">Any branch</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Type" error={errors.type}>
            <Select value={f.type} onChange={(e) => set('type', e.target.value as JobType)}>
              {Object.entries(JOB_TYPES).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </Select>
          </Field>
          <Field label="Openings" error={errors.openings}><Input type="number" inputMode="numeric" min={1} max={999} step={1} value={f.openings} onChange={(e) => set('openings', e.target.value)} /></Field>
          <Field label="Experience" error={errors.experience}><Input value={f.experience} onChange={(e) => set('experience', e.target.value)} maxLength={60} placeholder="e.g. 1–3 years, or Freshers welcome" /></Field>
          <Field label="Salary" error={errors.salary}><Input value={f.salary} onChange={(e) => set('salary', e.target.value)} maxLength={80} placeholder="e.g. ₹18,000 – ₹25,000 a month" /></Field>
        </div>
        <Field label="About the job" error={errors.description} hint="What the person will do, the timings, and anything else people should know.">
          <Textarea rows={5} value={f.description} onChange={(e) => set('description', e.target.value)} maxLength={4000} />
        </Field>
        <Field label="Skills" error={errors.skills} hint="Separate them with commas.">
          <Input value={f.skills} onChange={(e) => set('skills', e.target.value)} placeholder="e.g. CCTV, Cabling, Tamil" />
        </Field>
        <Field label="How to apply" error={errors.howToApply}>
          <Input value={f.howToApply} onChange={(e) => set('howToApply', e.target.value)} maxLength={300} placeholder="e.g. Send your CV to HR, or tell HR who you are referring" />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Last day to apply" error={errors.closesOn} hint="Leave empty to keep it open until you close it.">
            <Input type="date" value={f.closesOn} min={f.status === 'open' ? ymd() : undefined} onChange={(e) => set('closesOn', e.target.value)} />
          </Field>
          <Field label="Status" error={errors.status}>
            <Segmented
              label="Status"
              value={f.status}
              onChange={(v) => set('status', v)}
              options={(Object.keys(STATE) as Status[]).map((k) => ({ value: k, label: STATE[k].label }))}
            />
          </Field>
        </div>
      </form>
    </Dialog>
  )
}
