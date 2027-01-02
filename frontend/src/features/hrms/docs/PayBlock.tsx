import { useEffect, useRef } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Eye, EyeOff, ShieldAlert } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDateTime, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Panel } from '@/components/ui/misc'
import { Detail } from '../ui'
import { Callout } from './ui'
import type { EmployeeDetail, Pay } from './types'
import { useOnce } from './util'

const money = (p: number) => inr(p, { decimals: true })
const onOff = (v: boolean, extra?: string) => (v ? `On${extra ? `, ${extra}` : ''}` : 'Off')

/**
 * Salary and bank details, behind a deliberate button. Nothing is fetched when the page opens: the button asks for them once
 * (`?include=pay`), the server records the look in the audit history before it answers, and hiding the block drops what was shown,
 * so showing it again is a new, recorded look. The bank account number comes masked from the server; the full number is never sent.
 */
export function PayBlock({ id, name }: { id: string; name: string }) {
  // A mutation, not a query: a query would be asked again on every change in the company or on returning to the tab, and each ask is a recorded look.
  const look = useMutation({ mutationFn: () => get<EmployeeDetail>(`/hrms/employees/${id}?include=pay`) })
  const pay: Pay | undefined = look.data?.pay
  const at = look.submittedAt
  // A second click before the first answer is not a second look: each look is recorded.
  const ask = useOnce((settled) => look.mutate(undefined, { onSettled: settled }))
  // The button that was pressed goes away with the answer (and the Hide button with the hiding), so focus follows the person: into the
  // pay details once shown, back to the Show button once hidden. Without it a keyboard or screen-reader user is dropped at the page's top.
  const region = useRef<HTMLDivElement>(null)
  const show = useRef<HTMLButtonElement>(null)
  const was = useRef(false)
  useEffect(() => {
    if (pay) {
      was.current = true
      region.current?.focus()
    } else if (was.current) {
      was.current = false
      show.current?.focus()
    }
  }, [pay])
  return (
    <Panel title="Pay details">
      <div className="space-y-3 text-[13.5px]">
        <Callout tone="warn" title="Confidential">
          Salary and bank details are shown only when you ask. <b>Opening them is audited:</b> the history records that you looked at {name}’s pay, and when.
        </Callout>
        {!pay && (
          <Button ref={show} variant="secondary" onClick={ask} loading={look.isPending} className="h-auto min-h-10 max-w-full whitespace-normal py-2 text-left">
            <Eye className="h-4 w-4" aria-hidden /> Show salary and bank details (this is recorded)
          </Button>
        )}
        {look.error && <Callout tone="bad" role="alert" title="The pay details were not shown">{(look.error as Error).message}</Callout>}
        {pay && (
          <div ref={region} role="region" tabIndex={-1} className="space-y-4 outline-none" aria-label="Pay details">
            <p className="flex items-center gap-1.5 text-xs text-dim" role="status"><ShieldAlert className="h-3.5 w-3.5 text-warn" aria-hidden /> You opened this at {fmtDateTime(at ? new Date(at) : null)}. The look is recorded in the audit history.</p>
            <section aria-label="Salary">
              <h4 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Salary</h4>
              {!pay.salary || (!pay.salary.gross && !pay.salary.monthly) ? (
                <p className="text-dim">No salary is recorded for this person yet.</p>
              ) : (
                <dl className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
                  <Detail label="How the pay is set">{pay.salary.mode === 'structured' ? 'Basic, HRA and allowances' : 'One monthly salary'}</Detail>
                  <Detail label="Gross a month">{money(pay.salary.gross || pay.salary.monthly)}</Detail>
                  {pay.salary.mode === 'structured' && (
                    <>
                      <Detail label="Basic salary">{money(pay.salary.basic)}</Detail>
                      <Detail label="House rent allowance">{money(pay.salary.hra)}</Detail>
                      <Detail label="Other allowances">{money(pay.salary.allowances)}</Detail>
                    </>
                  )}
                  <Detail label="Provident fund">{onOff(pay.salary.pfEnabled, pay.salary.pfCapped ? 'on the capped wage' : 'on the full wage')}</Detail>
                  <Detail label="ESI">{onOff(pay.salary.esiEnabled)}</Detail>
                  <Detail label="Professional tax">{onOff(pay.salary.ptEnabled)}</Detail>
                  <Detail label="Tax (TDS)">{pay.salary.tdsMode === 'none' ? 'Not deducted' : pay.salary.tdsMode === 'fixed' ? `${money(pay.salary.tds)} a month` : `By the ${pay.salary.tdsMode} regime`}</Detail>
                </dl>
              )}
            </section>
            <section aria-label="Bank">
              <h4 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Bank</h4>
              {!pay.bank || (!pay.bank.bankName && !pay.bank.accountMasked) ? (
                <p className="text-dim">No bank details are recorded for this person yet.</p>
              ) : (
                <dl className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
                  <Detail label="Account holder">{pay.bank.accountName || '—'}</Detail>
                  <Detail label="Bank">{pay.bank.bankName || '—'}</Detail>
                  <Detail label="Account number (masked)">{pay.bank.accountMasked || '—'}</Detail>
                  <Detail label="IFSC">{pay.bank.ifsc || '—'}</Detail>
                  <Detail label="Branch">{pay.bank.branch || '—'}</Detail>
                </dl>
              )}
            </section>
            <Button variant="ghost" size="sm" className="min-h-9" onClick={() => look.reset()}><EyeOff className="h-4 w-4" aria-hidden /> Hide the pay details</Button>
          </div>
        )}
      </div>
    </Panel>
  )
}
