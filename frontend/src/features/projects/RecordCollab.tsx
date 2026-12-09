import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FolderKanban, FolderPlus } from 'lucide-react'
import { get, post } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button, buttonClass } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Badge, Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { RecordChat } from '../chat/RecordChat'
import { PROJECT_COLOR, projectKeys, type ForRecord } from './api'

type Kind = 'lead' | 'service'

/**
 * The project made from a lead or ticket, and "create it" (asks first, then opens the project).
 * The link query runs only when `enabled` (the viewer has projects.view and the leads feature).
 */
export function useRecordProject(kind: Kind, id: string, enabled = true) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const what = kind === 'lead' ? 'lead' : 'ticket'
  const q = useQuery({ queryKey: projectKeys.forRecord(kind, id), queryFn: () => get<ForRecord>(`/projects/for/${kind}/${id}`), retry: false, enabled })
  const create = useMutation({
    mutationFn: () => post<{ project: { id: string; projectNo: number }; existed: boolean }>(`/projects/for/${kind}/${id}`, {}),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: projectKeys.all })
      toast.success(r.existed ? 'Opening the existing project' : `Project #${r.project.projectNo} created`)
      navigate(`/projects/${r.project.id}`)
    },
    onError: errMsg,
  })
  const start = async () =>
    (await confirm({ title: `Create a project from this ${what}?`, body: `The customer, contact and site details are copied, and the ${what} is linked to it. You can edit everything afterwards.`, confirm: 'Create project' })).ok && create.mutate()
  return { q, create, start, what }
}

/**
 * "Convert to project" for a lead's action bar: opens the linked project when there is one, else
 * creates it (projects.create). Renders nothing for people who cannot use projects.
 */
export function ConvertToProject({ kind, id, className }: { kind: Kind; id: string; className?: string }) {
  const profile = useAuth((s) => s.profile)
  const may = allowed(profile, { perm: 'projects.view', feature: 'leads' })
  const can = useCan()
  const { q, create, start } = useRecordProject(kind, id, may)
  if (!may || q.error || !q.data || q.data.hidden) return null
  const p = q.data.project
  if (p)
    return (
      <Link to={`/projects/${p.id}`} className={cn(buttonClass({ variant: 'secondary' }), className)}>
        <FolderKanban className="h-4 w-4" /> Project #{p.projectNo}
      </Link>
    )
  if (!can('projects.create')) return null
  return (
    <Button variant="secondary" className={className} loading={create.isPending} onClick={start}>
      <FolderPlus className="h-4 w-4" /> {kind === 'lead' ? 'Convert to project' : 'Create project'}
    </Button>
  )
}

function ProjectLink({ kind, id }: { kind: Kind; id: string }) {
  const can = useCan()
  const { q, create, start, what } = useRecordProject(kind, id)
  if (q.error || !q.data) return null
  const p = q.data.project
  return (
    <Panel title={<span className="flex items-center gap-2"><FolderKanban className="h-4 w-4 text-accent" /> Project</span>}>
      {p ? (
        <Link to={`/projects/${p.id}`} className="block rounded-2xl border border-line p-3 hover:border-accent/50">
          <p className="text-[11px] font-bold text-faint">#{p.projectNo}</p>
          <b className="block text-[13.5px]">{p.name}</b>
          <Badge color={PROJECT_COLOR[p.status]} className="mt-1.5">{p.status}</Badge>
          <span className="mt-2 block text-xs font-bold text-accent">Open project</span>
        </Link>
      ) : q.data.hidden ? (
        <p className="text-[13px] text-dim">A project already exists for this {what}. Ask its project manager to add you to the team.</p>
      ) : (
        <>
          <p className="mb-3 text-[13px] text-dim">
            {kind === 'lead' ? 'Won the deal? Track the installation as a project with a team, tasks, files and money.' : 'Bigger than a single visit? Run it as a project with a team, tasks and files.'}
          </p>
          {can('projects.create') ? (
            <Button size="sm" loading={create.isPending} onClick={start}>
              <FolderPlus className="h-4 w-4" /> {kind === 'lead' ? 'Convert to project' : 'Create project'}
            </Button>
          ) : (
            <p className="text-xs text-faint">No project yet.</p>
          )}
        </>
      )}
    </Panel>
  )
}

/**
 * Team discussion and project link for a lead or service ticket page. Each part shows only when
 * the viewer may use it (chat.use; projects.view and the plan's leads feature).
 */
export function RecordCollab({ kind, id, className }: { kind: Kind; id: string; className?: string }) {
  const profile = useAuth((s) => s.profile)
  const chat = allowed(profile, { perm: 'chat.use' })
  const projects = allowed(profile, { perm: 'projects.view', feature: 'leads' })
  if (!chat && !projects) return null
  return (
    <div className={cn('mt-4 grid gap-4', chat && projects && 'lg:grid-cols-3', className)}>
      {chat && <RecordChat kind={kind} id={id} details className={projects ? 'lg:col-span-2' : undefined} />}
      {projects && <div><ProjectLink kind={kind} id={id} /></div>}
    </div>
  )
}
