import { useState, useSyncExternalStore } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, FileBarChart, MapPin, MessageCircle, Pencil, Phone, Target, Trash2 } from 'lucide-react'
import { del, patch } from '@/lib/api'
import { cn, fmtDateTime, fmtYmd, inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button, buttonClass } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Field, Select } from '@/components/ui/form'
import { Badge, ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { RecordChat } from '../chat/RecordChat'
import { mapsFor, PROJECT_COLOR, PROJECT_STATUSES, progressOf, projectKeys, useProject, waLink, type Project, type ProjectStatus } from './api'
import { ProjectForm } from './ProjectForm'
import { ProjectTasks } from './ProjectTasks'
import { ProjectFiles, ProjectHistory, ProjectMoney, ProjectTeam, ProjectTickets, useChatFiles } from './ProjectPanels'
import { BranchChip } from '../settings/Branches'

const LG = '(min-width: 1024px)'
const subscribe = (cb: () => void) => {
  const m = window.matchMedia(LG)
  m.addEventListener('change', cb)
  return () => m.removeEventListener('change', cb)
}
const useWide = () => useSyncExternalStore(subscribe, () => window.matchMedia(LG).matches, () => true)

function Overview({ p, onTab }: { p: Project; onTab: (t: string) => void }) {
  const pct = progressOf(p.tasks)
  const map = mapsFor(p)
  const can = useCan()
  const phone = p.contact.phone || p.customer?.phone || ''
  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-line p-3.5" aria-labelledby="project-customer">
        <p id="project-customer" className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-faint">Customer</p>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          <KV k="Customer" v={p.customer ? (can('customers.view') ? <Link className="text-accent" to={`/customers/${p.customer.id}`}>{p.customer.name}</Link> : p.customer.name) : null} />
          <KV k="Contact" v={p.contact.name} />
          <KV k="Phone" v={p.contact.phone} />
          <KV k="Email" v={p.contact.email} />
          <KV k="Company" v={p.contact.company} />
        </dl>
        {(phone || map) && (
          <div className="mt-3 flex flex-wrap gap-2">
            {phone && <a href={`tel:${phone}`} className={buttonClass({ variant: 'secondary', size: 'sm' })}><Phone className="h-4 w-4" /> Call</a>}
            {phone && <a href={waLink(phone)} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })}><MessageCircle className="h-4 w-4" /> WhatsApp</a>}
            {map && <a href={map} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })}><MapPin className="h-4 w-4" /> Map</a>}
          </div>
        )}
      </section>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3">
        <KV k="Project value" v={p.value ? inr(p.value) : null} />
        <KV k="Start" v={p.startDate ? fmtYmd(p.startDate) : null} />
        <KV k="Target end" v={p.endDate ? fmtYmd(p.endDate) : null} />
        <KV k="Project manager" v={p.owner?.name} />
        {p.lead && <KV k="From lead" v={<Link className="text-accent" to={`/leads/${p.lead.id}`}>#{p.lead.leadNo} {p.lead.name}</Link>} />}
        {!p.lead && p.fromLead && <KV k="From lead" v="A lead you cannot open" />}
        {p.lead && <KV k="Lead source" v={p.lead.source} />}
        {p.fromTicket && <KV k="From service ticket" v={`#${p.fromTicket.ticketNo}`} />}
        <KV k="Started by" v={p.createdBy?.name} />
        <KV k="Created" v={fmtDateTime(p.createdAt)} />
        {p.completedAt && <KV k="Completed" v={fmtDateTime(p.completedAt)} />}
      </dl>
      <div>
        <p className="text-[11px] font-bold uppercase tracking-wider text-faint">Site</p>
        <p className="mt-0.5 whitespace-pre-line text-[13.5px] font-semibold">{p.siteAddress || '—'}</p>
        {map && (
          <a href={map} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-[13px] font-bold text-accent">
            <MapPin className="h-4 w-4" /> Open in Google Maps
          </a>
        )}
      </div>
      <div>
        <p className="text-[11px] font-bold uppercase tracking-wider text-faint">Scope of work</p>
        <p className="mt-0.5 whitespace-pre-wrap text-[13.5px]">{p.scopeNotes || <span className="text-faint">Not written yet.</span>}</p>
      </div>
      <button type="button" onClick={() => onTab('tasks')} className="block w-full rounded-2xl border border-line p-3 text-left hover:border-accent/50">
        <span className="mb-1.5 flex items-center justify-between text-[13px] font-bold">
          <span>Progress</span>
          <span className="text-dim">{p.tasks.total ? `${p.tasks.done} of ${p.tasks.total} tasks done · ${p.tasks.doing} in progress` : 'No tasks yet'}</span>
        </span>
        <span className="block h-2 overflow-hidden rounded-full bg-s2" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Task progress">
          <span className="block h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
        </span>
      </button>
    </div>
  )
}

