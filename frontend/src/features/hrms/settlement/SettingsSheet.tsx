import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Undo2 } from 'lucide-react'
import { ApiError, put } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Sheet } from '@/components/ui/dialog'
import { useSheetDirty } from '@/components/ui/sheet-state'
import { Checkbox, Field, Input, Switch } from '@/components/ui/form'
import { ErrorState, Skeleton } from '@/components/ui/misc'
import { useReturnFocus } from '../util'
import type { SettlementSettings } from './types'
import { Callout, Fieldset } from './ui'
import { plural, refreshLists, useFieldErrors, useSettlementSettings, useSingle } from './util'

/** The limits the server puts on these two numbers (settlement-catalog.js). The server checks again. */
const DAYS = { min: 1, max: 31 }
const CAP_MAX = 366

/**
 * What the company decides for settlements: which leave types are paid out, what the daily rate is divided by, a cap on the days, and whether a short
 * notice is recovered. Until the company sets them the defaults apply, and the page says which value is a default. It explains in words that nothing
 * here decides the law: the company's adviser should review these choices. A saved choice changes an open settlement only when it is recalculated.
 */
export function SettingsSheet({ onClose }: { onClose: () => void }) {
  useReturnFocus()
  const q = useSettlementSettings()
  const s = q.data
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} className="wrap-anywhere" title="Settlement settings" description="Leave encashment, the daily rate and notice recovery">
      {q.error && !s ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !s ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading the settings"><Skeleton className="h-10" /><Skeleton className="h-64" /></div>
      ) : (
        <SettingsForm s={s} onDone={onClose} />
      )}
    </Sheet>
  )
}

