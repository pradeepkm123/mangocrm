import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ListChecks, Pencil, Phone, Plus, Search, Trash2, X } from 'lucide-react'
import { api, del, get, patch, post, qs } from '@/lib/api'
import { LEAD_STAGES, STAGE_COLOR, type Lead, type LeadStage, type Page } from '@/lib/types'
import { ago, cn, fmtYmd, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog, Sheet, useConfirm } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg, usePeople } from '@/features/shared'
import { ITEM_LABEL, ITEM_TONE, type ItemStatus, type LeadListFull, type LeadListItem, type LeadListSummary, type Progress } from './types'

const ITEM_ORDER: ItemStatus[] = ['called', 'not_reachable', 'interested', 'not_interested', 'pending']

function Bar({ p }: { p: Progress }) {
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0
  return (
    <div>
      <div className="h-2 overflow-hidden rounded-full bg-s2" role="progressbar" aria-label="Calling progress" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-xs text-faint">{p.done} of {p.total} done · {p.interested} interested · {p.not_reachable} not reachable</p>
    </div>
  )
}

export function LeadListsView({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const can = useCan()
  const me = useAuth((s) => s.profile?.user.id)
  const manage = can('lead_lists.manage')
  const [creating, setCreating] = useState(false)
  const lists = useQuery({ queryKey: ['leadlists'], queryFn: () => get<LeadListSummary[]>('/lead-lists') })
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-[13px] text-dim">{manage ? 'Give a set of leads to a person to call, and follow their progress.' : 'Leads given to you to call. Mark each one as you go.'}</p>
        {manage && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New calling list</Button>}
      </div>
      {lists.error ? <ErrorState error={lists.error} onRetry={lists.refetch} /> : !lists.data ? <SkeletonRows rows={3} /> : !lists.data.length ? (
        <Panel>
          <Empty title={manage ? 'No calling lists yet' : 'No calling lists for you'} icon={<ListChecks className="h-6 w-6" />} action={manage ? <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New calling list</Button> : undefined}>
            {manage ? 'Pick leads by stage, priority or follow-up date, or choose them one by one.' : 'When a manager gives you a list of leads to call, it shows up here.'}
          </Empty>
        </Panel>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {lists.data.map((l) => (
            <button key={l.id} type="button" onClick={() => onOpen(l.id)} className="rounded-panel border border-card-line bg-surface p-4 text-left shadow-panel transition hover:-translate-y-0.5 hover:border-accent/40">
              <div className="flex items-start gap-2">
                <p className="min-w-0 flex-1 font-extrabold">{l.name}</p>
                {l.progress.done === l.progress.total && <Badge tone="ok">Done</Badge>}
              </div>
              <p className="mb-3 mt-0.5 truncate text-xs text-dim">{l.assignee.id === me ? 'For me' : `For ${l.assignee.name || 'a former member'}`} · updated {ago(l.updatedAt)}</p>
              <Bar p={l.progress} />
            </button>
          ))}
        </div>
      )}
      <ListDialog open={creating} onOpenChange={setCreating} onCreated={(id) => onOpen(id)} />
      <ListSheet id={openId} onClose={() => onOpen(null)} />
    </>
  )
}

type Filter = { stage: LeadStage[]; priority: string; followUpDue: boolean; q: string }
const noFilter: Filter = { stage: ['New Enquiry', 'Contacted'], priority: '', followUpDue: false, q: '' }
const filterBody = (f: Filter) => ({ stage: f.stage.length ? f.stage : undefined, priority: f.priority || undefined, followUpDue: f.followUpDue || undefined, q: f.q.trim() || undefined })

function useDebounced<T>(v: T, ms = 350) {
  const [d, setD] = useState(v)
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t) }, [v, ms])
  return d
}

const leadName = (l: Pick<Lead, 'firstName' | 'lastName'>) => [l.firstName, l.lastName].filter(Boolean).join(' ')

