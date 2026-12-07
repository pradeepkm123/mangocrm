import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, Building2, Pencil, Plus, Search, ShieldCheck, Truck, Wrench } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
import { fmtDate, fmtYmd, inr, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, Skeleton, StatTabs } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { CaseForm, PartnerForm, usePartners, type Partner } from './WarrantyForm'
import { PAY_MODES } from './ops'

export type CaseRow = {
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
  customerId: { id: string; name: string; phone?: string; company?: string } | null
  engineerId?: { id: string; name: string } | null
  partnerId?: { id: string; name: string } | null
  serviceId?: { id: string; ticketNo: number } | null
  docketNo?: string
  sentOn?: string
  expectedBackOn?: string
  receivedOn?: string
  chargeType: 'free' | 'paid'
  customerCharge: number
  received: number
  overdue: boolean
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
}
const TABS: [string, string, string][] = [
  ['open', 'Open', '#15141f'],
  ['overdue', 'Overdue', '#d9363e'],
  ['Received', 'Received', CASE_COLOR.Received],
  ['In repair', 'In repair', CASE_COLOR['In repair']],
  ['With partner', 'With partner', CASE_COLOR['With partner']],
  ['Back from partner', 'Back', CASE_COLOR['Back from partner']],
  ['Awaiting customer', 'Awaiting customer', CASE_COLOR['Awaiting customer']],
  ['Delivered', 'Delivered', CASE_COLOR.Delivered],
  ['closed', 'Closed', CASE_COLOR.Closed],
  ['all', 'All cases', '#46464d'],
]
type R = { data: CaseRow[]; meta: { total: number; page: number; limit: number; pages: number; counts: Record<string, number> } }

export default function WarrantyPage() {
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const tab = sp.get('tab') || 'open'
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [handling, setHandling] = useState('')
  const [partnerId, setPartnerId] = useState('')
  const [page, setPage] = useState(1)
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => { setDq(q.trim()); setPage(1) }, 300)
    return () => clearTimeout(t)
  }, [q])
  const partners = usePartners()
  const params = { tab: tab === 'partners' ? 'open' : tab, q: dq, handling, partnerId, page, limit: 20 }
  const list = useQuery({ queryKey: ['warranty', 'cases', params], queryFn: () => api<R>(`/warranty/cases${qs(params)}`), placeholderData: keepPreviousData })
  const counts = list.data?.meta.counts
  const select = (k: string) => { setSp(k === 'open' ? {} : { tab: k }, { replace: true }); setPage(1) }

  return (
    <div className="page-in">
      <PageHeader
        kicker="After-sales"
        title="Warranty & Service"
        subtitle="Customer products sent for warranty or repair: with our engineers or service partners, until they are back with the customer."
        actions={can('warranty.create') && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New case</Button>}
      />
      <StatTabs
        items={[...TABS.map(([k, l, c]) => ({ key: k, label: l, value: counts ? counts[k] ?? 0 : '·', color: c })), { key: 'partners', label: 'Service partners', value: partners.data?.length ?? '·', color: '#a0603a' }]}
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
              <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Case no, product, serial, docket or customer…" className="pl-9" aria-label="Search cases" />
            </Field>
            <Field>
              <Select className="w-auto" value={handling} onChange={(e) => { setHandling(e.target.value); setPage(1) }} aria-label="Handled by">
                <option value="">Any handling</option>
                <option value="onsite">Our engineer</option>
                <option value="offsite">Service partner</option>
                <option value="undecided">Not decided</option>
              </Select>
            </Field>
            <Field>
              <Select className="w-auto" value={partnerId} onChange={(e) => { setPartnerId(e.target.value); setPage(1) }} aria-label="Partner">
                <option value="">All partners</option>
                {partners.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          </div>
          {list.error ? (
            <ErrorState error={list.error} onRetry={list.refetch} />
          ) : !list.data ? (
            <div className="grid gap-3 md:grid-cols-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-32" />)}</div>
          ) : !list.data.data.length ? (
            <Empty title={tab === 'overdue' ? 'Nothing overdue' : 'No cases here'} icon={<ShieldCheck className="h-6 w-6" />}>
              {tab === 'overdue' ? 'Every product with a partner is within its expected return date.' : 'Open a case when a customer hands over a product for warranty or repair.'}
            </Empty>
          ) : (
            <>
              <div className="grid gap-3 md:grid-cols-2">{list.data.data.map((c) => <CaseCard key={c.id} c={c} />)}</div>
              <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={setPage} />
            </>
          )}
        </Panel>
      )}
      <CaseForm open={creating} onOpenChange={setCreating} />
    </div>
  )
}

