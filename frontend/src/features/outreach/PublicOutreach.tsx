import { useEffect, useState, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BellOff, CalendarDays, CheckCircle2, Loader2, MapPin, MessageSquareText, PartyPopper } from 'lucide-react'
import { ApiError, get, post } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { CHANNEL_LABEL, type Channel } from './types'

type Answer = 'yes' | 'no' | null
type PageData = {
  company: string
  name: string
  channel: Channel
  category: string | null
  campaign: string | null
  event: { date: string | null; place: string | null } | null
  rsvp: { answer: 'attending' | 'not_attending' | 'interested' | null; guests: number | null } | null
  enquiry: { sent: number } | null
  prefs: { channel: Channel; to: string; service: Answer; promo: Answer }[]
}

const RSVP_TEXT = { attending: 'You are coming', not_attending: 'You can’t make it', interested: 'You are interested' }

/**
 * The page behind {link} in a Customer CRM message. No login: the signed token is the only key.
 * The customer answers an invitation, asks about a product (that becomes a lead), or stops messages.
 */
export default function PublicOutreach() {
  const { token = '' } = useParams()
  const qc = useQueryClient()
  const key = ['public-outreach', token]
  const { data: p, error, isLoading } = useQuery({ queryKey: key, queryFn: () => get<PageData>(`/public/c/${encodeURIComponent(token)}`), retry: false })
  const [done, setDone] = useState<string | null>(null)
  useEffect(() => { document.title = p ? p.company : 'Message' }, [p])
  const act = (path: string, msg: string) => ({
    mutationFn: (body: object) => post<PageData>(`/public/c/${encodeURIComponent(token)}/${path}`, body),
    onSuccess: (r: PageData) => { qc.setQueryData(key, r); setDone(msg) },
  })
  const rsvp = useMutation(act('rsvp', 'Thank you, your answer is saved.'))
  const enquiry = useMutation(act('enquiry', 'Thank you. Someone from the team will call you.'))
  const stop = useMutation(act('stop', 'Done. Your choice is saved.'))

  if (isLoading) return <div className="grid min-h-screen place-items-center text-faint"><Loader2 className="h-6 w-6 animate-spin" /></div>
  if (error || !p) {
    const gone = error instanceof ApiError && error.status === 404
    return (
      <div className="grid min-h-screen place-items-center p-6 text-center">
        <div className="max-w-sm">
          <h1 className="text-lg font-extrabold">{gone ? 'This link is not valid any more' : 'Could not open this page'}</h1>
          <p className="mt-2 text-[13px] text-dim">{gone ? 'Check that the whole link was copied from the message.' : (error as Error)?.message}</p>
        </div>
      </div>
    )
  }
  const fail = [rsvp, enquiry, stop].find((m) => m.error)?.error as Error | undefined
  return (
    <div className="min-h-screen bg-s2 px-3 py-6">
      <main className="mx-auto grid max-w-lg gap-4">
        <header className="rounded-panel border border-card-line bg-surface p-5 shadow-panel">
          <p className="text-xs font-bold uppercase tracking-wider text-faint">{p.company}</p>
          <h1 className="mt-1 text-xl font-extrabold">Hello{p.name ? ` ${p.name}` : ''}</h1>
          {p.campaign && <p className="mt-1 text-[13px] text-dim">About our message “{p.campaign}”.</p>}
        </header>

        {done && <p role="status" className="flex items-center gap-2 rounded-2xl bg-ok-d px-4 py-3 text-[13px] font-semibold text-ok"><CheckCircle2 className="h-4 w-4" /> {done}</p>}
        {fail && <p role="alert" className="rounded-2xl bg-bad-d px-4 py-3 text-[13px] font-semibold text-bad">{fail.message}</p>}

        {p.event && p.rsvp && <Invitation p={p} pending={rsvp.isPending} onAnswer={(body) => rsvp.mutate(body)} />}
        {p.enquiry && <Enquiry sent={p.enquiry.sent} pending={enquiry.isPending} onSend={(text) => enquiry.mutate({ text })} />}
        <Stop p={p} pending={stop.isPending} onStop={(body) => stop.mutate(body)} />

        <p className="text-center text-xs text-faint">This page was sent to you by {p.company}. Only someone with this link can open it.</p>
      </main>
    </div>
  )
}

function Card({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="rounded-panel border border-card-line bg-surface p-5 shadow-panel">
      <h2 className="mb-3 flex items-center gap-2 text-[15px] font-extrabold"><span className="text-accent">{icon}</span>{title}</h2>
      {children}
    </section>
  )
}