/** Create a list, or add leads to `list` — by filters (with a live count) or picked one by one. */
function ListDialog({ open, onOpenChange, list, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; list?: LeadListFull; onCreated?: (id: string) => void }) {
  const qc = useQueryClient()
  const people = usePeople()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [assigneeId, setAssigneeId] = useState('')
  const [mode, setMode] = useState<'filter' | 'pick'>('filter')
  const [filter, setFilter] = useState<Filter>(noFilter)
  const [limit, setLimit] = useState('100')
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    if (!open) return
    setName(''); setDescription(''); setAssigneeId(''); setMode('filter'); setFilter(noFilter); setLimit('100'); setSearch(''); setPicked(new Map())
  }, [open])
  const body = useDebounced(filterBody(filter))
  const preview = useQuery({
    queryKey: ['leadlists', 'preview', body],
    queryFn: () => post<{ count: number; sample: Lead[] }>('/lead-lists/preview', body),
    enabled: open && mode === 'filter',
  })
  const ds = useDebounced(search.trim())
  const found = useQuery({
    queryKey: ['leads', 'pick', ds],
    queryFn: ({ signal }) => api<Page<Lead>>(`/leads${qs({ q: ds, limit: 15, sort: '-updatedAt' })}`, { signal }),
    enabled: open && mode === 'pick',
  })
  const n = Number(limit)
  const limitOk = Number.isInteger(n) && n >= 1 && n <= 1000
  const source = mode === 'pick' ? { leadIds: [...picked.keys()] } : { filter: filterBody(filter), limit: n }
  const m = useMutation({
    mutationFn: () => list
      ? post<LeadListFull & { added?: number }>(`/lead-lists/${list.id}/items`, source)
      : post<LeadListFull & { added?: number }>('/lead-lists', { name: name.trim(), description: description.trim() || undefined, assigneeId, ...source }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['leadlists'] })
      if (list) toast.success(r.added ? `${r.added} lead${r.added === 1 ? '' : 's'} added` : 'Those leads are already on the list')
      else { toast.success(`Calling list created with ${r.progress.total} leads`); onCreated?.(r.id) }
      onOpenChange(false)
    },
    onError: errMsg,
  })
  const ready = (list || (name.trim() && assigneeId)) && (mode === 'pick' ? picked.size > 0 : limitOk && (preview.data?.count ?? 0) > 0)
  const toggle = (l: Lead) => setPicked((p) => { const x = new Map(p); if (x.has(l.id)) x.delete(l.id); else x.set(l.id, leadName(l)); return x })
  const inList = new Set(list?.items.map((i) => i.leadId))
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={list ? `Add leads to “${list.name}”` : 'New calling list'}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={m.isPending} disabled={!ready} onClick={() => m.mutate()}>
            {list ? 'Add leads' : 'Create list'}
            {mode === 'pick' ? ` (${picked.size})` : preview.data ? ` (${Math.min(preview.data.count, limitOk ? n : 0)})` : ''}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!list && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="List name *"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="e.g. December enquiries" /></Field>
            <Field label="Who will call *">
              <Select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
                <option value="">Choose a person…</option>
                {(people.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <Field label="Description" className="sm:col-span-2"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} className="min-h-16" placeholder="What to say, what to offer" /></Field>
          </div>
        )}
        <Field label="Choose leads"><Segmented value={mode} onChange={setMode} options={[{ value: 'filter', label: 'By filters' }, { value: 'pick', label: 'One by one' }]} /></Field>
        {mode === 'filter' ? (
          <div className="space-y-3">
            <fieldset>
              <legend className="mb-1.5 text-xs font-bold text-dim">Stage</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {LEAD_STAGES.map((s) => (
                  <Checkbox key={s} label={s} checked={filter.stage.includes(s)} onChange={(v) => setFilter((f) => ({ ...f, stage: v ? [...f.stage, s] : f.stage.filter((x) => x !== s) }))} />
                ))}
              </div>
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Priority">
                <Select value={filter.priority} onChange={(e) => setFilter((f) => ({ ...f, priority: e.target.value }))}>
                  <option value="">Any</option><option>Hot</option><option>Warm</option><option>Cold</option>
                </Select>
              </Field>
              <Field label="Name, company or place"><Input value={filter.q} onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))} maxLength={100} /></Field>
              <Field label="At most" error={limitOk ? undefined : '1 to 1000'}><Input type="number" min={1} max={1000} value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>
            </div>
            <Checkbox label={`Only leads with a follow-up due by today (${fmtYmd(ymd())})`} checked={filter.followUpDue} onChange={(v) => setFilter((f) => ({ ...f, followUpDue: v }))} />
            <div className="rounded-xl bg-s2 px-3 py-2 text-[13px]" role="status">
              {preview.isFetching && !preview.data ? 'Counting…' : preview.error ? <span className="text-bad">{(preview.error as Error).message}</span> : preview.data ? (
                <>
                  <b>{preview.data.count}</b> leads with a phone number match{preview.data.count > n && limitOk ? ` — the ${n} most recently updated will be added` : ''}.
                  {preview.data.sample.length > 0 && <span className="mt-1 block truncate text-xs text-dim">{preview.data.sample.slice(0, 6).map(leadName).join(', ')}{preview.data.count > 6 ? '…' : ''}</span>}
                </>
              ) : null}
              {list && <span className="mt-1 block text-xs text-faint">Leads already on the list are skipped.</span>}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Search leads">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, phone or company" className="pl-9" maxLength={100} />
              </div>
            </Field>
            {picked.size > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {[...picked].map(([id, nm]) => (
                  <span key={id} className="inline-flex items-center gap-1 rounded-lg bg-tint px-2 py-0.5 text-xs font-bold text-accent">
                    {nm}
                    <button type="button" aria-label={`Remove ${nm}`} onClick={() => setPicked((p) => { const x = new Map(p); x.delete(id); return x })}><X className="h-3 w-3" /></button>
                  </span>
                ))}
              </div>
            )}
            <div className="max-h-64 overflow-y-auto rounded-xl border border-line">
              {found.error ? <p className="p-3 text-[13px] text-bad">{(found.error as Error).message}</p> : !found.data ? <p className="p-3 text-[13px] text-dim">Searching…</p> : !found.data.data.length ? <p className="p-3 text-[13px] text-dim">No leads found.</p> : (
                <ul className="divide-y divide-line">
                  {found.data.data.map((l) => (
                    <li key={l.id} className="flex items-center gap-2 px-3 py-2">
                      <Checkbox
                        checked={picked.has(l.id) || inList.has(l.id)}
                        onChange={() => !inList.has(l.id) && toggle(l)}
                        label={<span className="min-w-0"><b>{leadName(l)}</b> <span className="text-xs text-dim">#{l.leadNo}{l.company ? ` · ${l.company}` : ''}{l.phone ? ` · ${l.phone}` : ' · no phone'}</span></span>}
                      />
                      {inList.has(l.id) && <Badge className="ml-auto">On the list</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  )
}

function EditListDialog({ list, open, onOpenChange }: { list: LeadListFull; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const people = usePeople()
  const [name, setName] = useState(list.name)
  const [description, setDescription] = useState(list.description || '')
  const [assigneeId, setAssigneeId] = useState(list.assignee.id)
  useEffect(() => { if (open) { setName(list.name); setDescription(list.description || ''); setAssigneeId(list.assignee.id) } }, [open, list])
  const m = useMutation({
    mutationFn: () => patch<LeadListFull>(`/lead-lists/${list.id}`, { name: name.trim(), description: description.trim(), assigneeId }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['leadlists'] }); toast.success('List updated'); onOpenChange(false) },
    onError: errMsg,
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Edit calling list" footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={!name.trim()} onClick={() => m.mutate()}>Save</Button></>}>
      <div className="space-y-3">
        <Field label="List name *"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
        <Field label="Who will call" hint="Progress so far stays with the list.">
          <Select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
            {!(people.data ?? []).some((p) => p.id === list.assignee.id) && <option value={list.assignee.id}>{list.assignee.name || 'Former member'}</option>}
            {(people.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Description"><Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></Field>
      </div>
    </Dialog>
  )
}

function ItemRow({ listId, item, canManage }: { listId: string; item: LeadListItem; canManage: boolean }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [editing, setEditing] = useState(false)
  const [status, setStatus] = useState<ItemStatus>(item.status)
  const [note, setNote] = useState(item.note || '')
  const save = useMutation({
    mutationFn: (s: ItemStatus) => patch(`/lead-lists/${listId}/items/${item.leadId}`, { status: s, note: note.trim() || undefined }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['leadlists'] }); setEditing(false) },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: () => del(`/lead-lists/${listId}/items/${item.leadId}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['leadlists'] }); toast.success('Removed from the list') },
    onError: errMsg,
  })
  const l = item.lead
  const name = l?.name || 'Lead no longer available'
  const open = () => { setStatus(item.status === 'pending' ? 'called' : item.status); setNote(item.note || ''); setEditing(true) }
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {l && l.open !== false ? <Link to={`/leads/${l.id}`} className="font-bold hover:text-accent">{name}</Link>
              : <span className={l ? 'font-bold' : 'font-bold text-faint'} title={l ? 'Your login cannot open this lead' : undefined}>{name}</span>}
            {l && <Badge color={STAGE_COLOR[l.stage as LeadStage]}>{l.stage}</Badge>}
            {l?.priority === 'Hot' && <Badge tone="bad">Hot</Badge>}
          </div>
          <p className="truncate text-xs text-faint">{[l?.company, l?.location, l?.followUp ? `follow-up ${fmtYmd(l.followUp)}` : null].filter(Boolean).join(' · ') || ' '}</p>
          {item.note && !editing && <p className="mt-0.5 text-xs text-dim">“{item.note}”{item.updatedBy ? ` — ${item.updatedBy}` : ''}{item.updatedAt ? `, ${ago(item.updatedAt)}` : ''}</p>}
        </div>
        <Badge tone={ITEM_TONE[item.status]}>{ITEM_LABEL[item.status]}</Badge>
        {l?.phone && (
          <a href={`tel:${l.phone}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-bold hover:bg-hover" aria-label={`Call ${name} on ${l.phone}`}>
            <Phone className="h-3.5 w-3.5" /> <span className="tabular-nums">{l.phone}</span>
          </a>
        )}
        {l && !editing && <Button size="sm" variant={item.status === 'pending' ? 'primary' : 'secondary'} onClick={open}>{item.status === 'pending' ? 'Mark result' : 'Change'}</Button>}
        {canManage && (
          <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Remove ${name} from the list`} onClick={async () => { if ((await confirm({ title: `Remove ${name} from the list?`, confirm: 'Remove', danger: true })).ok) remove.mutate() }}>
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>
      {editing && (
        <form className="mt-3 space-y-3 rounded-xl border border-line bg-s2/50 p-3" onSubmit={(e) => { e.preventDefault(); save.mutate(status) }}>
          <fieldset>
            <legend className="mb-1.5 text-xs font-bold text-dim">Result</legend>
            <div className="flex flex-wrap gap-1.5">
              {ITEM_ORDER.map((s) => (
                <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}
                  className={cn('h-8 rounded-lg border px-3 text-xs font-bold transition', status === s ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-dim hover:bg-hover')}>
                  {ITEM_LABEL[s]}
                </button>
              ))}
            </div>
          </fieldset>
          <Field label="Note" hint="Also saved on the lead’s notes."><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="min-h-16" /></Field>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            <Button size="sm" type="submit" loading={save.isPending}>Save</Button>
          </div>
        </form>
      )}
    </li>
  )
}

function ListSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const me = useAuth((s) => s.profile?.user.id)
  const [show, setShow] = useState<'open' | 'done' | 'all'>('open')
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState(false)
  const q = useQuery({ queryKey: ['leadlists', id], queryFn: () => get<LeadListFull>(`/lead-lists/${id}`), enabled: !!id })
  const remove = useMutation({
    mutationFn: () => del(`/lead-lists/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['leadlists'] }); toast.success('Calling list deleted'); onClose() },
    onError: errMsg,
  })
  useEffect(() => setShow('open'), [id])
  const l = q.data
  const items = l?.items.filter((i) => (show === 'all' ? true : show === 'open' ? i.status === 'pending' : i.status !== 'pending')) ?? []
  return (
    <Sheet
      open={!!id}
      onOpenChange={(o) => !o && onClose()}
      title={l?.name || 'Calling list'}
      description={l ? `${l.assignee.id === me ? 'For me' : `For ${l.assignee.name || 'a former member'}`}${l.createdBy ? ` · by ${l.createdBy.name}` : ''}` : undefined}
      footer={l?.canManage ? (
        <>
          <Button variant="ghost" className="mr-auto text-bad" onClick={async () => { if ((await confirm({ title: `Delete “${l.name}”?`, body: 'The leads stay; only the list and its progress go.', confirm: 'Delete list', danger: true })).ok) remove.mutate() }}><Trash2 className="h-4 w-4" /> Delete</Button>
          <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit</Button>
          <Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add leads</Button>
        </>
      ) : undefined}
    >
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !l ? <SkeletonRows /> : (
        <div className="space-y-4">
          {l.description && <p className="whitespace-pre-line rounded-xl bg-surface px-4 py-3 text-[13px] text-dim">{l.description}</p>}
          <Bar p={l.progress} />
          <Segmented value={show} onChange={setShow} options={[
            { value: 'open', label: `To call (${l.progress.pending})` },
            { value: 'done', label: `Done (${l.progress.done})` },
            { value: 'all', label: `All (${l.progress.total})` },
          ]} />
          <Panel pad={false}>
            {!items.length ? <Empty title={show === 'open' ? 'Everyone on this list has been called' : 'Nothing here yet'} /> : (
              <ul className="divide-y divide-line">
                {items.map((i) => <ItemRow key={i.leadId} listId={l.id} item={i} canManage={l.canManage} />)}
              </ul>
            )}
          </Panel>
          {l.canManage && (
            <>
              <ListDialog open={adding} onOpenChange={setAdding} list={l} />
              <EditListDialog open={editing} onOpenChange={setEditing} list={l} />
            </>
          )}
        </div>
      )}
    </Sheet>
  )
}
