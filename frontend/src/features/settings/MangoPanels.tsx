import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AudioLines, Check, Mic, PauseCircle, PlayCircle, Square, Trash2 } from 'lucide-react'
import { del, get, patch, post, put } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { AGENT_LABEL, LEVEL_LABEL, SKILL_LABEL } from '../mango/labels'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Select, Switch } from '@/components/ui/form'
import { Badge, Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { canListen, listen } from '../guide/listen'
import { canRecord, startRecording } from '../help/recorder'
import { voicePrint } from '../help/voiceprint'
import { handsFreeOn, setHandsFree, useMango } from '../help/mangoStore'
import type { MangoInfo } from '../help/skills'

type Settings = MangoInfo['settings']

const LEVELS: { value: number; label: string; hint: string }[] = [
  { value: 0, label: '0 · How-to answers only', hint: 'Mango explains MangoFlo and never reads business data.' },
  { value: 1, label: '1 · Business answers', hint: 'Reads what each person may see: enquiries, sales, dues, attendance, stock.' },
  { value: 2, label: '2 · Opens pages and forms', hint: 'Also opens a new invoice or purchase with the customer or vendor picked.' },
  { value: 3, label: '3 · Creates records after yes', hint: 'Also assigns tickets, hands out to-dos and keeps notes, each only after the person says yes.' },
  { value: 4, label: '4 · Money actions with password', hint: 'Also records payments and approves credit, after yes and the person’s password again.' },
  { value: 5, label: '5 · Follows up on its own', hint: 'Also follows up to-dos it handed out and tells the person when they are done or late.' },
]

type Catalog = { agents: { key: string; skills: { id: string; level: number; action: boolean }[] }[] }

/** One agent's or one action's own level: "as the company" or a lower one. */
function LevelPick({ value, max, inherit, onChange, label }: { value: number | undefined; max: number; inherit: string; onChange: (v: number | undefined) => void; label: string }) {
  return (
    <Select className="w-auto min-w-0" aria-label={label} value={value === undefined ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}>
      <option value="">{inherit}</option>
      {LEVEL_LABEL.slice(0, max + 1).map((l, i) => (
        <option key={l} value={i}>
          {l}
        </option>
      ))}
    </Select>
  )
}

/** Settings → Mango AI (people who manage settings): how far Mango may go, per agent and action, the pause switch, the morning briefing, voice. */
export function MangoCompanyPanel() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const info = useQuery({ queryKey: ['assist', 'mango'], queryFn: () => get<MangoInfo>('/assist/mango') })
  const catalog = useQuery({ queryKey: ['assist', 'catalog'], queryFn: () => get<Catalog>('/assist/mango/catalog'), staleTime: 10 * 60_000 })
  const profiles = useQuery({ queryKey: ['assist', 'voice-profiles'], queryFn: () => get<{ profiles: { userId: string; name: string; lock: boolean; updatedAt: string }[] }>('/assist/voice/profiles').then((d) => d.profiles) })
  // What is being changed, over what is saved.
  const [edit, setV] = useState<Settings | null>(null)
  const v = edit ?? info.data?.settings ?? null
  const here = useLocation()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (here.hash === '#mango-ai' && v) box.current?.scrollIntoView({ block: 'start' })
  }, [here.hash, v === null]) // eslint-disable-line react-hooks/exhaustive-deps -- once, when it has loaded
  const done = () => {
    setV(null)
    void qc.invalidateQueries({ queryKey: ['assist'] })
    void qc.invalidateQueries({ queryKey: ['mango'] })
  }
  const save = useMutation({
    // Every agent and action is sent: one set back to the company's level goes as null (taken away).
    mutationFn: (s: Settings) => {
      const agents = Object.fromEntries((catalog.data?.agents || []).map((a) => [a.key, s.agents[a.key] ?? null]))
      const all = (catalog.data?.agents || []).flatMap((a) => a.skills.map((k) => k.id))
      const skills = all.map((id) => ({ id, level: s.skills.find((x) => x.id === id)?.level ?? null }))
      const { paused: _p, ...rest } = s
      return put<Settings>('/assist/mango/settings', { ...rest, agents, skills })
    },
    onSuccess: () => {
      done()
      toast.success('Mango AI settings saved')
    },
    onError: errMsg,
  })
  const pause = useMutation({
    mutationFn: (paused: boolean) => put<Settings>('/assist/mango/settings', { paused }),
    onSuccess: (_d, paused) => {
      done()
      toast.success(paused ? 'Mango is paused' : 'Mango is working again')
    },
    onError: errMsg,
  })
  const askPause = async () => {
    const r = await confirm({ title: 'Pause Mango for everyone?', body: 'Mango goes back to level 0 at once: no business answers or actions, no background work (briefing, follow-ups), and nothing can be approved, until you resume it.', confirm: 'Pause Mango', danger: true })
    if (r.ok) pause.mutate(true)
  }
  const setAgent = (key: string, lv: number | undefined) => v && setV({ ...v, agents: { ...v.agents, [key]: lv } })
  const setSkill = (id: string, lv: number | undefined) => v && setV({ ...v, skills: [...v.skills.filter((x) => x.id !== id), ...(lv === undefined ? [] : [{ id, level: lv }])] })
  const remove = useMutation({
    mutationFn: (userId: string) => del(`/assist/voice/profiles/${userId}`),
    onSuccess: () => {
      toast.success('Voice profile deleted')
      void qc.invalidateQueries({ queryKey: ['assist'] })
    },
    onError: errMsg,
  })
  const level = LEVELS.find((l) => l.value === v?.maxLevel)
  return (
    <div id="mango-ai" ref={box} className="scroll-mt-20">
    <Panel title="Mango AI" actions={v && <Button size="sm" loading={save.isPending} disabled={!catalog.data} onClick={() => save.mutate(v)}>Save</Button>}>
      {!v ? (
        <p className="text-[13px] text-dim">Loading…</p>
      ) : (
        <div className="grid gap-4">
          {v.paused ? (
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-warn/40 bg-warn-d px-3 py-2.5 text-[13px]">
              <PauseCircle className="h-5 w-5 shrink-0 text-warn" aria-hidden />
              <p className="min-w-0 flex-1 font-semibold">Mango is paused for everyone: how-to answers only, no background work, nothing approved.</p>
              <Button size="sm" loading={pause.isPending} onClick={() => pause.mutate(false)}>
                <PlayCircle className="h-4 w-4" /> Resume
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-[12.5px] text-dim">Something wrong? Pause stops every Mango answer, action and background job at once.</p>
              <Button size="sm" variant="secondary" loading={pause.isPending} onClick={() => void askPause()}>
                <PauseCircle className="h-4 w-4" /> Pause Mango
              </Button>
            </div>
          )}
          <Field label="How far Mango may go" hint={level?.hint}>
            <Select value={String(v.maxLevel)} onChange={(e) => setV({ ...v, maxLevel: Number(e.target.value) })}>
              {LEVELS.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </Select>
          </Field>
          <p className="-mt-2 text-xs text-faint">Each person still needs their own permission for every answer and action, exactly as on its page. Above the level, an action waits for approval on the <Link to="/mango" className="font-bold text-accent hover:underline">Mango AI</Link> page.</p>
          {catalog.data && (
            <details className="rounded-xl border border-line px-3 py-2">
              <summary className="cursor-pointer text-[13px] font-bold">
                Levels per agent and action
                {(Object.values(v.agents).some((x) => x !== undefined) || v.skills.length > 0) && <Badge tone="accent" className="ml-2">Set</Badge>}
              </summary>
              <p className="mt-1 text-xs text-faint">Lower one department’s agent, or one action, below the company’s level. Never higher.</p>
              <ul className="mt-2 divide-y divide-line">
                {catalog.data.agents.map((a) => {
                  const own = v.agents[a.key]
                  const agentLevel = Math.min(v.maxLevel, own ?? 5)
                  return (
                    <li key={a.key} className="py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 text-[13px] font-semibold">{AGENT_LABEL[a.key] || a.key}</span>
                        <LevelPick label={`${AGENT_LABEL[a.key] || a.key} level`} value={own} max={v.maxLevel} inherit={`As the company (${v.maxLevel})`} onChange={(lv) => setAgent(a.key, lv)} />
                      </div>
                      <ul className="mt-1 grid gap-1 pl-3">
                        {a.skills.map((k) => {
                          const sk = v.skills.find((x) => x.id === k.id)?.level
                          const eff = Math.min(agentLevel, sk ?? 5)
                          return (
                            <li key={k.id} className="flex flex-wrap items-center gap-2 text-[12.5px]">
                              <span className={cn('min-w-0 flex-1', eff < k.level ? 'text-faint' : 'text-dim')}>
                                {SKILL_LABEL[k.id] || k.id} <span className="text-faint">· needs {k.level}</span>
                                {eff < k.level && <span className="text-faint">{k.action ? ' · needs approval' : ' · off'}</span>}
                              </span>
                              <LevelPick label={`${SKILL_LABEL[k.id] || k.id} level`} value={sk} max={agentLevel} inherit="As its agent" onChange={(lv) => setSkill(k.id, lv)} />
                            </li>
                          )
                        })}
                      </ul>
                    </li>
                  )
                })}
              </ul>
            </details>
          )}
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <Switch checked={v.briefing.on} onChange={(on) => setV({ ...v, briefing: { ...v.briefing, on } })} label="Morning briefing" hint="Each morning, people who manage settings get their business summary as a notification." />
            <Field label="At" className="sm:w-32">
              <Input type="time" value={v.briefing.time} disabled={!v.briefing.on} onChange={(e) => setV({ ...v, briefing: { ...v.briefing, time: e.target.value } })} />
            </Field>
          </div>
          <Switch checked={v.handsFree} onChange={(handsFree) => setV({ ...v, handsFree })} label="Allow “Hey Mango”" hint="People may turn on hands-free listening for themselves, on their own device (Profile → Mango voice)." />
          <Switch checked={v.employeeVoices} onChange={(employeeVoices) => setV({ ...v, employeeVoices })} label="Voice profiles for employees" hint="Off: only people who manage settings can set up a voice profile." />
          <div>
            <p className="text-[13px] font-bold">Voice profiles</p>
            {!profiles.data?.length ? (
              <p className="text-[13px] text-dim">Nobody has set up a voice profile yet.</p>
            ) : (
              <ul className="mt-1 divide-y divide-line">
                {profiles.data.map((p) => (
                  <li key={p.userId} className="flex items-center gap-2 py-2 text-[13px]">
                    <AudioLines className="h-4 w-4 shrink-0 text-accent" aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-semibold">{p.name}</span>
                    <span className="text-faint">{fmtDate(p.updatedAt)}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Delete ${p.name}’s voice profile`}
                      onClick={async () => {
                        if ((await confirm({ title: `Delete ${p.name}’s voice profile?`, body: 'Voice mode will answer any voice for them until they set it up again.', confirm: 'Delete', danger: true })).ok) remove.mutate(p.userId)
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Panel>
    </div>
  )
}

/** Sentences to read at enrolment: three picked at random each time, so an old recording does not fit. */
const PHRASES = [
  'Show me the pending enquiries for today',
  'Compare this month’s sales with last month',
  'Which products are running low in stock',
  'Give me the complete business summary',
  'Assign the new installation to a technician',
  'Who has not checked in this morning',
  'Remind the sales team to follow up tomorrow',
  'Open a new invoice for the next customer',
  'How much payment is still outstanding',
  'Create a service ticket for the camera repair',
  'Tell me what needs my attention today',
  'Record the payment received by bank transfer',
]
const pickPhrases = () => [...PHRASES].sort(() => Math.random() - 0.5).slice(0, 3)
const wordsOf = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 2)
/** How much of the sentence was really read: the words the speech service heard. */
const readShare = (phrase: string, heard: string) => {
  const want = wordsOf(phrase)
  const got = new Set(wordsOf(heard))
  return want.filter((w) => got.has(w)).length / Math.max(1, want.length)
}

function EnrollDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const lang = 'en'
  const [phrases] = useState(pickPhrases)
  const [prints, setPrints] = useState<number[][]>([])
  const [consent, setConsent] = useState(false)
  const [recording, setRecording] = useState(false)
  const [note, setNote] = useState('')
  const stopRef = useRef<() => void>(() => {})
  const step = prints.length
  const save = useMutation({
    mutationFn: (p: number[][]) => post('/assist/voice', { prints: p, consent: true, lock: true }),
    onSuccess: () => {
      toast.success('Your voice profile is set up')
      void qc.invalidateQueries({ queryKey: ['assist'] })
      onClose()
    },
    onError: (e) => {
      setPrints([])
      setNote((e as Error).message)
    },
  })
  useEffect(() => () => stopRef.current(), [])

  async function read() {
    setNote('')
    let rec: Awaited<ReturnType<typeof startRecording>>
    try {
      rec = await startRecording()
    } catch {
      return setNote('The microphone is not available. Allow it for this site in the browser, then try again.')
    }
    setRecording(true)
    let heard = ''
    const stopListen = listen(lang, {
      text: (t) => {
        heard = t
      },
      error: () => undefined,
      end: async () => {
        setRecording(false)
        const pcm = await rec.stop()
        if (readShare(phrases[step], heard) < 0.6) return setNote(`I heard “${heard || 'nothing'}”. Please read the sentence shown, all of it.`)
        const print = pcm ? voicePrint(pcm.samples, pcm.rate) : null
        if (!print) return setNote('That was too short or too quiet. Read it again, a little closer to the microphone.')
        const next = [...prints, print]
        setPrints(next)
        if (next.length === 3) save.mutate(next)
      },
    })
    stopRef.current = () => {
      stopListen()
      rec.cancel()
    }
  }

  const ready = canRecord() && canListen()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Set up your Mango voice" description="Read three short sentences aloud, in a quiet place.">
      {!ready ? (
        <p className="text-[13.5px] text-dim">This browser cannot record or recognise speech. Chrome or Edge on a computer or Android can.</p>
      ) : !consent ? (
        <div className="grid gap-3 text-[13.5px]">
          <p className="text-dim">
            Mango keeps a <b className="text-fg">voice profile</b>: numbers that describe how your voice sounds, encrypted on the server. No recording is kept, and the sound never leaves this browser. It is used only so that voice mode answers your voice, never to sign you in; anything that changes money still needs your password.
          </p>
          <p className="text-dim">It is a basic voice match: a similar voice or a recording could pass it, and a noisy room or a cold can stop it from knowing you. You can turn the lock off or delete the profile at any time, and so can your administrator.</p>
          <Checkbox checked={consent} onChange={setConsent} label="I agree to Mango keeping my voice profile" />
        </div>
      ) : (
        <div className="grid gap-4">
          <ol className="grid gap-2">
            {phrases.map((p, i) => (
              <li key={p} className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[14px] ${i === step ? 'border-accent bg-tint font-bold' : 'border-line text-dim'}`}>
                <span className="mt-0.5 shrink-0" aria-hidden>{i < step ? <Check className="h-4 w-4 text-ok" /> : `${i + 1}.`}</span>
                <span>“{p}”</span>
              </li>
            ))}
          </ol>
          {note && <p role="alert" className="text-[13px] font-semibold text-warn">{note}</p>}
          {save.isPending ? (
            <p className="text-[13px] text-dim">Saving your voice profile…</p>
          ) : step < 3 ? (
            <Button onClick={() => (recording ? stopRef.current() : void read())} variant={recording ? 'secondary' : 'primary'} className="justify-self-start">
              {recording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              {recording ? 'Listening… tap when done' : `Read sentence ${step + 1}`}
            </Button>
          ) : null}
        </div>
      )}
    </Dialog>
  )
}

/** Profile → Mango voice: the person's own voice profile and "Hey Mango" on this device. */
export function MangoVoicePanel() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const profile = useAuth((s) => s.profile)!
  const can = useCan()
  const info = useQuery({ queryKey: ['assist', 'mango'], queryFn: () => get<MangoInfo>('/assist/mango') })
  const [enrolling, setEnrolling] = useState(false)
  useMango((s) => s.handsFreeTick)
  const wake = handsFreeOn(profile.user.id)
  const lock = useMutation({ mutationFn: (on: boolean) => patch('/assist/voice', { lock: on }), onSuccess: () => qc.invalidateQueries({ queryKey: ['assist'] }), onError: errMsg })
  const remove = useMutation({
    mutationFn: () => del('/assist/voice'),
    onSuccess: () => {
      toast.success('Your voice profile is deleted')
      void qc.invalidateQueries({ queryKey: ['assist'] })
    },
    onError: errMsg,
  })
  const v = info.data?.voice
  const handsFreeAllowed = !!info.data?.settings.handsFree
  return (
    <Panel title="Mango voice" actions={v?.enrolled ? <Badge tone="ok">Voice set up</Badge> : undefined}>
      {!v ? (
        <p className="text-[13px] text-dim">Loading…</p>
      ) : (
        <div className="grid gap-4 text-[13px]">
          {!v.allowed ? (
            <p className="text-dim">Your company has not turned on voice profiles for employees{can('settings.manage') ? '' : '. Ask your administrator if you need one'}.</p>
          ) : v.enrolled ? (
            <>
              <Switch checked={v.lock} disabled={lock.isPending} onChange={(on) => lock.mutate(on)} label="Answer only my voice in voice mode" hint={`Set up ${fmtDate(v.updatedAt)}. A basic voice match, not a sign-in check.`} />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => setEnrolling(true)}>
                  <Mic className="h-4 w-4" /> Set up again
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    if ((await confirm({ title: 'Delete your voice profile?', body: 'Nothing of it is kept. Voice mode will answer any voice until you set it up again.', confirm: 'Delete', danger: true })).ok) remove.mutate()
                  }}
                >
                  <Trash2 className="h-4 w-4" /> Delete
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-dim">Set up your voice, and in voice mode Mango answers only you.</p>
              <Button size="sm" onClick={() => setEnrolling(true)}>
                <Mic className="h-4 w-4" /> Set up my voice
              </Button>
            </div>
          )}
          {handsFreeAllowed && canListen() && (
            <Switch
              checked={wake}
              onChange={(on) => setHandsFree(profile.user.id, on)}
              label="“Hey Mango” on this device"
              hint="While MangoFlo is open and on screen, the browser listens for “Hey Mango” (its speech service hears what is said meanwhile). A green dot on the Mango button shows it is listening."
            />
          )}
        </div>
      )}
      {enrolling && <EnrollDialog onClose={() => setEnrolling(false)} />}
    </Panel>
  )
}
