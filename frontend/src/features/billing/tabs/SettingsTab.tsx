import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import { ApiError, put } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { PhotoPicker } from '@/components/media'
import { errMsg } from '../../shared'
import { useBillingSettings } from '../kit'
import type { BankDetails, BillingSettings, Template } from '../types'

const TERM_TYPES = [
  ['invoice', 'Invoices'],
  ['quotation', 'Quotations'],
  ['proforma', 'Proforma invoices'],
  ['challan', 'Delivery challans'],
  ['credit_note', 'Credit notes'],
  ['purchase', 'Purchase orders / bills'],
] as const
const TEMPLATES: { value: Template; label: string; hint: string }[] = [
  { value: 'classic', label: 'Classic', hint: 'Bordered A4 layout' },
  { value: 'modern', label: 'Modern', hint: 'A4 with a colour header band' },
  { value: 'thermal', label: 'Thermal', hint: '3-inch (80 mm) receipt printers' },
  { value: 'gst', label: 'GST format', hint: 'Boxed A4: invoices, challans and credit notes as a tax invoice with an HSN tax summary; quotations and proformas as a price sheet with your bank details' },
]
type Form = Omit<BillingSettings, 'logo' | 'signature' | 'seal' | 'expenseCategories'>

/** Print template, branding, bank & UPI details, default terms, credit control and stock rules. */
export default function SettingsTab() {
  const qc = useQueryClient()
  const s = useBillingSettings()
  const [v, setV] = useState<Form | null>(null)
  const [logo, setLogo] = useState<FileRef[]>([])
  const [sign, setSign] = useState<FileRef[]>([])
  const [seal, setSeal] = useState<FileRef[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!s.data) return
    const { logo: l, signature: g, seal: sl, expenseCategories: _c, ...rest } = s.data // eslint-disable-line @typescript-eslint/no-unused-vars
    setV(rest)
    setLogo(l ? [l] : [])
    setSign(g ? [g] : [])
    setSeal(sl ? [sl] : [])
  }, [s.data])
  const save = useMutation({
    mutationFn: () =>
      put('/billing/settings', {
        banks: v!.banks,
        upiId: v!.upiId,
        upiName: v!.upiName,
        terms: v!.terms,
        logoId: logo[0]?.id || null,
        signatureId: sign[0]?.id || null,
        sealId: seal[0]?.id || null,
        signName: v!.signName,
        template: v!.template,
        jurisdiction: v!.jurisdiction || '',
        color: v!.color,
        allowNegativeStock: v!.allowNegativeStock,
        credit: v!.credit,
      }),
    onSuccess: () => {
      setErrors({})
      toast.success('Billing settings saved')
      qc.invalidateQueries({ queryKey: ['billing'] })
    },
    onError: (e) => {
      if (e instanceof ApiError) setErrors(e.fieldErrors())
      errMsg(e)
    },
  })
  if (s.error) return <ErrorState error={s.error} onRetry={s.refetch} />
  if (!v) return <SkeletonRows rows={8} />
  const setBank = (i: number, p: Partial<BankDetails>) => setV({ ...v, banks: v.banks.map((b, j) => (j === i ? { ...b, ...p } : b)) })

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Print & PDF">
          <div className="grid gap-4">
            <Field label="Template" hint={TEMPLATES.find((t) => t.value === v.template)?.hint}>
              <Segmented value={v.template} onChange={(template) => setV({ ...v, template })} options={TEMPLATES.map((t) => ({ value: t.value, label: t.label }))} />
            </Field>
            <Field label="Accent colour" error={errors.color} hint="Used by the Modern template">
              <div className="flex items-center gap-2">
                <Input type="color" className="h-10 w-14 p-1" value={v.color} onChange={(e) => setV({ ...v, color: e.target.value })} aria-label="Accent colour picker" />
                <Input className="w-32" value={v.color} maxLength={7} onChange={(e) => setV({ ...v, color: e.target.value })} aria-label="Accent colour hex code" />
              </div>
            </Field>
            <Field label="Logo" error={errors.logoId} hint="PNG or JPG, shown on documents">
              <PhotoPicker value={logo} onChange={setLogo} purpose="billing.logo" max={1} camera={false} label="Upload logo" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Signature" error={errors.signatureId} hint="Printed above “Authorised signatory”">
                <PhotoPicker value={sign} onChange={setSign} purpose="billing.signature" max={1} camera={false} label="Upload" />
              </Field>
              <Field label="Round seal" error={errors.sealId} hint="Company stamp printed beside the signature. A square PNG with a clear background looks best.">
                <PhotoPicker value={seal} onChange={setSeal} purpose="billing.seal" max={1} camera={false} label="Upload seal" />
              </Field>
            </div>
            <p className="-mt-2 text-xs text-faint">Each document can hide the seal and signature with “Show round seal & signature” in the editor.</p>
            <Field label="Signatory name" error={errors.signName}>
              <Input value={v.signName} maxLength={80} onChange={(e) => setV({ ...v, signName: e.target.value })} />
            </Field>
            <Field label="Jurisdiction city" error={errors.jurisdiction} hint="Printed at the foot of documents as “Subject to … jurisdiction”. Leave empty to leave it out.">
              <Input value={v.jurisdiction || ''} maxLength={60} placeholder="e.g. Chennai" onChange={(e) => setV({ ...v, jurisdiction: e.target.value })} />
            </Field>
          </div>
        </Panel>

        <Panel title="UPI payments">
          <div className="grid gap-4">
            <Field label="UPI ID" error={errors.upiId} hint="Invoices with a balance show a UPI QR code for that amount">
              <Input value={v.upiId} placeholder="yourbusiness@bank" onChange={(e) => setV({ ...v, upiId: e.target.value.trim() })} />
            </Field>
            <Field label="Payee name on UPI" error={errors.upiName}>
              <Input value={v.upiName} maxLength={80} onChange={(e) => setV({ ...v, upiName: e.target.value })} />
            </Field>
          </div>
          <h4 className="mb-2 mt-6 text-[13px] font-extrabold">Credit control</h4>
          <div className="grid gap-3">
            <Field>
              <Checkbox checked={v.credit.enforceLimit} onChange={(enforceLimit) => setV({ ...v, credit: { ...v.credit, enforceLimit } })} label="Invoices beyond a customer's credit limit need approval" />
            </Field>
            <Field>
              <Checkbox checked={v.credit.blockOverdue} onChange={(blockOverdue) => setV({ ...v, credit: { ...v.credit, blockOverdue } })} label="Also need approval when the customer has overdue invoices" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Default credit days" hint="Due date for customers without their own terms">
                <Input inputMode="numeric" value={String(v.credit.defaultDays)} onChange={(e) => setV({ ...v, credit: { ...v.credit, defaultDays: Number(e.target.value.replace(/[^0-9]/g, '') || 0) } })} />
              </Field>
              <Field label="Grace days before overdue" hint="Used with the overdue rule">
                <Input inputMode="numeric" value={String(v.credit.graceDays)} onChange={(e) => setV({ ...v, credit: { ...v.credit, graceDays: Number(e.target.value.replace(/[^0-9]/g, '') || 0) } })} />
              </Field>
            </div>
          </div>
          <h4 className="mb-2 mt-6 text-[13px] font-extrabold">Stock</h4>
          <Field hint="When off, invoices and challans are refused if a tracked product has too little stock.">
            <Checkbox checked={v.allowNegativeStock} onChange={(allowNegativeStock) => setV({ ...v, allowNegativeStock })} label="Allow selling more than the stock on hand (negative stock)" />
          </Field>
        </Panel>
      </div>

      <Panel
        title="Bank accounts printed on documents"
        actions={
          v.banks.length < 5 && (
            <Button size="sm" variant="secondary" onClick={() => setV({ ...v, banks: [...v.banks, { label: '', holder: '', bankName: '', accountNo: '', ifsc: '', branch: '' }] })}>
              <Plus className="h-4 w-4" /> Bank account
            </Button>
          )
        }
      >
        <p className="-mt-2 mb-3 text-xs text-faint">
          Documents print the bank account chosen in the editor (your default bank account under Billing → Accounts, unless another is picked). The first account here is printed on older documents that have no account chosen; its holder name and branch are also added to the chosen account when the account numbers match.
        </p>
        {!v.banks.length && <p className="text-[13px] text-dim">No bank details yet.</p>}
        <div className="space-y-4">
          {v.banks.map((b, i) => (
            <div key={i} className="rounded-2xl border border-line p-4">
              <div className="mb-3 flex items-center gap-2">
                <b className="flex-1 text-[13px]">{i === 0 ? 'Printed on older documents' : `Account ${i + 1}`}</b>
                <Button size="icon" variant="ghost" aria-label={`Remove bank account ${i + 1}`} onClick={() => setV({ ...v, banks: v.banks.filter((_, j) => j !== i) })}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Label">
                  <Input value={b.label || ''} maxLength={60} placeholder="Current account" onChange={(e) => setBank(i, { label: e.target.value })} />
                </Field>
                <Field label="Account holder">
                  <Input value={b.holder || ''} maxLength={120} onChange={(e) => setBank(i, { holder: e.target.value })} />
                </Field>
                <Field label="Bank">
                  <Input value={b.bankName || ''} maxLength={80} onChange={(e) => setBank(i, { bankName: e.target.value })} />
                </Field>
                <Field label="Account number">
                  <Input value={b.accountNo || ''} maxLength={34} inputMode="numeric" onChange={(e) => setBank(i, { accountNo: e.target.value })} />
                </Field>
                <Field label="IFSC">
                  <Input value={b.ifsc || ''} maxLength={11} onChange={(e) => setBank(i, { ifsc: e.target.value.toUpperCase() })} />
                </Field>
                <Field label="Branch">
                  <Input value={b.branch || ''} maxLength={120} onChange={(e) => setBank(i, { branch: e.target.value })} />
                </Field>
              </div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="Default terms by document type">
        <p className="-mt-2 mb-3 text-xs text-faint">Filled in automatically when a document is created without its own terms. Leave empty to use the organization terms.</p>
        <div className="grid gap-4 md:grid-cols-2">
          {TERM_TYPES.map(([k, label]) => (
            <Field key={k} label={label}>
              <Textarea value={v.terms[k] || ''} maxLength={4000} onChange={(e) => setV({ ...v, terms: { ...v.terms, [k]: e.target.value } })} />
            </Field>
          ))}
        </div>
      </Panel>

      {/* Clear of the help button in the corner on wider screens. */}
      <div className="sticky bottom-20 z-10 flex justify-end md:bottom-4 md:mr-16">
        <Button size="lg" loading={save.isPending} onClick={() => save.mutate()} className="shadow-pop">
          Save billing settings
        </Button>
      </div>
    </div>
  )
}
