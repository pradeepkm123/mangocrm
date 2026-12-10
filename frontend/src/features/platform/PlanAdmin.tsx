import { useEffect, useState, type ChangeEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, X } from 'lucide-react'
import { get, post, put } from '@/lib/api'
import { fmtDate, inr, toRupees } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { Badge, Empty, Panel } from '@/components/ui/misc'
import type { PlanState } from '@/lib/types'
import { errMsg } from '../shared'
import { Switch } from '../team/RolesDialog'
import { KIND_LABEL, fmtDay, monthsLabel, type Payment } from '../plan/plan'

export type Entitlement = PlanState & { modules: string[] }
type Renewal = Payment & { tenantId: string; tenantName: string }
type Config = {
  pricing: { perModule: number; attendance: number; wholeCrm: number; gstRate: number; months: number[] }
  freeUsers: number
  trialDays: number
  seller: { name?: string; gstin?: string; address?: string; state?: string; email?: string; phone?: string }
  invoicePrefix: string
  selfSignup: boolean
  /** Plans & billing for companies: trials, plan limits, renewals and their Plan & billing page. */
  plans: boolean
  online: boolean
  webhook: boolean
}

export const PLAN_OPTIONS = [
  { value: 'trial', label: 'Trial (everything)' },
  { value: 'starter', label: 'Starter' },
  { value: 'growth', label: 'Growth' },
  { value: 'enterprise', label: 'Enterprise (whole CRM)' },
  { value: 'custom', label: 'Custom modules' },
  { value: 'free', label: 'Free (attendance only)' },
]
const FEATURE_LABEL: Record<string, string> = { leads: 'Leads & sales', service: 'Service desk', billing: 'GST billing', attendance: 'Attendance & payroll', field: 'Field sales', whatsapp: 'WhatsApp & mail', automation: 'Automation', ai: 'AI assistant' }

export function planSummary(e: Entitlement) {
  // Seats come back null when there is no limit (plans & billing off).
  return `${KIND_LABEL[e.kind]}${e.until ? ` · ${e.expired ? 'ended' : 'till'} ${fmtDay(e.until)}` : ''} · ${e.seats == null ? 'any number of' : e.seats} users`
}

/** Renewal requests from organizations without online payment: record the payment or decline. */
export function RenewalRequests() {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['platform', 'renewals'], queryFn: () => get<Renewal[]>('/platform/renewals') })
  const [approve, setApprove] = useState<Renewal | null>(null)
  const [reject, setReject] = useState<Renewal | null>(null)
  const done = (msg: string) => { toast.success(msg); qc.invalidateQueries({ queryKey: ['platform'] }); setApprove(null); setReject(null) }
  if (!data?.length) return null
  return (
    <Panel title={`Renewal requests (${data.length})`} className="mb-4">
      <ul className="divide-y divide-line">
        {data.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <b className="text-[13.5px]">{r.tenantName}</b>
              <small className="block text-xs text-dim">{r.label} · {r.seats} users · {monthsLabel(r.months)}{r.quote ? ` · ${inr(r.quote.total)}` : ' · price to confirm'} · {fmtDate(r.createdAt)}{r.bill?.gstin ? ` · GSTIN ${r.bill.gstin}` : ''}</small>
              {r.note && <small className="block text-xs text-faint">“{r.note}”</small>}
            </div>
            <Button size="sm" variant="ghost" onClick={() => setReject(r)}><X className="h-4 w-4" /> Decline</Button>
            <Button size="sm" onClick={() => setApprove(r)}><Check className="h-4 w-4" /> Record payment</Button>
          </li>
        ))}
      </ul>
      {approve && <ApproveDialog r={approve} onClose={() => setApprove(null)} onDone={() => done('Payment recorded and plan extended')} />}
      {reject && <RejectDialog r={reject} onClose={() => setReject(null)} onDone={() => done('Request declined')} />}
    </Panel>
  )
}

function ApproveDialog({ r, onClose, onDone }: { r: Renewal; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(r.quote ? toRupees(r.quote.total) : '')
  const [reference, setReference] = useState('')
  const m = useMutation({ mutationFn: () => post(`/platform/renewals/${r.id}/approve`, { amount: amount === '' ? undefined : Number(amount), reference: reference || undefined }), onSuccess: onDone, onError: errMsg })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Record payment — ${r.tenantName}`} description={`${r.label} · ${r.seats} users · ${monthsLabel(r.months)}. The plan is extended and a GST invoice is issued.`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={m.isPending} disabled={amount === '' || Number(amount) <= 0} onClick={() => m.mutate()}>Record and extend</Button></>}>
      <div className="grid gap-3">
        <Field label="Amount received, incl. GST (₹)"><Input type="number" inputMode="decimal" min={0} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Reference" hint="UTR, cheque or receipt number (optional)"><Input maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
      </div>
    </Dialog>
  )
}

function RejectDialog({ r, onClose, onDone }: { r: Renewal; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('')
  const m = useMutation({ mutationFn: () => post(`/platform/renewals/${r.id}/reject`, { reason: reason || undefined }), onSuccess: onDone, onError: errMsg })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Decline request — ${r.tenantName}`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={m.isPending} onClick={() => m.mutate()}>Decline</Button></>}>
      <Field label="Reason (shown to the organization)"><Input maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Dialog>
  )
}

