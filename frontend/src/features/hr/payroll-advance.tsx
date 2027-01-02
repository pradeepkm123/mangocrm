import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Banknote, Fuel } from 'lucide-react'
import { post } from '@/lib/api'
import { inr, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { usePeople } from '../shared'
import type { Advance } from './types'
import { monthLabel, useServerErrors } from './ui'

type Person = { id: string; label: string }
type Kind = Advance['kind']

/**
 * Give a salary or petrol advance. The whole amount comes off the salary of the month it is given,
 * and the person is notified with what is left of that month's salary.
 * Without `people` it lists every active member.
 */
export function GiveAdvanceDialog({ people, defaultUserId, onClose }: { people?: Person[]; defaultUserId?: string; onClose: () => void }) {
  const qc = useQueryClient()
  const all = usePeople()
  const list: Person[] = people || (all.data || []).map((p) => ({ id: p.id, label: [p.name, p.title].filter(Boolean).join(' · ') }))
  const [f, setF] = useState({ userId: defaultUserId || '', kind: 'advance' as Kind, amount: '', givenOn: ymd(), note: '' })
  const { errors, onError } = useServerErrors()
  const rupees = Math.round((Number(f.amount) || 0) * 100) / 100
  const save = useMutation({
    mutationFn: () => post<Advance & { salaryLeft: number | null; notified: boolean }>('/advances', { userId: f.userId, kind: f.kind, amount: rupees, givenOn: f.givenOn, note: f.note }),
    onSuccess: (a) => {
      const who = list.find((p) => p.id === f.userId)?.label.split(' · ')[0] || 'The person'
      toast.success(`${f.kind === 'petrol' ? 'Petrol advance' : 'Advance'} of ${inr(a.amount)} recorded`, {
        // Only what happened: a login that may not open salary pages is not told, and the screen says so.
        description: `${a.notified ? `${who} has been notified in the app.` : `${who} was not notified: their login cannot open salary pages.`}${a.salaryLeft != null ? ` Salary to pay so far for ${monthLabel(a.startMonth)}: ${inr(a.salaryLeft)}.` : ''}`,
        duration: 8000,
      })
      qc.invalidateQueries({ queryKey: ['payroll'] })
      onClose()
    },
    onError,
  })
  const month = /^\d{4}-\d{2}-\d{2}$/.test(f.givenOn) ? monthLabel(f.givenOn.slice(0, 7)) : 'this month'
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Give advance"
      description="Salary or petrol advance"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="give-adv-form" type="submit" loading={save.isPending} disabled={!f.userId || !rupees}>Give advance</Button>
        </>
      }
    >
      <form id="give-adv-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Field label="Person" error={errors.userId}>
          <Select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })} disabled={list.length === 1 && !!defaultUserId}>
            <option value="">Choose…</option>
            {list.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label="Type" error={errors.kind}>
          <Segmented
            value={f.kind}
            onChange={(kind) => setF({ ...f, kind })}
            options={[
              { value: 'advance', label: <><Banknote className="h-4 w-4" /> Advance</> },
              { value: 'petrol', label: <><Fuel className="h-4 w-4" /> Petrol advance</> },
            ]}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount (₹)" error={errors.amount}><Input type="number" min={0} step="0.01" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} autoFocus /></Field>
          <Field label="Date given" error={errors.givenOn}><Input type="date" value={f.givenOn} onChange={(e) => setF({ ...f, givenOn: e.target.value })} /></Field>
        </div>
        <Field label="Note (optional)" error={errors.note}><Textarea rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={300} /></Field>
        <p className="rounded-xl bg-s2 px-3 py-2 text-[12.5px] text-dim">
          Deducted from {month === 'this month' ? "this month's" : `${month}'s`} salary. A person whose login can open salary pages gets a notification showing the advance and their remaining salary.
        </p>
      </form>
    </Dialog>
  )
}
