import { useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Crown, Download, FileBarChart, FileText, Link2, MessageSquare, MoreVertical, Paperclip, Trash2, Unlink, UserMinus, UserPlus } from 'lucide-react'
import { del, get, patch, post } from '@/lib/api'
import { fmtBytes, uploadFile, uploadPhoto } from '@/lib/files'
import { DOC_LABEL, SERVICE_COLOR, type DocType, type FileRef, type Payment, type Service } from '@/lib/types'
import { cn, fmtDate, fmtDateTime, inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Field, Select } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { errMsg } from '../shared'
import { PeoplePicker } from '../chat/People'
import { projectKeys, type ChatFile, type Finance, type HistoryEntry, type Linkable, type Project } from './api'

export const FILE_PURPOSE = 'project.file'
const ref = <T extends { id: string }>(v: T | string | null | undefined) => (v && typeof v === 'object' ? v : null)

// ---------------------------------------------------------------- Team

function AddPeople({ project, open, onOpenChange }: { project: Project; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [picked, setPicked] = useState<string[]>([])
  const cand = useQuery({ queryKey: projectKeys.candidates(project.id), queryFn: () => get<{ id: string; name: string; title: string; role: string }[]>(`/projects/${project.id}/candidates`), enabled: open })
  const add = useMutation({
    mutationFn: () => post<Project>(`/projects/${project.id}/members`, { add: picked }),
    onSuccess: (p) => {
      qc.setQueryData(projectKeys.detail(project.id), p)
      qc.invalidateQueries({ queryKey: projectKeys.all })
      toast.success(picked.length === 1 ? 'Added to the team' : `${picked.length} people added`)
      setPicked([])
      onOpenChange(false)
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => { onOpenChange(o); if (!o) setPicked([]) }}
      title="Add to the team"
      description="Team members see this project even if their role only shows their own records, and join its discussion."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!picked.length} loading={add.isPending} onClick={() => add.mutate()}>Add {picked.length || ''}</Button>
        </>
      }
    >
      {cand.error ? (
        <ErrorState error={cand.error} onRetry={cand.refetch} />
      ) : (
        <PeoplePicker
          people={cand.data}
          loading={cand.isLoading}
          selected={picked}
          onToggle={(id, on) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)))}
          emptyText="Everyone whose role can open projects is already on the team"
        />
      )}
    </Dialog>
  )
}

