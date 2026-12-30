import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, FileText, Image as ImageIcon, Paperclip, X } from 'lucide-react'
import { toast } from 'sonner'
import { api, get, qs } from '@/lib/api'
import { uploadFile, fmtBytes } from '@/lib/files'
import { cn } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { errMsg } from '../shared'

/**
 * The transaction reference and the proof of payment on every payment form (docs/CHANNEL_NETWORK_PLAN.md,
 * phase B). Staff see as they type whether the reference fits the mode and whether it is used on another
 * payment already; the server checks both again when the payment is saved, and refuses a reference used before.
 */

export type ProofFile = { id: string; name: string; size?: number; mime?: string }
export type Proof = { reference: string; files: ProofFile[] }
export const emptyProof = (): Proof => ({ reference: '', files: [] })
/** The body fields a payment form sends. */
export const proofBody = (p: Proof) => ({ reference: p.reference.trim() || undefined, proofFileIds: p.files.length ? p.files.map((f) => f.id) : undefined })

export const REF_HINT: Record<string, string> = {
  UPI: 'The 12-digit UTR / RRN from the payer’s bank (not the UPI app’s own order id)',
  'Bank transfer': 'IMPS: 12 digits · NEFT / RTGS: the UTR of 16–22 letters and digits',
  Cheque: 'The 6-digit cheque number',
  Card: 'The approval code or RRN on the card slip',
  Cash: 'Receipt book number, if any',
  Other: 'A Razorpay payment id (pay_…) is looked up; any other reference is kept as typed',
}

type RefCheck = { ok: boolean; key: string | null; hint: string | null; used: { checkId: string | null; what: string; state: string | null } | null }
export type CheckSettings = { proofFor: 'non_cash' | 'all' | 'none'; refuseWithoutProof: boolean; razorpay: { keyId: string; secretSet: boolean }; canEdit: boolean }

const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf'
const MAX_FILES = 5

/** Whether proof is asked for (and refused without) under the company's rule. A partner's report always needs it, cash aside. */
export function useProofRule(mode: string, portal = false, report = false) {
  const can = useCan()
  // Whoever records money reads the rule (a technician collecting on site too).
  const staff = !portal && ['payments.verify', 'payments.create', 'purchases.create', 'services.edit'].some(can)
  const s = useQuery({ queryKey: ['payment-checks', 'settings'], queryFn: () => get<CheckSettings>('/payment-checks/settings'), enabled: staff, staleTime: 60_000 })
  if (portal) return { needed: mode !== 'Cash', required: report && mode !== 'Cash' }
  const needed = s.data ? s.data.proofFor === 'all' || (s.data.proofFor === 'non_cash' && mode !== 'Cash') : false
  return { needed, required: Boolean(needed && s.data?.refuseWithoutProof) }
}