/** Owner sets an organization's plan directly (complimentary period, correction) and sees its payments. */
export function ManagePlanDialog({ tenant, onClose }: { tenant: { id: string; name: string; plan: string; entitlement: Entitlement; subscription?: { until?: string; seats?: number; modules?: string[] } }; onClose: () => void }) {
  const qc = useQueryClient()
  const sub = tenant.subscription || {}
  const [plan, setPlan] = useState(tenant.plan)
  const [modules, setModules] = useState<string[]>(sub.modules || [])
  const [seats, setSeats] = useState(sub.seats ? String(sub.seats) : '')
  const [until, setUntil] = useState(sub.until || '')
  const payments = useQuery({ queryKey: ['platform', 'payments', tenant.id], queryFn: () => get<Payment[]>(`/platform/tenants/${tenant.id}/payments`) })
  const m = useMutation({
    mutationFn: () => put(`/platform/tenants/${tenant.id}/plan`, { plan, modules: plan === 'custom' ? modules : undefined, seats: seats ? Number(seats) : null, until: until || null }),
    onSuccess: () => { toast.success('Plan updated'); qc.invalidateQueries({ queryKey: ['platform'] }); onClose() },
    onError: errMsg,
  })
  const paid = (payments.data || []).filter((p) => p.status === 'paid')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} className="max-w-xl" title={`Plan — ${tenant.name}`} description={`Now: ${planSummary(tenant.entitlement)}`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={m.isPending} disabled={plan === 'custom' && !modules.length} onClick={() => m.mutate()}>Save plan</Button></>}>
      <div className="grid gap-3">
        <Field label="Plan"><Select value={plan} onChange={(e) => setPlan(e.target.value)}>{PLAN_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select></Field>
        {plan === 'custom' && (
          <fieldset className="grid grid-cols-2 gap-2 rounded-xl border border-line p-3">
            <legend className="px-1 text-xs font-bold text-dim">Modules</legend>
            {Object.entries(FEATURE_LABEL).map(([k, l]) => <Checkbox key={k} label={l} checked={modules.includes(k)} onChange={(v) => setModules((cur) => (v ? [...cur, k] : cur.filter((x) => x !== k)))} />)}
          </fieldset>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Users" hint="Empty = the plan's default"><Input type="number" min={1} value={seats} onChange={(e) => setSeats(e.target.value)} /></Field>
          <Field label="Last day" hint="Empty = no end date"><Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
        </div>
        <p className="text-xs text-faint">This changes the plan without recording a payment. To record a payment, use a renewal request.</p>
        <h4 className="mt-2 text-[13px] font-extrabold">Payments</h4>
        {!paid.length ? <p className="text-[13px] text-dim">No payments yet.</p> : (
          <ul className="divide-y divide-line text-[13px]">
            {paid.map((p) => (
              <li key={p.id} className="flex items-center gap-2 py-2">
                <span className="min-w-0 flex-1"><b>{p.invoiceNo}</b> <small className="text-dim">· {fmtDate(p.paidAt)} · {p.label} · {p.seats} users · till {fmtDay(p.paidUntil)}</small></span>
                <b className="tabular-nums">{inr(p.quote?.total)}</b>
                <Link to={`/companies/invoices/${p.id}`} className="text-xs font-bold text-accent hover:underline">Invoice</Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  )
}

const rupeeField = (paise?: number) => (paise ? toRupees(paise) : '')

/** Self sign-up, whether plans are sold at all, and (while they are) prices, trial length, free-plan size and the seller on subscription invoices. */
export function PlanSettingsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['platform', 'plan-config'], queryFn: () => get<Config>('/platform/plan-config'), enabled: open })
  const [f, setF] = useState<Record<string, string>>({})
  const [signup, setSignup] = useState(false)
  const [selling, setSelling] = useState(false)
  useEffect(() => {
    if (!data) return
    setSignup(Boolean(data.selfSignup))
    setSelling(Boolean(data.plans))
    setF({
      perModule: rupeeField(data.pricing.perModule), attendance: rupeeField(data.pricing.attendance), wholeCrm: rupeeField(data.pricing.wholeCrm),
      gstRate: String(data.pricing.gstRate), months: data.pricing.months.join(', '), freeUsers: String(data.freeUsers), trialDays: String(data.trialDays),
      name: data.seller.name || '', gstin: data.seller.gstin || '', address: data.seller.address || '', state: data.seller.state || '', email: data.seller.email || '', phone: data.seller.phone || '',
      invoicePrefix: data.invoicePrefix || 'SUB',
    })
  }, [data])
  const set = (k: string) => (e: ChangeEvent<HTMLInputElement>) => setF((cur) => ({ ...cur, [k]: e.target.value }))
  const m = useMutation({
    mutationFn: () => put('/platform/plan-config', {
      pricing: { perModule: Number(f.perModule || 0), attendance: Number(f.attendance || 0), wholeCrm: Number(f.wholeCrm || 0), gstRate: Number(f.gstRate || 0), months: f.months.split(/[,\s]+/).filter(Boolean).map(Number) },
      freeUsers: Number(f.freeUsers), trialDays: Number(f.trialDays),
      seller: { name: f.name, gstin: f.gstin.toUpperCase(), address: f.address, state: f.state, email: f.email, phone: f.phone },
      invoicePrefix: f.invoicePrefix,
      selfSignup: signup,
      plans: selling,
    }),
    onSuccess: () => { toast.success('Settings saved'); qc.invalidateQueries({ queryKey: ['platform'] }); qc.invalidateQueries({ queryKey: ['auth-options'] }); onOpenChange(false) },
    onError: errMsg,
  })
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Sign-up & plans" description={selling ? 'Who can create a company, and plan prices per user per month, before GST.' : 'Who can create a company, and whether you sell plans.'} footer={<Button loading={m.isPending} disabled={!data} onClick={() => m.mutate()}>Save</Button>}>
      {!data ? <Empty title="Loading…" /> : (
        <div className="grid gap-3">
          <div className="rounded-xl border border-line px-3 py-3">
            <Switch
              checked={signup}
              onChange={setSignup}
              label="Let new companies sign up on their own"
              hint={signup ? `On: the sign-in page offers “Create an organization”${selling ? ', and each new company starts its trial' : ''}.` : 'Off: only you add companies (New company), and each company’s Super Admin creates its people’s accounts. Turn on when you start selling.'}
            />
          </div>
          <div className="rounded-xl border border-line px-3 py-3">
            <Switch
              checked={selling}
              onChange={setSelling}
              label="Sell plans to companies (Plan & billing)"
              hint={selling ? 'On: trials, plan limits and renewals apply, and each company’s admin sees Plan & billing. A company whose trial has ended drops to the free plan until you set its plan.' : 'Off: no trials, plan limits or renewals. Every company has the whole CRM for any number of users, and Plan & billing is hidden. Turn on when you start selling.'}
            />
          </div>
          {selling && <>
          <div className="rounded-xl border border-line px-3 py-2 text-[13px]">
            Online payment: <Badge tone={data.online ? 'ok' : 'neutral'}>{data.online ? 'Razorpay on' : 'off'}</Badge>
            {data.online && <> · Webhook: <Badge tone={data.webhook ? 'ok' : 'warn'}>{data.webhook ? 'on' : 'not set'}</Badge></>}
            <p className="mt-1 text-xs text-faint">{data.online ? `Webhook URL: ${location.origin}/api/v1/subscription/webhook (events: payment.captured, order.paid).` : 'Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET on the server to take payments online. Until then organizations send renewal requests.'}</p>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Whole CRM (₹)"><Input type="number" min={0} value={f.wholeCrm ?? ''} onChange={set('wholeCrm')} /></Field>
            <Field label="Each module (₹)"><Input type="number" min={0} value={f.perModule ?? ''} onChange={set('perModule')} /></Field>
            <Field label="Attendance (₹)" hint="Empty = module price"><Input type="number" min={0} value={f.attendance ?? ''} onChange={set('attendance')} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="GST %" hint="0 if you are not GST-registered"><Input type="number" min={0} max={28} value={f.gstRate ?? ''} onChange={set('gstRate')} /></Field>
            <Field label="Months offered" hint="e.g. 1, 3, 6, 12"><Input value={f.months ?? ''} onChange={set('months')} /></Field>
            <Field label="Trial length (days)" hint="For new sign-ups; 0 = no end"><Input type="number" min={0} value={f.trialDays ?? ''} onChange={set('trialDays')} /></Field>
            <Field label="Free plan users" hint="Attendance stays free for this many"><Input type="number" min={1} value={f.freeUsers ?? ''} onChange={set('freeUsers')} /></Field>
          </div>
          <h4 className="mt-2 text-[13px] font-extrabold">Seller on invoices</h4>
          <Field label="Business name"><Input value={f.name ?? ''} onChange={set('name')} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="GSTIN"><Input maxLength={15} value={f.gstin ?? ''} onChange={set('gstin')} /></Field>
            <Field label="State"><Input value={f.state ?? ''} onChange={set('state')} /></Field>
          </div>
          <Field label="Address"><Input value={f.address ?? ''} onChange={set('address')} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Email" hint="Shown for renewal questions"><Input type="email" value={f.email ?? ''} onChange={set('email')} /></Field>
            <Field label="WhatsApp / phone"><Input type="tel" value={f.phone ?? ''} onChange={set('phone')} /></Field>
          </div>
          <Field label="Invoice number prefix" hint="e.g. SUB → SUB/2026-27/0001"><Input maxLength={10} value={f.invoicePrefix ?? ''} onChange={set('invoicePrefix')} /></Field>
          </>}
        </div>
      )}
    </Sheet>
  )
}
