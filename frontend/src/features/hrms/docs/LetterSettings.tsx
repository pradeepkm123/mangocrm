import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, get, put } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Switch } from '@/components/ui/form'
import { ErrorState, Panel, Skeleton } from '@/components/ui/misc'
import { Callout } from './ui'
import type { LetterSettings as Settings } from './types'

/**
 * The company's choices for its letters: who signs, whether the signature picture is placed, the reference number format of each
 * kind of letter, which papers every employee must have, and how many days ahead an expiring paper is flagged.
 */
export function LetterSettings() {
  const q = useQuery({ queryKey: ['hrms', 'letters', 'settings'], queryFn: () => get<Settings>('/hrms/letters/settings'), retry: false })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <div className="space-y-3" aria-busy="true"><Skeleton className="h-24" /><Skeleton className="h-56" /></div>
  // Keyed by what the server holds, so a save shows the answer the server gave.
  return <SettingsForm key={JSON.stringify([q.data.signatoryName, q.data.signatoryTitle, q.data.placeSignature, q.data.referenceFormats, q.data.requiredTypes, q.data.expiryWarnDays])} s={q.data} />
}

function SettingsForm({ s }: { s: Settings }) {
  const qc = useQueryClient()
  const [f, setF] = useState({ signatoryName: s.signatoryName, signatoryTitle: s.signatoryTitle, placeSignature: s.placeSignature, formats: { ...s.referenceFormats }, required: s.requiredTypes, warn: String(s.expiryWarnDays) })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')
  const series = s.types.filter((t) => t.hasSeries)
  const requirable = s.types.filter((t) => t.requirable)
  const days = Number(f.warn)
  const save = useMutation({
    mutationFn: () => put<Settings>('/hrms/letters/settings', {
      signatoryName: f.signatoryName.trim(),
      signatoryTitle: f.signatoryTitle.trim(),
      placeSignature: f.placeSignature,
      referenceFormats: Object.fromEntries(series.map((t) => [t.key, (f.formats[t.key] || '').trim()])),
      requiredTypes: f.required,
      expiryWarnDays: days,
    }),
    onSuccess: (r) => {
      toast.success('Letter settings saved. A changed reference format applies to the next letter only.')
      setErrors({})
      setMessage('')
      qc.setQueryData(['hrms', 'letters', 'settings'], r)
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        setErrors(e.fieldErrors())
        setMessage(Object.keys(e.fieldErrors()).length ? '' : e.message)
      } else setMessage((e as Error).message)
    },
  })
  const submit = () => {
    const bad: Record<string, string> = {}
    if (!Number.isInteger(days) || days < 1 || days > 365) bad.expiryWarnDays = 'Use a whole number of days from 1 to 365'
    setErrors(bad)
    setMessage('')
    if (!Object.keys(bad).length) save.mutate()
  }
  const needsSigner = !s.signatoryName.trim()
  const toggle = (key: string, on: boolean) => setF((x) => ({ ...x, required: on ? [...x.required, key] : x.required.filter((k) => k !== key) }))

  return (
    <form className="space-y-5" noValidate onSubmit={(e) => { e.preventDefault(); submit() }} aria-label="Letter settings">
      {needsSigner && <Callout tone="warn" role="status" title="No letters can be made yet">Say who signs the letters below. Until then the server refuses to make one.</Callout>}
      <Panel title="Who signs the letters">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Signatory name" error={errors.signatoryName}>
              <Input value={f.signatoryName} maxLength={80} onChange={(e) => setF((x) => ({ ...x, signatoryName: e.target.value }))} placeholder="e.g. the owner or the HR head" />
            </Field>
            <Field label="Signatory title" error={errors.signatoryTitle}>
              <Input value={f.signatoryTitle} maxLength={80} onChange={(e) => setF((x) => ({ ...x, signatoryTitle: e.target.value }))} placeholder="e.g. Director" />
            </Field>
          </div>
          <Switch
            label="Place the signature picture on letters"
            hint={s.signatureAvailable ? 'The signature picture saved in the billing settings is printed above the signatory’s name.' : 'No signature picture is saved in the billing settings, so none can be placed yet. The name and title are still printed.'}
            checked={f.placeSignature}
            onChange={(v) => setF((x) => ({ ...x, placeSignature: v }))}
          />
          <p className="text-xs text-faint">The letterhead (company name, address, phone, email and logo) comes from the billing settings and is read when a letter is approved.</p>
        </div>
      </Panel>

      <Panel title="Reference numbers">
        <div className="space-y-3">
          <p className="text-xs text-dim">
            Each kind of letter has its own series. Use {s.tokens.map((t) => <code key={t} className="mx-0.5 rounded bg-s2 px-1">{t}</code>)} with letters, digits and / - _ . ; exactly one running number. Leave a box empty for the standard format. A changed format applies to the next letter only.
          </p>
          {errors.referenceFormats && <p role="alert" className="text-xs font-semibold text-bad">{errors.referenceFormats}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            {series.map((t) => (
              <Field key={t.key} label={t.label} hint={`The next one looks like ${s.examples[t.key] || '—'}`}>
                <Input value={f.formats[t.key] || ''} maxLength={40} onChange={(e) => setF((x) => ({ ...x, formats: { ...x.formats, [t.key]: e.target.value } }))} className="font-mono" />
              </Field>
            ))}
          </div>
        </div>
      </Panel>

      <Panel title="Papers every employee must have">
        <div className="space-y-3">
          <p className="text-xs text-dim">These count in the missing-documents report and on each employee’s vault. A document counts only when it is approved or released.</p>
          <ul className="grid gap-1 sm:grid-cols-2" aria-label="Required documents">
            {requirable.map((t) => (
              <li key={t.key}><Checkbox className="min-h-9 w-full" checked={f.required.includes(t.key)} onChange={(on) => toggle(t.key, on)} label={t.label} /></li>
            ))}
          </ul>
          {errors.requiredTypes && <p role="alert" className="text-xs font-semibold text-bad">{errors.requiredTypes}</p>}
          <Field label="Flag a paper that expires within (days)" error={errors.expiryWarnDays} hint="A scanned paper with a last day shows “Expires soon” this many days ahead.">
            <Input type="number" inputMode="numeric" min={1} max={365} value={f.warn} onChange={(e) => setF((x) => ({ ...x, warn: e.target.value }))} className="sm:max-w-32" />
          </Field>
        </div>
      </Panel>

      {message && <Callout tone="bad" role="alert" title="The settings were not saved">{message}</Callout>}
      <div><Button type="submit" loading={save.isPending}>Save the letter settings</Button></div>
    </form>
  )
}
