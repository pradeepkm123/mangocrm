import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowUpCircle } from 'lucide-react'
import { ApiError, get, patch } from '@/lib/api'
import { toRupees } from '@/lib/utils'
import { CREDIT_DAYS_HINT, REMINDED_TEAM, creditDaysText } from '@/lib/credit'
import { useOpenerFocus } from '@/lib/useOpenerFocus'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '@/features/shared'
import { money, refreshBilling, rupeeInput } from '@/features/billing/kit'
import { CreditMeter, type CreditAccount } from '@/features/billing/party/VendorCredit'

/**
 * The credit one vendor gives the company, changed from Finance › Credit accounts: the days to pay,
 * and the limit. A vendor with no portal login has its limit set here by the company. A vendor with
 * a login decides its own limit: the company asks for more and the vendor approves (the server
 * refuses any other change), so the limit is shown but not editable and `onAsk` opens that request.
 */
export function VendorTermsDialog({ vendor, onOpenChange, onAsk }: { vendor: { id: string; name: string } | null; onOpenChange: (o: boolean) => void; onAsk: (c: CreditAccount) => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['billing', 'vendor-credit', vendor?.id], queryFn: () => get<CreditAccount>(`/procure/vendors/${vendor!.id}/credit`), enabled: !!vendor })
  const c = q.data
  // Closing gives the keyboard back to the pencil that opened this, except when it closes to ask for more credit: that dialog is next.
  const back = useOpenerFocus(!!vendor)
  const asking = useRef(false)
  // What was typed; a box not touched shows what the vendor has. The caller gives this dialog a new `key` for each vendor it opens.
  const [typed, setTyped] = useState<{ days?: string; limit?: string }>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const v = { days: typed.days ?? (c?.days ? creditDaysText(c.days) : ''), limit: typed.limit ?? (c?.ownLimit ? toRupees(c.ownLimit) : '') }
  const locked = !!c?.portal
  const save = useMutation({
    mutationFn: () => patch(`/billing/vendors/${vendor!.id}`, { creditDays: Number(v.days || 0), ...(locked ? {} : { creditLimit: Number(v.limit || 0) }) }),
    onSuccess: () => {
      toast.success(`Credit terms of ${vendor!.name} saved`)
      refreshBilling(qc)
      qc.invalidateQueries({ queryKey: ['finance'] })
      qc.invalidateQueries({ queryKey: ['partners'] })
      onOpenChange(false)
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        setErrors(e.fieldErrors())
        // Refused because the vendor has been given a login since this opened: read it again, so the limit locks and "Ask for more credit" shows.
        if (e.status === 409) qc.invalidateQueries({ queryKey: ['billing', 'vendor-credit', vendor?.id] })
      }
      errMsg(e)
    },
  })
  // The limit is typed in rupees and kept in paise: compared in paise, so a vendor that has a limit of its own is "unchanged" too.
  const same = !!c && Number(v.days || 0) === (c.days || 0) && (locked || Math.round(Number(v.limit || 0) * 100) === (c.ownLimit || 0))
  const r = c?.pendingRequest
  return (
    <Dialog
      open={!!vendor}
      onOpenChange={onOpenChange}
      title={`Credit terms · ${vendor?.name || ''}`}
      description="What this vendor lets the company owe it, and how many days the company has to pay a bill."
      className="wrap-anywhere"
      onCloseAutoFocus={(e) => {
        if (asking.current) asking.current = false
        else back(e)
      }}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="vendor-terms-form" loading={save.isPending} disabled={!c || same}>
            Save
          </Button>
        </>
      }
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !c ? (
        <SkeletonRows rows={3} />
      ) : (
        <form id="vendor-terms-form" noValidate onSubmit={(e) => { e.preventDefault(); if (c && !same && !save.isPending) save.mutate() }} className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2 text-[13px]">
            <p>
              Owed {money(c.used)}
              {c.committed > 0 ? ` + ${money(c.committed)} ordered on credit` : ''}
              {c.limit ? ` of ${money(c.limit)}` : ', no limit'}
              {c.available != null && <> · <b className={c.available < 0 ? 'text-bad' : ''}>{money(c.available)}</b> left</>}
              {c.overdue.amount > 0 && <> · <b className="text-bad">{money(c.overdue.amount)} overdue</b></>}
            </p>
            <CreditMeter c={c} />
          </div>
          <Field label="Days to pay" error={errors.creditDays} hint={`${CREDIT_DAYS_HINT}. Days this vendor gives the company to pay; fills a new bill’s due date (0 = none)`}>
            <Input inputMode="numeric" value={v.days} onChange={(e) => setTyped({ ...typed, days: creditDaysText(e.target.value) })} />
          </Field>
          <Field
            label="Credit limit (₹)"
            error={locked ? undefined : errors.creditLimit}
            hint={
              locked
                ? `${c.vendorName} decides its limit. Ask for more below and it approves, approves part or rejects.`
                : c.defaultLimit
                  ? `The most the company may owe this vendor on credit. Blank: the company’s default limit, ${money(c.defaultLimit)}.`
                  : 'The most the company may owe this vendor on credit (blank = no limit).'
            }
          >
            <Input inputMode="decimal" value={locked ? (c.limit ? toRupees(c.limit) : '') : v.limit} disabled={locked} onChange={(e) => setTyped({ ...typed, limit: rupeeInput(e.target.value) })} />
          </Field>
          <p className="sm:col-span-2 text-xs text-dim">{REMINDED_TEAM}</p>
          {locked && (
            <div className="sm:col-span-2 flex flex-wrap items-center gap-2 text-[13px]">
              {r ? (
                <>
                  <Badge tone="warn">Waiting for {c.vendorName}</Badge>
                  <span className="text-dim">
                    {r.number}: {money(r.additional)} more, to {money(r.requestedLimit)}
                  </span>
                </>
              ) : can('vendors.edit') ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    asking.current = true
                    onAsk(c)
                  }}
                >
                  <ArrowUpCircle className="h-4 w-4" /> Ask for more credit
                </Button>
              ) : null}
            </div>
          )}
          {!locked && c.isDefault && <p className="sm:col-span-2 text-xs text-dim">This vendor has no limit of its own, so the company’s default limit applies until one is set here.</p>}
        </form>
      )}
    </Dialog>
  )
}
