import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, Lock, Mail, MessageCircle, Send, Star } from 'lucide-react'
import { post } from '@/lib/api'
import { cn, inr } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { useSession } from '@/features/auth/session'
import { errMsg } from '../shared'
import { estimate, fmtDay, monthsLabel, type Payment, type PlanOverview } from './plan'

type Order = { id: string; key: string; orderId: string; amount: number; currency: string; name: string; description: string; prefill: Record<string, string | undefined> }
type RzpResponse = { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }
type RzpInstance = { open: () => void; on: (ev: string, fn: (e: { error?: { description?: string } }) => void) => void }
declare global {
  interface Window { Razorpay?: new (opts: Record<string, unknown>) => RzpInstance }
}

/** Loads Razorpay Checkout on demand (only when the server has online payment configured). */
function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://checkout.razorpay.com/v1/checkout.js'
    s.onload = () => resolve()
    s.onerror = () => reject(new Error('Could not load Razorpay — check the internet connection'))
    document.head.appendChild(s)
  })
}

export function RenewDialog({ open, onOpenChange, data }: { open: boolean; onOpenChange: (o: boolean) => void; data: PlanOverview }) {
  const qc = useQueryClient()
  const { reloadProfile } = useSession()
  const tenantName = useAuth((s) => s.profile?.tenant.name)
  const ent = data.entitlement
  const initial = useMemo(() => {
    if (ent.kind === 'paid' && !ent.all) return new Set(data.current.filter((m) => data.modules.some((s) => s.key === m)))
    return new Set(['all'])
  }, [ent, data.current, data.modules])
  const [picked, setPicked] = useState<Set<string>>(initial)
  const [seats, setSeats] = useState(Math.max(data.users, ent.kind === 'paid' ? ent.seats : data.users, 1))
  const [months, setMonths] = useState(data.pricing.months[0] || 1)
  const [bill, setBill] = useState(data.bill)
  const [note, setNote] = useState('')
  const [done, setDone] = useState<Payment | null>(null)
  const [paying, setPaying] = useState(false)
  useEffect(() => {
    if (open) { setPicked(initial); setDone(null) }
  }, [open, initial])

  const est = estimate(data.pricing, data.modules, picked, seats, months)
  const tooFew = seats < data.users
  const gstBad = !!bill.gstin && bill.gstin.length !== 15
  const body = () => ({ modules: [...picked], seats, months, bill: { ...bill, gstin: bill.gstin?.toUpperCase() || '' }, note: note || undefined })

  const toggle = (k: string) => setPicked((cur) => {
    const n = new Set(cur)
    if (k === 'all') return new Set(['all'])
    n.delete('all')
    if (n.has(k)) n.delete(k)
    else n.add(k)
    return n.size ? n : new Set(['all'])
  })

  const finish = async (p: Payment) => {
    setDone(p)
    await Promise.all([qc.invalidateQueries({ queryKey: ['plan'] }), reloadProfile()])
  }

  const request = useMutation({
    mutationFn: () => post<Payment>('/subscription/request', body()),
    onSuccess: () => { toast.success('Renewal request sent'); qc.invalidateQueries({ queryKey: ['plan'] }); onOpenChange(false) },
    onError: errMsg,
  })

  const pay = async () => {
    setPaying(true)
    try {
      const order = await post<Order>('/subscription/order', body())
      await loadRazorpay()
      if (!window.Razorpay) throw new Error('Razorpay did not load')
      const rzp = new window.Razorpay({
        key: order.key,
        order_id: order.orderId,
        amount: order.amount,
        currency: order.currency,
        name: order.name,
        description: order.description,
        prefill: order.prefill,
        theme: { color: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6d4aff' },
        handler: async (r: RzpResponse) => {
          try {
            await finish(await post<Payment>('/subscription/verify', r))
          } catch (e) { errMsg(e) } finally { setPaying(false) }
        },
        modal: { ondismiss: () => setPaying(false) },
      })
      rzp.on('payment.failed', (e) => toast.error(`Payment failed: ${e.error?.description || 'please try again'}`))
      rzp.open()
    } catch (e) {
      setPaying(false)
      if (e instanceof Error && !('status' in e)) toast.error(e.message)
      else errMsg(e)
    }
  }

  const message = `Please renew ${tenantName}: ${est.label}, ${seats} users, ${monthsLabel(months)}${data.pricing.set ? ` (${inr(est.total)} incl. GST)` : ''}${bill.gstin ? ` · GSTIN ${bill.gstin}` : ''}`
  const wa = data.contact.phone ? `https://wa.me/${data.contact.phone.replace(/\D/g, '')}?text=${encodeURIComponent(message)}` : null
  const mail = data.contact.email ? `mailto:${data.contact.email}?subject=${encodeURIComponent(`Plan renewal — ${tenantName}`)}&body=${encodeURIComponent(message)}` : null

  if (done) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange} title="Payment received">
        <div className="py-2 text-center">
          <div className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-full bg-ok-d text-ok"><Check className="h-7 w-7" /></div>
          <p className="text-[15px]">Your plan is active till <b>{fmtDay(done.paidUntil)}</b>. Thank you!</p>
          {done.invoiceNo && <p className="mt-1 text-[13px] text-dim">Invoice {done.invoiceNo}</p>}
          <div className="mt-4 flex justify-center gap-2">
            <Link to={`/plan/invoices/${done.id}`} className="inline-flex h-10 items-center rounded-xl border border-line px-4 text-[13px] font-bold hover:bg-hover" onClick={() => onOpenChange(false)}>View invoice</Link>
            <Button onClick={() => onOpenChange(false)}>Continue</Button>
          </div>
        </div>
      </Dialog>
    )
  }

  const blocked = tooFew || gstBad
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-xl"
      title="Choose your plan"
      description={
        data.pricing.set
          ? `You have ${data.users} user${data.users === 1 ? '' : 's'}. ${inr(data.pricing.perModule)} per user per month for each module${data.pricing.attendance ? ` (Attendance & payroll ${inr(data.pricing.attendance)})` : ''}, or ${inr(data.pricing.wholeCrm)} for the whole CRM. GST extra.`
          : `You have ${data.users} user${data.users === 1 ? '' : 's'}. Prices are not set up yet — the platform owner will confirm the amount.`
      }
      footer={
        data.online ? (
          <Button onClick={pay} loading={paying} disabled={blocked || !data.pricing.set} className="w-full sm:w-auto"><Lock className="h-4 w-4" /> Pay {inr(est.total)}</Button>
        ) : (
          <>
            {wa && <a href={wa} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-line px-4 text-[13px] font-bold hover:bg-hover"><MessageCircle className="h-4 w-4" /> WhatsApp</a>}
            {mail && <a href={mail} className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-line px-4 text-[13px] font-bold hover:bg-hover"><Mail className="h-4 w-4" /> Email</a>}
            <Button onClick={() => request.mutate()} loading={request.isPending} disabled={blocked}><Send className="h-4 w-4" /> Send renewal request</Button>
          </>
        )
      }
    >
      <div className="grid gap-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Modules">
          <Chip on={est.all} onClick={() => toggle('all')}><Star className="h-3.5 w-3.5" /> Whole CRM</Chip>
          {data.modules.map((m) => (
            <Chip key={m.key} on={picked.has(m.key)} onClick={() => toggle(m.key)} title={m.detail}>
              {m.label}{data.pricing.set && <span className="font-semibold opacity-70"> · {inr(m.key === 'attendance' && data.pricing.attendance ? data.pricing.attendance : data.pricing.perModule)}</span>}
            </Chip>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Users" error={tooFew ? `You have ${data.users} users — choose at least ${data.users}` : undefined}>
            <Input type="number" inputMode="numeric" min={data.users} value={seats} onChange={(e) => setSeats(Math.max(1, Math.floor(Number(e.target.value) || 1)))} />
          </Field>
          <Field label="Pay for">
            <Select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
              {data.pricing.months.map((m) => <option key={m} value={m}>{monthsLabel(m)}</option>)}
            </Select>
          </Field>
        </div>
        {ent.kind === 'paid' && ent.until && <p className="text-[13px] text-dim">Your plan is paid till <b>{fmtDay(ent.until)}</b>. Paying now adds to it.</p>}
        <div className="rounded-xl bg-ok-d px-4 py-3" aria-live="polite">
          {data.pricing.set ? (
            <>
              <b className="text-lg">{inr(est.total)}</b> <span className="text-[13px]">for {monthsLabel(months)}</span>
              <p className="text-xs text-dim">{seats} user{seats === 1 ? '' : 's'} × {inr(est.perUser)} × {months} = {inr(est.subtotal)} + GST {data.pricing.gstRate}% {inr(est.gst)} · {est.label}</p>
            </>
          ) : (
            <p className="text-[13px]"><b>{est.label}</b> · {seats} users · {monthsLabel(months)}</p>
          )}
        </div>
        <details className="rounded-xl border border-line px-3 py-2" open={gstBad}>
          <summary className="cursor-pointer text-[13px] font-bold">GST bill details <span className="font-normal text-faint">{bill.gstin ? `· ${bill.gstin}` : '(optional — for input credit)'}</span></summary>
          <div className="mt-3 grid gap-3">
            <Field label="Business name on bill"><Input maxLength={160} value={bill.name || ''} onChange={(e) => setBill({ ...bill, name: e.target.value })} /></Field>
            <Field label="GST number (GSTIN)" error={gstBad ? 'GST number must be 15 characters — or leave it empty' : undefined}>
              <Input maxLength={15} autoCapitalize="characters" placeholder="e.g. 33ABCDE1234F1Z5" value={bill.gstin || ''} onChange={(e) => setBill({ ...bill, gstin: e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, '') })} />
            </Field>
            <Field label="Billing address"><Input maxLength={400} value={bill.address || ''} onChange={(e) => setBill({ ...bill, address: e.target.value })} /></Field>
          </div>
        </details>
        {!data.online && <Field label="Message (optional)"><Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Paid by NEFT, ref 1234" /></Field>}
        {!data.online && <p className="text-xs text-faint">Online payment is not set up on this server. Your request goes to the platform owner, who switches the plan on once payment is received.</p>}
      </div>
    </Dialog>
  )
}

function Chip({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: ReactNode; title?: string }) {
  return (
    <button type="button" title={title} aria-pressed={on} onClick={onClick} className={cn('inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-[13px] font-bold transition', on ? 'border-accent bg-tint text-accent' : 'border-line text-dim hover:bg-hover')}>
      {on && <Check className="h-3.5 w-3.5" />}
      {children}
    </button>
  )
}