function Invitation({ p, pending, onAnswer }: { p: PageData; pending: boolean; onAnswer: (b: { answer: string; guests?: number }) => void }) {
  const [guests, setGuests] = useState(String(p.rsvp?.guests || 1))
  const a = p.rsvp?.answer
  return (
    <Card icon={<PartyPopper className="h-5 w-5" />} title="You are invited">
      <div className="mb-4 grid gap-1 text-[13px]">
        {p.event?.date && <p className="flex items-center gap-2"><CalendarDays className="h-4 w-4 text-faint" /> {fmtDateTime(p.event.date)}</p>}
        {p.event?.place && <p className="flex items-center gap-2"><MapPin className="h-4 w-4 text-faint" /> {p.event.place}</p>}
      </div>
      {a && <p className="mb-3 text-[13px] font-bold">{RSVP_TEXT[a]}{a === 'attending' && p.rsvp?.guests ? ` (${p.rsvp.guests} ${p.rsvp.guests === 1 ? 'person' : 'people'})` : ''}. You can change it below.</p>}
      <div className="flex flex-wrap items-end gap-2">
        <Field label="How many people"><Input type="number" min={1} max={50} className="w-24" value={guests} onChange={(e) => setGuests(e.target.value)} /></Field>
        <Button onClick={() => onAnswer({ answer: 'attending', guests: Math.max(1, Math.min(50, Number(guests) || 1)) })} disabled={pending}>I’ll come</Button>
        <Button variant="secondary" onClick={() => onAnswer({ answer: 'interested' })} disabled={pending}>Maybe</Button>
        <Button variant="ghost" onClick={() => onAnswer({ answer: 'not_attending' })} disabled={pending}>Can’t come</Button>
      </div>
    </Card>
  )
}

function Enquiry({ sent, pending, onSend }: { sent: number; pending: boolean; onSend: (text: string) => void }) {
  const [text, setText] = useState('')
  if (sent >= 3) return <Card icon={<MessageSquareText className="h-5 w-5" />} title="Your questions"><p className="text-[13px] text-dim">We have your questions and will call you.</p></Card>
  return (
    <Card icon={<MessageSquareText className="h-5 w-5" />} title="Want to know more?">
      <Field label="Your question" hint="We will call you on the number this message came to">
        <Textarea rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Price, a demo, an exchange offer…" />
      </Field>
      <div className="mt-3 flex justify-end"><Button onClick={() => { onSend(text.trim()); setText('') }} disabled={pending || text.trim().length < 3}>Send</Button></div>
    </Card>
  )
}

function Stop({ p, pending, onStop }: { p: PageData; pending: boolean; onStop: (b: { channel: string; scope: string }) => void }) {
  const [channel, setChannel] = useState<'all' | Channel>('all')
  const [scope, setScope] = useState<'promo' | 'all'>('promo')
  if (!p.prefs.length) return null
  const state = (x: PageData['prefs'][number]) => x.service === 'no' && x.promo === 'no' ? 'No messages' : x.promo === 'no' ? 'Service messages only' : x.promo === 'yes' ? 'Offers and service messages' : 'Service messages'
  return (
    <Card icon={<BellOff className="h-5 w-5" />} title="Messages from us">
      <ul className="mb-4 grid gap-1.5 text-[13px]">
        {p.prefs.map((x) => (
          <li key={x.channel} className="flex justify-between gap-2"><span><b>{CHANNEL_LABEL[x.channel]}</b> <span className="text-faint">{x.to}</span></span><span className="text-dim">{state(x)}</span></li>
        ))}
      </ul>
      <div className="grid gap-3">
        <Field label="Stop">
          <Segmented value={scope} onChange={setScope} className="flex-wrap" options={[{ value: 'promo', label: 'Offers and invitations' }, { value: 'all', label: 'All messages' }]} />
        </Field>
        <Field label="On">
          <Segmented value={channel} onChange={setChannel} className="flex-wrap" options={[{ value: 'all', label: 'Everywhere' }, ...p.prefs.map((x) => ({ value: x.channel, label: CHANNEL_LABEL[x.channel] }))]} />
        </Field>
        {scope === 'all' && <p className="text-xs text-dim">You will not get service reminders either (maintenance, warranty). You can still call us any time.</p>}
        <div className="flex justify-end"><Button variant="danger" onClick={() => onStop({ channel, scope })} disabled={pending}>Stop these messages</Button></div>
      </div>
    </Card>
  )
}
