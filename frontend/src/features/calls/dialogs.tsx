import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, Copy, Plus, ShieldCheck, Smartphone, Trash2 } from 'lucide-react'
import { get, post, put } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { errMsg, usePeople } from '@/features/shared'
import { fmtDur, ingestUrl, type Call, type CallSettings, type Device, type Direction } from './types'

export const useCallSettings = () => useQuery({ queryKey: ['calls', 'settings'], queryFn: () => get<CallSettings>('/calls/settings'), staleTime: 60_000 })

const DIR_OPTIONS: { value: Direction; label: string }[] = [
  { value: 'incoming', label: 'Incoming' },
  { value: 'outgoing', label: 'Outgoing' },
  { value: 'missed', label: 'Missed' },
]

const callTitle = (c: Call) => c.contactName || c.match.label || c.rawNumber || c.phone

/** "Add to leads": creates the lead (or links the lead that already has this number). */
export function AcceptDialog({ call, onClose }: { call: Call | null; onClose: () => void }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const [f, setF] = useState({ firstName: '', lastName: '', company: '', interest: '', location: '', note: '' })
  useEffect(() => {
    if (!call) return
    const [first = '', ...rest] = (call.contactName || '').trim().split(/\s+/)
    setF({ firstName: first, lastName: rest.join(' '), company: '', interest: '', location: '', note: '' })
  }, [call])
  const m = useMutation({
    mutationFn: () => post<{ status: 'accepted' | 'existing'; lead: { id: string; leadNo: number; name: string } }>(`/calls/${call!.id}/accept`, f),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['calls'] })
      qc.invalidateQueries({ queryKey: ['leads'] })
      const open = { label: 'Open lead', onClick: () => nav(`/leads/${r.lead.id}`) }
      if (r.status === 'existing') toast.info(`This number is already lead #${r.lead.leadNo} ${r.lead.name}. The call was linked to it.`, { action: open })
      else toast.success(`Lead #${r.lead.leadNo} ${r.lead.name} created`, { action: open })
      onClose()
    },
    onError: errMsg,
  })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }))
  return (
    <Dialog
      open={!!call}
      onOpenChange={(o) => !o && onClose()}
      title="Add to leads"
      description={call ? `${call.rawNumber || call.phone} · ${fmtDateTime(call.startedAt)} · ${fmtDur(call.durationSec)}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={m.isPending} disabled={!f.firstName.trim()} onClick={() => m.mutate()}>Create lead</Button>
        </>
      }
    >
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (f.firstName.trim()) m.mutate() }}>
        <Field label="First name *"><Input autoFocus value={f.firstName} onChange={set('firstName')} maxLength={80} /></Field>
        <Field label="Last name"><Input value={f.lastName} onChange={set('lastName')} maxLength={80} /></Field>
        <Field label="Company"><Input value={f.company} onChange={set('company')} maxLength={140} /></Field>
        <Field label="Interested in"><Input value={f.interest} onChange={set('interest')} maxLength={140} /></Field>
        <Field label="Location" className="sm:col-span-2"><Input value={f.location} onChange={set('location')} maxLength={200} /></Field>
        <Field label="Note" className="sm:col-span-2" hint="The call time and length are added to the lead's notes automatically."><Textarea value={f.note} onChange={set('note')} maxLength={2000} /></Field>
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
          <Field label="Length" hint={minMin != null ? `Incoming calls of ${minMin} min or more from unknown numbers become call leads.` : undefined}>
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

/** Minimum call length and the managed list of ignore reasons (calls.manage). */
export function CallSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const settings = useCallSettings()
  const [min, setMin] = useState('1')
  const [reasons, setReasons] = useState<string[]>([])
  const [add, setAdd] = useState('')
  useEffect(() => {
    if (open && settings.data) { setMin(String(settings.data.minCallMinutes)); setReasons(settings.data.reasons); setAdd('') }
  }, [open, settings.data])
  const m = useMutation({
    mutationFn: () => put<CallSettings>('/calls/settings', { minCallMinutes: Number(min), reasons }),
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
        <Field label="Minimum call length (minutes)" hint="Incoming calls from unknown numbers at least this long become call leads. Shorter calls are only logged. Applies to calls received from now on." error={minOk ? undefined : 'Enter 0 to 60 minutes'}>
          <Input type="number" min={0} max={60} step={0.5} value={min} onChange={(e) => setMin(e.target.value)} className="w-32" />
        </Field>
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
          <SetupSteps />
        </div>
      )}
    </Dialog>
  )
}

/** How the companion app talks to the server — the real contract, not a demo. */
export function SetupSteps() {
  return (
    <div className="space-y-2 text-[13px] text-dim">
      <p className="font-bold text-fg">In the companion app</p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>Paste the upload address and the device token, and allow it to read the call log.</li>
        <li>The app checks the link with <code className="rounded bg-s2 px-1">GET</code> on the upload address and shows whose phone it is.</li>
        <li>It then sends new calls every few minutes with <code className="rounded bg-s2 px-1">POST</code>, header <code className="rounded bg-s2 px-1">Authorization: Device &lt;token&gt;</code>.</li>
      </ol>
      <details className="rounded-xl border border-line px-3 py-2">
        <summary className="cursor-pointer text-xs font-bold text-fg">Upload format (for developers)</summary>
        <pre className="scrollbar-thin mt-2 overflow-x-auto rounded-lg bg-s2 p-2 text-[11.5px] leading-relaxed text-fg">{`{
  "calls": [
    { "number": "+91 98400 12345", "direction": "incoming",
      "startedAt": "2026-12-07T10:15:00+05:30", "durationSec": 184,
      "name": "Contact name if saved" }
  ]
}`}</pre>
        <p className="mt-2 text-xs">Up to 500 calls per request and 30 requests a minute per phone. Sending the same call again is safe — it is recognised by phone, number and start time. Direction is incoming, outgoing or missed.</p>
      </details>
    </div>
  )
}
