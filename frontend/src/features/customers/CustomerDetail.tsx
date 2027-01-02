import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, CalendarPlus, FilePlus2, GitMerge, MessageCircle, Pencil, Phone, Trash2, Wrench } from 'lucide-react'
import { del, get, post } from '@/lib/api'
import { DOC_LABEL, SERVICE_COLOR, STAGE_COLOR, type AuditEntry, type BillingDoc, type Customer, type Lead, type Payment, type Service, type Task } from '@/lib/types'
import { ago, cn, fmtDate, fmtDateTime, fmtYmd, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Textarea } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { CustomerPicker, errMsg } from '../shared'
import { CustomerForm } from './CustomerForm'
import { ServiceForm } from '../services/ServiceForm'
import { TaskForm } from '../tasks/TaskForm'
import { EmailButton } from '../mail/Compose'
import { BranchChip } from '../settings/Branches'

type Full = {
  customer: Customer
  leads: (Lead & { open?: boolean })[] // `open: false`: listed, but not this login's to open
  services: (Service & { open?: boolean })[]
  docs: (BillingDoc & { open?: boolean })[]
  payments: Payment[]
  tasks: Task[]
  timeline: AuditEntry[]
  summary: { billed: number; paid: number; outstanding: number; tickets: number; openTickets: number }
}
const TABS = ['Timeline', 'Tickets', 'Billing', 'Payments', 'Leads', 'To-dos', 'Notes'] as const

