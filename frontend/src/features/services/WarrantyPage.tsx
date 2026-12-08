import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, Building2, Pencil, Plus, Search, ShieldCheck, Truck, Wrench } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { fmtDateTime, fmtYmd, inr, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, KV, PageHeader, Pagination, Panel, Skeleton, StatTabs } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { CaseForm, PartnerForm, usePartners, type Partner } from './WarrantyForm'
import { caseLabel, kindLabel, PAY_MODES } from './ops'

export type CaseRow = {
  branchId?: string | null
  id: string
  caseNo: number
  kind: 'Warranty' | 'Repair'
  status: string
  item: string
  brand?: string
  model?: string
  serial?: string
  qty: number
  handling: 'undecided' | 'onsite' | 'offsite'
  customerId: { id: string; name: string; phone?: string; company?: string; address?: string; city?: string } | null
  engineerId?: { id: string; name: string } | null
  partnerId?: { id: string; name: string } | null
  serviceId?: { id: string; ticketNo: number; status?: string } | null
  convertedServiceId?: { id: string; ticketNo: number; status: string } | null
  createdBy?: { id: string; name: string } | null
  docketNo?: string
  sentOn?: string
  expectedBackOn?: string
  receivedOn?: string
  customerNote?: string
  chargeType: 'free' | 'paid'
  customerCharge: number
  received: number
  overdue: boolean
  thumb?: FileRef | null
  voiceCount?: number
  job?: { id: string; ticketNo: number; status: string; state: string } | null
  finalNote?: string | null
  createdAt: string
  updatedAt: string
}

export const CASE_COLOR: Record<string, string> = {
  Received: '#b07d0e',
  'In repair': '#2f6fe4',
  'With partner': '#8a63d2',
  'Back from partner': '#2fa38a',
  'Awaiting customer': '#e07b2e',
  Delivered: '#2e9e6a',
  Closed: '#6a7280',
  Cancelled: '#d9363e',
  Converted: 'var(--info)',
}

const TABS: [string, string, string][] = [
  ['open', 'Open', '#15141f'],
  ['overdue', 'Overdue', '#d9363e'],
  ['Received', 'New', CASE_COLOR.Received],
  ['In repair', 'In progress', CASE_COLOR['In repair']],
  ['With partner', 'With vendor', CASE_COLOR['With partner']],
  ['Back from partner', 'Back from vendor', CASE_COLOR['Back from partner']],
  ['Awaiting customer', 'Awaiting customer', CASE_COLOR['Awaiting customer']],
  ['ready', 'Ready', 'var(--ok)'],
  ['Delivered', 'Delivered', CASE_COLOR.Delivered],
  ['Closed', 'Closed', CASE_COLOR.Closed],
  ['Cancelled', 'Cancelled', CASE_COLOR.Cancelled],
  ['Converted', 'Converted', CASE_COLOR.Converted],
  ['all', 'All cases', '#46464d'],
]
const SORTS = [['updated', 'Recently updated'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['caseNo', 'Case no.']]
type R = { data: CaseRow[]; meta: { total: number; page: number; limit: number; pages: number; counts: Record<string, number> } }

export default function WarrantyPage() {
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const tab = sp.get('tab') || 'open'
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [handling, setHandling] = useState('')
  const [partnerId, setPartnerId] = useState('')
  const [sort, setSort] = useState('updated')
  const [page, setPage] = useState(1)
  const [creating, setCreating] = useState(false)
  const [addingVendor, setAddingVendor] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => { setDq(q.trim()); setPage(1) }, 300)
    return () => clearTimeout(t)
  }, [q])
  const partners = usePartners()
  const params = { tab: tab === 'partners' ? 'open' : tab, q: dq, handling, partnerId, sort, page, limit: 20 }
  const list = useQuery({ queryKey: ['warranty', 'cases', params], queryFn: () => api<R>(`/warranty/cases${qs(params)}`), placeholderData: keepPreviousData })
  const counts = list.data?.meta.counts
  const select = (k: string) => { setSp(k === 'open' ? {} : { tab: k }, { replace: true }); setPage(1) }

  return (
    <div className="page-in">
      <PageHeader
        kicker="After-sales"
        title="Warranty & Service"
        subtitle="Customer products taken for warranty or repair: with our engineers or W&S vendors, until they are back with the customer."
        actions={can('warranty.create') && (
          <>
            <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New case</Button>
            <Button variant="secondary" onClick={() => setAddingVendor(true)}><Plus className="h-4 w-4" /> W&amp;S vendor</Button>
          </>
        )}
      />
      <StatTabs
        items={[...TABS.map(([k, l, c]) => ({ key: k, label: l, value: counts ? counts[k] ?? 0 : '·', color: c })), { key: 'partners', label: 'W&S vendors', value: partners.data?.length ?? '·', color: '#a0603a' }]}
        active={tab}
        onSelect={select}
      />
      {tab === 'partners' ? (
        <PartnersTab />
      ) : (
        <Panel>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Field className="relative min-w-52 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Case no, product, serial, docket, customer or vendor…" className="pl-9" aria-label="Search cases" />
            </Field>
            <Field>
              <Select className="w-auto" value={handling} onChange={(e) => { setHandling(e.target.value); setPage(1) }} aria-label="Handled by">
                <option value="">Any handling</option>
                <option value="onsite">Our engineer</option>
                <option value="offsite">W&amp;S vendor</option>
                <option value="undecided">Not decided</option>
              </Select>
            </Field>
            <Field>
              <Select className="w-auto" value={partnerId} onChange={(e) => { setPartnerId(e.target.value); setPage(1) }} aria-label="W&S vendor">
                <option value="">All W&amp;S vendors</option>
                {partners.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <Field>
              <Select className="w-auto" value={sort} onChange={(e) => { setSort(e.target.value); setPage(1) }} aria-label="Sort by">
                {SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Select>
            </Field>
          </div>
          {list.error ? (
            <ErrorState error={list.error} onRetry={list.refetch} />
          ) : !list.data ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-32" />)}</div>
          ) : !list.data.data.length ? (
            <Empty title={tab === 'overdue' ? 'Nothing overdue' : 'No cases here'} icon={<ShieldCheck className="h-6 w-6" />}>
              {tab === 'overdue' ? 'Every product with a W&S vendor is within its expected return date.' : 'Open a case when a customer hands over a product for warranty or repair.'}
            </Empty>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">{list.data.data.map((c) => <CaseCard key={c.id} c={c} />)}</div>
              <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={setPage} />
            </>
          )}
        </Panel>
      )}
      <CaseForm open={creating} onOpenChange={setCreating} />
      <PartnerForm open={addingVendor} onOpenChange={setAddingVendor} partner={null} />
    </div>
  )
}

