import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, Copy, Download, Info, Plus, ShieldCheck, Smartphone, Trash2 } from 'lucide-react'
import { get, post, put } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { errMsg, usePeople } from '@/features/shared'
import { fmtDur, ingestUrl, isMissed, type Call, type CallSettings, type Device, type Direction } from './types'

export const useCallSettings = () => useQuery({ queryKey: ['calls', 'settings'], queryFn: () => get<CallSettings>('/calls/settings'), staleTime: 60_000 })

const DIR_OPTIONS: { value: Direction; label: string }[] = [
  { value: 'incoming', label: 'Incoming' },
  { value: 'outgoing', label: 'Outgoing' },
  { value: 'missed', label: 'Missed' },
]

const callTitle = (c: Call) => c.contactName || c.match.label || c.rawNumber || c.phone

/** "Add to leads": creates the lead with source "Call" (or links the lead that already has this number). */
export function AcceptDialog({ call, onClose }: { call: Call | null; onClose: () => void }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const [f, setF] = useState({ name: '', company: '', interest: '', location: '', note: '' })
  useEffect(() => {
    if (call) setF({ name: (call.contactName || '').trim(), company: '', interest: '', location: '', note: '' })
  }, [call])
  const m = useMutation({
    mutationFn: () => {
      const [firstName, ...rest] = f.name.trim().split(/\s+/)
      const { company, interest, location, note } = f
      return post<{ status: 'accepted' | 'existing'; lead: { id: string; leadNo: number; name: string; open?: boolean } }>(`/calls/${call!.id}/accept`, { firstName, lastName: rest.join(' ') || undefined, company, interest, location, note })
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['calls'] })
      qc.invalidateQueries({ queryKey: ['leads'] })
      // The number may belong to another person's lead: then there is nothing to offer.
      const open = r.lead.open === false ? undefined : { label: 'Open lead', onClick: () => nav(`/leads/${r.lead.id}`) }
      if (r.status === 'existing') toast.info(`This number is already lead #${r.lead.leadNo} ${r.lead.name}. The call was linked to it.`, { action: open })
      else toast.success(`Lead #${r.lead.leadNo} ${r.lead.name} created`, { action: open })
      onClose()
    },
    onError: errMsg,
  })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }))
  const ready = !!f.name.trim()
  return (
    <Dialog
      open={!!call}
      onOpenChange={(o) => !o && onClose()}
      title="Add call to leads"
      description={call ? [call.rawNumber || call.phone, isMissed(call.direction) ? null : fmtDur(call.durationSec), fmtDateTime(call.startedAt)].filter(Boolean).join(' · ') : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={m.isPending} disabled={!ready} onClick={() => m.mutate()}>Add to leads · source ‘Call’</Button>
        </>
      }
    >
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (ready) m.mutate() }}>
        <Field label="Name *" className="sm:col-span-2"><Input autoFocus value={f.name} onChange={set('name')} maxLength={160} /></Field>
        <Field label="Company"><Input value={f.company} onChange={set('company')} maxLength={140} /></Field>
        <Field label="Interested in"><Input value={f.interest} onChange={set('interest')} maxLength={140} placeholder="Product or service" /></Field>
        <Field label="Location" className="sm:col-span-2"><Input value={f.location} onChange={set('location')} maxLength={200} /></Field>
        <Field label="Notes" className="sm:col-span-2" hint="The call time and length are added to the lead's notes automatically."><Textarea value={f.note} onChange={set('note')} maxLength={2000} /></Field>
        <button type="submit" hidden />
      </form>
      <p className="mt-3 text-xs text-faint">If a lead with this phone number already exists, no duplicate is created — the call is linked to that lead instead.</p>
    </Dialog>
  )
}

