import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import type { FileRef, Id, Payment, Service } from '@/lib/types'

export const PROJECT_STATUSES = ['Planning', 'In progress', 'On hold', 'Completed', 'Cancelled'] as const
export type ProjectStatus = (typeof PROJECT_STATUSES)[number]
export const PROJECT_COLOR: Record<ProjectStatus, string> = {
  Planning: '#8a63d2',
  'In progress': '#2f7de1',
  'On hold': '#b07d0e',
  Completed: '#2e9e6a',
  Cancelled: '#8b8a9b',
}

export const TASK_STATUSES = ['todo', 'doing', 'done'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]
export const TASK_LABEL: Record<TaskStatus, string> = { todo: 'To do', doing: 'Doing', done: 'Done' }
export const TASK_COLOR: Record<TaskStatus, string> = { todo: '#8b8a9b', doing: '#2f7de1', done: '#2e9e6a' }

type Person = { id: Id; name: string }
export type Contact = { name?: string; phone?: string; email?: string; company?: string }
export type TaskCounts = { total: number; done: number; doing: number }

export type ProjectCard = {
  branchId?: Id | null
  id: Id
  projectNo: number
  name: string
  status: ProjectStatus
  customer: { id: Id; name: string; company?: string } | null
  contact: Contact
  siteAddress?: string
  startDate?: string
  endDate?: string
  value: number
  owner: Person | null
  team: Person[]
  tasks: TaskCounts
  fromLead: boolean
  /** The service ticket the project was made from. */
  fromTicket: { id: Id; ticketNo: number } | null
  updatedAt: string
  createdAt: string
}

export type ProjectMember = { id: Id; name: string; title: string; role: string; active: boolean }
export type ProjectFile = FileRef & { mine: boolean; by: string }
/** A file or photo shared in the project's team chat. */
export type ChatFile = FileRef & { messageId: Id; sharedBy: string; sharedAt: string }

export type Project = Omit<ProjectCard, 'customer' | 'team'> & {
  mapUrl?: string
  scopeNotes?: string
  completedAt?: string | null
  customer: { id: Id; name: string; company?: string; phone?: string; email?: string; address?: string } | null
  createdBy: Person | null
  lead: { id: Id; leadNo: number; name: string; stage: string; source: string } | null
  members: ProjectMember[]
  files: ProjectFile[]
  linked: { services: number; docs: number }
  can: { edit: boolean; delete: boolean; member: boolean; addFiles: boolean }
}

export type ProjectTask = {
  id: Id
  projectId: Id
  title: string
  notes?: string
  assigneeId: Person | null
  dueDate?: string
  status: TaskStatus
  order: number
  doneAt?: string | null
  doneBy?: Person | null
  createdBy?: Person | null
  createdAt: string
}

export type ProjectStats = { byStatus: Partial<Record<ProjectStatus, number>>; active: number; closed: number; total: number }

export type FinanceDoc = { id: Id; type: string; number: string; status: string; date: string; total: number; paid: number; linkedBy: 'manual' | 'lead' | 'ticket' }
export type Finance = {
  summary: { quoted: number | null; invoiced: number | null; received: number | null; outstanding: number | null }
  docs: FinanceDoc[] | null
  payments: Payment[] | null
}

export type Linkable = {
  needsCustomer: boolean
  services: Pick<Service, 'id' | 'ticketNo' | 'kind' | 'issueType' | 'status' | 'createdAt'>[]
  docs: { id: Id; type: string; number: string; status: string; date: string; totals?: { grandTotal: number } }[]
}

export type HistoryEntry = { id: Id; userName?: string; action: string; summary?: string; createdAt: string }

export type ForRecord = { project: Pick<Project, 'id' | 'projectNo' | 'name' | 'status'> | null; hidden: boolean }

export type ProjectReport = {
  org: { name?: string; legalName?: string; address?: string; phone?: string; email?: string; gstin?: string }
  project: Project
  tasks: ProjectTask[]
  services: Service[] | null
  finance: Finance | null
  history: HistoryEntry[]
  generatedAt: string
  generatedBy?: string
}

/** Keys start with "project" so the server's `changed { entity: 'project' }` events refresh them. */
export const projectKeys = {
  all: ['project'] as const,
  list: (f: unknown) => ['project', 'list', f] as const,
  stats: ['project', 'stats'] as const,
  detail: (id: Id) => ['project', id] as const,
  tasks: (id: Id) => ['project', id, 'tasks'] as const,
  services: (id: Id) => ['project', id, 'services'] as const,
  finance: (id: Id) => ['project', id, 'finance'] as const,
  linkable: (id: Id) => ['project', id, 'linkable'] as const,
  history: (id: Id) => ['project', id, 'history'] as const,
  chatFiles: (id: Id) => ['project', id, 'chat-files'] as const,
  candidates: (id: Id) => ['project', id, 'candidates'] as const,
  forRecord: (kind: string, id: Id) => ['project', 'for', kind, id] as const,
}

export const useProject = (id: Id) => useQuery({ queryKey: projectKeys.detail(id), queryFn: () => get<Project>(`/projects/${id}`) })

export const progressOf = (t: TaskCounts) => (t.total ? Math.round((t.done / t.total) * 100) : 0)

/** Maps link built from the site address when no link was saved. */
export const mapsFor = (p: Pick<Project, 'mapUrl' | 'siteAddress'>) =>
  p.mapUrl || (p.siteAddress ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.siteAddress)}` : '')

export const waLink = (phone: string) => {
  const d = phone.replace(/\D/g, '')
  return `https://wa.me/${d.length === 10 ? `91${d}` : d}`
}
