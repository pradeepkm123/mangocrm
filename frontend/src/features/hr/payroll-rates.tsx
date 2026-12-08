import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import { get, put } from '@/lib/api'
import { toRupees } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { ErrorState, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import type { PayRules } from './types'
import { useServerErrors } from './ui'

type Slab = { upTo: string; amount: string }
type Form = {
  pfRate: string
  pfCompanyRate: string
  pfBasicPct: string
  pfWageCap: string
  esiRate: string
  esiCompanyRate: string
  esiLimit: string
  ptState: string
  ptMode: PayRules['ptMode']
  slabs: Slab[]
  above: string
}

const r2 = (v: string) => Math.round((Number(v) || 0) * 100) / 100

function toForm(r: PayRules): Form {
  const open = r.ptSlabs.find((s) => s.upTo == null)
  return {
    pfRate: String(r.pfRate),
    pfCompanyRate: String(r.pfCompanyRate),
    pfBasicPct: String(r.pfBasicPct),
    pfWageCap: toRupees(r.pfWageCap),
    esiRate: String(r.esiRate),
    esiCompanyRate: String(r.esiCompanyRate),
    esiLimit: toRupees(r.esiLimit),
    ptState: r.ptState || '',
    ptMode: r.ptMode,
    slabs: r.ptSlabs.filter((s) => s.upTo != null).map((s) => ({ upTo: toRupees(s.upTo), amount: toRupees(s.amount) })),
    above: open ? toRupees(open.amount) : '0',
  }
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-3 rounded-2xl border border-line p-4">
      <legend className="px-1 text-[13.5px] font-extrabold">{title}</legend>
      {children}
    </fieldset>
  )
}

/** Organization-wide PF, ESI and professional tax rates (Payroll → Deduction rates). */
export function DeductionRatesDialog({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ['payroll', 'settings'], queryFn: () => get<PayRules>('/payroll/settings') })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Deduction rates" description="Used for everyone with PF, ESI or professional tax turned on — please confirm with your accountant." className="max-w-2xl">
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={8} /> : <RatesForm rules={q.data} onClose={onClose} />}
    </Dialog>
  )
}

