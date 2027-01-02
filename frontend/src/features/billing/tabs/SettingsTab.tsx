import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import { ApiError, put } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { BrandImage } from './BrandImage'
import { toRupees } from '@/lib/utils'
import { CREDIT_DAYS_HINT, creditDaysOf } from '@/lib/credit'
import { rupeeInput, useBillingSettings } from '../kit'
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
  {
    value: 'gst',
    label: 'Tax invoice (GST format)',
    hint: 'The boxed A4 tax invoice of Indian accounting software: company, consignee and buyer, the dispatch and reference boxes, an HSN/SAC tax summary, declaration and signatory. A long invoice continues on the next page with the header repeated. Quotations and proformas print as a price sheet with your bank details. Print opens the PDF, so the printed pages are the PDF’s pages.',
  },
  {
    value: 'supplier',
    label: 'Tax invoice (supplier format)',
    hint: 'A boxed A4 tax invoice in the form a supplier sends: your name, address, GSTIN, PAN and CIN on top, billed-to and shipped-to, the items, the tax lines, the HSN summary, your bank details, terms and signature. It uses the PIN, PAN, CIN and Udyam number from Settings. Quotations and proformas still print as the price sheet, and purchase bills as Classic. Print opens the PDF, so the printed pages are the PDF’s pages.',
  },
  { value: 'classic', label: 'Classic', hint: 'Bordered A4 layout' },
  { value: 'modern', label: 'Modern', hint: 'A4 with a colour header band' },
  { value: 'thermal', label: 'Thermal', hint: '3-inch (80 mm) receipt printers' },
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
  // "Default credit limit with a new vendor", in rupees as it is typed (the server keeps paise).
  const [vendorLimit, setVendorLimit] = useState('')
  useEffect(() => {
    if (!s.data) return
    const { logo: l, signature: g, seal: sl, expenseCategories: _c, ...rest } = s.data // eslint-disable-line @typescript-eslint/no-unused-vars
    // A default above the limit (kept from before it) is shown as the limit: the server brings it down when it starts.
    setV({ ...rest, credit: { ...rest.credit, defaultDays: creditDaysOf(rest.credit.defaultDays) } })
    setVendorLimit(rest.vendorCredit?.defaultLimit ? toRupees(rest.vendorCredit.defaultLimit) : '')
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
        termsOfDelivery: (v!.termsOfDelivery || '').trim(),
        declaration: (v!.declaration || '').trim(),
        color: v!.color,
        allowNegativeStock: v!.allowNegativeStock,
        credit: v!.credit,
        vendorCredit: { defaultLimit: Number(vendorLimit || 0) },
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
          {/* grid-cols-1 (a column that may shrink to the panel): the five-option template strip scrolls inside itself and must not widen the panel */}
          <div className="grid grid-cols-1 gap-4">
            <Field label="Template" hint={TEMPLATES.find((t) => t.value === v.template)?.hint}>
              <Segmented value={v.template} onChange={(template) => setV({ ...v, template })} label="Print template" options={TEMPLATES.map((t) => ({ value: t.value, label: t.label }))} />
            </Field>
            <Field label="Accent colour" error={errors.color} hint="Used by the Modern template">
              <div className="flex items-center gap-2">
                <Input type="color" className="h-10 w-14 p-1" value={v.color} onChange={(e) => setV({ ...v, color: e.target.value })} aria-label="Accent colour picker" />
                <Input className="w-32" value={v.color} maxLength={7} onChange={(e) => setV({ ...v, color: e.target.value })} aria-label="Accent colour hex code" />
              </div>
            </Field>
            <Field label="Logo" error={errors.logoId}>
              <BrandImage value={logo[0] ?? null} onChange={(f) => setLogo(f ? [f] : [])} noun="logo" label="Upload logo" hint="Printed at the top left of your documents, beside the company name." purpose="billing.logo" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Signature" error={errors.signatureId}>
                <BrandImage value={sign[0] ?? null} onChange={(f) => setSign(f ? [f] : [])} noun="signature" narrow label="Upload signature" hint="Printed above “Authorised Signatory”. A signature on white paper or on a clear background looks best." purpose="billing.signature" />
              </Field>
              <Field label="Round seal" error={errors.sealId}>
                <BrandImage value={seal[0] ?? null} onChange={(f) => setSeal(f ? [f] : [])} noun="seal" narrow label="Upload seal" hint="The company stamp, printed in the signature box. A square picture with a clear background looks best." purpose="billing.seal" />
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
              <Field label="Default credit days" error={errors['credit.defaultDays'] || errors.credit} hint={`${CREDIT_DAYS_HINT}. Due date for customers without their own terms`}>
                <Input inputMode="numeric" value={String(v.credit.defaultDays)} onChange={(e) => setV({ ...v, credit: { ...v.credit, defaultDays: creditDaysOf(e.target.value) } })} />
              </Field>
              <Field label="Grace days before overdue" hint="Used with the overdue rule">
                <Input inputMode="numeric" value={String(v.credit.graceDays)} onChange={(e) => setV({ ...v, credit: { ...v.credit, graceDays: Number(e.target.value.replace(/[^0-9]/g, '') || 0) } })} />
              </Field>
            </div>
          </div>
          <h4 className="mb-2 mt-6 text-[13px] font-extrabold">Credit from vendors</h4>
          <Field label="Default credit limit with a new vendor (₹)" error={errors['vendorCredit.defaultLimit'] || errors.vendorCredit} hint="The most you may owe a vendor on credit (unpaid bills plus orders on credit not billed yet), until that vendor sets its own limit. An order or bill that would go past it is refused; paying in full is never refused. 0 = no limit.">
            <Input inputMode="decimal" value={vendorLimit} placeholder="0" onChange={(e) => setVendorLimit(rupeeInput(e.target.value))} />
          </Field>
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
        <p className="-mt-2 mb-3 text-xs text-faint">Filled in automatically when a document is created without its own terms. Leave empty to use the organization terms. On a tax invoice, delivery challan or credit note they are printed under “Declaration”.</p>
        <div className="grid gap-4 md:grid-cols-2">
          {TERM_TYPES.map(([k, label]) => (
            <Field key={k} label={label}>
              <Textarea value={v.terms[k] || ''} maxLength={4000} onChange={(e) => setV({ ...v, terms: { ...v.terms, [k]: e.target.value } })} />
            </Field>
          ))}
          <Field label="Default terms of delivery" error={errors.termsOfDelivery} hint="Printed in the “Terms of Delivery” box of the tax invoice. A new invoice starts with this text, and you can change it on that invoice. Leave empty to leave the box empty.">
            <Textarea value={v.termsOfDelivery || ''} maxLength={500} onChange={(e) => setV({ ...v, termsOfDelivery: e.target.value })} />
          </Field>
          <Field label="Declaration on quotations and proformas" error={errors.declaration} hint="Printed under Declaration on quotations and proformas. Leave empty to use the standard sentence.">
            <Textarea value={v.declaration || ''} maxLength={1000} onChange={(e) => setV({ ...v, declaration: e.target.value })} />
          </Field>
        </div>
      </Panel>

      {/* Clear of the help button in the corner on wider screens. Only the button takes taps: the empty band round it must not cover the box under it (the declaration, on a phone). */}
      <div className="pointer-events-none sticky bottom-20 z-10 flex justify-end md:bottom-4 md:mr-16">
        <Button size="lg" loading={save.isPending} onClick={() => save.mutate()} className="pointer-events-auto shadow-pop">
          Save billing settings
        </Button>
      </div>
    </div>
  )
}
