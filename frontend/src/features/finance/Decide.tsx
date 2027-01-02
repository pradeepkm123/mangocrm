import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, X } from 'lucide-react'
import { ApiError, post } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { rupeeInput } from '@/features/billing/kit'
import { ProofGallery } from '@/features/payproof/ChecksTab'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { KV } from '@/components/ui/misc'
import { Owed, money } from '@/features/portal/ui'
import type { CreditReq } from './types'

type Decision = 'approve' | 'partial' | 'reject'

/**
 * Approve, approve part (the final limit) or reject a request for more credit, with a note (needed to
 * reject). Used by staff for requests to the company, and by a distributor for its dealers' requests.
 */
export function DecideCredit({ r, path, onClose, onDone }: { r: CreditReq | null; path: string; onClose: () => void; onDone: () => void }) {
  const [decision, setDecision] = useState<Decision>('approve')
  const [limit, setLimit] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => { setDecision('approve'); setLimit(''); setNote(''); setErrors({}) }, [r?.id])
  const m = useMutation({
    mutationFn: () => post(path, { decision, approvedLimit: decision === 'partial' ? Number(limit) : undefined, note: note.trim() || undefined }),
    onSuccess: () => {
      toast.success(decision === 'reject' ? (first ? `Rejected: ${r!.buyer.name} is told and keeps paying in full` : `Rejected: ${r!.buyer.name} is told, the limit stays`) : first ? `Approved: ${r!.buyer.name} can now buy on credit, and is told` : `Approved: ${r!.buyer.name}'s limit is changed and it is told`)
      onDone()
      onClose()
    },
    onError: (e) => {
      if (e instanceof ApiError) setErrors(e.fieldErrors())
      toast.error((e as Error).message)
    },
  })
  // A first request (no credit yet): the dealer has been paying in full, and asks to buy on credit.
  const first = !!r && r.limitBefore === 0
  const part = Math.round(Number(limit || 0) * 100)
  const partOk = !!r && part > r.limitBefore && part < r.requestedLimit
  const noteOk = decision !== 'reject' || note.trim().length >= 3
  return (
    <Dialog
      open={!!r}
      onOpenChange={(o) => !o && onClose()}
      className="max-w-xl"
      title={r ? (first ? `${r.buyer.name} asks for credit of ${money(r.requestedLimit)}` : `${r.buyer.name} asks for ${money(r.additional)} more`) : 'Request'}
      description={r ? `${r.number} · ${fmtDate(r.date)}${r.createdByName ? ` · by ${r.createdByName}` : ''}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant={decision === 'reject' ? 'danger' : 'primary'} disabled={(decision === 'partial' && !partOk) || !noteOk} loading={m.isPending} onClick={() => m.mutate()}>
            {decision === 'reject' ? <X className="h-4 w-4" /> : <Check className="h-4 w-4" />}
            {decision === 'approve' ? `Approve ${r ? money(r.requestedLimit) : ''}` : decision === 'partial' ? 'Approve this limit' : 'Reject'}
          </Button>
        </>
      }
    >
      {r && (
        <div className="grid gap-4">
          <section className="grid gap-1">
            <KV k={r.now?.period === 'monthly' ? 'Limit now, a month' : 'Limit now'} v={first ? 'No credit: it pays in full' : money(r.limitBefore)} />
            <KV k="Asks for" v={first ? money(r.requestedLimit) : `${money(r.requestedLimit)} (+${money(r.additional)})`} />
            <KV k="Owed when asked" v={<><Owed p={r.outstanding} />{r.overdue ? ` · ${money(r.overdue)} overdue` : ''}</>} />
            {r.now?.period === 'monthly' && <KV k="Bought on credit this month" v={money(r.now.used || 0)} />}
            {r.now && <KV k="Owed now" v={<><Owed p={r.now.outstanding} />{`${r.now.overdue ? ` · ${money(r.now.overdue)} overdue` : ''}${r.now.limit !== r.limitBefore ? ` · limit now ${money(r.now.limit)}` : ''}`}</>} />}
            <KV k="Why" v={r.reason} />
          </section>
          {r.now && r.now.limit !== r.limitBefore && (
            <p className="rounded-xl border border-warn/30 bg-warn-d px-3 py-2 text-xs text-warn">The limit changed since it asked: it cannot be approved. Reject it, and it can ask again from the new limit.</p>
          )}
          {r.files.length > 0 && (
            <section aria-label="Documents">
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Documents</h3>
              <ProofGallery files={r.files} />
            </section>
          )}
          <Segmented<Decision>
            label="Your answer"
            value={decision}
            onChange={setDecision}
            options={[{ value: 'approve', label: 'Approve' }, { value: 'partial', label: 'Approve part' }, { value: 'reject', label: 'Reject' }]}
          />
          {decision === 'partial' && (
            <Field label="The limit you approve (₹)" error={errors.approvedLimit} hint={first ? `Below ${money(r.requestedLimit)}` : `Above ${money(r.limitBefore)} and below ${money(r.requestedLimit)}`}>
              <Input inputMode="decimal" autoFocus value={limit} onChange={(e) => setLimit(rupeeInput(e.target.value))} />
            </Field>
          )}
          <Field label={decision === 'reject' ? `Why (${r.buyer.name} sees it)` : `Note to ${r.buyer.name} (optional)`} error={errors.note}>
            <Textarea value={note} maxLength={500} rows={2} onChange={(e) => setNote(e.target.value)} placeholder={decision === 'reject' ? 'Clear the overdue bills first…' : ''} />
          </Field>
        </div>
      )}
    </Dialog>
  )
}
