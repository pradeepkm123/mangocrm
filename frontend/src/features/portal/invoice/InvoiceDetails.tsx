import { useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil } from 'lucide-react'
import { ApiError, get, patch } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import {
  VENDOR_DETAIL_LABEL, VENDOR_SELF_FIELDS, identityProblem, panProblem,
  type IdentityShape, type VendorInvoiceDetails, type VendorInvoiceDetailsPatch, type VendorSelfField,
} from '@/features/billing/vendor/identity-types'
import { invoiceDetailsKey } from './api'

/**
 * "Your invoice details" on the vendor's Profile page: what the vendor's tax invoices and ledger print about it. The business administrator
 * (Team: change) edits them here; every other login reads them. GSTIN, PAN and state are the company's to change and are shown, not typed.
 * Reads and writes /portal/vendor/invoice-details; the server checks every box again and tells the company's staff of a change.
 */

/** Which boxes have a shape to check before anything is sent (the server's own checks, with its words). */
const SHAPE: Partial<Record<VendorSelfField, IdentityShape>> = { pincode: 'pincode', phone: 'altPhone', phone2: 'altPhone', cin: 'cin', udyam: 'udyam' }
const MAX: Record<VendorSelfField, number> = { company: 140, address: 500, city: 80, contactPerson: 100, phone: 20, email: 160, pincode: 6, phone2: 20, cin: 21, udyam: 24, invoiceTerms: 1000, jurisdiction: 80, invoiceBankLine: 200 }
const UPPER: VendorSelfField[] = ['cin', 'udyam']
const LONG: VendorSelfField[] = ['address', 'invoiceTerms', 'invoiceBankLine']
const idOf = (k: string) => `details-${k}`

type Values = Record<VendorSelfField, string>
const valuesOf = (d: VendorInvoiceDetails): Values => Object.fromEntries(VENDOR_SELF_FIELDS.map((k) => [k, d[k] ?? ''])) as Values

function problemsOf(v: Values): Partial<Record<VendorSelfField, string>> {
  const out: Partial<Record<VendorSelfField, string>> = {}
  for (const [k, shape] of Object.entries(SHAPE) as [VendorSelfField, IdentityShape][]) {
    const p = identityProblem(shape, v[k])
    if (p) out[k] = p
  }
  if (v.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email.trim())) out.email = 'Enter a valid email'
  return out
}

export function InvoiceDetails({ company }: { company: string }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: invoiceDetailsKey, queryFn: () => get<VendorInvoiceDetails>('/portal/vendor/invoice-details') })
  const [editing, setEditing] = useState(false)
  // A role that may see neither Orders nor Money is not shown these details (the server says 403): the section is left out.
  if (q.error) return q.error instanceof ApiError && q.error.status === 403 ? null : <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={4} />
  const d = q.data
  return (
    <Panel
      title="Your invoice details"
      className="mt-4"
      actions={d.canEdit && !editing ? <Button size="sm" variant="secondary" className="h-11 sm:h-9" onClick={() => setEditing(true)} aria-label="Edit your invoice details"><Pencil className="h-4 w-4" aria-hidden /> Edit</Button> : undefined}
    >
      <p className="mb-4 text-[13px] text-dim">
        These are printed on the tax invoices you make here. Your GSTIN, PAN and state are saved by {company}: to change them, ask {company}.
        {!d.canEdit && ' Only your business administrator can change the rest.'}
      </p>
      {editing ? (
        <Editor
          d={d}
          onCancel={() => setEditing(false)}
          onSaved={(next) => {
            qc.setQueryData(invoiceDetailsKey, next)
            // The profile above shows the same name, phone, e-mail and address.
            void qc.invalidateQueries({ queryKey: ['portal', 'profile'] })
            setEditing(false)
          }}
        />
      ) : (
        <Read d={d} />
      )}
    </Panel>
  )
}

