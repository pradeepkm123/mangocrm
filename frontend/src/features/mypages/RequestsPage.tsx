import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Copy, ExternalLink, Wrench } from 'lucide-react'
import { get, post, put, qs } from '@/lib/api'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { RequestCard, type CustomerRequest, type RequestState } from './kit'

const fail = (e: unknown) => toast.error((e as Error).message)
type PageList = { items: (CustomerRequest & { serviceId: string | null; ticketOpen?: boolean })[]; total: number; page: number; limit: number }
type PagesSettings = { enabled: boolean; smsTemplateId: string; link: string; signIn: { sms: boolean; email: boolean } }

/**
 * End customers' service requests (backend modules/mypages): those to the company's service team,
 * which open a service ticket from one or close it, and, to follow, those the shops have. The Super
 * Admin opens the customers' pages here and gets the link to give customers.
 */
export default function CustomerRequestsPage() {
  const can = useCan()
  const qc = useQueryClient()
  const [to, setTo] = useState<'company' | 'dealers'>('company')
  const [state, setState] = useState<'open' | RequestState | ''>('open')
  const [page, setPage] = useState(1)
  const [closing, setClosing] = useState<CustomerRequest | null>(null)
  const q = useQuery({ queryKey: ['customer-requests', to, state, page], queryFn: () => get<PageList>(`/customer-requests${qs({ to, state, page })}`), placeholderData: keepPreviousData })
  const ticket = useMutation({
    mutationFn: (r: CustomerRequest) => post<CustomerRequest>(`/customer-requests/${r.id}/ticket`, {}),
    onSuccess: (r) => { toast.success(`Service ticket #${r.ticket?.number} opened`); qc.invalidateQueries({ queryKey: ['customer-requests'] }) },
    onError: fail,
  })
  return (
    <div className="page-in">
      <PageHeader kicker="After-sales" title="Customer requests" subtitle="Service requests your customers send from their own pages: to your service team, or to the shop that sold the product." />
      {can('settings.manage') && <PagesPanel />}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented label="Whose" value={to} onChange={(v) => { setTo(v); setPage(1) }} options={[{ value: 'company', label: 'To the service team' }, { value: 'dealers', label: 'To the shops' }]} />
        <Select aria-label="State" className="w-auto" value={state} onChange={(e) => { setState(e.target.value as typeof state); setPage(1) }}>
          <option value="open">Open</option>
          <option value="">All</option>
          <option value="resolved">Done</option>
          <option value="closed">Closed</option>
          <option value="rejected">Turned down</option>
        </Select>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? (
        <Panel><Empty title={state === 'open' ? 'No open requests' : 'No requests here'}>{to === 'company' ? 'Requests your customers send to the service team come here.' : 'Shops handle the requests for what they sold; you can follow them here.'}</Empty></Panel>
      ) : (
        <div className="grid gap-3">
          {q.data.items.map((r) => (
            <RequestCard
              key={r.id}
              r={r}
              actions={to === 'company' && (
                <>
                  {r.serviceId && r.ticketOpen !== false && <Link to={`/services/${r.serviceId}`} className="inline-flex h-9 items-center gap-1 px-2 text-xs font-bold text-accent"><ExternalLink className="h-3.5 w-3.5" />Ticket #{r.ticket?.number}</Link>}
                  {r.state === 'open' && can('services.edit') && <Button size="sm" variant="ghost" onClick={() => setClosing(r)}>Close</Button>}
                  {r.state === 'open' && can('services.create') && <Button size="sm" loading={ticket.isPending && ticket.variables?.id === r.id} onClick={() => ticket.mutate(r)}><Wrench className="h-4 w-4" />Open a service ticket</Button>}
                </>
              )}
            />
          ))}
          <Pagination page={q.data.page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </div>
      )}
      {closing && <CloseDialog r={closing} path={`/customer-requests/${closing.id}/close`} onClose={() => setClosing(null)} onDone={() => { setClosing(null); qc.invalidateQueries({ queryKey: ['customer-requests'] }) }} />}
    </div>
  )
}

/** Done without a ticket, or turned down with the reason: the customer is told either way. */
export function CloseDialog({ r, path, onClose, onDone }: { r: CustomerRequest; path: string; onClose: () => void; onDone: () => void }) {
  const [state, setState] = useState<'resolved' | 'rejected'>('resolved')
  const [note, setNote] = useState('')
  const m = useMutation({ mutationFn: () => post(path, { state, note: note.trim() || undefined }), onSuccess: () => { toast.success('Closed: the customer is told'); onDone() }, onError: fail })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Close ${r.number}`}
      description="The customer sees this on their pages."
      footer={<Button loading={m.isPending} disabled={state === 'rejected' && note.trim().length < 3} onClick={() => m.mutate()}>Close the request</Button>}
    >
      <div className="grid gap-3">
        <Segmented label="How" value={state} onChange={setState} options={[{ value: 'resolved', label: 'Done' }, { value: 'rejected', label: 'Turn down' }]} />
        <Field label={state === 'rejected' ? 'Why (the customer reads it)' : 'Note for the customer'} htmlFor="close-note">
          <Textarea id="close-note" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  )
}

/** The Super Admin opens the customers' pages, and sees how customers can sign in. */
function PagesPanel() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['settings', 'customer-pages'], queryFn: () => get<PagesSettings>('/settings/customer-pages') })
  const [tpl, setTpl] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: (body: Partial<PagesSettings>) => put<PagesSettings>('/settings/customer-pages', body),
    onSuccess: () => { toast.success('Saved'); setTpl(null); qc.invalidateQueries({ queryKey: ['settings', 'customer-pages'] }) },
    onError: fail,
  })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={2} />
  const s = q.data
  const none = !s.signIn.sms && !s.signIn.email
  return (
    <Panel className="mb-4" title="Your customers’ pages" actions={<Badge tone={s.enabled ? 'ok' : 'neutral'}>{s.enabled ? 'Open' : 'Closed'}</Badge>}>
      <div className="grid gap-3 text-[13.5px]">
        <p className="text-dim">Customers see their products and warranty, their bills, and ask for service. They sign in with a code sent to their mobile (by your SMS gateway) or email (by your mail relay), so no password.</p>
        <p>
          SMS codes: <b>{s.signIn.sms ? 'ready' : 'not set up'}</b> · Email codes: <b>{s.signIn.email ? 'ready' : 'not set up'}</b>
          {none && <span className="block text-xs text-warn">Set up the SMS gateway in Customer CRM › Settings or the mail relay in Mail › Settings first: without one, nobody can sign in.</span>}
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Link for customers" htmlFor="my-link" className="min-w-0 flex-1">
            <Input id="my-link" readOnly value={s.link} onFocus={(e) => e.target.select()} />
          </Field>
          <Button variant="secondary" onClick={() => navigator.clipboard.writeText(s.link).then(() => toast.success('Link copied'), () => toast.error('Could not copy'))}><Copy className="h-4 w-4" />Copy</Button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="DLT template ID of the SMS code" htmlFor="my-tpl" hint="The template registered for: “{#var#} is your … sign-in code”" className="min-w-0 flex-1">
            <Input id="my-tpl" value={tpl ?? s.smsTemplateId} maxLength={40} onChange={(e) => setTpl(e.target.value)} />
          </Field>
          {tpl !== null && tpl !== s.smsTemplateId && <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate({ smsTemplateId: tpl.trim() })}>Save</Button>}
          <Button variant={s.enabled ? 'ghost' : 'primary'} loading={save.isPending} onClick={() => save.mutate({ enabled: !s.enabled })}>{s.enabled ? 'Close the pages' : 'Open the pages'}</Button>
        </div>
      </div>
    </Panel>
  )
}