function CaseCard({ c }: { c: CaseRow }) {
  const due = c.chargeType === 'paid' ? c.customerCharge - c.received : 0
  return (
    <Link to={`/warranty/${c.id}`} className="block rounded-2xl border border-line bg-surface p-4 transition hover:-translate-y-0.5 hover:border-accent/30">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[14px]">W&amp;S #{c.caseNo}</b>
        <Badge color={CASE_COLOR[c.status]}>{c.status}</Badge>
        <Badge>{c.kind === 'Repair' ? 'Paid repair' : 'Warranty'}</Badge>
        {c.overdue && <Badge tone="bad"><AlertTriangle className="h-3 w-3" /> Overdue</Badge>}
      </div>
      <p className="mt-1.5 truncate text-[13.5px] font-bold">{c.item}{c.qty > 1 ? ` × ${c.qty}` : ''} <span className="font-normal text-dim">{[c.brand, c.model].filter(Boolean).join(' ')}</span></p>
      <p className="truncate text-xs text-dim">{c.customerId?.name}{c.serial ? ` · S/N ${c.serial}` : ''}{c.serviceId ? ` · ticket #${c.serviceId.ticketNo}` : ''}</p>
      <p className="mt-1.5 flex items-center gap-1.5 text-xs">
        {c.handling === 'offsite' ? <Truck className="h-3.5 w-3.5 text-faint" /> : c.handling === 'onsite' ? <Wrench className="h-3.5 w-3.5 text-faint" /> : <AlertTriangle className="h-3.5 w-3.5 text-warn" />}
        {c.handling === 'offsite'
          ? `${c.partnerId?.name || 'Partner'}${c.docketNo ? ` · ${c.docketNo}` : ''}${c.sentOn ? ` · sent ${fmtYmd(c.sentOn)}` : ''}${c.expectedBackOn && c.status === 'With partner' ? ` · due ${fmtYmd(c.expectedBackOn)}` : ''}`
          : c.handling === 'onsite' ? `Engineer: ${c.engineerId?.name || 'not chosen'}` : 'Decide: our engineer or a service partner'}
      </p>
      <p className="mt-1 text-xs text-faint">{due > 0 ? <span className="font-bold text-bad">{inr(due)} due · </span> : null}Updated {fmtDate(c.updatedAt)}</p>
    </Link>
  )
}

