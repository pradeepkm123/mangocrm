import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Undo2 } from 'lucide-react'
import { ApiError, put } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Sheet } from '@/components/ui/dialog'
import { useSheetDirty } from '@/components/ui/sheet-state'
import { Field, Input } from '@/components/ui/form'
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc'
import { useReturnFocus } from '../util'
import { PersonPicker, type PickedPerson } from './pickers'
import type { ExitSettings, ItemKey } from './types'
import { Callout, Fieldset } from './ui'
import { plural, refreshLists, useExitSettings, useFieldErrors, useSingle } from './util'

const MAX_DAYS = 365

/**
 * What the company decides for exits: how many days of notice a new resignation starts from (HR can give one case a different number, with a
 * reason) and who is responsible for each of the ten clearance items. The responsible person is named on the item; HR or the Super Admin clears
 * it on their word. Emptying the notice box puts the built-in default back.
 */
export function SettingsSheet({ onClose }: { onClose: () => void }) {
  useReturnFocus()
  const q = useExitSettings()
  const s = q.data
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} className="wrap-anywhere" title="Exit settings" description="The notice period and who answers for each clearance item">
      {q.error && !s ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !s ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading the settings"><Skeleton className="h-10" /><Skeleton className="h-64" /></div>
      ) : (
        <SettingsForm s={s} onDone={onClose} />
      )}
    </Sheet>
  )
}

function SettingsForm({ s, onDone }: { s: ExitSettings; onDone: () => void }) {
  const qc = useQueryClient()
  const { errors, onError, clear } = useFieldErrors()
  const [days, setDays] = useState(s.own.noticeDays ? String(s.noticeDays) : '')
  // A chosen person, or null to take the approver away. A key that is missing is left as it is.
  const [pick, setPick] = useState<Partial<Record<ItemKey, PickedPerson | null>>>({})
  const [editing, setEditing] = useState<ItemKey | null>(null)
  const [daysError, setDaysError] = useState('')
  const [approverError, setApproverError] = useState('')
  const daysNow = days.trim() === '' ? null : Number(days)
  const daysChanged = s.own.noticeDays ? daysNow !== s.noticeDays : daysNow !== null
  const changedKeys = (Object.keys(pick) as ItemKey[]).filter((k) => (pick[k]?.id ?? null) !== (s.items.find((i) => i.key === k)?.approver?.id ?? null))
  const dirty = daysChanged || changedKeys.length > 0
  // Escape, a click outside and Close ask before throwing the edits away.
  useSheetDirty(dirty)

  const save = useMutation({
    mutationFn: () => put<ExitSettings>('/hrms/exits/settings', {
      ...(daysChanged ? { noticeDays: daysNow } : {}),
      ...(changedKeys.length ? { approvers: Object.fromEntries(changedKeys.map((k) => [k, pick[k]?.id ?? null])) } : {}),
    }),
    onSuccess: (r) => {
      toast.success('The exit settings were saved.')
      qc.setQueryData(['hrms', 'exit', 'settings'], r)
      refreshLists(qc)
      onDone()
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 400) setApproverError(e.message)
      onError(e)
    },
  })
  const send = useSingle(save.mutateAsync)
  const go = () => {
    clear()
    setApproverError('')
    setDaysError('')
    if (daysNow !== null && (!Number.isInteger(daysNow) || daysNow < 0 || daysNow > MAX_DAYS)) return setDaysError(`Use a whole number of days from 0 to ${MAX_DAYS}, or leave it empty for ${s.defaults.noticeDays}`)
    send(undefined)
  }
  return (
    <form className="space-y-5" noValidate onSubmit={(e) => { e.preventDefault(); if (dirty) go() }}>
      <Callout>{s.note}</Callout>
      <Fieldset legend="Notice period">
        <Field label="Days of notice for a new resignation" error={daysError || errors.noticeDays} hint={`Now ${plural(s.noticeDays, 'day')}${s.own.noticeDays ? ', set by the company' : `, the built-in default. Leave the box empty to use ${s.defaults.noticeDays}.`}`}>
          <div className="flex flex-wrap items-center gap-2">
            <Input type="number" inputMode="numeric" min={0} max={MAX_DAYS} step={1} value={days} placeholder={String(s.defaults.noticeDays)} onChange={(e) => { setDays(e.target.value); setDaysError('') }} className="w-32" />
            {days !== '' && <Button type="button" size="sm" variant="ghost" className="min-h-9" onClick={() => { setDays(''); setDaysError('') }}><Undo2 className="h-4 w-4" aria-hidden /> Use {s.defaults.noticeDays}</Button>}
          </div>
        </Field>
      </Fieldset>
      <Fieldset legend="Who is responsible for each clearance item">
        <p className="mb-2 text-xs text-dim">The approver is shown on the item, and HR or the Super Admin clears it on their word. The approver must be an active employee. The person who is leaving is never their own approver.</p>
        {approverError && <p role="alert" className="mb-2 text-xs font-semibold text-bad">{approverError}</p>}
        <ul className="space-y-2">
          {s.items.map((i) => {
            const picked = i.key in pick ? pick[i.key] ?? null : undefined
            const now = picked === undefined ? i.approver : picked ? { id: picked.id, name: picked.name } : null
            return (
              <li key={i.key} className="rounded-xl border border-line px-3 py-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <b className="min-w-0 flex-1 wrap-anywhere text-[13px]">{i.label}</b>
                  {picked !== undefined && <Badge tone="warn">Not saved yet</Badge>}
                </div>
                <p className="text-[13px] text-dim">{now ? now.name : 'No one is set'}</p>
                {editing === i.key ? (
                  <div className="mt-2 space-y-2">
                    <PersonPicker label={`Approver of ${i.label}`} value={picked ?? null} onChange={(p) => { setPick((x) => ({ ...x, [i.key]: p })); if (p) setEditing(null) }} autoFocus />
                    <Button type="button" size="sm" variant="ghost" className="min-h-9" onClick={() => { setEditing(null); setPick((x) => { const { [i.key]: _gone, ...rest } = x; return rest }) }}>Cancel</Button>
                  </div>
                ) : (
                  <div className="mt-1 flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="secondary" className="min-h-9" onClick={() => setEditing(i.key)} aria-label={`Choose the approver of ${i.label}`}>{now ? 'Change' : 'Choose'}</Button>
                    {now && <Button type="button" size="sm" variant="ghost" className="min-h-9" onClick={() => setPick((x) => ({ ...x, [i.key]: null }))} aria-label={`Take away the approver of ${i.label}`}>Take away</Button>}
                    {picked !== undefined && <Button type="button" size="sm" variant="ghost" className="min-h-9" onClick={() => setPick((x) => { const { [i.key]: _gone, ...rest } = x; return rest })} aria-label={`Undo the change of ${i.label}`}>Undo</Button>}
                  </div>
                )}
                {errors[`approvers.${i.key}`] && <p role="alert" className="mt-1 text-xs font-semibold text-bad">{errors[`approvers.${i.key}`]}</p>}
              </li>
            )
          })}
        </ul>
      </Fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-9" loading={save.isPending} disabled={!dirty}>Save the settings</Button>
        {!dirty && <p className="self-center text-xs text-faint">Nothing has changed.</p>}
      </div>
    </form>
  )
}