export function ProjectTeam({ project }: { project: Project }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const can = useCan()
  const me = useAuth((s) => s.profile?.user.id)
  const [adding, setAdding] = useState(false)
  const editor = project.can.edit
  // Opens the direct chat with a team member (created on first use).
  const message = useMutation({ mutationFn: (userId: string) => post<{ id: string }>('/chats/dm', { userId }), onSuccess: (c) => navigate(`/chat?c=${c.id}`), onError: errMsg })
  const set = (p: Project) => {
    qc.setQueryData(projectKeys.detail(project.id), p)
    qc.invalidateQueries({ queryKey: projectKeys.all })
  }
  const remove = useMutation({ mutationFn: (id: string) => post<Project>(`/projects/${project.id}/members`, { remove: [id] }), onSuccess: (p) => { set(p); toast.success('Removed from the team') }, onError: errMsg })
  const owner = useMutation({ mutationFn: (id: string) => patch<Project>(`/projects/${project.id}`, { ownerId: id }), onSuccess: (p) => { set(p); toast.success(`${p.owner?.name} is now the project manager`) }, onError: errMsg })
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="flex-1 text-[13px] text-dim">{project.members.length} {project.members.length === 1 ? 'person' : 'people'} on this project. Removing someone returns their open tasks to “anyone”.</p>
        {editor && <Button size="sm" onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> Add people</Button>}
      </div>
      <ul className="divide-y divide-line rounded-2xl border border-line">
        {project.members.map((m) => {
          const isOwner = m.id === project.owner?.id
          return (
            <li key={m.id} className="flex items-center gap-3 px-3 py-2.5">
              <Avatar name={m.name} />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-bold">
                  {m.name}{m.id === me && <span className="font-semibold text-faint">(you)</span>}
                  {isOwner && <Badge tone="accent"><Crown className="mr-1 inline h-3 w-3" />Project manager</Badge>}
                  {!m.active && <Badge tone="warn">Inactive</Badge>}
                </p>
                <p className="truncate text-xs text-dim">{[m.title, m.role].filter(Boolean).join(' · ')}</p>
              </div>
              {can('chat.use') && m.id !== me && m.active && (
                <Button size="sm" variant="secondary" loading={message.isPending && message.variables === m.id} onClick={() => message.mutate(m.id)} aria-label={`Message ${m.name}`}>
                  <MessageSquare className="h-4 w-4" /> <span className="hidden sm:inline">Message</span>
                </Button>
              )}
              {editor && !isOwner && (
                <Menu>
                  <MenuTrigger asChild>
                    <Button size="icon" variant="ghost" aria-label={`Manage ${m.name}`}><MoreVertical className="h-4 w-4" /></Button>
                  </MenuTrigger>
                  <MenuContent>
                    {m.active && <MenuItem onSelect={() => owner.mutate(m.id)}><Crown className="h-4 w-4" /> Make project manager</MenuItem>}
                    <MenuItem danger onSelect={async () => (await confirm({ title: `Remove ${m.name} from the team?`, body: 'They lose access unless their role can see every project.', confirm: 'Remove', danger: true })).ok && remove.mutate(m.id)}>
                      <UserMinus className="h-4 w-4" /> Remove from team
                    </MenuItem>
                  </MenuContent>
                </Menu>
              )}
            </li>
          )
        })}
      </ul>
      {editor && <AddPeople project={project} open={adding} onOpenChange={setAdding} />}
    </div>
  )
}

// ---------------------------------------------------------------- Files