export default function CustomerDetail() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const confirm = useConfirm()
  const [tab, setTab] = useState<(typeof TABS)[number]>('Timeline')
  const [edit, setEdit] = useState(false)
  const [svc, setSvc] = useState(false)
  const [todo, setTodo] = useState(false)
  const [merge, setMerge] = useState(false)
  const [note, setNote] = useState('')
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['customer', id], queryFn: () => get<Full>(`/customers/${id}/full`) })
  const addNote = useMutation({
    mutationFn: () => post(`/customers/${id}/notes`, { text: note }),
    onSuccess: () => {
      setNote('')
      qc.invalidateQueries({ queryKey: ['customer', id] })
    },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: () => del(`/customers/${id}`),
    onSuccess: () => {
      toast.success('Customer archived')
      qc.invalidateQueries({ queryKey: ['customers'] })
      navigate('/customers')
    },
    onError: errMsg,
  })
  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !data) return <SkeletonRows rows={8} />
  const c = data.customer
  const wa = (c.whatsapp || c.phone || '').replace(/\D/g, '')
  const counts: Record<string, number> = { Tickets: data.services.length, Billing: data.docs.length, Payments: data.payments.length, Leads: data.leads.length, 'To-dos': data.tasks.length, Notes: c.notes?.length || 0 }

  return (
    <div className="page-in">
      <Link to="/customers" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> Customers
      </Link>
      <div className="mb-5 flex flex-wrap items-center gap-4">
        <Avatar name={c.name} size="lg" />
        <div className="min-w-[16rem] flex-1">
          <div className="kick">Customer 360°</div>
          <h1 className="truncate text-[28px] font-extrabold leading-tight tracking-tight">{c.name}</h1>
          <BranchChip id={c.branchId} className="mt-1" />
          <p className="text-[13px] text-dim">{[c.company, c.phone, c.city].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {c.phone && <a href={`tel:${c.phone}`} className={buttonClass({ variant: 'secondary' })}><Phone className="h-4 w-4" /> Call</a>}
          {wa && <a href={`https://wa.me/${wa.length === 10 ? '91' + wa : wa}`} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary' })}><MessageCircle className="h-4 w-4" /> WhatsApp</a>}
          {c.email && <EmailButton email={c.email} related={{ kind: 'customer', id: c.id }} />}
          {can('services.create') && <Button variant="secondary" onClick={() => setSvc(true)}><Wrench className="h-4 w-4" /> New service</Button>}
          {can('billing.create') && <Button variant="secondary" onClick={() => navigate(`/billing/new?type=quotation&customer=${c.id}`)}><FilePlus2 className="h-4 w-4" /> Quotation</Button>}
          {can('tasks.create') && <Button variant="secondary" onClick={() => setTodo(true)}><CalendarPlus className="h-4 w-4" /> To-do</Button>}
          {can('customers.edit') && <Button variant="secondary" onClick={() => setEdit(true)}><Pencil className="h-4 w-4" /> Edit</Button>}
          {can('customers.edit') && can('customers.delete') && <Button variant="ghost" onClick={() => setMerge(true)} aria-label="Merge duplicate"><GitMerge className="h-4 w-4" /></Button>}
          {can('customers.delete') && (
            <Button variant="ghost" aria-label="Archive customer" onClick={async () => (await confirm({ title: `Archive ${c.name}?`, body: 'Customers with open tickets cannot be archived.', confirm: 'Archive', danger: true })).ok && remove.mutate()}>
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ['Billed', inr(data.summary.billed), ''],
          ['Paid', inr(data.summary.paid), 'text-ok'],
          ['Outstanding', inr(data.summary.outstanding), data.summary.outstanding ? 'text-bad' : ''],
          ['Tickets', `${data.summary.openTickets} open / ${data.summary.tickets}`, ''],
        ].map(([k, v, cls]) => (
          <div key={k} className="rounded-panel border border-card-line bg-surface p-4 shadow-panel">
            <p className="text-xs font-bold text-dim">{k}</p>
            <p className={cn('mt-1 text-xl font-extrabold tabular-nums', cls)}>{v}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Contact" className="h-fit">
          <dl className="grid grid-cols-2 gap-4">
            <KV k="Phone" v={c.phone} />
            <KV k="WhatsApp" v={c.whatsapp} />
            <KV k="Email" v={c.email} />
            <KV k="GSTIN" v={c.gstin} />
            <KV k="City" v={c.city} />
            <KV k="State" v={c.state} />
            <div className="col-span-2"><KV k="Address" v={<span className="whitespace-normal">{c.address}</span>} /></div>
            {!!c.tags?.length && <div className="col-span-2 flex flex-wrap gap-1">{c.tags.map((t) => <Badge key={t} tone="accent">{t}</Badge>)}</div>}
            <KV k="Customer since" v={fmtDate(c.createdAt)} />
          </dl>
        </Panel>
        <Panel className="lg:col-span-2" pad={false}>
          <div className="scrollbar-thin flex gap-1 overflow-x-auto border-b border-line px-3 pt-3" role="tablist">
            {TABS.map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('-mb-px shrink-0 border-b-2 px-3 pb-2.5 text-[13px] font-bold', tab === t ? 'border-accent text-accent' : 'border-transparent text-dim hover:text-fg')}>
                {t} {counts[t] ? <span className="text-faint">({counts[t]})</span> : null}
              </button>
            ))}
          </div>
          <div className="p-5">
            {tab === 'Timeline' &&
              (data.timeline.length ? (
                <ol className="relative space-y-4 border-l-2 border-line pl-4">
                  {data.timeline.map((a) => (
                    <li key={a.id} className="text-[13px]">
                      <span className="absolute -left-[7px] mt-1 h-3 w-3 rounded-full border-2 border-surface bg-accent" />
                      <b className="font-semibold">{a.summary}</b>
                      <p className="text-xs text-faint">{a.userName} · {fmtDateTime(a.createdAt)}</p>
                    </li>
                  ))}
                </ol>
              ) : <Empty title="No activity yet" />)}
            {tab === 'Tickets' && (
              <List empty="No service tickets">
                {data.services.map((s) => (
                  <Row key={s.id} to={s.open === false ? undefined : `/services/${s.id}`} hint={s.open === false ? 'Your login cannot open this ticket' : undefined} title={`#${s.ticketNo} · ${s.issueType || s.kind}`} sub={`${fmtDate(s.createdAt)}${s.technicianId ? ` · ${s.technicianId.name}` : ''}`} right={<Badge color={SERVICE_COLOR[s.status]}>{s.status}</Badge>} />
                ))}
              </List>
            )}
            {tab === 'Billing' && (
              <List empty="No quotations or invoices">
                {data.docs.map((d) => (
                  <Row key={d.id} to={d.open === false ? undefined : `/billing/${d.id}`} hint={d.open === false ? 'Your login cannot open this document' : undefined} title={`${d.number}`} sub={`${DOC_LABEL[d.type]} · ${fmtDate(d.date)}`} right={<span className="text-right"><b className="block tabular-nums">{inr(d.totals.grandTotal)}</b><Badge tone={d.status === 'Paid' ? 'ok' : d.status.includes('Paid') || d.status === 'Unpaid' ? 'warn' : 'neutral'}>{d.status}</Badge></span>} />
                ))}
              </List>
            )}
            {tab === 'Payments' && (
              <List empty="No payments recorded">
                {data.payments.map((p) => (
                  <Row key={p.id} title={inr(p.amount)} sub={`${p.mode}${p.reference ? ` · ${p.reference}` : ''} · ${fmtDateTime(p.receivedAt)}`} />
                ))}
              </List>
            )}
            {tab === 'Leads' && (
              <List empty="No related leads">
                {data.leads.map((l) => (
                  <Row key={l.id} to={l.open === false ? undefined : `/leads/${l.id}`} hint={l.open === false ? 'Your login cannot open this lead' : undefined} title={`#${l.leadNo} ${l.firstName} ${l.lastName || ''}`} sub={inr(l.value)} right={<Badge color={STAGE_COLOR[l.stage]}>{l.stage}</Badge>} />
                ))}
              </List>
            )}
            {tab === 'To-dos' && (
              <List empty="No to-dos linked to this customer">
                {data.tasks.map((t) => (
                  <Row key={t.id} to={`/todo?date=${t.date}`} title={t.title} sub={`${fmtYmd(t.date)}${t.time ? ` ${t.time}` : ''} · ${t.type}`} right={t.done ? <Badge tone="ok">Done</Badge> : <Badge>Open</Badge>} />
                ))}
              </List>
            )}
            {tab === 'Notes' && (
              <>
                {can('customers.edit') && (
                  <div className="mb-4 flex gap-2">
                    <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note…" className="min-h-12" />
                    <Button className="self-end" disabled={!note.trim()} loading={addNote.isPending} onClick={() => addNote.mutate()}>Add</Button>
                  </div>
                )}
                <List empty="No notes yet">
                  {[...(c.notes || [])].reverse().map((n) => (
                    <li key={n.id} className="rounded-xl bg-s2 p-3 text-[13.5px]">
                      <p className="whitespace-pre-wrap">{n.text}</p>
                      <p className="mt-1 text-xs text-faint">{n.byName} · {ago(n.at)}</p>
                    </li>
                  ))}
                </List>
              </>
            )}
          </div>
        </Panel>
      </div>
      <CustomerForm open={edit} onOpenChange={setEdit} customer={c} />
      <ServiceForm open={svc} onOpenChange={setSvc} customer={c} />
      <TaskForm open={todo} onOpenChange={setTodo} related={{ kind: 'customer', id: c.id, label: c.name }} />
      <MergeDialog open={merge} onOpenChange={setMerge} target={c} />
    </div>
  )
}

function List({ children, empty }: { children: React.ReactNode; empty: string }) {
  const arr = Array.isArray(children) ? children : [children]
  return arr.flat().filter(Boolean).length ? <ul className="space-y-2">{children}</ul> : <Empty title={empty} />
}
function Row({ to, title, sub, right, hint }: { to?: string; title: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode; hint?: string }) {
  const inner = (
    <div className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5 hover:bg-hover/60">
      <div className="min-w-0 flex-1">
        <b className="block truncate text-[13.5px]">{title}</b>
        {sub && <span className="block truncate text-xs text-dim">{sub}</span>}
      </div>
      {right}
    </div>
  )
  return <li title={hint}>{to ? <Link to={to}>{inner}</Link> : inner}</li>
}

function MergeDialog({ open, onOpenChange, target }: { open: boolean; onOpenChange: (o: boolean) => void; target: Customer }) {
  const [source, setSource] = useState<Customer | null>(null)
  const qc = useQueryClient()
  const m = useMutation({
    mutationFn: () => post(`/customers/${target.id}/merge`, { sourceId: source!.id }),
    onSuccess: () => {
      toast.success(`${source!.name} merged into ${target.name}`)
      qc.invalidateQueries({ queryKey: ['customer', target.id] })
      qc.invalidateQueries({ queryKey: ['customers'] })
      setSource(null)
      onOpenChange(false)
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Merge a duplicate into ${target.name}`}
      description="Tickets, documents, payments and leads of the duplicate move to this customer. The duplicate is archived."
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="danger" disabled={!source || source.id === target.id} loading={m.isPending} onClick={() => m.mutate()}>Merge</Button></>}
    >
      <CustomerPicker value={source} onChange={setSource} placeholder="Find the duplicate customer…" />
      {source?.id === target.id && <p className="mt-2 text-xs text-bad">Pick a different customer.</p>}
    </Dialog>
  )
}