/** Ignore with a reason from the managed list. Without calls.manage the ignore waits for approval. */
export function IgnoreDialog({ call, onClose }: { call: Call | null; onClose: () => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const settings = useCallSettings()
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => { if (call) { setReason(''); setNote('') } }, [call])
  const manager = can('calls.manage')
  const m = useMutation({
    mutationFn: () => post<Call>(`/calls/${call!.id}/ignore`, { reason, note: note.trim() || undefined }),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ['calls'] })
      toast.success(c.status === 'ignored' ? 'Call ignored' : 'Sent to a manager for approval')
      onClose()
    },
    onError: errMsg,
  })
  const reasons = settings.data?.reasons ?? []
  return (
    <Dialog
      open={!!call}
      onOpenChange={(o) => !o && onClose()}
      title="Ignore this call"
      description={call ? `${callTitle(call)} · ${fmtDateTime(call.startedAt)}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" loading={m.isPending} disabled={!reason} onClick={() => m.mutate()}>{manager ? 'Ignore call' : 'Ask to ignore'}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Reason *">
          <Select value={reason} onChange={(e) => setReason(e.target.value)} disabled={settings.isLoading}>
            <option value="">Choose a reason…</option>
            {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
        </Field>
        <Field label="Note"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
        {!manager && <p className="rounded-xl bg-warn-d px-3 py-2 text-[13px] text-warn">A manager has to approve this. Until then the call stays in “Waiting approval”, and you can withdraw the request.</p>}
      </div>
    </Dialog>
  )
}

const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)

/** Log a call by hand (calls made from a phone without the companion app, or a desk phone). */
export function LogCallDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const settings = useCallSettings()
  const [f, setF] = useState({ phone: '', contactName: '', direction: 'incoming' as Direction, at: '', min: '', sec: '', note: '' })
  useEffect(() => { if (open) setF({ phone: '', contactName: '', direction: 'incoming', at: localInput(new Date()), min: '', sec: '', note: '' }) }, [open])
  const durationSec = f.direction === 'missed' ? 0 : (Number(f.min) || 0) * 60 + (Number(f.sec) || 0)
  const m = useMutation({
    mutationFn: () => post<Call>('/calls', {
      phone: f.phone.trim(), contactName: f.contactName.trim() || undefined, direction: f.direction,
      startedAt: new Date(f.at).toISOString(), durationSec, note: f.note.trim() || undefined,
    }),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ['calls'] })
      toast.success(c.status === 'pending' ? 'Call logged — it is waiting for review as a call lead' : c.status === 'existing' ? `Call logged against ${c.match.label}` : 'Call logged')
      onOpenChange(false)
    },
    onError: errMsg,
  })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }))
  const minMin = settings.data?.minCallMinutes
  const ready = f.phone.replace(/\D/g, '').length >= 3 && !!f.at
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Log a call"
      description="For calls the phone app did not capture."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={m.isPending} disabled={!ready} onClick={() => m.mutate()}>Save call</Button>
        </>
      }
    >
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (ready) m.mutate() }}>
        <Field label="Phone number *"><Input autoFocus type="tel" inputMode="tel" value={f.phone} onChange={set('phone')} maxLength={32} placeholder="98400 12345" /></Field>
        <Field label="Caller name"><Input value={f.contactName} onChange={set('contactName')} maxLength={120} /></Field>
        <Field label="Direction" className="sm:col-span-2"><Segmented value={f.direction} onChange={(d) => setF((p) => ({ ...p, direction: d }))} options={DIR_OPTIONS} /></Field>
        <Field label="When *"><Input type="datetime-local" value={f.at} max={localInput(new Date())} onChange={set('at')} /></Field>
        {f.direction !== 'missed' && (
          <Field label="Length" hint={minMin != null ? `Calls of ${minMin} min or more with unknown numbers become call leads.` : undefined}>
            <div className="flex items-center gap-2">
              <Input type="number" min={0} max={1440} value={f.min} onChange={set('min')} aria-label="Minutes" className="w-20" />
              <span className="text-xs text-dim">min</span>
              <Input type="number" min={0} max={59} value={f.sec} onChange={set('sec')} aria-label="Seconds" className="w-20" />
              <span className="text-xs text-dim">sec</span>
            </div>
          </Field>
        )}
        <Field label="Note" className="sm:col-span-2"><Textarea value={f.note} onChange={set('note')} maxLength={500} /></Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}

type Capture = Pick<CallSettings, 'incomingCalls' | 'outgoingCalls' | 'missedCalls'>
const CAPTURE: { key: keyof Capture; label: string; hint: string }[] = [
  { key: 'incomingCalls', label: 'Incoming calls', hint: 'Calls you receive from unknown numbers, at least the minimum length, become call leads.' },
  { key: 'outgoingCalls', label: 'Outgoing calls', hint: 'Calls you make to unknown numbers, at least the minimum length, become call leads.' },
  { key: 'missedCalls', label: 'Missed calls', hint: 'Listed under “Missed” until someone calls back.' },
]

/** Minimum call length, which calls to capture, and the managed list of ignore reasons (calls.manage). */
export function CallSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const settings = useCallSettings()
  const [min, setMin] = useState('1')
  const [capture, setCapture] = useState<Capture>({ incomingCalls: true, outgoingCalls: false, missedCalls: true })
  const [reasons, setReasons] = useState<string[]>([])
  const [add, setAdd] = useState('')
  useEffect(() => {
    if (!open || !settings.data) return
    const d = settings.data
    setMin(String(d.minCallMinutes)); setReasons(d.reasons); setAdd('')
    setCapture({ incomingCalls: d.incomingCalls, outgoingCalls: d.outgoingCalls, missedCalls: d.missedCalls })
  }, [open, settings.data])
  const m = useMutation({
    mutationFn: () => put<CallSettings>('/calls/settings', { minCallMinutes: Number(min), reasons, ...capture }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['calls'] }); toast.success('Call lead settings saved'); onOpenChange(false) },
    onError: errMsg,
  })
  const addReason = () => {
    const r = add.trim()
    if (r && !reasons.includes(r)) setReasons((p) => [...p, r])
    setAdd('')
  }
  const minOk = min !== '' && Number(min) >= 0 && Number(min) <= 60
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Call lead settings"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={m.isPending} disabled={!minOk || !reasons.length} onClick={() => m.mutate()}>Save</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Minimum call length (minutes)" hint="Calls with unknown numbers at least this long become call leads. Shorter calls are only logged; missed calls are listed whatever their length. Applies to calls received from now on." error={minOk ? undefined : 'Enter 0 to 60 minutes'}>
          <Input type="number" min={0} max={60} step={0.5} value={min} onChange={(e) => setMin(e.target.value)} className="w-32" />
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-xs font-bold text-dim">Calls to capture</legend>
          <ul className="space-y-1.5">
            {CAPTURE.map((t) => (
              <li key={t.key} className="rounded-xl border border-line px-3 py-2">
                <Checkbox checked={capture[t.key]} onChange={(v) => setCapture((p) => ({ ...p, [t.key]: v }))} label={<span className="font-semibold">{t.label}</span>} />
                <p className="ml-6 text-xs text-faint">{t.hint}</p>
              </li>
            ))}
          </ul>
        </fieldset>
        <div>
          <p className="mb-1.5 text-xs font-bold text-dim">Reasons for ignoring a call</p>
          <ul className="space-y-1.5">
            {reasons.map((r) => (
              <li key={r} className="flex items-center gap-2 rounded-xl border border-line px-3 py-1.5 text-[13px]">
                <span className="min-w-0 flex-1 truncate">{r}</span>
                <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Remove reason ${r}`} onClick={() => setReasons((p) => p.filter((x) => x !== r))}><Trash2 className="h-3.5 w-3.5" /></Button>
              </li>
            ))}
          </ul>
          {!reasons.length && <p className="text-xs text-bad">Keep at least one reason.</p>}
          <form className="mt-2 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); addReason() }}>
            <Field label="New reason" className="flex-1"><Input value={add} onChange={(e) => setAdd(e.target.value)} maxLength={120} placeholder="e.g. Courier / delivery" /></Field>
            <Button type="submit" variant="secondary" disabled={!add.trim() || reasons.length >= 30}><Plus className="h-4 w-4" /> Add</Button>
          </form>
        </div>
      </div>
    </Dialog>
  )
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false)
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => { setDone(true); setTimeout(() => setDone(false), 1500) },
      () => toast.error('Could not copy — select the text and copy it yourself'),
    )
  return (
    <Button size="icon" variant="secondary" className="h-8 w-8 shrink-0" aria-label={label} onClick={copy}>
      {done ? <Check className="h-4 w-4 text-ok" /> : <Copy className="h-4 w-4" />}
    </Button>
  )
}