export function ProjectFiles({ project }: { project: Project }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(0)
  const refresh = () => qc.invalidateQueries({ queryKey: projectKeys.detail(project.id) })
  const upload = async (list: FileList) => {
    const picked = [...list].slice(0, 20)
    setBusy(picked.length)
    const done: FileRef[] = []
    for (const f of picked) {
      try {
        done.push(f.type.startsWith('image/') ? await uploadPhoto(f, FILE_PURPOSE) : await uploadFile(f, FILE_PURPOSE))
      } catch (e) {
        errMsg(e)
      }
      setBusy((n) => n - 1)
    }
    if (!done.length) return
    try {
      await post(`/projects/${project.id}/files`, { fileIds: done.map((f) => f.id) })
      toast.success(done.length === 1 ? 'File added' : `${done.length} files added`)
      refresh()
    } catch (e) {
      errMsg(e)
    }
  }
  const remove = useMutation({ mutationFn: (id: string) => del(`/projects/${project.id}/files/${id}`), onSuccess: () => { toast.success('File removed'); refresh() }, onError: errMsg })
  const askRemove = async (f: FileRef) => (await confirm({ title: `Remove ${f.name}?`, confirm: 'Remove', danger: true })).ok && remove.mutate(f.id)
  const chat = useChatFiles(project)
  // Files uploaded to the project and files shared in its team chat, newest first.
  const rows = [
    ...project.files.map((f) => ({ key: `p-${f.id}`, file: f as FileRef, by: f.by, at: f.createdAt, chat: false, removable: project.can.edit || f.mine })),
    ...(chat.data || []).map((f) => ({ key: `c-${f.messageId}-${f.id}`, file: f as FileRef, by: f.sharedBy, at: f.sharedAt, chat: true, removable: false })),
  ].sort((a, b) => new Date(b.at || 0).getTime() - new Date(a.at || 0).getTime())

  return (
    <div>
      {project.can.addFiles && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Button size="sm" loading={busy > 0} onClick={() => input.current?.click()}>
            <Paperclip className="h-4 w-4" /> {busy > 0 ? `Uploading ${busy}…` : 'Add photos or documents'}
          </Button>
          <span className="text-xs text-faint">Site photos, drawings, quotes, handover sheets. Up to 20 at a time.</span>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
            aria-label="Add photos or documents"
            onChange={(e) => {
              if (e.target.files?.length) void upload(e.target.files)
              e.target.value = ''
            }}
          />
        </div>
      )}
      {chat.error && <p className="mb-3 text-xs text-bad">Files from the team chat could not be loaded.</p>}
      {!rows.length ? (
        chat.isLoading ? (
          <SkeletonRows rows={3} />
        ) : (
          <Empty title="No files yet">{project.can.addFiles ? 'Add site photos and documents for the team. Files shared in the team chat appear here too.' : 'Files the team adds or shares in the chat appear here.'}</Empty>
        )
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line">
          {rows.map(({ key, file: f, by, at, chat: fromChat, removable }) => (
            <li key={key} className="flex items-center gap-3 px-3 py-2.5 text-[13px]">
              {f.mime.startsWith('image/') ? (
                <a href={f.url} target="_blank" rel="noreferrer" className="shrink-0" title={f.name}>
                  <img src={f.url} alt={f.name} loading="lazy" className="h-10 w-10 rounded-lg border border-line object-cover" />
                </a>
              ) : (
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-s2"><FileText className="h-5 w-5 text-faint" /></span>
              )}
              <div className="min-w-0 flex-1">
                <a href={f.url} target="_blank" rel="noreferrer" className="block truncate font-bold hover:text-accent">{f.name}</a>
                <p className="truncate text-xs text-faint">{[fmtBytes(f.size), by, at ? fmtDateTime(at) : ''].filter(Boolean).join(' · ')}</p>
              </div>
              {fromChat && <Badge tone="accent" className="hidden sm:inline-flex">From chat</Badge>}
              <a href={f.url} download={f.name} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'ghost', size: 'icon' })} aria-label={`Download ${f.name}`}>
                <Download className="h-4 w-4" />
              </a>
              {removable && (
                <Button size="icon" variant="ghost" onClick={() => askRemove(f)} aria-label={`Remove ${f.name}`}><Trash2 className="h-4 w-4" /></Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Files shared in the project's team chat (for people with chat access). */
export function useChatFiles(project: Pick<Project, 'id'>) {
  const can = useCan()
  return useQuery({ queryKey: projectKeys.chatFiles(project.id), queryFn: () => get<ChatFile[]>(`/projects/${project.id}/chat-files`), enabled: can('chat.use') })
}

// ---------------------------------------------------------------- Linked tickets

function useLinkable(project: Project, enabled: boolean) {
  return useQuery({ queryKey: projectKeys.linkable(project.id), queryFn: () => get<Linkable>(`/projects/${project.id}/linkable`), enabled: enabled && project.can.edit })
}

function LinkPicker({ label, options, onLink, busy, needsCustomer, emptyText }: { label: string; options: { id: string; label: string }[] | undefined; onLink: (id: string) => void; busy: boolean; needsCustomer?: boolean; emptyText: string }) {
  const [pick, setPick] = useState('')
  if (needsCustomer) return <p className="text-xs text-faint">Link a customer to the project (Edit) to attach their {label.toLowerCase()}.</p>
  if (options && !options.length) return <p className="text-xs text-faint">{emptyText}</p>
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (pick) { onLink(pick); setPick('') } }}>
      <Field label={`Link ${label.toLowerCase()}`} className="min-w-0 flex-1 basis-56">
        <Select value={pick} onChange={(e) => setPick(e.target.value)} disabled={!options}>
          <option value="">{options ? 'Choose…' : 'Loading…'}</option>
          {options?.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </Select>
      </Field>
      <Button type="submit" variant="secondary" disabled={!pick} loading={busy}><Link2 className="h-4 w-4" /> Link</Button>
    </form>
  )
}

/** Linked tickets (same query for the Tickets tab and the History summary). */
const useProjectServices = (project: Project, enabled = true) =>
  useQuery({ queryKey: projectKeys.services(project.id), queryFn: () => get<{ data: Service[]; hidden: number }>(`/projects/${project.id}/services`), enabled })
/** Project money (same query for the Money tab and the History summary). */
const useProjectFinance = (project: Project, enabled = true) => useQuery({ queryKey: projectKeys.finance(project.id), queryFn: () => get<Finance>(`/projects/${project.id}/finance`), enabled })

export function ProjectTickets({ project }: { project: Project }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const q = useProjectServices(project)
  const linkable = useLinkable(project, true)
  const refresh = () => qc.invalidateQueries({ queryKey: projectKeys.detail(project.id) })
  const link = useMutation({ mutationFn: (serviceId: string) => post(`/projects/${project.id}/services`, { serviceId }), onSuccess: () => { toast.success('Ticket linked'); refresh() }, onError: errMsg })
  const unlink = useMutation({ mutationFn: (sid: string) => del(`/projects/${project.id}/services/${sid}`), onSuccess: () => { toast.success('Ticket unlinked'); refresh() }, onError: errMsg })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={3} />
  return (
    <div className="space-y-4">
      {project.can.edit && (
        <LinkPicker
          label="Tickets"
          needsCustomer={linkable.data?.needsCustomer}
          options={linkable.data?.services.map((s) => ({ id: s.id, label: `#${s.ticketNo} · ${s.issueType || s.kind} · ${s.status}` }))}
          onLink={(id) => link.mutate(id)}
          busy={link.isPending}
          emptyText="This customer has no other tickets to link."
        />
      )}
      {!q.data.data.length ? (
        <Empty title="No linked tickets">Service tickets and jobs for this work appear here, with their dues counted in the project money.</Empty>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line">
          {q.data.data.map((s) => {
            const due = Math.max(0, s.charges - s.discount - s.paid)
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                <Link to={`/services/${s.id}`} className="min-w-0 flex-1 basis-52 hover:text-accent">
                  <b className="text-[13.5px]">#{s.ticketNo} {s.issueType || s.kind}</b>
                  <span className="block truncate text-xs text-dim">{[s.technicianId?.name || 'Not assigned', fmtDate(s.createdAt)].join(' · ')}</span>
                </Link>
                <Badge color={SERVICE_COLOR[s.status]}>{s.status}</Badge>
                <span className={cn('w-24 text-right text-[13px] tabular-nums', due > 0 ? 'font-bold' : 'text-faint')}>{due > 0 ? `${inr(due)} due` : 'No dues'}</span>
                {project.can.edit && (
                  <Button size="icon" variant="ghost" aria-label={`Unlink ticket #${s.ticketNo}`} onClick={async () => (await confirm({ title: `Unlink ticket #${s.ticketNo}?`, body: 'The ticket stays; it is only removed from this project.', confirm: 'Unlink' })).ok && unlink.mutate(s.id)}>
                    <Unlink className="h-4 w-4" />
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {q.data.hidden > 0 && <p className="text-xs text-faint">{q.data.hidden} more linked {q.data.hidden === 1 ? 'ticket is' : 'tickets are'} outside what your role can see.</p>}
    </div>
  )
}

// ---------------------------------------------------------------- Money

const LINKED_BY = { manual: 'Linked by hand', lead: 'From the lead', ticket: 'From a linked ticket' }

function Tile({ label, value, tone }: { label: string; value: number | null; tone?: string }) {
  if (value === null) return null
  return (
    <div className="rounded-2xl border border-line bg-surface p-3.5">
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
      <p className={cn('mt-1 text-lg font-extrabold tabular-nums', tone)}>{inr(value)}</p>
    </div>
  )
}

export function ProjectMoney({ project }: { project: Project }) {
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const q = useProjectFinance(project)
  const linkDocs = project.can.edit && can('billing.view')
  const linkable = useLinkable(project, linkDocs)
  const refresh = () => qc.invalidateQueries({ queryKey: projectKeys.detail(project.id) })
  const link = useMutation({ mutationFn: (docId: string) => post(`/projects/${project.id}/docs`, { docId }), onSuccess: () => { toast.success('Document linked'); refresh() }, onError: errMsg })
  const unlink = useMutation({ mutationFn: (docId: string) => del(`/projects/${project.id}/docs/${docId}`), onSuccess: () => { toast.success('Document unlinked'); refresh() }, onError: errMsg })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={3} />
  const { summary, docs, payments } = q.data
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Tile label="Quoted" value={summary.quoted} />
        <Tile label="Invoiced" value={summary.invoiced} />
        <Tile label="Received" value={summary.received} tone="text-ok" />
        <Tile label="Outstanding" value={summary.outstanding} tone={summary.outstanding ? 'text-bad' : undefined} />
      </div>
      <p className="text-xs text-faint">
        Counts documents raised from the project’s lead, against its linked tickets, and any linked by hand. Outstanding includes unbilled dues on linked tickets.
        {project.value > 0 && <> Project value: <b className="text-dim">{inr(project.value)}</b>.</>}
      </p>
      {linkDocs && (
        <LinkPicker
          label="Documents"
          needsCustomer={linkable.data?.needsCustomer}
          options={linkable.data?.docs.filter((d) => !docs?.some((x) => x.id === d.id)).map((d) => ({ id: d.id, label: `${d.number} · ${DOC_LABEL[d.type as DocType] || d.type} · ${inr(d.totals?.grandTotal || 0)}` }))}
          onLink={(id) => link.mutate(id)}
          busy={link.isPending}
          emptyText="This customer has no other documents to link."
        />
      )}
      {docs && (
        <section>
          <h4 className="mb-2 text-[13px] font-extrabold">Documents</h4>
          {!docs.length ? (
            <p className="text-[13px] text-faint">No quotations or invoices yet.</p>
          ) : (
            <ul className="divide-y divide-line rounded-2xl border border-line">
              {docs.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                  <Link to={`/billing/${d.id}`} className="min-w-0 flex-1 basis-48 hover:text-accent">
                    <b className="text-[13.5px]">{d.number}</b> <span className="text-xs text-dim">{DOC_LABEL[d.type as DocType] || d.type}</span>
                    <span className="block text-xs text-faint">{fmtDate(d.date)} · {LINKED_BY[d.linkedBy]}</span>
                  </Link>
                  <Badge>{d.status}</Badge>
                  <span className="w-28 text-right text-[13px] font-bold tabular-nums">{inr(d.total)}</span>
                  {linkDocs && d.linkedBy === 'manual' && (
                    <Button size="icon" variant="ghost" aria-label={`Unlink ${d.number}`} onClick={async () => (await confirm({ title: `Unlink ${d.number}?`, body: 'The document stays in Billing; it is only removed from this project.', confirm: 'Unlink' })).ok && unlink.mutate(d.id)}>
                      <Unlink className="h-4 w-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {payments && (
        <section>
          <h4 className="mb-2 text-[13px] font-extrabold">Payments received</h4>
          {!payments.length ? (
            <p className="text-[13px] text-faint">No payments yet.</p>
          ) : (
            <ul className="divide-y divide-line rounded-2xl border border-line">
              {payments.map((p: Payment) => (
                <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-[13px]">
                  <span className="min-w-0 flex-1 basis-48">
                    <b>{fmtDate(p.receivedAt)}</b> <span className="text-dim">· {p.mode}{p.reference ? ` · ${p.reference}` : ''}</span>
                    <span className="block text-xs text-faint">
                      {[ref(p.docId)?.number, ref(p.serviceId) ? `Ticket #${ref(p.serviceId)!.ticketNo}` : '', ref(p.receivedBy)?.name].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <b className="tabular-nums text-ok">{inr(p.amount)}</b>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- History

const SALES_DOCS = ['quotation', 'proforma', 'invoice']

/** Linked service visits at a glance, for the History tab. */
function ServicesSummary({ project }: { project: Project }) {
  const q = useProjectServices(project)
  const rows = q.data?.data || []
  return (
    <section>
      <h4 className="mb-2 text-[13px] font-extrabold">Services & reports · {q.data ? rows.length : '…'}</h4>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <SkeletonRows rows={2} />
      ) : !rows.length ? (
        <p className="text-[13px] text-faint">No service tickets linked yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line">
          {rows.map((s) => (
            <li key={s.id}>
              <Link to={`/services/${s.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 hover:bg-hover">
                <span className="w-24 shrink-0 text-xs text-dim">{fmtDate(s.createdAt)}</span>
                <span className="min-w-0 flex-1 basis-40">
                  <b className="block truncate text-[13.5px]">{[s.issueType, s.kind].filter(Boolean).join(' · ')}</b>
                  <span className="block truncate text-xs text-dim">#{s.ticketNo} · {s.technicianId?.name || 'Not assigned'}</span>
                </span>
                <Badge color={SERVICE_COLOR[s.status]}>{s.status}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** Quotations and invoices of the project at a glance, for the History tab. */
function DocsSummary({ project }: { project: Project }) {
  const q = useProjectFinance(project)
  const rows = (q.data?.docs || []).filter((d) => SALES_DOCS.includes(d.type))
  if (q.data && !q.data.docs) return null
  return (
    <section>
      <h4 className="mb-2 text-[13px] font-extrabold">Quotations & invoices · {q.data ? rows.length : '…'}</h4>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <SkeletonRows rows={2} />
      ) : !rows.length ? (
        <p className="text-[13px] text-faint">No quotations or invoices yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line">
          {rows.map((d) => (
            <li key={d.id}>
              <Link to={`/billing/${d.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 hover:bg-hover">
                <span className="w-24 shrink-0 text-xs text-dim">{fmtDate(d.date)}</span>
                <span className="min-w-0 flex-1 basis-40">
                  <b className="block truncate text-[13.5px]">{d.number}</b>
                  <span className="block truncate text-xs text-dim">{DOC_LABEL[d.type as DocType] || d.type}</span>
                </span>
                <Badge>{d.status}</Badge>
                <span className="w-24 text-right text-[13px] font-bold tabular-nums">{inr(d.total)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/**
 * History: linked services and documents (from the same data as the Tickets and Money tabs, when
 * the viewer may see them), then the audit timeline, with a link to the printable report.
 */
export function ProjectHistory({ project, services, docs }: { project: Project; services: boolean; docs: boolean }) {
  const q = useQuery({ queryKey: projectKeys.history(project.id), queryFn: () => get<HistoryEntry[]>(`/projects/${project.id}/history`) })
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 text-[13px] text-dim">Everything done on this project, newest first.</p>
        <Link to={`/projects/${project.id}/report`} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
          <FileBarChart className="h-4 w-4" /> Full project report
        </Link>
      </div>
      {services && <ServicesSummary project={project} />}
      {docs && <DocsSummary project={project} />}
      <section>
        {(services || docs) && <h4 className="mb-3 text-[13px] font-extrabold">Timeline</h4>}
        {q.error ? (
          <ErrorState error={q.error} onRetry={q.refetch} />
        ) : !q.data ? (
          <SkeletonRows rows={4} />
        ) : !q.data.length ? (
          <Empty title="No history yet" />
        ) : (
          <ol className="relative space-y-4 border-l-2 border-line pl-4">
            {q.data.map((h) => (
              <li key={h.id} className="text-[13px]">
                <span className={cn('absolute -left-[7px] mt-1 h-3 w-3 rounded-full border-2 border-surface', h.action === 'project.status' ? 'bg-accent' : 'bg-line')} />
                <b>{h.summary || h.action}</b>
                <p className="text-xs text-faint">{h.userName || 'System'} · {fmtDateTime(h.createdAt)}</p>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  )
}
