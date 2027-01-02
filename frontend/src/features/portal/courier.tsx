import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, Copy, ExternalLink, Truck } from 'lucide-react'
import { post } from '@/lib/api'
import { cn, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Badge, type Tone } from '@/components/ui/misc'
import { errMsg } from '../shared'

/**
 * How one dispatch is coming (backend procure/courier.js): the courier's steps with who entered each and when, a plain link to the
 * courier's own tracking page, and the steps this side may record next. The vendor's portal and the company's Buying window show
 * the same thing. Nothing here is read from a courier: every step is what a person on either side entered, and it says so.
 */
export type CourierStep = { status: string; label: string; at: string; by: 'vendor' | 'company'; byName: string; note: string }
export type CourierView = {
  status: string
  statusLabel: string
  trail: CourierStep[]
  updatedAt: string
  updatedBy: 'vendor' | 'company'
  late: boolean
  track: { courier: string; label: string; url: string; withNumber: boolean } | null
  next: { key: string; label: string }[]
}

const DONE = ['delivered', 'received']
const tone = (c: CourierView): Tone => (DONE.includes(c.status) ? 'ok' : c.late ? 'bad' : c.status === 'dispatched' ? 'neutral' : 'info')

/** Where a reader on `side` is: who "updated by" names. The vendor is not told which person at the company entered a step. */
const who = (t: { by: 'vendor' | 'company'; byName: string }, side: 'vendor' | 'company') =>
  t.by === side ? (t.byName ? `${t.byName}` : side === 'vendor' ? 'you' : 'us') : t.by === 'vendor' ? `the vendor${t.byName ? ` (${t.byName})` : ''}` : side === 'vendor' ? 'the company' : `us${t.byName ? ` (${t.byName})` : ''}`

export function CourierStatus({ c }: { c: CourierView }) {
  return <Badge tone={tone(c)}>{c.statusLabel}{c.late ? ' · late' : ''}</Badge>
}

/** The timeline, the link to the courier's page and, where this side may, the step to record next. */
export function CourierTrack<T>({ c, trackingNo, url, side, canRecord, onRecorded }: {
  c: CourierView
  trackingNo: string
  /** The route that records a step (the vendor's portal, or the company's Buying). */
  url: string
  side: 'vendor' | 'company'
  canRecord: boolean
  onRecorded: (order: T) => void
}) {
  const [step, setStep] = useState('')
  const [note, setNote] = useState('')
  const [copied, setCopied] = useState(false)
  const last = c.trail[c.trail.length - 1]
  const record = useMutation({
    mutationFn: () => post<T>(url, { status: step || c.next[0]?.key, note: note.trim() || undefined }),
    onSuccess: (o) => { setStep(''); setNote(''); onRecorded(o) },
    onError: errMsg,
  })
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(trackingNo)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Could not copy: select the number and copy it')
    }
  }
  return (
    <div className="mt-2 rounded-xl bg-s2/60 p-2.5 text-[12.5px]" aria-label="Courier">
      <div className="flex flex-wrap items-center gap-2">
        <Truck className="h-3.5 w-3.5 text-faint" aria-hidden />
        <CourierStatus c={c} />
        <span className="text-dim">
          Updated by {who(last, side)}, {fmtDateTime(c.updatedAt)}. {side === 'company' ? 'Not read from the courier.' : 'MangoFlo does not track the parcel: the company relies on what you enter here.'}
        </span>
      </div>
      {c.track && (
        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <a href={c.track.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-bold text-accent hover:underline">
            <ExternalLink className="h-3.5 w-3.5" aria-hidden /> {c.track.label}
          </a>
          {!c.track.withNumber && trackingNo && (
            <button type="button" onClick={copy} className="inline-flex items-center gap-1 font-bold text-dim hover:text-accent" aria-label={`Copy tracking number ${trackingNo}`}>
              {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />} {copied ? 'Copied' : `Copy ${trackingNo}`}
            </button>
          )}
        </p>
      )}
      <ol className="mt-2 grid gap-1.5 border-l-2 border-line pl-3" aria-label="Courier steps">
        {c.trail.map((t, i) => (
          <li key={`${t.status}-${t.at}-${i}`} className="relative">
            <span className={cn('absolute -left-[18px] top-1.5 h-2 w-2 rounded-full', i === c.trail.length - 1 ? 'bg-accent' : 'bg-line')} aria-hidden />
            <b>{t.label}</b>
            <span className="text-dim"> · {fmtDateTime(t.at)} · {who(t, side)}</span>
            {t.note && <span className="block text-dim">{t.note}</span>}
          </li>
        ))}
      </ol>
      {canRecord && c.next.length > 0 && (
        <form className="mt-2.5 grid gap-2 sm:grid-cols-[12rem_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); record.mutate() }}>
          <Field label="Record the next step">
            <Select value={step || c.next[0]?.key} onChange={(e) => setStep(e.target.value)}>
              {c.next.map((n) => <option key={n.key} value={n.key}>{n.label}</option>)}
            </Select>
          </Field>
          <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={side === 'vendor' ? 'For example: at the Chennai hub' : 'For example: rang the courier'} /></Field>
          <Button type="submit" size="sm" loading={record.isPending}>Save step</Button>
        </form>
      )}
    </div>
  )
}