function SettingsForm({ s, onDone }: { s: SettlementSettings; onDone: () => void }) {
  const qc = useQueryClient()
  const { errors, onError, clear } = useFieldErrors()
  const [types, setTypes] = useState<string[]>(s.encashableLeaveTypes)
  const [days, setDays] = useState(s.own.dailyRateDays ? String(s.dailyRateDays) : '')
  const [cap, setCap] = useState(s.encashCapDays === null ? '' : String(s.encashCapDays))
  const [recover, setRecover] = useState(s.recoverShortNotice)
  const [local, setLocal] = useState<Record<string, string>>({})
  const [typesError, setTypesError] = useState('')

  const daysNow = days.trim() === '' ? null : Number(days)
  const capNow = cap.trim() === '' ? null : Number(cap)
  const typesChanged = JSON.stringify([...types].sort()) !== JSON.stringify([...s.encashableLeaveTypes].sort())
  const daysChanged = s.own.dailyRateDays ? daysNow !== s.dailyRateDays : daysNow !== null
  const capChanged = capNow !== s.encashCapDays
  const recoverChanged = recover !== s.recoverShortNotice
  const dirty = typesChanged || daysChanged || capChanged || recoverChanged
  // Escape, a click outside and Close ask before throwing the edits away.
  useSheetDirty(dirty)

  // A type the company has since removed or made unpaid can stay ticked from an earlier save: it is listed so that it can be unticked.
  const known = new Set(s.leaveTypes.map((t) => t.name))
  const orphans = s.encashableLeaveTypes.filter((n) => !known.has(n))

  const save = useMutation({
    mutationFn: () => put<SettlementSettings>('/hrms/settlements/settings', {
      ...(typesChanged ? { encashableLeaveTypes: types } : {}),
      ...(daysChanged ? { dailyRateDays: daysNow } : {}),
      ...(capChanged ? { encashCapDays: capNow } : {}),
      ...(recoverChanged ? { recoverShortNotice: recover } : {}),
    }),
    onSuccess: (r) => {
      toast.success('The settlement settings were saved. A settlement that is open changes only when it is recalculated.')
      qc.setQueryData(['hrms', 'settlement', 'settings'], r)
      refreshLists(qc)
      onDone()
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 400) setTypesError(e.message)
      onError(e, ['dailyRateDays', 'encashCapDays', 'recoverShortNotice'])
    },
  })
  const send = useSingle(save.mutateAsync)
  const go = () => {
    const bad: Record<string, string> = {}
    if (daysNow !== null && (!Number.isInteger(daysNow) || daysNow < DAYS.min || daysNow > DAYS.max)) bad.dailyRateDays = `Use a whole number of days from ${DAYS.min} to ${DAYS.max}, or leave it empty for ${s.defaults.dailyRateDays}`
    if (capNow !== null && (!Number.isInteger(capNow) || capNow < 0 || capNow > CAP_MAX)) bad.encashCapDays = `Use a whole number of days from 0 to ${CAP_MAX}, or leave it empty for no cap`
    clear()
    setTypesError('')
    setLocal(bad)
    if (!Object.keys(bad).length) send(undefined)
  }
  const err = (k: string) => local[k] || errors[k]
  const toggle = (name: string, on: boolean) => { setTypes((t) => (on ? [...t, name] : t.filter((x) => x !== name))); setTypesError('') }

  return (
    <form className="space-y-5" noValidate onSubmit={(e) => { e.preventDefault(); if (dirty) go() }}>
      <Callout tone="warn" title="These choices do not decide the law">
        Nothing here says who is entitled to what. Leave encashment and notice recovery depend on the employment contract, the applicable law and the company’s policy, so the company’s adviser should review what is chosen here. Every figure stays open to change by HR, with a reason, on each settlement.
      </Callout>
      <Fieldset legend="Leave encashment">
        <p className="mb-2 text-xs text-dim">
          <b>Leave encashment is off until you list leave types.</b> A ticked type is paid out for its unused days of the year of the last working day, at the daily rate below. MangoFlo does not decide who is eligible.
        </p>
        {typesError && <p role="alert" className="mb-2 text-xs font-semibold text-bad">{typesError}</p>}
        {!s.leaveTypes.length && !orphans.length ? (
          <Callout>No leave type is set up yet, so nothing can be encashed. Add leave types in the <Link to="/attendance?tab=settings" className="font-bold text-accent hover:underline">attendance settings</Link> first.</Callout>
        ) : (
          <ul className="space-y-1.5" aria-label="Leave types that may be paid out">
            {s.leaveTypes.map((t) => (
              <li key={t.name} className={t.paid || !types.includes(t.name) ? 'rounded-xl border border-line px-3 py-1.5' : 'rounded-xl border border-warn/40 bg-warn-d px-3 py-1.5'}>
                {/* Unpaid leave is not offered (the server refuses it); one that was saved before stays tickable so that it can be unticked. */}
                {t.paid || types.includes(t.name) ? (
                  <Checkbox checked={types.includes(t.name)} onChange={(on) => toggle(t.name, on)} label={<span className="min-w-0 wrap-anywhere font-semibold">{t.name}</span>} className="min-h-9 w-full" />
                ) : (
                  <b className="block min-h-9 wrap-anywhere py-2 text-[13px]">{t.name}</b>
                )}
                <p className={t.paid ? 'pl-6 text-xs text-dim' : 'text-xs text-dim'}>
                  {!t.paid ? 'Unpaid leave: there is nothing to pay out.' : t.perYear ? `${plural(t.perYear, 'day')} a year.` : 'No yearly allowance is set, so no balance is known and nothing is paid out for it.'}
                </p>
              </li>
            ))}
            {orphans.map((name) => (
              <li key={name} className="rounded-xl border border-warn/40 bg-warn-d px-3 py-1.5">
                <Checkbox checked={types.includes(name)} onChange={(on) => toggle(name, on)} label={<span className="min-w-0 wrap-anywhere font-semibold">{name}</span>} className="min-h-9 w-full" />
                <p className="pl-6 text-xs text-dim">This is no longer a leave type of the company. Untick it to save.</p>
              </li>
            ))}
          </ul>
        )}
      </Fieldset>
      <Fieldset legend="The daily rate and the cap">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Divide the monthly salary by (days)" error={err('dailyRateDays')} hint={`Now ${plural(s.dailyRateDays, 'day')}${s.own.dailyRateDays ? ', set by the company' : ', the built-in default'}. Empty uses ${s.defaults.dailyRateDays}.`}>
            <div className="flex flex-wrap items-center gap-2">
              <Input type="number" inputMode="numeric" min={DAYS.min} max={DAYS.max} step={1} value={days} placeholder={String(s.defaults.dailyRateDays)} onChange={(e) => { setDays(e.target.value); setLocal((l) => ({ ...l, dailyRateDays: '' })) }} className="w-32" />
              {days !== '' && <Button type="button" size="sm" variant="ghost" className="min-h-9" onClick={() => setDays('')}><Undo2 className="h-4 w-4" aria-hidden /> Use {s.defaults.dailyRateDays}</Button>}
            </div>
          </Field>
          <Field label="Most days that are paid out" error={err('encashCapDays')} hint={s.encashCapDays === null ? 'Now no cap. Empty means no cap; 0 means no day is paid.' : `Now ${plural(s.encashCapDays, 'day')}. Empty means no cap; 0 means no day is paid.`}>
            <Input type="number" inputMode="numeric" min={0} max={CAP_MAX} step={1} value={cap} placeholder="No cap" onChange={(e) => { setCap(e.target.value); setLocal((l) => ({ ...l, encashCapDays: '' })) }} className="w-32" />
          </Field>
        </div>
        <p className="mt-2 text-xs text-dim">The daily rate is used for leave encashment and for a notice recovery.</p>
      </Fieldset>
      <Fieldset legend="Notice recovery">
        <Switch
          checked={recover}
          onChange={setRecover}
          label="Recover the notice days that were not served"
          hint={`${s.own.recoverShortNotice ? '' : 'Off by default. '}When on, the days short of the notice period are worked out at the daily rate, unless the Super Admin waived the notice. Switch it on only if your contracts allow it. HR can still lower the figure on a settlement, never raise it.`}
        />
      </Fieldset>
      {s.notes.length > 0 && (
        <Callout title="What these settings do">
          <ul className="list-disc space-y-1 pl-5">{s.notes.map((n) => <li key={n} className="wrap-anywhere">{n}</li>)}</ul>
        </Callout>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-9" loading={save.isPending} disabled={!dirty}>Save the settings</Button>
        {!dirty && <p className="self-center text-xs text-dim">Nothing has changed.</p>}
      </div>
    </form>
  )
}