export function ProofFields({
  mode, value, onChange, partyId, portal = false, report = false, className,
}: {
  mode: string
  value: Proof
  onChange: (p: Proof) => void
  /** Whoever wrote a cheque (the customer for a receipt; left out when the company wrote it). */
  partyId?: string
  /** A partner's portal login: uploads go to the portal, no live check. */
  portal?: boolean
  /** A partner reporting its own payment: proof is required (cash aside). */
  report?: boolean
  className?: string
}) {
  const can = useCan()
  // The live check names the other payment: for the office, not a technician on site.
  const staff = !portal && ['payments.verify', 'payments.create', 'purchases.create'].some(can)
  const rule = useProofRule(mode, portal, report)
  const [typed, setTyped] = useState(value.reference.trim())
  useEffect(() => {
    const t = setTimeout(() => setTyped(value.reference.trim()), 400)
    return () => clearTimeout(t)
  }, [value.reference])
  const check = useQuery({
    queryKey: ['payment-checks', 'reference', mode, typed, partyId || ''],
    queryFn: () => get<RefCheck>(`/payment-checks/reference${qs({ mode, reference: typed, partyId })}`),
    enabled: staff && typed.length >= 3,
    staleTime: 10_000,
  })
  const [uploading, setUploading] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const upload = async (list: FileList | null) => {
    if (!list?.length) return
    const room = MAX_FILES - value.files.length
    if (room <= 0) return toast.error(`At most ${MAX_FILES} proof files`)
    setUploading(true)
    const added: ProofFile[] = []
    try {
      for (const f of Array.from(list).slice(0, room)) {
        if (!ACCEPT.split(',').includes(f.type)) { toast.error(`${f.name}: use a photo (JPEG, PNG, WebP) or a PDF`); continue }
        if (f.size > 10 * 1024 * 1024) { toast.error(`${f.name} is over 10 MB`); continue }
        if (portal) {
          const form = new FormData()
          form.append('file', f, f.name)
          const r = await api<{ data: ProofFile }>('/portal/trade/files', { method: 'POST', form })
          added.push(r.data)
        } else {
          // The file as it is: a screenshot is evidence, so it is not re-encoded.
          const r = await uploadFile(f, 'payment.proof')
          added.push({ id: r.id, name: r.name, size: r.size, mime: r.mime })
        }
      }
    } catch (e) {
      errMsg(e)
    } finally {
      if (added.length) onChange({ ...value, files: [...value.files, ...added] })
      setUploading(false)
      if (input.current) input.current.value = ''
    }
  }

  const c = staff && typed.length >= 3 ? check.data : undefined
  const refNote = c?.used ? (
    <span className="flex items-start gap-1 font-semibold text-bad">
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden /> Already used on {c.used.what}. A reference is used once.
    </span>
  ) : c && !c.ok ? (
    <span className="flex items-start gap-1 font-semibold text-warn">
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden /> {c.hint} It is saved, flagged for Finance.
    </span>
  ) : (
    REF_HINT[mode] || 'UTR, cheque no., etc.'
  )

  return (
    <div className={cn('grid gap-4 sm:col-span-2', className)}>
      <Field label="Transaction reference" hint={refNote}>
        <Input value={value.reference} onChange={(e) => onChange({ ...value, reference: e.target.value })} maxLength={120} aria-invalid={Boolean(c?.used)} />
      </Field>
      <div>
        <p className="mb-1.5 flex items-center gap-2 text-xs font-bold text-dim">
          Proof of payment
          <span className={cn('font-semibold', rule.required && !value.files.length ? 'text-bad' : 'text-faint')}>
            {rule.required ? 'required' : rule.needed ? 'asked for' : 'optional'}
          </span>
        </p>
        {value.files.length > 0 && (
          <ul className="mb-2 flex flex-wrap gap-2">
            {value.files.map((f) => (
              <li key={f.id} className="flex max-w-full items-center gap-1.5 rounded-full border border-line bg-tint px-3 py-1 text-xs">
                {f.mime === 'application/pdf' || /\.pdf$/i.test(f.name) ? <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden /> : <ImageIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                <span className="truncate">{f.name}</span>
                {f.size ? <span className="text-faint">{fmtBytes(f.size)}</span> : null}
                <button type="button" className="rounded-full p-0.5 text-faint hover:text-ink" aria-label={`Remove ${f.name}`} onClick={() => onChange({ ...value, files: value.files.filter((x) => x.id !== f.id) })}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <input ref={input} type="file" accept={ACCEPT} multiple className="hidden" onChange={(e) => upload(e.target.files)} />
        {value.files.length < MAX_FILES && (
          <Button variant="secondary" size="sm" loading={uploading} onClick={() => input.current?.click()}>
            <Paperclip className="h-3.5 w-3.5" /> Attach screenshot, receipt or statement
          </Button>
        )}
        {rule.needed && !value.files.length && !rule.required && <p className="mt-1 text-xs text-faint">Without proof the payment is saved, marked “Proof missing” for Finance.</p>}
      </div>
    </div>
  )
}
