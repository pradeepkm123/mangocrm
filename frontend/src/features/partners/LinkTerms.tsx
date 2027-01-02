import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { patch } from '@/lib/api'
import { toRupees } from '@/lib/utils'
import { CREDIT_DAYS_HINT, REMINDED_PARTNER, creditDaysText } from '@/lib/credit'
import { useOpenerFocus } from '@/lib/useOpenerFocus'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { rupeeInput } from '@/features/billing/kit'

/** A distributor's link to one dealer, as far as its credit terms go. */
export type LinkTerms = { id: string; creditDays: number; creditLimit: number; blockOverdue: boolean; active: boolean }

/**
 * The credit terms of one distributor → dealer link: days to pay, limit, whether an overdue sale stops
 * new credit, and (on the partner's own sheet) whether the link goes on. Only the Super Admin changes
 * them here (PATCH /partners/links/:id); the reason is kept in the account's credit history.
 * Finance › Credit accounts uses it too, without the "Linked" box: ending a link is done on the partner's sheet.
 */
export function LinkTermsDialog({ link, title, withEnd = true, onOpenChange, onDone }: { link: LinkTerms | null; title: string; withEnd?: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [v, setV] = useState({ creditDays: '', creditLimit: '', blockOverdue: false, active: true, reason: '' })
  // The boxes start from the link's terms whenever they are not the ones last shown. Keyed on the terms themselves, not on the object: a
  // page that builds a new object on every render must not wipe what is being typed.
  const terms = link ? `${link.id}|${link.creditDays}|${link.creditLimit}|${link.blockOverdue}|${link.active}` : null
  const [shown, setShown] = useState<string | null>(null)
  if (terms !== shown) {
    setShown(terms)
    if (link) setV({ creditDays: creditDaysText(link.creditDays || 0), creditLimit: link.creditLimit ? toRupees(link.creditLimit) : '', blockOverdue: link.blockOverdue, active: link.active, reason: '' })
  }
  // Closing gives the keyboard back to the button that opened this (the pencil on a row).
  const back = useOpenerFocus(!!link)
  const same = !!link && Number(v.creditDays || 0) === (link.creditDays || 0) && Math.round(Number(v.creditLimit || 0) * 100) === (link.creditLimit || 0) && v.blockOverdue === link.blockOverdue && (!withEnd || v.active === link.active)
  const m = useMutation({
    mutationFn: () =>
      patch(`/partners/links/${link!.id}`, {
        creditDays: Number(v.creditDays || 0),
        creditLimit: Number(v.creditLimit || 0),
        blockOverdue: v.blockOverdue,
        ...(withEnd ? { active: v.active } : {}),
        reason: v.reason.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success('Credit terms saved')
      onOpenChange(false)
      onDone()
    },
    onError: (e) => toast.error((e as Error).message),
  })
  return (
    <Dialog
      open={!!link}
      onOpenChange={onOpenChange}
      title={title}
      description="Only the Super Admin changes these terms. The change, and the reason you give, are kept in the credit history."
      className="wrap-anywhere"
      onCloseAutoFocus={back}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="link-terms-form" loading={m.isPending} disabled={same}>
            Save
          </Button>
        </>
      }
    >
      <form id="link-terms-form" noValidate onSubmit={(e) => { e.preventDefault(); if (link && !same && !m.isPending) m.mutate() }} className="grid gap-4 sm:grid-cols-2">
        <Field label="Days to pay" hint={CREDIT_DAYS_HINT}>
          <Input inputMode="numeric" value={v.creditDays} onChange={(e) => setV({ ...v, creditDays: creditDaysText(e.target.value) })} />
        </Field>
        <Field label="Credit limit (₹)" hint="0 = no limit">
          <Input inputMode="decimal" value={v.creditLimit} onChange={(e) => setV({ ...v, creditLimit: rupeeInput(e.target.value) })} />
        </Field>
        <p className="sm:col-span-2 text-xs text-dim">{REMINDED_PARTNER}</p>
        <Field className="sm:col-span-2">
          <Checkbox checked={v.blockOverdue} onChange={(blockOverdue) => setV({ ...v, blockOverdue })} label="An overdue sale stops new credit until it is paid" />
        </Field>
        {withEnd && (
          <Field className="sm:col-span-2">
            <Checkbox checked={v.active} onChange={(active) => setV({ ...v, active })} label="Linked (untick to end it: no new sales between them)" />
          </Field>
        )}
        <Field label="Why the limit or days change (optional)" hint="Kept with the change in Finance › credit history" className="sm:col-span-2">
          <Input value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} maxLength={300} />
        </Field>
      </form>
    </Dialog>
  )
}