function CaseCard({ c }: { c: CaseRow }) {
  const due = c.chargeType === 'paid' ? c.customerCharge - c.received : 0
  return (
    <Link to={`/warranty/${c.id}`} className="flex gap-3 rounded-2xl border border-line bg-surface p-4 transition hover:-translate-y-0.5 hover:border-accent/30">
      {c.thumb && <img src={c.thumb.url} alt="" loading="lazy" className="h-16 w-16 shrink-0 rounded-xl border border-line object-cover" />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <b className="text-[14px]">W&amp;S #{c.caseNo}</b>
          <Badge color={CASE_COLOR[c.status]}>{caseLabel(c.status)}</Badge>
          <Badge>{kindLabel(c.kind)}</Badge>
          {c.overdue && <Badge tone="bad"><AlertTriangle className="h-3 w-3" /> Overdue</Badge>}
          {c.job && <Badge tone="info">Job #{c.job.ticketNo} · {c.job.state}</Badge>}
        </div>
        <p className="mt-1.5 truncate text-[13.5px] font-bold">{c.item}{c.qty > 1 ? ` × ${c.qty}` : ''} <span className="font-normal text-dim">{[c.brand, c.model].filter(Boolean).join(' ')}</span></p>
        <p className="truncate text-xs text-dim">{c.customerId?.name}{c.serial ? ` · S/N ${c.serial}` : ''}{c.serviceId ? ` · ticket #${c.serviceId.ticketNo}` : ''}</p>
        <p className="mt-1.5 flex items-center gap-1.5 text-xs">
          {c.handling === 'offsite' ? <Truck className="h-3.5 w-3.5 text-faint" /> : c.handling === 'onsite' ? <Wrench className="h-3.5 w-3.5 text-faint" /> : <AlertTriangle className="h-3.5 w-3.5 text-warn" />}
          <span className="truncate">
            {c.handling === 'offsite'
              ? `${c.partnerId?.name || 'W&S vendor'}${c.docketNo ? ` · ${c.docketNo}` : ''}${c.sentOn ? ` · sent ${fmtYmd(c.sentOn)}` : ''}${c.expectedBackOn && c.status === 'With partner' ? ` · due ${fmtYmd(c.expectedBackOn)}` : ''}`
              : c.handling === 'onsite' ? `Engineer: ${c.engineerId?.name || 'not chosen'}` : 'Decide: our engineer or a W&S vendor'}
          </span>
        </p>
        {c.finalNote && <p className="mt-1 truncate text-xs text-dim">{c.finalNote}</p>}
        <p className="mt-1 truncate text-xs text-faint">{due > 0 ? <span className="font-bold text-bad">{inr(due)} due · </span> : null}By {c.createdBy?.name || '—'} · {fmtDateTime(c.createdAt)}</p>
      </div>
    </Link>
  )
}

function PartnersTab() {
  const can = useCan()
  const { data, error, refetch, isLoading } = usePartners()
  const [edit, setEdit] = useState<Partner | undefined>(undefined)
  const [view, setView] = useState<string | null>(null)
  const totalDue = data?.reduce((a, p) => a + Math.max(0, p.balance || 0), 0) || 0
  const items = data?.reduce((a, p) => a + (p.items || 0), 0) || 0
  return (
    <Panel title={data ? `${data.length} W&S vendor(s) · ${items} item(s) with them · ${inr(totalDue)} to pay` : 'W&S vendors'}>
      {error ? <ErrorState error={error} onRetry={refetch} /> : isLoading ? <Skeleton className="h-32" /> : !data?.length ? (
        <Empty title="No W&S vendors yet" icon={<Building2 className="h-6 w-6" />}>Add the brand service centres and repair vendors you send products to (+ W&amp;S vendor above).</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
              <button type="button" onClick={() => setView(p.id)} className="min-w-0 flex-1 text-left">
                <b className="text-[13.5px] hover:text-accent">{p.name}</b>{p.company && <span className="text-[13px] text-dim"> · {p.company}</span>} {!p.active && <Badge>Inactive</Badge>}
                <span className="block truncate text-xs text-dim">{[p.phone, p.city, p.handles, p.turnaroundDays ? `${p.turnaroundDays}-day turnaround` : ''].filter(Boolean).join(' · ') || '—'}</span>
              </button>
              <span className="text-right text-xs">
                <b className="block">{p.items || 0} with them · {p.cases || 0} cases</b>
                <span className={(p.balance || 0) > 0 ? 'font-bold text-bad' : 'text-faint'}>{(p.balance || 0) > 0 ? `${inr(p.balance)} to pay` : 'Nothing to pay'}</span>
              </span>
              {can('warranty.edit') && <Button size="icon" variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setEdit(p)}><Pencil className="h-4 w-4" /></Button>}
            </li>
          ))}
        </ul>
      )}
      <PartnerForm open={!!edit} onOpenChange={(o) => !o && setEdit(undefined)} partner={edit} />
      {view && <PartnerSheet id={view} onClose={() => setView(null)} />}
    </Panel>
  )
}