function Read({ d }: { d: VendorInvoiceDetails }) {
  const pan = panProblem(d.pan, d.gstin)
  return (
    <>
      <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        {VENDOR_SELF_FIELDS.filter((k) => !LONG.includes(k)).map((k) => <KV key={k} k={VENDOR_DETAIL_LABEL[k]} v={d[k]} />)}
        <KV k="GSTIN" v={d.gstin} />
        <KV k="PAN" v={d.pan} />
        <KV k="State" v={d.state} />
      </dl>
      {pan?.startsWith('Does not match') && <p className="mt-2 text-xs font-semibold text-warn">Your PAN on the company's record does not match your GSTIN. Tell the company so it can correct it.</p>}
      <dl className="mt-3 grid gap-3">
        {LONG.map((k) => (
          <div key={k} className="min-w-0">
            <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">{VENDOR_DETAIL_LABEL[k]}</dt>
            <dd className="mt-0.5 whitespace-pre-line break-words text-[13.5px] font-semibold">{d[k] || '—'}</dd>
          </div>
        ))}
      </dl>
    </>
  )
}

function Editor({ d, onCancel, onSaved }: { d: VendorInvoiceDetails; onCancel: () => void; onSaved: (d: VendorInvoiceDetails) => void }) {
  const opened = useMemo(() => valuesOf(d), [d])
  const [v, setV] = useState<Values>(opened)
  const [tried, setTried] = useState(false)
  const [touched, setTouched] = useState<Partial<Record<VendorSelfField, true>>>({})
  const [server, setServer] = useState<{ text: string; boxes: Record<string, string> } | null>(null)
  const alertRef = useRef<HTMLParagraphElement>(null)
  const problems = useMemo(() => problemsOf(v), [v])
  const patchOf = useMemo(() => {
    const out: VendorInvoiceDetailsPatch = {}
    for (const k of VENDOR_SELF_FIELDS) if (v[k].trim() !== opened[k].trim()) out[k] = v[k].trim()
    return out
  }, [v, opened])
  const dirty = Object.keys(patchOf).length > 0
  const said = (k: VendorSelfField) => (tried || touched[k] ? problems[k] : undefined) ?? server?.boxes[k]

  // "always": with no connection the save fails at once in plain words; the default would wait (a spinner with no words) and send it later on its own.
  const save = useMutation({
    networkMode: 'always',
    mutationFn: () => patch<VendorInvoiceDetails>('/portal/vendor/invoice-details', patchOf),
    onSuccess: (next) => {
      toast.success('Your invoice details are saved. The company is told.')
      onSaved(next)
    },
    onError: (e) => {
      if (e instanceof ApiError) setServer({ text: e.message, boxes: e.fieldErrors() })
      else setServer({ text: (e as Error)?.message || 'Something went wrong. Nothing was saved.', boxes: {} })
      requestAnimationFrame(() => alertRef.current?.focus())
    },
  })

  const box = (k: VendorSelfField, extra?: { hint?: string }) => {
    const common = {
      id: idOf(k), value: v[k], maxLength: MAX[k], 'aria-invalid': said(k) ? true : undefined,
      onBlur: () => setTouched((t) => (t[k] ? t : { ...t, [k]: true })),
      onChange: (e: { target: { value: string } }) => {
        setV((x) => ({ ...x, [k]: UPPER.includes(k) ? e.target.value.toUpperCase() : e.target.value }))
        setServer((s) => (s && s.boxes[k] ? { ...s, boxes: Object.fromEntries(Object.entries(s.boxes).filter(([key]) => key !== k)) } : s))
      },
    }
    return (
      <Field key={k} label={VENDOR_DETAIL_LABEL[k]} htmlFor={idOf(k)} error={said(k)} hint={extra?.hint} className={LONG.includes(k) ? 'sm:col-span-2' : undefined}>
        {LONG.includes(k) ? <Textarea rows={k === 'invoiceTerms' ? 4 : 2} {...common} /> : <Input {...common} autoComplete="off" />}
      </Field>
    )
  }

  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        setServer(null)
        const bad = VENDOR_SELF_FIELDS.find((k) => problems[k])
        if (bad) {
          setTried(true)
          document.getElementById(idOf(bad))?.focus()
          return
        }
        save.mutate()
      }}
    >
      {server && (
        <p ref={alertRef} tabIndex={-1} role="alert" className="rounded-xl border border-bad bg-bad-d px-4 py-3 text-[13.5px] text-bad outline-none">
          <b>Nothing was saved.</b> {server.text}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {box('company')}
        {box('contactPerson')}
        {box('phone')}
        {box('phone2')}
        {box('email')}
        {box('city')}
        {box('address')}
        {box('pincode')}
        {box('cin')}
        {box('udyam')}
        {box('jurisdiction')}
        {box('invoiceTerms')}
        {box('invoiceBankLine', { hint: 'Typed as you want it printed: the bank name, account number and IFSC. The company pays only to the bank account it has saved for you, and its staff are told when this line changes.' })}
      </div>
      <p className="text-xs text-dim">The company's staff are told when you change these details. An invoice you already made keeps the details it was made with.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" className="h-11 sm:h-10" loading={save.isPending} disabled={!dirty}>Save</Button>
        <Button variant="ghost" className="h-11 sm:h-10" onClick={onCancel} disabled={save.isPending}>Cancel</Button>
        {!dirty && <span className="text-xs text-dim">Nothing has been changed yet.</span>}
      </div>
    </form>
  )
}