export default function ProjectDetail() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const can = useCan()
  const profile = useAuth((s) => s.profile)
  const confirm = useConfirm()
  const wide = useWide()
  const [sp, setSp] = useSearchParams()
  const [edit, setEdit] = useState(false)
  const { data: p, error, refetch } = useProject(id)
  const chatFiles = useChatFiles({ id })
  const status = useMutation({
    mutationFn: (s: ProjectStatus) => patch<Project>(`/projects/${id}`, { status: s }),
    onSuccess: (r) => { qc.setQueryData(projectKeys.detail(id), r); qc.invalidateQueries({ queryKey: projectKeys.all }); toast.success(`Status: ${r.status}`) },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: () => del(`/projects/${id}`),
    onSuccess: () => { toast.success('Project deleted'); qc.invalidateQueries({ queryKey: projectKeys.all }); navigate('/projects') },
    onError: errMsg,
  })

  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (!p) return <SkeletonRows rows={8} />

  const showTickets = allowed(profile, { perm: 'services.view', feature: 'service' })
  const showMoney = can('billing.view') || can('payments.view')
  const showChat = can('chat.use')
  const tabs = [
    ['overview', 'Overview'],
    ['tasks', `Tasks${p.tasks.total ? ` · ${p.tasks.total}` : ''}`],
    ['team', `Team · ${p.members.length}`],
    ['files', `Files${p.files.length + (chatFiles.data?.length || 0) ? ` · ${p.files.length + (chatFiles.data?.length || 0)}` : ''}`],
    ...(showTickets ? [['tickets', `Tickets${p.linked.services ? ` · ${p.linked.services}` : ''}`]] : []),
    ...(showMoney ? [['money', 'Money']] : []),
    ['history', 'History'],
    ...(showChat && !wide ? [['discussion', 'Discussion']] : []),
  ] as [string, string][]
  const asked = sp.get('tab') || 'overview'
  const tab = tabs.some(([k]) => k === asked) ? asked : 'overview'
  const setTab = (t: string) => setSp(t === 'overview' ? {} : { tab: t }, { replace: true })
  const phone = p.contact.phone || p.customer?.phone || ''
  const map = mapsFor(p)

  return (
    <div className="page-in">
      <Link to="/projects" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> Projects
      </Link>
      <div className="mb-5 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-72">
          <div className="kick">Project #{p.projectNo}</div>
          <h1 className="text-[26px] font-extrabold leading-tight tracking-tight">{p.name}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            {p.can.edit ? (
              <Field label={<span className="sr-only">Project status</span>} className="[&>label]:mb-0">
                <Select value={p.status} disabled={status.isPending} onChange={(e) => status.mutate(e.target.value as ProjectStatus)} className="h-8 w-auto py-0 text-xs font-bold" style={{ color: PROJECT_COLOR[p.status] }}>
                  {PROJECT_STATUSES.map((s) => <option key={s}>{s}</option>)}
                </Select>
              </Field>
            ) : (
              <Badge color={PROJECT_COLOR[p.status]}>{p.status}</Badge>
            )}
            <BranchChip id={p.branchId} />
            {p.fromLead && <Badge tone="info"><Target className="mr-1 inline h-3 w-3" />From a lead</Badge>}
            {(p.customer?.name || p.contact.company) && <span className="text-[13px] text-dim">{p.customer?.name || p.contact.company}</span>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {phone && <a href={`tel:${phone}`} className={buttonClass({ variant: 'secondary' })}><Phone className="h-4 w-4" /> Call</a>}
          {phone && <a href={waLink(phone)} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary' })}><MessageCircle className="h-4 w-4" /> WhatsApp</a>}
          {map && <a href={map} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary' })}><MapPin className="h-4 w-4" /> Map</a>}
          <Link to={`/projects/${p.id}/report`} className={buttonClass({ variant: 'secondary' })}><FileBarChart className="h-4 w-4" /> Report</Link>
          {p.can.edit && <Button variant="secondary" onClick={() => setEdit(true)}><Pencil className="h-4 w-4" /> Edit</Button>}
          {p.can.delete && (
            <Button
              variant="ghost"
              aria-label="Delete project"
              onClick={async () => (await confirm({ title: `Delete project #${p.projectNo}?`, body: 'The project and its tasks are removed. Linked tickets and bills stay as they are.', confirm: 'Delete', danger: true })).ok && remove.mutate()}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <div className={cn('grid gap-4', showChat && wide && 'lg:grid-cols-[minmax(0,1fr)_380px]')}>
        <Panel className="min-w-0">
          <div className="scrollbar-thin -mx-5 -mt-1 mb-4 flex gap-1 overflow-x-auto border-b border-line px-5" role="tablist" aria-label="Project sections">
            {tabs.map(([k, label]) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn('-mb-px shrink-0 border-b-2 px-3 pb-2.5 text-[13px] font-bold', tab === k ? 'border-accent text-accent' : 'border-transparent text-dim hover:text-fg')}>
                {label}
              </button>
            ))}
          </div>
          <div role="tabpanel">
            {tab === 'overview' && <Overview p={p} onTab={setTab} />}
            {tab === 'tasks' && <ProjectTasks project={p} />}
            {tab === 'team' && <ProjectTeam project={p} />}
            {tab === 'files' && <ProjectFiles project={p} />}
            {tab === 'tickets' && <ProjectTickets project={p} />}
            {tab === 'money' && <ProjectMoney project={p} />}
            {tab === 'history' && <ProjectHistory project={p} services={showTickets} docs={can('billing.view')} />}
            {tab === 'discussion' && <RecordChat kind="project" id={p.id} bare details height="h-[60dvh]" className="-mx-5 -mb-5 overflow-hidden rounded-b-panel" />}
          </div>
        </Panel>
        {showChat && wide && (
          <div className="min-w-0">
            <RecordChat kind="project" id={p.id} title={`Project team · ${p.members.length} ${p.members.length === 1 ? 'person' : 'people'}`} details height="h-[calc(100dvh-16rem)] min-h-[22rem]" className="lg:sticky lg:top-20" />
          </div>
        )}
      </div>
      {p.can.edit && <ProjectForm open={edit} onOpenChange={setEdit} project={p} />}
    </div>
  )
}