function RatesForm({ rules, onClose }: { rules: PayRules; onClose: () => void }) {
  const qc = useQueryClient()
  const [f, setF] = useState<Form>(() => toForm(rules))
  const { errors, onError } = useServerErrors()
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const setSlab = (i: number, v: Partial<Slab>) => setF({ ...f, slabs: f.slabs.map((s, j) => (j === i ? { ...s, ...v } : s)) })
  const save = useMutation({
    mutationFn: () =>
      put<PayRules>('/payroll/settings', {
        pfRate: Number(f.pfRate),
        pfCompanyRate: Number(f.pfCompanyRate),
        pfBasicPct: Number(f.pfBasicPct),
        pfWageCap: r2(f.pfWageCap),
        esiRate: Number(f.esiRate),
        esiCompanyRate: Number(f.esiCompanyRate),
        esiLimit: r2(f.esiLimit),
        ptState: f.ptState,
        ptMode: f.ptMode,
        ptSlabs: [...f.slabs.filter((s) => s.upTo !== '').map((s) => ({ upTo: r2(s.upTo), amount: r2(s.amount) })), { upTo: null, amount: r2(f.above) }],
      }),
    onSuccess: () => {
      toast.success('Deduction rates saved', { description: 'The current month updates now; finalised months keep the rates they were finalised with.' })
      qc.invalidateQueries({ queryKey: ['payroll'] })
      onClose()
    },
    onError,
  })
  const slabError = Object.entries(errors).find(([k]) => k.startsWith('ptSlabs'))?.[1]
  const last = f.slabs.length ? r2(f.slabs[f.slabs.length - 1].upTo) : 0
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <Section title="Provident fund (PF)">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Employee %" error={errors.pfRate}><Input type="number" min={0} max={100} step="0.01" value={f.pfRate} onChange={set('pfRate')} /></Field>
          <Field label="Company %" error={errors.pfCompanyRate}><Input type="number" min={0} max={100} step="0.01" value={f.pfCompanyRate} onChange={set('pfCompanyRate')} /></Field>
          <Field label="Basic = % of salary" error={errors.pfBasicPct}><Input type="number" min={1} max={100} step="1" value={f.pfBasicPct} onChange={set('pfBasicPct')} /></Field>
          <Field label="PF wage limit (₹)" error={errors.pfWageCap}><Input type="number" min={0} step="1" value={f.pfWageCap} onChange={set('pfWageCap')} /></Field>
        </div>
        <p className="text-xs text-faint">PF is worked out on the basic part of the salary, up to the wage limit for people on capped PF. The company share is shown on the slip but not deducted.</p>
      </Section>
      <Section title="ESI">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field label="Employee %" error={errors.esiRate}><Input type="number" min={0} max={10} step="0.01" value={f.esiRate} onChange={set('esiRate')} /></Field>
          <Field label="Company %" error={errors.esiCompanyRate}><Input type="number" min={0} max={10} step="0.01" value={f.esiCompanyRate} onChange={set('esiCompanyRate')} /></Field>
          <Field label="Only up to salary (₹)" error={errors.esiLimit}><Input type="number" min={0} step="1" value={f.esiLimit} onChange={set('esiLimit')} /></Field>
        </div>
      </Section>
      <Section title="Professional tax">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="State" error={errors.ptState}><Input value={f.ptState} onChange={set('ptState')} maxLength={60} /></Field>
          <Field label="Deduct" error={errors.ptMode}>
            <Select value={f.ptMode} onChange={(e) => setF({ ...f, ptMode: e.target.value as Form['ptMode'] })}>
              <option value="monthly">Every month (half-year tax ÷ 6)</option>
              <option value="halfyear">Once per half year (September and March)</option>
            </Select>
          </Field>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[420px] text-[13px]">
            <thead>
              <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <th className="py-1.5 pr-2">Half-year salary up to (₹)</th>
                <th className="py-1.5 pr-2">Tax for the half year (₹)</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {f.slabs.map((s, i) => (
                <tr key={i}>
                  <td className="py-1 pr-2"><Input type="number" min={0} step="1" value={s.upTo} onChange={(e) => setSlab(i, { upTo: e.target.value })} aria-label={`Slab ${i + 1}: half-year salary up to`} /></td>
                  <td className="py-1 pr-2"><Input type="number" min={0} step="0.01" value={s.amount} onChange={(e) => setSlab(i, { amount: e.target.value })} aria-label={`Slab ${i + 1}: tax`} /></td>
                  <td className="py-1">
                    <Button size="icon" variant="ghost" aria-label={`Remove slab ${i + 1}`} onClick={() => setF({ ...f, slabs: f.slabs.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
                  </td>
                </tr>
              ))}
              <tr>
                <td className="py-1 pr-2 text-[13px] font-bold text-dim">Above {last ? `₹${last.toLocaleString('en-IN')}` : 'that'}</td>
                <td className="py-1 pr-2"><Input type="number" min={0} step="0.01" value={f.above} onChange={set('above')} aria-label="Tax above the last slab" /></td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>
        {slabError && <p className="text-xs font-semibold text-bad" role="alert">{slabError}</p>}
        <Button size="sm" variant="secondary" disabled={f.slabs.length >= 14} onClick={() => setF({ ...f, slabs: [...f.slabs, { upTo: '', amount: '' }] })}><Plus className="h-4 w-4" /> Add slab</Button>
      </Section>
      <p className="rounded-xl bg-s2 px-3 py-2 text-[12.5px] text-dim">
        TDS is set per person in Team → Edit member: none, an estimate from the new or old regime income-tax slabs, or a fixed amount every month. The estimate is a guide only — please confirm rates and TDS with your accountant.
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button type="submit" loading={save.isPending}>Save rates</Button>
      </div>
    </form>
  )
}
