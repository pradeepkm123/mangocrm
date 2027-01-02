import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { useServerErrors } from '../../hr/ui'
import { FilePicker } from '../FilePicker'
import { plural, useReturnFocus } from '../util'
import type { Assignment } from './types'
import { Callout, Fieldset, NameList, SEG_TOUCH } from './ui'
import { ASSET_PHOTOS, fmtDay, sentence, useAssetMeta, who } from './util'

type SerialMode = '' | 'match' | 'type' | 'no'
const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase()

/**
 * Record the return of an asset (HR and the Super Admin): the inspection, against the condition it was handed over in, which is shown beside
 * the form. The accessories not given back are worked out from the list handed over, never typed. A note is needed when the asset comes back
 * worse, something is missing or damaged, the serial number does not match, or it is reported lost. The return then waits for another person.
 */
export function ReturnDialog({ assignment: a, onClose, onDone }: { assignment: Assignment; onClose: () => void; onDone: (a: Assignment) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const meta = useAssetMeta().data
  const { errors, onError, clear } = useServerErrors()
  const options = meta?.options
  const [outcome, setOutcome] = useState('available')
  const [conditionIn, setConditionIn] = useState('')
  const [returned, setReturned] = useState<string[]>([])
  const [damaged, setDamaged] = useState<string[]>([])
  const [serialMode, setSerialMode] = useState<SerialMode>('')
  const [serialSeen, setSerialSeen] = useState('')
  const [photos, setPhotos] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [note, setNote] = useState('')
  const [local, setLocal] = useState<Record<string, string>>({})
  const drop = (k: string) => setLocal((l) => (l[k] ? { ...l, [k]: '' } : l))

  const lost = outcome === 'missing'
  const serial = a.asset.serial
  const rank = (k: string) => (options?.conditions || []).findIndex((c) => c.key === k)
  const worse = Boolean(conditionIn) && rank(conditionIn) > rank(a.conditionOut)
  const better = Boolean(conditionIn) && rank(conditionIn) < rank(a.conditionOut)
  const notGiven = a.accessoriesOut.filter((x) => !returned.includes(x))
  const typedMatches = serialMode === 'type' && serialSeen.trim() !== '' && serial ? norm(serialSeen) === norm(serial) : null
  const serialBad = serialMode === 'no' || typedMatches === false
  const isDamaged = conditionIn === 'damaged' || damaged.length > 0
  const reasons = [
    lost && 'the asset is reported lost',
    worse && 'it came back in a worse condition than it was handed over in',
    damaged.length > 0 && 'parts are damaged',
    !lost && notGiven.length > 0 && `${sentence(notGiven)} ${notGiven.length === 1 ? 'was' : 'were'} not given back`,
    !lost && serialBad && 'the serial number does not match',
  ].filter(Boolean) as string[]
  const noteNeeded = reasons.length > 0

  const save = useMutation({
    mutationFn: () => post<Assignment>(`/hrms/assets/assignments/${a.id}/return`, {
      outcome,
      ...(lost ? {} : {
        conditionIn,
        accessoriesReturned: returned,
        damaged,
        ...(serial ? (serialMode === 'type' ? { serialSeen: serialSeen.trim() } : serialMode === 'match' ? { serialVerified: true } : { serialVerified: false }) : {}),
      }),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(photos.length ? { photos: photos.map((p) => p.id) } : {}),
    }),
    onSuccess: (r) => {
      const told = r.approval?.notified ?? 0
      toast.success(
        `Recorded the return of ${r.asset.tag}. It waits for another HR person or the Super Admin to approve it${told ? `; ${plural(told, 'person', 'people')} told in the app` : '; nobody else could be told, so ask the Super Admin'}.`,
        { duration: 8000 },
      )
      if (r.returnForm && !r.returnForm.stored) toast.warning(`The return form was not made${r.returnForm.reason ? `: ${r.returnForm.reason}` : ''}. Make it again from the assignment.`, { duration: 9000 })
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(r)
    },
    onError,
  })

  const submit = () => {
    clear()
    const bad: Record<string, string> = {}
    if (!lost && !conditionIn) bad.conditionIn = 'Record the condition the asset came back in'
    if (!lost && serial && !serialMode) bad.serial = 'Check the serial number: type the one printed on the asset, or confirm that it matches'
    if (!lost && serialMode === 'type' && !serialSeen.trim()) bad.serial = 'Type the serial number you see on the asset'
    if (noteNeeded && note.trim().length < 3) bad.note = lost ? 'Say when and how it was lost' : 'Say what changed: the asset came back worse, or something is missing or damaged, or the serial number does not match'
    if (outcome === 'available' && isDamaged) bad.outcome = 'A damaged asset cannot go straight back to available stock: choose repair, quarantine or retire'
    setLocal(bad)
    if (!Object.keys(bad).length) save.mutate()
  }
  const err = (k: string) => local[k] || errors[k]

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="wrap-anywhere max-w-4xl"
      title={`Record the return of ${a.asset.tag}`}
      description={`${a.asset.name || ''} · from ${who(a.employee, 'the employee')}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="return-form" type="submit" loading={save.isPending} disabled={uploading || !options}>{uploading ? 'Uploading photographs…' : 'Record the return'}</Button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <aside aria-label="The handover, for comparison" className="min-w-0 space-y-2 self-start rounded-2xl border border-line bg-s2 p-3.5 md:sticky md:top-0">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-faint">What was handed over</h3>
          <dl className="space-y-2 text-[13px]">
            <div><dt className="text-xs text-faint">Asset</dt><dd className="wrap-anywhere font-semibold">{a.asset.tag}: {a.asset.name}</dd></div>
            <div><dt className="text-xs text-faint">Given on</dt><dd className="font-semibold">{fmtDay(a.assignedOn)}{a.expectedReturn ? `, expected back ${fmtDay(a.expectedReturn)}` : ''}</dd></div>
            <div><dt className="text-xs text-faint">Condition then</dt><dd className="font-semibold">{a.conditionOutLabel}</dd></div>
            <div><dt className="text-xs text-faint">Accessories handed over</dt><dd className="font-semibold">{a.accessoriesOut.length ? a.accessoriesOut.join(', ') : 'None'}</dd></div>
            {serial && <div><dt className="text-xs text-faint">Serial number in the register</dt><dd className="break-all font-semibold">{serial}</dd></div>}
            <div><dt className="text-xs text-faint">Photographs at handover</dt><dd className="font-semibold">{a.photosOutCount}</dd></div>
            {a.note && <div><dt className="text-xs text-faint">Note</dt><dd className="wrap-anywhere font-semibold">{a.note}</dd></div>}
          </dl>
        </aside>

        <form id="return-form" className="min-w-0 space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Field label="Where does the asset go?" error={err('outcome')} hint={lost ? 'An asset that is lost has no inspection: say in the note when and how it was lost. The employee stays on record as the last holder.' : 'This is your proposal: another person approves it, and may change it.'}>
            <Select value={outcome} onChange={(e) => { setOutcome(e.target.value); drop('outcome') }} disabled={!options}>
              {(options?.outcomes || []).map((o) => <option key={o.key} value={o.key} disabled={o.key === 'available' && isDamaged}>{o.label}{o.key === 'available' && isDamaged ? ' (not for a damaged asset)' : ''}</option>)}
            </Select>
          </Field>

          {!lost && (
            <>
              <Field label="Condition now" error={err('conditionIn')}>
                <Select value={conditionIn} onChange={(e) => { setConditionIn(e.target.value); drop('conditionIn') }} autoFocus>
                  <option value="">Choose the condition…</option>
                  {(options?.conditions || []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </Select>
                {conditionIn && (
                  <p className={cn('mt-1 text-xs font-semibold', worse ? 'text-bad' : 'text-ok')} role="status">
                    {worse ? `Worse than at handover (${a.conditionOutLabel}): a note is needed.` : better ? `Better than at handover (${a.conditionOutLabel}).` : `Same as at handover (${a.conditionOutLabel}).`}
                  </p>
                )}
              </Field>

              <Fieldset legend="Accessories given back">
                {a.accessoriesOut.length ? (
                  <>
                    <ul className="space-y-0.5" aria-label="Accessories handed over">
                      {a.accessoriesOut.map((x) => (
                        <li key={x}><Checkbox className="min-h-9 w-full" checked={returned.includes(x)} onChange={(on) => setReturned(on ? [...returned, x] : returned.filter((y) => y !== x))} label={<span className="wrap-anywhere">{x}</span>} /></li>
                      ))}
                    </ul>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <Button type="button" size="sm" variant="ghost" className="min-h-9" onClick={() => setReturned(returned.length === a.accessoriesOut.length ? [] : [...a.accessoriesOut])}>{returned.length === a.accessoriesOut.length ? 'Untick all' : 'Tick all'}</Button>
                      <span className={cn('text-xs font-semibold', notGiven.length ? 'text-bad' : 'text-ok')} role="status">{notGiven.length ? `Not given back: ${notGiven.join(', ')}` : 'Everything handed over was given back'}</span>
                    </div>
                  </>
                ) : (
                  <p className="text-[13px] text-dim">No accessories were handed over with this asset.</p>
                )}
              </Fieldset>

              <Field label="Damaged parts (optional)" error={err('damaged')} hint="Anything that is broken or damaged, for example the screen.">
                <NameList label="Damaged part" value={damaged} onChange={setDamaged} max={10} maxLength={120} placeholder="e.g. Cracked screen, then press Enter" noun="items" />
              </Field>

              {serial && (
                <Field label="Serial number check" error={err('serial')} hint={`The register says: ${serial}`}>
                  <Segmented
                    className={SEG_TOUCH}
                    label="Serial number check"
                    value={serialMode}
                    onChange={(m) => { setSerialMode(m); drop('serial') }}
                    options={[{ value: 'match', label: 'It matches' }, { value: 'type', label: 'Type what I see' }, { value: 'no', label: 'It does not match' }]}
                  />
                  {serialMode === 'type' && (
                    <div className="mt-2">
                      <Input value={serialSeen} maxLength={60} onChange={(e) => { setSerialSeen(e.target.value); drop('serial') }} placeholder="The serial number printed on the asset" aria-label="The serial number printed on the asset" />
                      {typedMatches !== null && <p className={cn('mt-1 text-xs font-semibold', typedMatches ? 'text-ok' : 'text-bad')} role="status">{typedMatches ? 'It matches the register.' : 'It does not match the register: a note is needed.'}</p>}
                    </div>
                  )}
                </Field>
              )}
            </>
          )}

          <Field label="Photographs at return (optional)" error={err('photos')}>
            <FilePicker label="Attach photographs of the asset at return" purpose={options?.filePurpose || 'hr.asset'} value={photos} onChange={setPhotos} kinds={ASSET_PHOTOS} max={options?.limits.photos ?? 10} onBusy={setUploading} />
          </Field>

          <Field label={noteNeeded ? 'Note (required)' : 'Note (optional)'} error={err('note')} hint={noteNeeded ? `A note is needed because ${sentence(reasons)}.` : `${note.length}/500`}>
            <Textarea rows={3} value={note} maxLength={500} onChange={(e) => { setNote(e.target.value); drop('note') }} aria-required={noteNeeded || undefined} />
          </Field>

          <Callout>
            The return is not final until <b>another HR person or the Super Admin</b> approves it. The return form (PDF) is made for you to print and have signed; you can record the employee’s acknowledgment afterwards.
          </Callout>
        </form>
      </div>
    </Dialog>
  )
}