type PartnerDetail = {
  partner: Partner
  totals: { cases: number; charges: number; holding: number; items: number; paid: number; opening: number; balance: number }
  cases: { id: string; caseNo: number; item: string; qty?: number; status: string; partnerCharge: number; sentOn?: string; expectedBackOn?: string; customerId?: { name: string } }[]
  payments: { id: string; amount: number; mode: string; reference?: string; paidOn: string; note?: string; byName?: string; caseId?: { caseNo: number } | null }[]
}

function PartnerSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const can = useCan()
  const [paying, setPaying] = useState(false)
  const [editing, setEditing] = useState(false)
  const { data, error, refetch } = useQuery({ queryKey: ['warranty', 'partner', id], queryFn: () => get<PartnerDetail>(`/warranty/partners/${id}`) })
  const p = data?.partner
  const line = p ? [p.phone, p.city, p.handles && `Handles: ${p.handles}`].filter(Boolean).join(' · ') : ''
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={p?.name || 'W&S vendor'}
      description={p && (line || p.notes) ? <>{line || p.company}{p.notes && <span className="mt-1 block whitespace-pre-wrap">{p.notes}</span>}</> : p?.company}
    >
      {error ? <ErrorState error={error} onRetry={refetch} /> : !data || !p ? <Skeleton className="h-40" /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {can('warranty.edit') && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit</Button>}
            {can('warranty.edit') && can('payments.create') && <Button onClick={() => setPaying(true)}>Pay vendor</Button>}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {([
              ['Items with them now', data.totals.items, null],
              ['Total charges', inr(data.totals.charges + data.totals.opening), data.totals.opening ? `incl. ${inr(data.totals.opening)} opening balance` : null],
              ['Paid', inr(data.totals.paid), null],
              ['Balance to pay', inr(data.totals.balance), null],
            ] as const).map(([k, v, sub]) => (
              <div key={k} className="rounded-2xl border border-line bg-surface p-3">
                <p className="text-xs font-bold text-dim">{k}</p>
                <p className="text-lg font-extrabold tabular-nums">{v}</p>
                {sub && <p className="text-[11px] text-faint">{sub}</p>}
              </div>
            ))}
          </div>
          {(p.company || p.gstin || p.address || p.state) && (
            <Panel>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <KV k="Company" v={p.legalName || p.company} />
                <KV k="GSTIN" v={p.gstin} />
                <KV k="State" v={p.state} />
                <div className="col-span-2 sm:col-span-3"><KV k="Address" v={[p.address, p.city, p.pincode].filter(Boolean).join(', ')} /></div>
              </dl>
            </Panel>
          )}
          <Panel title={`Cases · ${data.cases.length}`}>
            {!data.cases.length ? <p className="text-[13px] text-faint">No cases yet.</p> : (
              <ul className="divide-y divide-line text-[13px]">
                {data.cases.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2 py-2">
                    <Link to={`/warranty/${c.id}`} className="min-w-0 truncate hover:text-accent"><b>#{c.caseNo}</b> {c.item}{(c.qty || 1) > 1 ? ` × ${c.qty}` : ''} · {c.customerId?.name}</Link>
                    <span className="shrink-0 text-right text-xs"><Badge color={CASE_COLOR[c.status]}>{caseLabel(c.status)}</Badge><span className="block tabular-nums text-dim">{inr(c.partnerCharge)}</span></span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Payments to vendor">
            {!data.payments.length ? <p className="text-[13px] text-faint">No payments yet.</p> : (
              <ul className="divide-y divide-line text-[13px]">
                {data.payments.map((x) => (
                  <li key={x.id} className="flex items-center justify-between gap-2 py-2">
                    <span className="text-dim">{fmtYmd(x.paidOn)} · {x.mode}{x.reference ? ` · ${x.reference}` : ''}{x.caseId ? ` · case #${x.caseId.caseNo}` : ''}</span>
                    <b className="tabular-nums">{inr(x.amount)}</b>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          {paying && <PayPartnerDialog partnerId={id} onClose={() => setPaying(false)} />}
          <PartnerForm open={editing} onOpenChange={setEditing} partner={p} />
        </div>
      )}
    </Sheet>
  )
}

/** Record money paid to a W&S vendor (optionally against one case). */
export function PayPartnerDialog({ partnerId, caseId, onClose }: { partnerId: string; caseId?: string; onClose: () => void }) {
  const qc = useQueryClient()
  const [amount, setAmount] = useState('')
  const [mode, setMode] = useState('Bank transfer')
  const [reference, setReference] = useState('')
  const [paidOn, setPaidOn] = useState(ymd())
  const [note, setNote] = useState('')
  const m = useMutation({
    mutationFn: () => post(`/warranty/partners/${partnerId}/payments`, { amount: Number(amount), mode, reference: reference || undefined, paidOn, note: note || undefined, caseId }),
    onSuccess: () => { toast.success('Payment recorded'); qc.invalidateQueries({ queryKey: ['warranty'] }); onClose() },
    onError: errMsg,
  })
  const ok = /^\d+(\.\d{1,2})?$/.test(amount) && Number(amount) > 0 && !!paidOn
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Pay W&S vendor" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!ok} loading={m.isPending} onClick={() => m.mutate()}>Save payment</Button></>}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Amount (₹)" className="col-span-2"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} autoFocus /></Field>
        <Field label="Mode"><Select value={mode} onChange={(e) => setMode(e.target.value)}>{PAY_MODES.map((x) => <option key={x}>{x}</option>)}</Select></Field>
        <Field label="Paid on"><Input type="date" value={paidOn} max={ymd()} onChange={(e) => setPaidOn(e.target.value)} /></Field>
        <Field label="Reference" className="col-span-2"><Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} /></Field>
        <Field label="Note" className="col-span-2"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
      </div>
    </Dialog>
  )
}