function PartnersTab() {
  const can = useCan()
  const { data, error, refetch, isLoading } = usePartners()
  const [edit, setEdit] = useState<Partner | null | undefined>(undefined)
  const [view, setView] = useState<string | null>(null)
  const totalDue = data?.reduce((a, p) => a + Math.max(0, p.balance || 0), 0) || 0
  const holding = data?.reduce((a, p) => a + (p.holding || 0), 0) || 0
  return (
    <Panel title={data ? `${data.length} partner(s) · ${holding} product(s) with them · ${inr(totalDue)} to pay` : 'Service partners'} actions={can('warranty.create') && <Button size="sm" onClick={() => setEdit(null)}><Plus className="h-4 w-4" /> New partner</Button>}>
      {error ? <ErrorState error={error} onRetry={refetch} /> : isLoading ? <Skeleton className="h-32" /> : !data?.length ? (
        <Empty title="No service partners yet" icon={<Building2 className="h-6 w-6" />}>Add the brand service centres and repair vendors you send products to.</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
              <button type="button" onClick={() => setView(p.id)} className="min-w-0 flex-1 text-left">
                <b className="text-[13.5px] hover:text-accent">{p.name}</b>{p.company && <span className="text-[13px] text-dim"> · {p.company}</span>} {!p.active && <Badge>Inactive</Badge>}
                <span className="block truncate text-xs text-dim">{[p.phone, p.handles, p.turnaroundDays ? `${p.turnaroundDays}-day turnaround` : ''].filter(Boolean).join(' · ') || '—'}</span>
              </button>
              <span className="text-right text-xs">
                <b className="block">{p.holding || 0} with them · {p.cases || 0} cases</b>
                <span className={(p.balance || 0) > 0 ? 'font-bold text-bad' : 'text-faint'}>{(p.balance || 0) > 0 ? `${inr(p.balance)} to pay` : 'Nothing to pay'}</span>
              </span>
              {can('warranty.edit') && <Button size="icon" variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setEdit(p)}><Pencil className="h-4 w-4" /></Button>}
            </li>
          ))}
        </ul>
      )}
      <PartnerForm open={edit !== undefined} onOpenChange={(o) => !o && setEdit(undefined)} partner={edit} />
      {view && <PartnerSheet id={view} onClose={() => setView(null)} />}
    </Panel>
  )
}

type PartnerDetail = {
  partner: Partner
  totals: { cases: number; charges: number; holding: number; paid: number; balance: number }
  cases: { id: string; caseNo: number; item: string; status: string; partnerCharge: number; sentOn?: string; expectedBackOn?: string; customerId?: { name: string } }[]
  payments: { id: string; amount: number; mode: string; reference?: string; paidOn: string; note?: string; byName?: string; caseId?: { caseNo: number } | null }[]
}

function PartnerSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const can = useCan()
  const [paying, setPaying] = useState(false)
  const { data } = useQuery({ queryKey: ['warranty', 'partner', id], queryFn: () => get<PartnerDetail>(`/warranty/partners/${id}`) })
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={data?.partner.name || 'Partner'} description={data?.partner.company}>
      {!data ? <Skeleton className="h-40" /> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[['With them now', data.totals.holding], ['Charges', inr(data.totals.charges)], ['Paid', inr(data.totals.paid)], ['To pay', inr(data.totals.balance)]].map(([k, v]) => (
              <div key={k as string} className="rounded-2xl border border-line bg-surface p-3"><p className="text-xs font-bold text-dim">{k}</p><p className="text-lg font-extrabold tabular-nums">{v}</p></div>
            ))}
          </div>
          {can('warranty.edit') && can('payments.create') && <Button onClick={() => setPaying(true)}>Pay partner</Button>}
          <Panel title={`Cases · ${data.cases.length}`}>
            {!data.cases.length ? <p className="text-[13px] text-faint">No cases yet.</p> : (
              <ul className="divide-y divide-line text-[13px]">
                {data.cases.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2 py-2">
                    <Link to={`/warranty/${c.id}`} className="min-w-0 truncate hover:text-accent"><b>#{c.caseNo}</b> {c.item} · {c.customerId?.name}</Link>
                    <span className="shrink-0 text-right text-xs"><Badge color={CASE_COLOR[c.status]}>{c.status}</Badge><span className="block tabular-nums text-dim">{inr(c.partnerCharge)}</span></span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Payments to partner">
            {!data.payments.length ? <p className="text-[13px] text-faint">No payments yet.</p> : (
              <ul className="divide-y divide-line text-[13px]">
                {data.payments.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 py-2">
                    <span className="text-dim">{fmtYmd(p.paidOn)} · {p.mode}{p.reference ? ` · ${p.reference}` : ''}{p.caseId ? ` · case #${p.caseId.caseNo}` : ''}</span>
                    <b className="tabular-nums">{inr(p.amount)}</b>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          {paying && <PayPartnerDialog partnerId={id} onClose={() => setPaying(false)} />}
        </div>
      )}
    </Sheet>
  )
}

/** Record money paid to a service partner (optionally against one case). */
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
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Pay service partner" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!ok} loading={m.isPending} onClick={() => m.mutate()}>Save payment</Button></>}>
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