/** Register a phone and show its token exactly once. */
export function RegisterDeviceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const can = useCan()
  const me = useAuth((s) => s.profile?.user)
  const people = usePeople()
  const [name, setName] = useState('')
  const [userId, setUserId] = useState('')
  const [result, setResult] = useState<{ device: Device; token: string } | null>(null)
  useEffect(() => { if (open) { setName(''); setUserId(''); setResult(null) } }, [open])
  const m = useMutation({
    mutationFn: () => post<{ device: Device; token: string }>('/calls/devices', { name: name.trim(), userId: userId || undefined }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['calls', 'devices'] }); setResult(r) },
    onError: errMsg,
  })
  const url = ingestUrl()
  const close = () => { setResult(null); onOpenChange(false) }
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(true) : close())}
      title={result ? 'Phone registered' : 'Register a phone'}
      description={result ? 'Copy the token into the companion app now. It is shown only this once.' : 'Creates a token the companion app uses to upload this phone’s call log.'}
      className="max-w-xl"
      footer={result
        ? <Button onClick={close}>I have copied the token</Button>
        : (
          <>
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button loading={m.isPending} disabled={!name.trim()} onClick={() => m.mutate()}><Smartphone className="h-4 w-4" /> Create token</Button>
          </>
        )}
    >
      {!result ? (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) m.mutate() }}>
          <Field label="Phone name *" hint="So you can tell phones apart, e.g. “Rahul · Redmi Note”."><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
          {can('calls.manage') && (
            <Field label="Whose phone" hint="Calls from this phone are counted for this person.">
              <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
                <option value="">Me{me?.name ? ` (${me.name})` : ''}</option>
                {(people.data ?? []).filter((p) => p.id !== me?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          )}
          <button type="submit" hidden />
        </form>
      ) : (
        <div className="space-y-4 text-[13px]">
          <div className="rounded-xl border border-warn/40 bg-warn-d px-3 py-2 text-warn">
            <ShieldCheck className="mr-1 inline h-4 w-4" /> Anyone with this token can upload calls as {result.device.user.name || 'this person'}. Keep it private. If it leaks, sign the phone out and register it again.
          </div>
          <Field label="Device token">
            <div className="flex items-center gap-2">
              <Input readOnly value={result.token} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
              <CopyButton text={result.token} label="Copy device token" />
            </div>
          </Field>
          <Field label="Upload address">
            <div className="flex items-center gap-2">
              <Input readOnly value={url} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
              <CopyButton text={url} label="Copy upload address" />
            </div>
          </Field>
          <DeveloperDetails open />
        </div>
      )}
    </Dialog>
  )
}

/** The five plain steps staff follow on their Android phone, plus the download link when one is configured. */
export function SetupSteps() {
  const settings = useCallSettings()
  const min = settings.data?.minCallMinutes
  const app = settings.data?.appDownloadUrl
  const minText = min ? `Calls of ${min}+ minutes on that SIM are` : 'Calls on that SIM are'
  return (
    <div className="space-y-3 text-[13px] text-dim">
      {app ? (
        <a href={app} target="_blank" rel="noopener noreferrer" className={buttonClass({ size: 'sm' })}><Download className="h-3.5 w-3.5" /> Download app</a>
      ) : settings.data ? (
        <p className="rounded-xl bg-s2 px-3 py-2 font-semibold text-fg">Ask your admin for the app link.</p>
      ) : null}
      <ol className="list-decimal space-y-2 pl-5 marker:font-bold marker:text-fg">
        <li>Install the app and log in with your CRM username and password, then open <b className="text-fg">Call leads → Phones → This phone → Set up this phone</b>.</li>
        <li>Choose the SIM to track (a manager sets it under Staff phones) and allow <b className="text-fg">“Call logs”</b>. {minText} sent automatically.</li>
        <li>Android 13 or later: if “Call logs” is greyed out, open the app’s settings → <b className="text-fg">⋮</b> → <b className="text-fg">Allow restricted settings</b>, then allow it again.</li>
        <li>Battery: set the app to <b className="text-fg">“No restrictions”</b> so it keeps syncing.</li>
      </ol>
      <p className="flex gap-2 rounded-xl bg-info-d px-3 py-2 text-info"><Info className="mt-0.5 h-4 w-4 shrink-0" /> iPhone does not allow apps to read calls, so this works on Android only.</p>
    </div>
  )
}

/** How the companion app talks to the server — the real contract, not a demo. */
export function DeveloperDetails({ open }: { open?: boolean }) {
  const url = ingestUrl()
  return (
    <details className="rounded-xl border border-line px-3 py-2 text-[13px] text-dim" open={open}>
      <summary className="cursor-pointer text-xs font-bold text-fg">For developers</summary>
      <div className="mt-2 space-y-2">
        <ol className="list-decimal space-y-1 pl-5">
          <li>“Set up” signs in with <code className="rounded bg-s2 px-1">POST /api/v1/auth/login</code> and registers the phone with <code className="rounded bg-s2 px-1">POST /api/v1/calls/devices</code> <code className="rounded bg-s2 px-1">{'{ name, deviceModel }'}</code>, which returns the device token once. A phone can also be registered on this page and the token pasted into the app.</li>
          <li><code className="rounded bg-s2 px-1">GET</code> on the upload address with <code className="rounded bg-s2 px-1">Authorization: Device &lt;token&gt;</code> shows whose phone it is, the minimum length, which calls are captured and the tracked SIM (<code className="rounded bg-s2 px-1">track</code>: all, sim1, sim2; <code className="rounded bg-s2 px-1">trackSimSlot</code>: 1, 2 or null).</li>
          <li>New calls are sent every few minutes with <code className="rounded bg-s2 px-1">POST</code> to the same address and header.</li>
        </ol>
        <p className="break-all">Upload address: <code className="rounded bg-s2 px-1">{url}</code></p>
        <pre className="scrollbar-thin overflow-x-auto rounded-lg bg-s2 p-2 text-[11.5px] leading-relaxed text-fg">{`{
  "deviceModel": "Redmi Note 12",
  "calls": [
    { "number": "+91 98400 12345", "direction": "incoming",
      "startedAt": "2026-12-07T10:15:00+05:30", "durationSec": 184,
      "name": "Contact name if saved", "simSlot": 1, "simLabel": "Jio" }
  ]
}`}</pre>
        <p className="text-xs">Up to 500 calls per request and 30 requests a minute per phone. Sending the same call again is safe — it is recognised by phone, number and start time. Direction is incoming, outgoing, missed or rejected. <code className="rounded bg-s2 px-1">simSlot</code> is 1 for the first SIM slot; both SIM fields and <code className="rounded bg-s2 px-1">deviceModel</code> are optional.</p>
      </div>
    </details>
  )
}
