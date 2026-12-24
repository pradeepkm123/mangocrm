import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, AudioLines, BarChart3, Compass, LayoutList, Loader2, Mic, MicOff, Minus, RotateCcw, SendHorizontal, Sparkles, Square, X } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { ApiError, events, get, post, qs, stream } from '@/lib/api'
import { APP_NAME, cn, greetName, inr, ymd } from '@/lib/utils'
import type { Profile } from '@/lib/types'
import { ARTICLES, START_TOPICS, type Article, type HelpAccess, type Step } from './articles'
import { INVENTORY_ARTICLE, WARRANTY_ARTICLE, normalise, reply, type FormKey, type PeriodKey, type StoreFocus } from './match'
import { advance, body, confirmText, extras, hear, question, recordName, startDraft, type Draft, type FormDef } from './forms'
import { FormCard } from './FormCard'
import { SkillCard, type SkillStage } from './SkillCard'
import { missingText, pageId, skillIntent, type MangoInfo, type SkillAnswer, type SkillId } from './skills'
import { useMango } from './mangoStore'
import { sentenceLang, unwake } from './lang'
import { canRecord, startRecording } from './recorder'
import { voicePrint } from './voiceprint'
import { VoiceWave } from './VoiceWave'
import { SummaryCard, type Period, type Summary } from './Summary'
import { InventoryCard, StoreCard, WarrantyCard, type InventoryFigures } from './InventoryCards'
import { periodRange } from './periods'
import { WARRANTY_STATE, type Connection, type Dispatches, type Stock, type StoreSales, type WarrantyCheck } from '../warehouse/types'
import { Mascot } from '../guide/Mascot'
import { useAiStatus, useGuide, type GuideLang, type GuideToday } from '../guide/data'
import { answerFrom, flowsOnPage, guideIntent, myFlows, type GuideAnswer, type GuideIntent } from '../guide/assist'
import { skillLabel } from '../mango/labels'
import { ChatAnswer } from './ChatAnswer'
import { AssistAnswer } from '../guide/AssistAnswer'
import { canListen, listen } from '../guide/listen'
import { effectiveLang, sayItem, speak, stopSpeaking } from '../guide/voice'
import { flowById } from '../guide/tour/flows'
import { useTour } from '../guide/tour/store'

type Msg =
  | { id: string; from: 'me'; text: string }
  | { id: string; from: 'bot'; kind: 'hello' | 'none' | 'topics' }
  /** `greet`: the greeting voice mode starts with. */
  | { id: string; from: 'bot'; kind: 'text'; text: string; greet?: true; approve?: ApproveAsk }
  /** `approve`: the person asked Mango for an action above its level; the article says how, and Mango offers to ask. */
  | { id: string; from: 'bot'; kind: 'article'; article: string; approve?: ApproveAsk }
  | { id: string; from: 'bot'; kind: 'suggest'; articles: string[] }
  | { id: string; from: 'bot'; kind: 'summary'; data: Summary; at: string }
  | { id: string; from: 'bot'; kind: 'inventory'; data: InventoryFigures; at: string }
  | { id: string; from: 'bot'; kind: 'warranty'; data: WarrantyCheck }
  | { id: string; from: 'bot'; kind: 'store'; data: Extract<StoreSales, { found: true }>; focus: StoreFocus; period: PeriodKey; demo: boolean; at: string }
  /** No store had the name typed (or several did): the stores to pick from. */
  | { id: string; from: 'bot'; kind: 'stores'; text: string; names: string[]; focus: StoreFocus; period: PeriodKey }
  /** A form Mango is filling in by conversation: where it is, and what Mango said this turn. */
  | { id: string; from: 'bot'; kind: 'form'; form: FormDef; draft: Draft; say: string; dup?: { name: string | null; to?: string } | null; choices?: FormChoice[] }
  /** A business answer, or a proposal waiting for yes (POST /assist/run). */
  /** `viaApproval`: Mango is working out an approval request (its choices file the request). */
  | { id: string; from: 'bot'; kind: 'skill'; answer: SkillAnswer; args: Record<string, unknown>; stage: SkillStage; error?: string; viaApproval?: true }
  | { id: string; from: 'bot'; kind: 'error'; text: string; period: Period }
  | { id: string; from: 'bot'; kind: 'guide'; intent: GuideIntent; answer: GuideAnswer }
  | { id: string; from: 'bot'; kind: 'ai'; answer: GuideAnswer }
  /** The AI's answer in a chat (POST /assist/chat), with the cards it was made from as sources. */
  | { id: string; from: 'bot'; kind: 'chat'; text: string; sources?: ChatSource[]; refused?: boolean }
type Bot = Extract<Msg, { from: 'bot' }>
type ChatSource = { n: number; title: string; to?: string }
type ChatDone = { conversationId: string; text: string; sources: ChatSource[]; refused: boolean }
type FormMsg = Extract<Msg, { kind: 'form' }>
type SkillMsg = Extract<Msg, { kind: 'skill' }>
/** Several records match what was said for a field (a customer's name): pick one. */
type FormChoice = { label: string; sub?: string; value: string }
/** Omit that keeps each member of a union apart. */
type NewBot = Bot extends infer B ? (B extends Bot ? Omit<B, 'id'> : never) : never

/**
 * `ask`: send this as a question; `flow`: start that MangoFlo Guide walkthrough; `figures`: Inventory
 * Sales figures; `store`: that store's sales or fastest-moving products (by its exact name); `field`:
 * ask that detail of the form being filled in; `resume`: go on with a form left open.
 */
type StoreAsk = { name: string; focus: StoreFocus; period: PeriodKey }
/** An action above the company's Mango level: what to file for approval (POST /assist/approvals). */
type ApproveAsk = { skill: SkillId; args: Record<string, unknown>; said?: string }
type Chip = { label: string; summary?: Period; article?: string; topics?: true; ask?: string; flow?: string; figures?: true; store?: StoreAsk; field?: string; resume?: true; run?: { skill: SkillId; args: Record<string, unknown> }; confirm?: true; stopSkill?: true; pickValue?: { field: string; value: string }; approve?: ApproveAsk }

const open = (m: Msg | undefined): m is FormMsg => !!m && m.from === 'bot' && m.kind === 'form' && (m.draft.stage === 'filling' || m.draft.stage === 'confirm')
/** A proposal still waiting for yes (or the password). */
const waiting = (m: Msg | undefined): m is SkillMsg => !!m && m.from === 'bot' && m.kind === 'skill' && m.stage === 'proposal'
const YES = /^(yes|yeah|yep|yup|ya|ok|okay|sure|confirm|correct|go ahead|do it|haan|haa|ha|aama|aamaa|sari|yes please|yes do it|yes go ahead|please do|ஆமா|ஆம்|சரி|हाँ|हां|ठीक है)$/
const NO = /^(no|nope|cancel|stop|dont|do not|never ?mind|leave it|not now|vendam|venda|nahi|nahin|mat karo|வேண்டாம்|இல்லை|नहीं|रहने दो)$/
/** Words that end voice mode. */
const ENOUGH = /^(stop listening|stop talking|goodbye|good bye|bye|bye bye|that s all|thats all|thank you mango|thanks mango|exit voice|end voice|voice off)$/
const plainText = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1')

const nowText = () => new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })

const STORE_PREFIX = 'help:chat:'
const MAX_MESSAGES = 80
let seq = 0
const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`
const keyFor = (p: Profile) => `${STORE_PREFIX}${p.tenant.id}:${p.user.id}`

/** The transcript lives in sessionStorage (this tab only), per person; other people's are removed. */
function loadTranscript(key: string): Msg[] {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i)
      if (k?.startsWith(STORE_PREFIX) && k !== key) sessionStorage.removeItem(k)
    }
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (Array.isArray(saved) && saved.length) return saved as Msg[]
  } catch {
    /* storage blocked or corrupt: start fresh */
  }
  return [{ id: newId(), from: 'bot', kind: 'hello' }]
}

const can = (p: Profile | null, a: HelpAccess | HelpAccess[]) => (Array.isArray(a) ? a : [a]).every((x) => allowed(p, x))
const byId = new Map(ARTICLES.map((a) => [a.id, a]))
const stepText = (s: Step) => (typeof s === 'string' ? s : s.text)

/** "**Bold**" → <b>. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g)
  return <>{parts.map((p, i) => (i % 2 ? <b key={i} className="font-bold">{p}</b> : <Fragment key={i}>{p}</Fragment>))}</>
}

function ArticleCard({ a, profile, onNavigate }: { a: Article; profile: Profile | null; onNavigate: () => void }) {
  const steps = a.steps.filter((s) => typeof s === 'string' || allowed(profile, s.access))
  return (
    <div className="min-w-0">
      <p className="font-extrabold">{a.title}</p>
      <ol className="mt-1.5 list-decimal space-y-1 pl-5 marker:font-bold marker:text-faint">
        {steps.map((s, i) => (
          <li key={i} className="break-words pl-0.5">
            <Rich text={stepText(s)} />
          </li>
        ))}
      </ol>
      <Link to={a.to} onClick={onNavigate} className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-[13px] font-bold text-accent-fg shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_30%,transparent)] hover:brightness-110">
        Go to {a.page} <ArrowRight className="h-4 w-4" aria-hidden />
      </Link>
    </div>
  )
}

function Bubble({ me, children, wide }: { me?: boolean; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn('flex', me ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[88%] break-words rounded-[20px] px-3.5 py-2.5 text-[13.5px] leading-relaxed',
          me ? 'rounded-br-md bg-accent text-accent-fg' : 'rounded-bl-md bg-s2 text-fg',
          wide && 'w-full max-w-full',
        )}
      >
        {children}
      </div>
    </div>
  )
}

export default function HelpPanel({ onClose, onNavigate }: { onClose: () => void; onNavigate: () => void }) {
  const profile = useAuth((s) => s.profile)
  const key = profile ? keyFor(profile) : ''
  const [msgs, setMsgs] = useState<Msg[]>(() => loadTranscript(key))
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [busyText, setBusyText] = useState('')
  const [hearing, setHearing] = useState(false)
  const [heardError, setHeardError] = useState('')
  const stopListening = useRef<() => void>(() => {})
  /** Voice mode: Mango speaks each answer and listens again, until stopped. */
  const [talk, setTalk] = useState(false)
  const talkOn = useRef(false)
  // Follows voice mode once it shows (in development React mounts the panel twice, and the
  // first unmount turns talkOn off).
  useEffect(() => {
    talkOn.current = talk
  }, [talk])
  const spoken = useRef('')
  const misses = useRef(0)
  /** This browser could not speak in this voice session: answers show on screen, and Mango listens. */
  const mute = useRef(false)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const prefs = useGuide().data?.prefs
  const aiOn = !!useAiStatus().data?.enabled
  const input = useRef<HTMLInputElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const titleId = useId()
  /** The language of what the person last said or typed (each sentence decides; see lang.ts), else the guide's. */
  const spokenLang = useRef<GuideLang | null>(null)
  const langNow = (): GuideLang => spokenLang.current || prefs?.lang || 'en'
  /** What Mango may do for this person, and their voice profile (the server checks again on every run). */
  const mangoInfo = useQuery({ queryKey: ['assist', 'mango'], queryFn: () => get<MangoInfo>('/assist/mango'), staleTime: 60_000 })
  // Skills Mango may use, and actions it may do only with an approval (offered, never run, until asked).
  const mySkills = useMemo(() => new Set<string>([...(mangoInfo.data?.skills || []), ...(mangoInfo.data?.ask || [])].map((x) => x.id)), [mangoInfo.data])
  const askOnly = useMemo(() => new Set<string>((mangoInfo.data?.ask || []).map((x) => x.id)), [mangoInfo.data])
  /** Voice mode answers only this person's voice (their voice profile, with the lock on). */
  const voiceLock = !!(mangoInfo.data?.voice.allowed && mangoInfo.data.voice.enrolled && mangoInfo.data.voice.lock)
  const setMinimized = useMango((s) => s.setMinimized)
  const setTalking = useMango((s) => s.setTalking)
  const wake = useMango((s) => s.wake)
  const pendingAsk = useMango((s) => s.ask)
  const setAsk = useMango((s) => s.setAsk)
  const setWake = useMango((s) => s.setWake)

  /** Only what this person may use is ever matched or offered. */
  const mine = useMemo(() => ARTICLES.filter((a) => can(profile, a.access)), [profile])
  const firstName = greetName(profile?.user.name) || 'there'

  useEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify(msgs.slice(-MAX_MESSAGES)))
    } catch {
      /* full or blocked: the chat still works for this visit */
    }
  }, [key, msgs])
  /** Focus inside the panel: the text box on computers; on phones the conversation, so the
   *  on-screen keyboard does not pop up over the chips. */
  const focusIn = () => (window.matchMedia('(min-width: 768px)').matches ? input.current : log.current)?.focus({ preventScroll: true })
  useEffect(() => {
    focusIn()
  }, [])
  // New answers scroll so their start is in view (long guides are read from the top); a restored
  // conversation opens at its end.
  const restored = useRef(true)
  useEffect(() => {
    const el = log.current
    if (!el) return
    const items = el.querySelectorAll<HTMLElement>('[data-msg]')
    const lastEl = items[items.length - 1]
    const end = el.scrollHeight - el.clientHeight
    // A form card ends with Mango's question and the answer chips: its end is what to read.
    const fromBot = !busy && lastEl?.dataset.msg === 'bot' && lastEl.dataset.form === undefined
    el.scrollTo({ top: fromBot && !restored.current ? Math.min(end, lastEl.offsetTop - 64) : end, behavior: restored.current ? 'auto' : 'smooth' })
    restored.current = false
  }, [msgs, busy])

  const push = (...m: Msg[]) => setMsgs((xs) => [...xs, ...m].slice(-MAX_MESSAGES))
  const bot = (m: NewBot): Msg => ({ ...m, id: newId() }) as Msg

  // ---- Forms Mango fills in by conversation ----
  const formsList = () => qc.fetchQuery({ queryKey: ['assist', 'forms'], queryFn: () => get<{ forms: FormDef[] }>('/assist/forms').then((d) => d.forms), staleTime: 5 * 60_000 })
  const say = (form: FormDef, d: Draft, said: string, dup: FormMsg['dup'] = null, choices?: FormChoice[]) => bot({ from: 'bot', kind: 'form', form, draft: d, say: said, dup, ...(choices?.length ? { choices } : {}) })
  const nextSay = (form: FormDef, d: Draft) => (d.stage === 'confirm' ? confirmText(form) : question(form, form.fields.find((f) => f.name === d.asking)!))

  /** A record just saved opens once its "added" message is shown and kept (on phones, opening a page
   *  closes the panel, so it must not close before that message is in the conversation). */
  const openAfter = useRef<string | null>(null)
  useEffect(() => {
    const to = openAfter.current
    if (!to) return
    openAfter.current = null
    navigate(to)
    onNavigate()
  }, [msgs, navigate, onNavigate])

  /**
   * Takes values for the form: each is checked with the form's own rule on the server, in the form's
   * order. The first that fails is asked again with the reason; a phone number another record has
   * is named. The rest are kept.
   */
  async function accept(form: FormDef, d: Draft, values: Record<string, string>): Promise<Msg> {
    let draft: Draft = { ...d, values: { ...d.values }, skipped: d.skipped.filter((s) => !(s in values)) }
    for (const f of form.fields) {
      const v = values[f.name]
      if (v === undefined) continue
      const r = await post<{ ok: boolean; error?: string; duplicate?: { id?: string; name: string | null; to?: string }; value?: string; display?: string; choices?: FormChoice[] }>(`/assist/forms/${form.key}/check`, { field: f.name, value: v })
      if (!r.ok) {
        delete draft.values[f.name]
        // Several customers match the name said: pick one.
        if (r.choices?.length) return say(form, { ...draft, asking: f.name, stage: 'filling' }, `I found ${r.choices.length} customers like “${v}”. Which one?`, null, r.choices)
        return say(form, { ...draft, asking: f.name, stage: 'filling' }, `That ${f.label} doesn’t look right: ${r.error}. ${question(form, f)}`)
      }
      // A customer said by name is kept as its id, and shown by its name.
      draft.values[f.name] = r.value ?? v
      if (r.display) draft.shown = { ...(draft.shown || {}), [f.name]: r.display }
      if (r.duplicate) {
        const who = r.duplicate.name || `Another ${form.title}`
        if (form.key === 'customer') {
          delete draft.values[f.name]
          return say(form, { ...draft, asking: f.name, stage: 'filling' }, `${who} already has this ${f.label}, and two customers can’t share it. Give another ${f.label}, or say “skip”.`, r.duplicate)
        }
        draft = { ...draft, allowDuplicate: false }
        return say(form, { ...draft, asking: f.name, stage: 'filling' }, `${who} is already a ${form.title} with this ${f.label}. Say “save anyway” to add this one too, give another ${f.label}, or say “skip”.`, r.duplicate)
      }
    }
    draft = advance(form, draft)
    return say(form, draft, nextSay(form, draft))
  }

  async function formTurn(run: () => Promise<Msg | Msg[] | null>) {
    setBusyText('One moment…')
    setBusy(true)
    try {
      const m = await run()
      if (m) push(...(Array.isArray(m) ? m : [m]))
    } catch (e) {
      push(bot({ from: 'bot', kind: 'text', text: `I couldn’t check that: ${(e as Error).message || 'something went wrong'}` }))
    } finally {
      setBusy(false)
    }
  }

  /** "Add a new customer": the form, with what the sentence already said. */
  function startForm(key: FormKey, q: string) {
    void formTurn(async () => {
      const form = (await formsList()).find((f) => f.key === key)
      if (!form) return bot({ from: 'bot', kind: 'text', text: `You can’t add ${{ customer: 'customers', lead: 'leads', service: 'service tickets' }[key]} with your access.` })
      const d = startDraft(form, q)
      // A ticket "for Sample Traders", or "for this customer" on a customer's page.
      if (form.key === 'service' && !d.values.customerId) {
        const named = q.match(/\bfor\s+(?!this\b|the customer\b|him\b|her\b|them\b)(.+?)(?=,|\.|\s+(?:problem|issue|complaint|fault|with|product|model|priority)\b|$)/i)?.[1]?.trim()
        const here = pageId(pathname, 'customers')
        if (named || here) d.values = { ...d.values, customerId: named || here! }
      }
      const first = Object.keys(d.values).length ? await accept(form, { ...d, values: {} }, d.values) : say(form, d, nextSay(form, d))
      return first.from === 'bot' && first.kind === 'form' ? { ...first, say: `Of course, ${firstName}. ${first.say}` } : first
    })
  }

  /** Saves the finished form through its usual create endpoint, then opens the new record. */
  async function saveForm(m: FormMsg, d: Draft): Promise<Msg> {
    const { form } = m
    try {
      const rec = await post<{ _id?: string; id?: string }>(form.post, body(form, d))
      const id = String(rec._id || rec.id || '')
      const to = form.open.replace(':id', id)
      void qc.invalidateQueries({ queryKey: [{ customer: 'customers', lead: 'leads', service: 'services' }[form.key] || form.key] })
      const name = recordName(form, d.values, d.shown)
      if (id) openAfter.current = to
      const added = form.key === 'service' ? `A service ticket for ${name} has been added.` : `${form.title.charAt(0).toUpperCase() + form.title.slice(1)} ${name} has been added.`
      return say(form, { ...d, stage: 'saved', asking: null, saved: id ? { id, to } : undefined }, added)
    } catch (e) {
      if (e instanceof ApiError && e.status === 422 && e.details?.fieldErrors) {
        const [field, errs] = Object.entries(e.details.fieldErrors)[0] || []
        const f = form.fields.find((x) => x.name === field)
        if (f) {
          const values = { ...d.values }
          delete values[f.name]
          return say(form, { ...d, values, asking: f.name, stage: 'filling' }, `That ${f.label} doesn’t look right: ${Array.isArray(errs) ? errs[0] : errs}. ${question(form, f)}`)
        }
      }
      if (e instanceof ApiError && e.status === 409) {
        const f = form.fields.find((x) => x.name === 'phone')!
        return say(form, { ...d, asking: 'phone', stage: 'filling' }, `${e.message}. Give another ${f.label}${form.key === 'lead' ? ', say “save anyway”' : ''} or say “skip”.`)
      }
      return say(form, d, `I couldn’t save it: ${(e as Error).message || 'something went wrong'}. Say “yes” to try again, or “cancel”.`)
    }
  }

  /** One reply while a form is open. */
  function formReply(m: FormMsg, text: string) {
    const { form, draft: d } = m
    const h = hear(form, d, text)
    const asked = d.asking ? form.fields.find((f) => f.name === d.asking) : null
    if (h.kind === 'cancel') return push(say(form, { ...d, stage: 'cancelled', asking: null }, `Stopped. The ${form.title} was not saved.`))
    if (h.kind === 'skip' && asked) {
      if (asked.required) return push(say(form, d, `The ${asked.label} is needed. ${question(form, asked)}`))
      const next = advance(form, { ...d, skipped: [...d.skipped, asked.name] })
      return push(say(form, next, nextSay(form, next)))
    }
    if (h.kind === 'anyway' && form.key === 'lead') {
      const next = { ...advance(form, d), allowDuplicate: true }
      if (d.stage === 'confirm') return void formTurn(() => saveForm(m, next))
      return push(say(form, next, nextSay(form, next)))
    }
    if (h.kind === 'yes' && d.stage === 'confirm') {
      return void formTurn(async () => {
        push(say(form, { ...d, stage: 'saving' }, `Saving the ${form.title}…`))
        return saveForm(m, d)
      })
    }
    if (h.kind === 'values') return void formTurn(() => accept(form, d, h.values))
    if (d.stage === 'confirm') return push(say(form, d, `Say “yes” to save it, or tell me what to change, for example “email is …”. Say “cancel” to stop.`))
    push(say(form, d, `Sorry, I didn’t catch that. ${asked ? question(form, asked) : confirmText(form)}`))
  }

  /** "Add email" before saving: asks that detail. */
  function askField(m: FormMsg, field: string) {
    const f = m.form.fields.find((x) => x.name === field)
    if (f) push(say(m.form, { ...m.draft, asking: f.name, stage: 'filling', skipped: m.draft.skipped.filter((s) => s !== f.name) }, question(m.form, f)))
  }

  /** Only the newest form message shows the whole form; earlier turns show what Mango said. */
  const lastFormId = msgs.findLast((m) => m.from === 'bot' && m.kind === 'form')?.id ?? ''
  const lastSkillId = msgs.findLast((m) => m.from === 'bot' && m.kind === 'skill')?.id ?? ''
  /** The newest form message, open but no longer the last message (another question came between). */
  const paused = (() => {
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]
      if (m.from === 'bot' && m.kind === 'form') return open(m) && i !== msgs.length - 1 ? m : null
    }
    return null
  })()

  // ---- Business skills: answers, and actions done only after yes (POST /assist/run) ----
  /** The password typed again for a money action: the server's token, good for a few minutes. */
  const stepUp = useRef<{ token: string; until: number } | null>(null)
  const freshStepUp = () => (stepUp.current && stepUp.current.until > Date.now() + 5000 ? stepUp.current.token : undefined)
  const setSkill = (id: string, change: Partial<SkillMsg>) => setMsgs((xs) => xs.map((m) => (m.id === id && m.from === 'bot' && m.kind === 'skill' ? { ...m, ...change } : m)))

  /** What the person said or typed that led to the skill: the reason in Mango's action log. */
  const saidFor = useRef('')
  /** Runs a skill; with `from` (the proposal said yes to) it is done. A page it opens opens after the answer is kept. */
  async function runSkill(skill: SkillId, args: Record<string, unknown>, from?: SkillMsg) {
    setBusyText(from ? 'Doing it…' : 'Looking it up…')
    setBusy(true)
    const said = saidFor.current.slice(0, 600) || undefined
    try {
      const token = from ? freshStepUp() : undefined
      const a = await post<SkillAnswer>('/assist/run', { skill, args, lang: langNow(), ...(said ? { said } : {}), ...(from ? { confirm: true, ...(token ? { stepUp: token } : {}) } : {}) })
      if (from) {
        setSkill(from.id, { stage: 'done', error: undefined })
        // Whatever it changed shows fresh on the pages.
        void qc.invalidateQueries()
      }
      if (a.open) openAfter.current = a.open
      push(bot({ from: 'bot', kind: 'skill', answer: a, args, stage: from ? 'done' : a.proposal ? 'proposal' : 'answer' }))
    } catch (e) {
      const err = e as ApiError
      if (from) setSkill(from.id, { stage: 'proposal', error: err.code === 'STEP_UP_REQUIRED' ? 'Type your password to confirm this.' : undefined })
      if (err.code === 'STEP_UP_REQUIRED') stepUp.current = null
      // Above the company's level for Mango, but the person may do it on the page: offer an approval.
      else if (err.code === 'MANGO_LEVEL' && err.details?.canAsk) push(bot({ from: 'bot', kind: 'text', text: `${err.message} I can ask someone who may approve it.`, approve: { skill, args, said } }))
      else push(bot({ from: 'bot', kind: 'text', text: err.message || 'Something went wrong. Try again.' }))
    } finally {
      setBusy(false)
    }
  }

  /** "Ask for approval": Mango works the action out (which customer, which invoice) and files it. */
  async function askApproval(a: ApproveAsk) {
    setBusyText('Asking for approval…')
    setBusy(true)
    try {
      const r = await post<{ filed: boolean; created?: boolean; answer?: SkillAnswer; request?: { title: string; say: string | null; stats: SkillAnswer['stats'] } }>('/assist/approvals', { skill: a.skill, args: a.args, lang: langNow(), ...(a.said ? { said: a.said } : {}) })
      if (!r.filed && r.answer) {
        // Mango needs to know which one first: picking files the request.
        push(bot({ from: 'bot', kind: 'skill', answer: r.answer, args: a.args, stage: 'answer', viaApproval: true }))
        return
      }
      const q = r.request!
      void qc.invalidateQueries({ queryKey: ['mango'] })
      push(bot({
        from: 'bot',
        kind: 'skill',
        args: a.args,
        stage: 'answer',
        answer: {
          skill: a.skill, agent: '', level: 0, title: `${q.title}: sent for approval`, stats: q.stats,
          say: r.created ? 'I’ve asked for approval. Nothing changes until someone allowed to approve it says yes; you’ll get a notification.' : 'This is already waiting for approval. You’ll get a notification when it’s decided.',
          more: { label: 'Open approvals', to: '/mango?tab=approvals' },
        },
      }))
    } catch (e) {
      push(bot({ from: 'bot', kind: 'text', text: (e as Error).message || 'Something went wrong. Try again.' }))
    } finally {
      setBusy(false)
    }
  }

  /** Yes to a proposal. A money action also needs the password, typed in its card (never said aloud). */
  function confirmSkill(m: SkillMsg) {
    const p = m.answer.proposal
    if (!p) return
    if (p.needs === 'password' && !freshStepUp()) return push(bot({ from: 'bot', kind: 'text', text: 'This changes money records, so please type your password in the box above to confirm. I can’t take a password by voice.' }))
    setSkill(m.id, { stage: 'working', error: undefined })
    void runSkill(m.answer.skill, p.args, m)
  }
  async function confirmWithPassword(m: SkillMsg, password: string) {
    setSkill(m.id, { stage: 'working', error: undefined })
    try {
      const r = await post<{ token: string; until: string }>('/assist/step-up', { password })
      stepUp.current = { token: r.token, until: Date.parse(r.until) }
    } catch (e) {
      return setSkill(m.id, { stage: 'proposal', error: (e as Error).message || 'That password is not right.' })
    }
    await runSkill(m.answer.skill, m.answer.proposal!.args, m)
  }
  function cancelSkill(m: SkillMsg) {
    setSkill(m.id, { stage: 'cancelled', error: undefined })
    push(bot({ from: 'bot', kind: 'text', text: 'Okay, I didn’t do it. Nothing was changed.' }))
    // The "no" is kept in Mango's action log; nothing else happens.
    void post('/assist/decline', { skill: m.answer.skill, title: m.answer.title.slice(0, 200), ...(saidFor.current ? { said: saidFor.current.slice(0, 600) } : {}) }).catch(() => undefined)
  }

  async function summary(period: Period) {
    setBusyText('Adding up your numbers…')
    setBusy(true)
    try {
      const data = await get<Summary>(`/assist/summary?period=${period}`)
      push(bot({ from: 'bot', kind: 'summary', data, at: nowText() }))
    } catch (e) {
      push(bot({ from: 'bot', kind: 'error', text: (e as Error).message || 'Something went wrong.', period }))
    } finally {
      setBusy(false)
    }
  }

  function notConnected() {
    if (mine.some((a) => a.id === 'inventory-connect')) push(bot({ from: 'bot', kind: 'text', text: 'The inventory software isn’t connected yet, so there are no figures to show. Here’s how to connect it:' }), bot({ from: 'bot', kind: 'article', article: 'inventory-connect' }))
    else push(bot({ from: 'bot', kind: 'text', text: 'The inventory software isn’t connected yet, so there are no figures to show. Ask the Super Admin to connect it on the Inventory Sales page.' }))
  }

  /** Inventory Sales figures, read from the inventory software like the page reads them. */
  async function inventoryFigures() {
    setBusyText('Reading the inventory software…')
    setBusy(true)
    try {
      const conn = await get<Connection>('/warehouse/connection')
      if (!conn.connected) return notConnected()
      const today = ymd()
      const dispatched = (from: string) => get<Dispatches>(`/warehouse/dispatches${qs({ limit: 1, from, to: today })}`).then((d) => d.totals)
      const [stock, day, month] = await Promise.all([get<Stock>('/warehouse/stock'), dispatched(today), dispatched(`${today.slice(0, 8)}01`)])
      const v = stock.view
      const top = v.id === 'all' && 'stock' in v ? v.groups.filter((g) => !g.general && g.stock > 0).slice(0, 3).map((g) => ({ name: g.name, stock: g.stock })) : []
      const figures: InventoryFigures = {
        demo: Boolean(conn.demo),
        stock: { total: 'stock' in v ? v.stock : 0, products: 'products' in v ? v.products : 0, top },
        today: day,
        month,
      }
      push(bot({ from: 'bot', kind: 'inventory', data: figures, at: nowText() }))
    } catch (e) {
      push(bot({ from: 'bot', kind: 'text', text: `I couldn’t read the inventory software: ${(e as Error).message || 'something went wrong'}` }))
    } finally {
      setBusy(false)
    }
  }

  /**
   * One store's sales report, or the products moving fastest there (with no store, across the whole
   * company), from the inventory software. `q`: the question typed, answered as usual when no store
   * has the name in it ("sales target").
   */
  async function storeSales({ name, focus, period }: StoreAsk, q?: string) {
    setBusyText(focus === 'fast' ? 'Finding what sells most…' : 'Reading the store sales…')
    setBusy(true)
    try {
      const conn = await get<Connection>('/warehouse/connection')
      if (!conn.connected) return notConnected()
      const data = await get<StoreSales>(`/warehouse/store-sales${qs({ store: name, ...periodRange(period) })}`)
      if (data.found) return push(bot({ from: 'bot', kind: 'store', data, focus, period, demo: Boolean(conn.demo), at: nowText() }))
      const several = !!data.choices?.length
      const other = q ? reply(q, mine, { stores: false }) : null
      const meant = other?.kind === 'answer' ? other.article.id : null
      const text = several
        ? `More than one store or warehouse matches “${data.store}”. Which one do you mean?`
        : `${meant ? `If you meant a store or warehouse called “${data.store}”, there is none in the inventory software.` : `I couldn’t find a store or warehouse called “${data.store}” in the inventory software.`}${data.known.length ? ' These are the ones it has:' : ''}`
      push(...(meant ? [bot({ from: 'bot', kind: 'article', article: meant })] : []), bot({ from: 'bot', kind: 'stores', text, names: (several ? data.choices! : data.known).slice(0, 8), focus, period }))
    } catch (e) {
      push(bot({ from: 'bot', kind: 'text', text: `I couldn’t read the store sales: ${(e as Error).message || 'something went wrong'}` }))
    } finally {
      setBusy(false)
    }
  }

  /** One unit's warranty, checked in the inventory software by its serial number or barcode. */
  async function warrantyOf(code: string) {
    setBusyText('Checking the warranty…')
    setBusy(true)
    try {
      const data = await get<WarrantyCheck>(`/warehouse/warranty${qs({ code })}`)
      push(bot({ from: 'bot', kind: 'warranty', data }))
    } catch (e) {
      push(bot({ from: 'bot', kind: 'text', text: `I couldn’t check the warranty: ${(e as Error).message || 'something went wrong'}` }))
    } finally {
      setBusy(false)
    }
  }

  /** MangoFlo Guide: questions about this person's own day, answered from today's plan. */
  async function guide(intent: GuideIntent, q: string) {
    if (intent === 'page') {
      const here = mine.filter((a) => { const p = a.to.split('?')[0]; return pathname === p || pathname.startsWith(`${p}/`) })
      const flows = flowsOnPage(pathname).map((f) => f.id)
      if (here.length) push(bot({ from: 'bot', kind: 'article', article: here[0].id }))
      if (!here.length || flows.length) push(bot({ from: 'bot', kind: 'guide', intent, answer: { text: here.length ? 'I can also walk you through this page:' : 'I have no guide for this page yet.', flows: flows.length ? flows : undefined } }))
      return
    }
    setBusyText('Checking your plan…')
    setBusy(true)
    try {
      const g = await qc.fetchQuery({ queryKey: ['guide', 'today'], queryFn: () => get<GuideToday>('/guide/today'), staleTime: 10_000 })
      const a = answerFrom(intent, g, q)
      push(bot({ from: 'bot', kind: 'guide', intent, answer: a }))
      if (a.start && useTour.getState().start(a.start.flow, { to: a.start.to, step: a.start.step })) onNavigate()
      // In voice mode the answer is said anyway (saying this too would cut it off).
      if (!talkOn.current && intent === 'next' && g.prefs.voice && g.next && g.next.priority !== 'upcoming') {
        const lang = effectiveLang(g.prefs.lang)
        speak(sayItem(g.next, lang), lang)
      }
    } catch (e) {
      push(bot({ from: 'bot', kind: 'text', text: `I couldn’t load your plan: ${(e as Error).message || 'something went wrong'}.` }))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Questions MangoFlo's own rules and articles cannot answer go to the company's AI (when one is set
   * up), which answers with Mango's skills as its tools: the cards it read show first, its answer
   * after them, and anything it proposes last, so "yes" (or the card's button) confirms it as usual.
   */
  const chatId = useRef<string | null>(null)
  const chatAbort = useRef<AbortController | null>(null)
  useEffect(() => () => chatAbort.current?.abort(), [])
  async function fromAi(q: string) {
    setBusyText('Thinking it over…')
    setBusy(true)
    saidFor.current = q
    const page = /^\/[A-Za-z0-9/_?=&%.-]*$/.test(pathname) ? pathname : undefined
    const ctrl = new AbortController()
    chatAbort.current = ctrl
    let liveId: string | null = null
    let live = ''
    const later: Msg[] = []
    const dropLive = () => {
      const id = liveId
      if (id) setMsgs((xs) => xs.filter((m) => m.id !== id))
      liveId = null
      live = ''
    }
    const setLive = (text: string, extra: { sources?: ChatSource[]; refused?: boolean } = {}) => {
      const id = liveId
      if (!id) {
        const m = bot({ from: 'bot', kind: 'chat', text, ...extra })
        liveId = m.id
        return push(m)
      }
      setMsgs((xs) => xs.map((m) => (m.id === id && m.from === 'bot' && m.kind === 'chat' ? { ...m, text, ...extra } : m)))
    }
    try {
      const res = await stream('/assist/chat', { message: q.slice(0, 600), lang: langNow(), ...(chatId.current ? { conversationId: chatId.current } : {}), ...(page ? { page } : {}) }, ctrl.signal)
      for await (const { event, data } of events(res)) {
        if (event === 'start') chatId.current = (data as { conversationId: string }).conversationId
        else if (event === 'status') {
          const d = data as { text: string; clear?: boolean }
          // A sentence before it looked something up gives way to the answer.
          if (d.clear) dropLive()
          setBusyText(`Checking: ${skillLabel(d.text)}…`)
        } else if (event === 'text') {
          live += (data as { delta: string }).delta
          setLive(live)
        } else if (event === 'card') {
          const card = (data as { card: SkillAnswer }).card
          // A page is not opened by itself from a chat: the card has a link to it.
          const a: SkillAnswer = card.open && !card.more ? { ...card, open: undefined, more: { label: 'Open it', to: card.open } } : card
          const m = bot({ from: 'bot', kind: 'skill', answer: a, args: {}, stage: a.proposal ? 'proposal' : 'answer' })
          if (a.proposal || a.choices?.length) later.push(m)
          else push(m)
        } else if (event === 'done') {
          const d = data as ChatDone
          setLive(d.text, { sources: d.sources, refused: d.refused })
          if (later.length) push(...later)
        } else if (event === 'error') {
          dropLive()
          push(bot({ from: 'bot', kind: 'text', text: (data as { message: string }).message || 'The AI did not answer. Try again in a minute.' }))
        }
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      dropLive()
      if (e instanceof ApiError && e.status === 503) {
        void qc.invalidateQueries({ queryKey: ['guide', 'ai'] })
        push(bot({ from: 'bot', kind: 'none' }))
      } else {
        if (e instanceof ApiError && e.status === 404) chatId.current = null
        push(bot({ from: 'bot', kind: 'text', text: (e as Error).message || 'The AI did not answer. Try again in a minute.' }))
      }
    } finally {
      if (chatAbort.current === ctrl) chatAbort.current = null
      setBusy(false)
    }
  }

  /** A question asked before Mango knew this person's skills (just after signing in): answered once it does. */
  const heldSaid = useRef<string | null>(null)
  function answer(said: string) {
    // Without the skill list a business question ("show all pending enquiries") would be taken for
    // a plan or how-to question: wait for it (or for it to fail, then answer without skills).
    if (!mangoInfo.data && !mangoInfo.isError) {
      heldSaid.current = said
      setBusyText('One moment…')
      setBusy(true)
      return
    }
    const q = unwake(said)
    spokenLang.current = sentenceLang(q, langNow())
    // A form being filled in takes the reply ("Sample Traders", "skip", "yes, save it").
    const last = msgs[msgs.length - 1]
    if (open(last)) return formReply(last, q)
    // A proposal waiting: "yes" does it, "no" leaves it.
    if (waiting(last)) {
      const w = normalise(q)
      if (YES.test(w) || (/^(yes|ok|okay|haan|sari)\b/.test(w) && w.split(' ').length <= 4)) return confirmSkill(last)
      if (NO.test(w)) return cancelSkill(last)
    }
    // Business questions and actions ("who is absent today?", "assign this ticket to a technician").
    const ask = skillIntent(q, mySkills, pathname)
    if (ask && !('missing' in ask)) saidFor.current = q
    // An action Mango may not do by itself here: how to do it on the page, and an offer to ask for approval.
    if (ask && !('missing' in ask) && askOnly.has(ask.skill)) {
      const offer: ApproveAsk = { skill: ask.skill, args: ask.args, said: q }
      const r = reply(q, mine)
      if (r.kind === 'answer') return push(bot({ from: 'bot', kind: 'article', article: r.article.id, approve: offer }))
      return push(bot({ from: 'bot', kind: 'text', text: 'Your company doesn’t let Mango do this by itself (Settings → Mango AI). I can ask someone who may approve it.', approve: offer }))
    }
    if (ask) return 'missing' in ask ? push(bot({ from: 'bot', kind: 'text', text: missingText[ask.missing] })) : void runSkill(ask.skill, ask.args)
    const intent = guideIntent(q)
    if (intent) return void guide(intent, q)
    const r = reply(q, mine)
    if (r.kind === 'create') return startForm(r.form, q)
    if (r.kind === 'summary') return void summary(r.period)
    if (r.kind === 'inventory') return void inventoryFigures()
    if (r.kind === 'warranty') return void warrantyOf(r.code)
    if (r.kind === 'store') return void storeSales({ name: r.store, focus: r.focus, period: r.period }, q)
    if (r.kind === 'answer') return push(bot({ from: 'bot', kind: 'article', article: r.article.id }))
    if (r.kind === 'suggest') return push(bot({ from: 'bot', kind: 'suggest', articles: r.articles.map((a) => a.id) }))
    if (r.kind === 'hello') return push(bot({ from: 'bot', kind: 'text', text: `Hi ${firstName}! What would you like to do?` }))
    if (r.kind === 'thanks') return push(bot({ from: 'bot', kind: 'text', text: 'You’re welcome! Anything else?' }))
    if (aiOn && q.trim().length >= 2) return void fromAi(q)
    push(bot({ from: 'bot', kind: 'none' }))
  }

  /** In voice mode, typing or tapping a suggestion ends the listening turn: its reply is said next. */
  const interrupted = useRef(false)
  function stopTurn() {
    if (!talkOn.current) return
    // What Mango was saying gives way too; the new reply is said when it comes.
    spoken.current = 'interrupted'
    stopSpeaking()
    setSpeakingNow(false)
    if (!hearing) return
    interrupted.current = true
    stopListening.current()
  }

  function send(e?: FormEvent) {
    e?.preventDefault()
    const q = text.trim()
    if (!q || busy) return
    stopTurn()
    setText('')
    push({ id: newId(), from: 'me', text: q })
    answer(q)
  }

  function pick(c: Chip) {
    if (busy) return
    stopTurn()
    // The chip disappears with the new answer: keep focus in the panel.
    focusIn()
    push({ id: newId(), from: 'me', text: c.label })
    if (c.ask) answer(c.ask)
    else if (c.flow) {
      const f = flowById(c.flow)
      push(bot({ from: 'bot', kind: 'guide', intent: 'guide', answer: { text: `Starting **${f?.title}**: ${f?.outcome} Follow the highlighted steps.` } }))
      if (useTour.getState().start(c.flow)) onNavigate()
    } else if (c.figures) void inventoryFigures()
    else if (c.store) void storeSales(c.store)
    else if (c.approve) void askApproval({ ...c.approve, said: c.approve.said ?? (saidFor.current || undefined) })
    else if (c.run) void runSkill(c.run.skill, c.run.args)
    else if (c.confirm && waiting(msgs[msgs.length - 1])) confirmSkill(msgs[msgs.length - 1] as SkillMsg)
    else if (c.stopSkill && waiting(msgs[msgs.length - 1])) cancelSkill(msgs[msgs.length - 1] as SkillMsg)
    else if (c.pickValue && open(msgs[msgs.length - 1])) {
      const m = msgs[msgs.length - 1] as FormMsg
      const v = c.pickValue
      void formTurn(() => accept(m.form, m.draft, { [v.field]: v.value }))
    } else if (c.field && open(msgs[msgs.length - 1])) askField(msgs[msgs.length - 1] as FormMsg, c.field)
    else if (c.resume && paused) push(say(paused.form, paused.draft, `Going on with the new ${paused.form.title}. ${nextSay(paused.form, paused.draft)}`))
    else if (c.summary) void summary(c.summary)
    else if (c.article) push(bot({ from: 'bot', kind: 'article', article: c.article }))
    else if (c.topics) push(bot({ from: 'bot', kind: 'topics' }))
  }

  /** Ask by voice (in the guide's language); what is heard is sent like a typed question. */
  function toggleMic() {
    if (hearing) return stopListening.current()
    setHeardError('')
    setHearing(true)
    stopListening.current = listen(langNow(), {
      text: (t, final) => {
        setText(t)
        if (final && t.trim()) {
          setText('')
          push({ id: newId(), from: 'me', text: t.trim() })
          answer(t.trim())
        }
      },
      error: setHeardError,
      end: () => setHearing(false),
    })
  }
  useEffect(() => () => stopListening.current(), [])

  // ---- Voice mode: Mango says each answer aloud, then listens for the next ----
  const [speakingNow, setSpeakingNow] = useState(false)
  /** What Mango says aloud for a message: its words, or one line for a card (the card is on screen). */
  function spokenText(m: Bot): string {
    switch (m.kind) {
      case 'hello':
        return `Hi ${firstName}! I’m Mango. How can I help?`
      case 'text':
      case 'stores':
        return m.text
      case 'none':
        return 'I don’t know that one yet. Try other words.'
      case 'topics':
        return 'Here is everything I can help you with. Pick a topic on the screen.'
      case 'suggest':
        return `Did you mean ${m.articles.map((id) => byId.get(id)?.title).filter(Boolean).slice(0, 3).join(', or ')}?`
      case 'article': {
        const a = byId.get(m.article)
        return a ? `${a.title}. The steps are on your screen.` : 'Here is the guide.'
      }
      case 'form':
        return m.say.replace(/[“”]/g, '')
      case 'skill':
        return m.answer.say.replace(/[“”]/g, '')
      case 'summary':
        return `Here is your summary for ${m.data.period === 'month' ? 'this month' : 'today'}. It is on your screen.`
      case 'inventory':
        return 'Here are the Inventory Sales figures. They are on your screen.'
      case 'warranty':
        return m.data.found ? `${[m.data.product.brand, m.data.product.model].filter(Boolean).join(' ') || 'This unit'}: ${WARRANTY_STATE[m.data.warranty.state].label}.` : 'That serial number was not found in the inventory software.'
      case 'store': {
        const d = m.data
        const where = d.store ? `At ${d.store.name}` : 'Across all warehouses'
        if (m.focus === 'fast') return d.top.length ? `${where}, the products moving fastest are ${d.top.slice(0, 3).map((p) => `${[p.brand, p.model].filter(Boolean).join(' ')}, ${p.units} units`).join('; ')}.` : `${where}, no sales are recorded yet.`
        return `${where}: ${d.sales.entries ? `${d.sales.units} units sold, worth ${inr(d.sales.value)}` : 'no sales in this period'}. The details are on your screen.`
      }
      case 'error':
        return `I couldn’t load the summary. ${m.text}`
      case 'guide':
      case 'ai':
        return plainText(m.answer.text)
      case 'chat':
        return plainText(m.text)
    }
  }
  /** Tamil or Hindi words are said in that language when this device has the voice. */
  const langOf = (t: string): GuideLang => effectiveLang(/[\u0B80-\u0BFF]/.test(t) ? 'ta' : /[\u0900-\u097F]/.test(t) ? 'hi' : 'en')

  function endTalk(note?: string) {
    talkOn.current = false
    recording.current?.cancel()
    recording.current = null
    stopListening.current()
    stopSpeaking()
    setTalk(false)
    setHearing(false)
    setSpeakingNow(false)
    setText('')
    if (note) push(bot({ from: 'bot', kind: 'text', text: note }))
  }

  /** Voice lock: the sound of each turn, for its voice print; when the last turn was matched; refusals in a row. */
  const recording = useRef<Awaited<ReturnType<typeof startRecording>> | null>(null)
  const lastMatched = useRef(0)
  const refusals = useRef(0)
  /**
   * With the voice lock on, what was said is answered only if it sounds like the owner (their voice
   * profile, compared on the server). A short reply ("yes", "skip") has too little sound to compare:
   * it counts only right after a matched sentence. Not a security check: money still needs the password.
   */
  async function sounds(q: string, rec: typeof recording.current): Promise<boolean | 'unavailable'> {
    if (!rec) return 'unavailable'
    const pcm = await rec.stop()
    const print = pcm ? voicePrint(pcm.samples, pcm.rate) : null
    if (!print) return Date.now() - lastMatched.current < 45_000 && q.split(/\s+/).length <= 4
    const r = await post<{ match: boolean }>('/assist/voice/check', { print }).catch(() => ({ match: false }))
    if (r.match) lastMatched.current = Date.now()
    return r.match
  }

  /** One turn of listening; what is heard is answered like a typed question. */
  function listenTurn() {
    let heard = ''
    let failed: { msg: string; code?: string } | null = null
    // With the voice lock, the sound of this turn is recorded too (null: this device cannot record).
    const recP: Promise<typeof recording.current> = voiceLock && canRecord() ? startRecording().catch(() => null) : Promise.resolve(null)
    void recP.then((r) => {
      if (r) recording.current = r
    })
    const drop = () => void recP.then((r) => r?.cancel())
    setHearing(true)
    stopListening.current = listen(langNow(), {
      text: (t, final) => {
        setText(t)
        if (final) heard = t
      },
      error: (msg, code) => {
        failed = { msg, code }
      },
      end: () => {
        setHearing(false)
        setText('')
        // Typed or tapped meanwhile: that answer is said, then Mango listens again.
        if (interrupted.current) {
          drop()
          return void (interrupted.current = false)
        }
        if (!talkOn.current) return drop()
        const q = heard.trim()
        if (!q) {
          drop()
          const f = failed as { msg: string; code?: string } | null
          misses.current += 1
          if (f && f.code !== 'no-speech') return endTalk(`Voice mode stopped: ${f.msg}`)
          if (misses.current >= 2) return endTalk('I’ve stopped listening. Tap the voice button to talk again.')
          return listenTurn()
        }
        misses.current = 0
        const w = normalise(unwake(q))
        const go = () => {
          push({ id: newId(), from: 'me', text: q })
          // "Stop" while a form is open stops the form; otherwise it ends voice mode.
          if (ENOUGH.test(w) || (/^(stop|stop it|enough)$/.test(w) && !open(msgs[msgs.length - 1]))) return endTalk('Okay, I’ve stopped listening.')
          answer(q)
        }
        if (!voiceLock) return go()
        // "Stop" always works, whoever says it.
        if (ENOUGH.test(w)) {
          drop()
          return go()
        }
        recording.current = null
        void recP.then((rec) => sounds(q, rec)).then((ok) => {
          if (!talkOn.current) return
          if (ok === 'unavailable') return endTalk('Your voice lock is on, but I can’t record on this device to check your voice, so voice mode is off. Type instead, or turn the lock off in Profile → Mango voice.')
          if (ok) {
            refusals.current = 0
            return go()
          }
          refusals.current += 1
          push({ id: newId(), from: 'me', text: q })
          if (refusals.current >= 3) return endTalk('Voice mode stopped: that didn’t sound like you three times. Type instead, or set up your voice again in Profile → Mango voice.')
          push(bot({ from: 'bot', kind: 'text', text: `That didn’t sound like you, ${firstName}, so I didn’t act on it. In voice mode I answer only your voice. Please say it again.` }))
        })
      },
    })
  }

  /** Starts voice mode; `first`: what was said after "Hey Mango" (answered at once, unless the voice lock must check it first). */
  function startTalk(first?: string) {
    if (!canListen()) return setHeardError('This browser cannot listen. Chrome or Edge can, or type your question.')
    stopListening.current()
    setHeardError('')
    misses.current = 0
    refusals.current = 0
    mute.current = false
    talkOn.current = true
    setTalk(true)
    if (first && !voiceLock) {
      spoken.current = ''
      push({ id: newId(), from: 'me', text: first })
      return answer(first)
    }
    const last = msgs[msgs.length - 1]
    // A form being filled in: its question again. Started again right after the greeting: that
    // greeting again, not a second one. Otherwise a greeting.
    if (open(last) || (last?.from === 'bot' && last.kind === 'text' && last.greet)) {
      spoken.current = ''
      return
    }
    spoken.current = last?.id || ''
    const h = Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }))
    push(bot({ from: 'bot', kind: 'text', greet: true, text: `${h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'}, ${firstName}. How can I help you?` }))
  }

  // Each new answer is said aloud, then Mango listens again.
  useEffect(() => {
    if (!talk || busy || hearing) return
    const m = msgs[msgs.length - 1]
    if (!m || m.from !== 'bot' || m.id === spoken.current) return
    spoken.current = m.id
    // Only the turn still current listens (typing meanwhile starts a new one).
    const still = () => talkOn.current && spoken.current === m.id
    // This browser could not speak: the answer is on screen, so listen at once.
    if (mute.current) return void Promise.resolve().then(() => still() && listenTurn())
    const words = spokenText(m)
    // speak() ends each sentence itself, even when the browser never says it has; this is only a safety net.
    const most = new Promise<'done'>((r) => setTimeout(() => r('done'), 8000 + words.split(/\s+/).length * 900))
    void Promise.race([speak(words, langOf(words), setSpeakingNow), most]).then((said) => {
      if (!still()) return
      stopSpeaking()
      setSpeakingNow(false)
      // Nothing came out (no speech voice, or the browser's speech is broken): say so once, then go on listening.
      if (said === 'failed' && !mute.current) {
        mute.current = true
        return push(bot({ from: 'bot', kind: 'text', text: 'I can’t speak out loud in this browser right now, so my answers will show here. I’m still listening: go ahead and talk. (Check that the sound is on, or try Chrome or Edge.)' }))
      }
      listenTurn()
    })
    // Runs again only when the conversation or what Mango is doing changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [talk, busy, hearing, msgs])

  // The orb shows voice mode (and minimising keeps it going); "Hey Mango" heard while closed starts it.
  useEffect(() => setTalking(talk), [talk, setTalking])
  useEffect(() => () => {
    setTalking(false)
    setMinimized(false)
  }, [setTalking, setMinimized])
  const wakeSeen = useRef(0)
  useEffect(() => {
    // Each "Hey Mango" starts voice mode once (in development React runs this twice on opening).
    if (!wake || wake.at === wakeSeen.current) return
    wakeSeen.current = wake.at
    setWake(null)
    if (Date.now() - wake.at > 15_000 || talkOn.current) return
    startTalk(wake.text || undefined)
    // Only a new "Hey Mango" starts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wake])

  useEffect(() => {
    if (!heldSaid.current || (!mangoInfo.data && !mangoInfo.isError)) return
    const said = heldSaid.current
    heldSaid.current = null
    setBusy(false)
    answer(said)
    // Only the skill list arriving (or failing) answers the held question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mangoInfo.data, mangoInfo.isError])

  // A question asked from outside the panel (the briefing's notification), answered once the panel is up.
  useEffect(() => {
    if (!pendingAsk) return
    const t = setTimeout(() => {
      setAsk(null)
      push({ id: newId(), from: 'me', text: 'Business summary' })
      answer(pendingAsk)
    }, 0)
    return () => clearTimeout(t)
    // Only a new question asked from outside runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAsk])

  // Voice mode ends when the tab is hidden, and when the panel closes (signing out closes it).
  useEffect(() => {
    if (!talk) return
    const hidden = () => document.visibilityState === 'hidden' && endTalk('I stopped listening because MangoFlo went to the background.')
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  })
  useEffect(
    () => () => {
      talkOn.current = false
      recording.current?.cancel()
      stopSpeaking()
    },
    [],
  )

  const clear = () => {
    chatAbort.current?.abort()
    chatId.current = null
    setMsgs([{ id: newId(), from: 'bot', kind: 'hello' }])
    focusIn()
  }

  // Esc closes from inside the panel, or when focus is nowhere in particular (a clicked chip or link
  // went away). Other dialogs keep their own Esc: focus is inside them then.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || useMango.getState().minimized) return
      const a = document.activeElement
      if (!a || a === document.body || root.current?.contains(a)) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // ---- quick-reply chips under the latest bot message ----
  const articleChip = (id: string): Chip | null => {
    const a = byId.get(id)
    return a && can(profile, a.access) ? { label: a.title, article: a.id } : null
  }
  const summaryChips: Chip[] = [
    { label: 'Today summary', summary: 'today' },
    { label: 'This month summary', summary: 'month' },
  ]
  const guideChips: Chip[] = [
    { label: 'What’s next?', ask: 'what next' },
    { label: 'What’s pending?', ask: 'what is pending' },
    { label: 'Overdue', ask: 'overdue' },
    { label: 'Today’s schedule', ask: 'my schedule' },
    { label: 'Done today', ask: 'done today' },
  ]
  const flowChip = (id: string): Chip | null => { const f = flowById(id); return f ? { label: f.title, flow: f.id } : null }
  /** Inventory Sales figures, for those who may open Inventory Sales. */
  const figuresChips: Chip[] = mine.some((a) => a.id === INVENTORY_ARTICLE) ? [{ label: 'Inventory Sales summary', figures: true }] : []
  const chips = (...ids: string[]) => ids.map(articleChip).filter((c): c is Chip => !!c)
  const resumeChips: Chip[] = paused ? [{ label: `Go on with the new ${paused.form.title}`, resume: true }] : []
  /** A few business answers this person may ask for. */
  const skillChips = (except = ''): Chip[] =>
    (
      [
        ['exec.summary', 'Business summary', 'give me the business summary'],
        ['exec.insights', 'What needs attention?', 'what needs my attention'],
        ['leads.pending', 'Pending enquiries', 'show all pending enquiries'],
        ['finance.outstanding', 'Outstanding payments', 'show all outstanding payments'],
        ['hr.absent', 'Who is absent today?', 'who is absent today'],
      ] as const
    )
      .filter(([id]) => id !== except && mySkills.has(id))
      .slice(0, 3)
      .map(([, label, ask]) => ({ label, ask }))
  const startChips = (): Chip[] => [...resumeChips, guideChips[0], ...skillChips().slice(0, 2), { label: 'Guide me', ask: 'guide me' }, ...summaryChips, ...figuresChips, ...START_TOPICS.map(articleChip).filter((c): c is Chip => !!c).slice(0, 7), { label: 'All topics', topics: true }]
  function chipsFor(m: Bot): Chip[] {
    switch (m.kind) {
      case 'skill': {
        const a = m.answer
        // While an approval request is worked out, picking one files it; otherwise it runs the skill.
        const choose: Chip[] = (a.choices || []).slice(0, 6).map((c) => (m.viaApproval ? { label: c.label, approve: { skill: a.skill, args: c.args } } : { label: c.label, run: { skill: a.skill, args: c.args } }))
        if (m.stage === 'working') return []
        if (m.stage === 'proposal' && a.proposal) {
          const yes: Chip[] = a.proposal.needs === 'confirm' ? [{ label: `Yes, ${a.proposal.action.toLowerCase()}`, confirm: true }] : []
          return [...yes, ...choose, { label: 'Cancel', stopSkill: true }]
        }
        if (choose.length) return [...choose, { label: 'All topics', topics: true }]
        return [...skillChips(a.skill), { label: 'All topics', topics: true }]
      }
      case 'form': {
        const d = m.draft
        const cancel: Chip = { label: 'Cancel', ask: 'cancel' }
        if (m.choices?.length && d.stage === 'filling' && d.asking) {
          const field = d.asking
          return [...m.choices.map((c) => ({ label: c.label, pickValue: { field, value: c.value } })), cancel]
        }
        if (d.stage === 'saved') return [{ label: `Add another ${m.form.title}`, ask: `add a new ${m.form.title}` }, { label: 'All topics', topics: true }]
        if (d.stage === 'cancelled') return startChips()
        if (d.stage === 'saving') return []
        const anyway: Chip[] = m.form.key === 'lead' && m.dup ? [{ label: 'Save anyway', ask: 'save anyway' }] : []
        if (d.stage === 'confirm') return [{ label: 'Yes, save it', ask: 'yes' }, ...anyway, ...extras(m.form, d).slice(0, 3).map((f) => ({ label: `Add ${f.label}`, field: f.name })), cancel]
        const asked = m.form.fields.find((f) => f.name === d.asking)
        return [...anyway, ...(asked?.options || []).map((o) => ({ label: o, ask: o })), ...(asked && !asked.required ? [{ label: 'Skip', ask: 'skip' }] : []), cancel]
      }
      case 'article': {
        const rel = (byId.get(m.article)?.related || []).map(articleChip).filter((c): c is Chip => !!c).slice(0, 3)
        const inventory = m.article.startsWith('inventory-') && m.article !== 'inventory-connect'
        const approve: Chip[] = m.approve ? [{ label: 'Ask Mango to do it (needs approval)', approve: m.approve }] : []
        return [...approve, ...(inventory ? figuresChips : []), ...rel, { label: 'All topics', topics: true }]
      }
      case 'inventory':
        return [...chips('inventory-dispatches', 'inventory-reports', WARRANTY_ARTICLE), { label: 'All topics', topics: true }]
      case 'warranty':
        return [...chips(WARRANTY_ARTICLE), ...figuresChips, { label: 'All topics', topics: true }]
      case 'store': {
        const name = m.data.store?.name || ''
        const again = (focus: StoreFocus, period: PeriodKey, label: string): Chip => ({ label, store: { name, focus, period } })
        const other: [PeriodKey, string][] = (
          [
            ['month', 'this month'],
            ['lastmonth', 'last month'],
            ['all', 'all time'],
          ] as [PeriodKey, string][]
        ).filter(([p]) => p !== m.period)
        const what = m.focus === 'fast' ? 'Moving fast' : 'Sales report'
        return [
          ...(name ? [m.focus === 'fast' ? again('sales', 'month', `Sales report for ${name}`) : again('fast', 'days30', `What’s moving fast at ${name}?`)] : []),
          ...other.slice(0, 2).map(([p, t]) => again(m.focus, p, `${what}, ${t}`)),
          ...figuresChips,
          { label: 'All topics', topics: true },
        ]
      }
      case 'stores':
        return [...m.names.map((name) => ({ label: name, store: { name, focus: m.focus, period: m.period } })), { label: 'All topics', topics: true }]
      case 'text':
        if (m.approve) return [{ label: 'Ask for approval', approve: m.approve }, { label: 'All topics', topics: true }]
        return startChips()
      case 'suggest':
        return [...m.articles.map(articleChip).filter((c): c is Chip => !!c), { label: 'All topics', topics: true }]
      case 'summary':
        return [m.data.period === 'today' ? summaryChips[1] : summaryChips[0], ...START_TOPICS.map(articleChip).filter((c): c is Chip => !!c).slice(0, 3), { label: 'All topics', topics: true }]
      case 'error':
        return [{ label: m.period === 'today' ? 'Today summary' : 'This month summary', summary: m.period }, { label: 'All topics', topics: true }]
      case 'topics':
        return [...summaryChips, ...mine.map((a) => ({ label: a.title, article: a.id }))]
      case 'guide':
        if (m.answer.flows?.length) return m.answer.flows.map(flowChip).filter((c): c is Chip => !!c)
        return [...guideChips.filter((c) => c.ask !== { next: 'what next', pending: 'what is pending', overdue: 'overdue', schedule: 'my schedule', done: 'done today' }[m.intent as string]), ...(myFlows().length ? [{ label: 'Guide me', ask: 'guide me' }] : [])]
      default:
        return startChips()
    }
  }

  const content = (m: Bot): ReactNode => {
    switch (m.kind) {
      case 'hello':
        return (
          <>
            Hi {firstName}! 👋 I’m Mango. Ask me what to do next, or how to do anything in {APP_NAME} — I understand short words and spelling mistakes too.
          </>
        )
      case 'text':
        return m.text
      case 'none':
        return <>I don’t know that one yet. Try other words, or pick a topic below.</>
      case 'topics':
        return mine.length ? <>Here’s everything I can help you with:</> : <>There are no guides for the pages you can open yet.</>
      case 'suggest':
        return <>Did you mean one of these?</>
      case 'error':
        return <>I couldn’t load the summary: {m.text}</>
      case 'summary':
        return <SummaryCard data={m.data} at={m.at} onNavigate={onNavigate} />
      case 'inventory':
        return <InventoryCard data={m.data} at={m.at} onNavigate={onNavigate} />
      case 'warranty':
        return <WarrantyCard r={m.data} onNavigate={onNavigate} />
      case 'store':
        return <StoreCard data={m.data} focus={m.focus} period={m.period} demo={m.demo} at={m.at} onNavigate={onNavigate} />
      case 'stores':
        return m.text
      case 'form':
        return <FormCard form={m.form} draft={m.draft} say={m.say} dup={m.dup} latest={m.id === lastFormId} onNavigate={onNavigate} />
      case 'skill':
        return <SkillCard a={m.answer} stage={m.stage} latest={m.id === lastSkillId} error={m.error} onPassword={(pw) => void confirmWithPassword(m, pw)} onNavigate={onNavigate} />
      case 'guide':
      case 'ai':
        return <AssistAnswer a={m.answer} onNavigate={onNavigate} />
      case 'chat':
        return <ChatAnswer text={m.text} sources={m.sources} refused={m.refused} done={!!m.sources || !!m.refused} onNavigate={onNavigate} />
      case 'article': {
        const a = byId.get(m.article)
        if (!a || !can(profile, a.access)) return <>This guide isn’t available with your current access.</>
        return <ArticleCard a={a} profile={profile} onNavigate={onNavigate} />
      }
    }
  }

  const last = msgs.length - 1
  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      ref={root}
      className={cn(
        // Frosted glass like every other floating panel: the page behind is blurred, not readable through it.
        'glass-frosted no-print fixed inset-x-0 bottom-0 z-40 flex h-[min(88dvh,720px)] flex-col overflow-hidden rounded-t-[28px] pb-[env(safe-area-inset-bottom)]',
        'md:inset-x-auto md:bottom-[84px] md:right-5 md:h-[min(640px,calc(100dvh-112px))] md:w-[400px] md:rounded-[28px] md:pb-0',
      )}
    >
      <header className="flex items-center gap-2.5 border-b border-line px-4 py-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center" aria-hidden>
          <Mascot state={hearing ? 'listening' : speakingNow ? 'speaking' : busy ? 'thinking' : 'idle'} size={36} label={false} />
        </span>
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-[16px] font-extrabold tracking-tight">
          {APP_NAME} Help
        </h2>
        {talk && (
          <button type="button" onClick={() => setMinimized(true)} className="grid h-10 w-10 place-items-center rounded-xl text-faint hover:bg-hover hover:text-fg" aria-label="Minimise (Mango keeps listening)" title="Minimise: Mango keeps listening">
            <Minus className="h-[18px] w-[18px]" />
          </button>
        )}
        <button type="button" onClick={clear} className="grid h-10 w-10 place-items-center rounded-xl text-faint hover:bg-hover hover:text-fg" aria-label="Start over" title="Start over">
          <RotateCcw className="h-[18px] w-[18px]" />
        </button>
        <button type="button" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-xl border border-line text-dim hover:bg-hover hover:text-fg" aria-label="Close help">
          <X className="h-5 w-5" />
        </button>
      </header>

      <div ref={log} role="log" aria-live="polite" aria-label="Conversation" tabIndex={-1} className="relative min-h-0 outline-none flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4">
        {msgs.map((m, i) =>
          m.from === 'me' ? (
            <div key={m.id} data-msg="me">
              <Bubble me>
                <span className="sr-only">You: </span>
                {m.text}
              </Bubble>
            </div>
          ) : (
            <div key={m.id} data-msg="bot" data-form={m.kind === 'form' ? '' : undefined} className="space-y-2.5">
              <Bubble wide={m.kind === 'article' || m.kind === 'summary' || m.kind === 'inventory' || m.kind === 'warranty' || m.kind === 'store' || (m.kind === 'form' && m.id === lastFormId) || (m.kind === 'skill' && !!(m.answer.stats?.length || m.answer.rows?.length)) || (m.kind === 'guide' && !!(m.answer.items?.length || m.answer.done?.length))}>{content(m)}</Bubble>
              {i === last && !busy && (
                <div className="flex flex-wrap gap-2" role="group" aria-label="Suggestions">
                  {chipsFor(m).map((c) => (
                    <button
                      key={c.label}
                      type="button"
                      onClick={() => pick(c)}
                      className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-1.5 text-left text-[13px] font-semibold text-fg transition hover:border-accent/50 hover:text-accent"
                    >
                      {(c.summary || c.figures || c.store) && <BarChart3 className="h-4 w-4 shrink-0 text-accent" aria-hidden />}
                      {c.topics && <LayoutList className="h-4 w-4 shrink-0 text-accent" aria-hidden />}
                      {c.flow && <Compass className="h-4 w-4 shrink-0 text-accent" aria-hidden />}
                      {c.ask && <Sparkles className="h-4 w-4 shrink-0 text-accent" aria-hidden />}
                      <span className="min-w-0 break-words">{c.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ),
        )}
        {busy && (
          <Bubble>
            <span className="inline-flex items-center gap-2 text-dim">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {busyText || 'One moment…'}
            </span>
          </Bubble>
        )}
      </div>

      {heardError && <p role="status" className="border-t border-line px-4 pt-2 text-[12px] font-semibold text-warn">{heardError}</p>}
      {talk && (
        <div role="group" className="flex items-center gap-3 border-t border-line px-4 py-2" aria-label="Voice mode">
          <VoiceWave live={hearing} speaking={speakingNow} className="h-9 min-w-0 flex-1" />
          <span role="status" className="w-[78px] shrink-0 text-[12px] font-bold text-dim">
            {hearing ? 'Listening…' : speakingNow ? 'Speaking…' : 'Thinking…'}
          </span>
          <button type="button" onClick={() => endTalk()} title="Stop voice mode: Mango stops talking and listening" className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-line px-3 text-[13px] font-bold text-dim hover:bg-hover hover:text-fg">
            <Square className="h-3.5 w-3.5" aria-hidden /> Stop
          </button>
        </div>
      )}
      <form onSubmit={send} className="flex items-center gap-2 border-t border-line px-3 py-3">
        <label htmlFor={`${titleId}-q`} className="sr-only">
          Ask a question
        </label>
        <input
          id={`${titleId}-q`}
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={200}
          autoComplete="off"
          enterKeyHint="send"
          placeholder={hearing ? 'Listening…' : open(msgs[last]) ? 'Type your answer…' : 'Ask anything… e.g. what’s next?'}
          className="h-11 min-w-0 flex-1 rounded-full border border-line bg-s2 px-4 text-[14px] text-fg outline-none transition placeholder:text-faint focus:border-accent focus:bg-surface focus:ring-4 focus:ring-[var(--ring)]"
        />
        {canListen() && !talk && (
          <button
            type="button"
            onClick={toggleMic}
            aria-pressed={hearing}
            aria-label={hearing ? 'Stop listening' : 'Ask by voice'}
            title={hearing ? 'Stop listening' : 'Ask by voice'}
            className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full border border-line text-dim transition hover:bg-hover hover:text-fg', hearing && 'border-accent bg-tint text-accent')}
          >
            {hearing ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
          </button>
        )}
        {canListen() && (
          <button
            type="button"
            onClick={() => (talk ? endTalk() : startTalk())}
            aria-pressed={talk}
            aria-label={talk ? 'Stop voice mode' : 'Talk with Mango (voice mode)'}
            title={talk ? 'Stop voice mode' : 'Talk with Mango: it answers aloud and listens again'}
            className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full border border-line text-dim transition hover:bg-hover hover:text-fg', talk && 'border-accent bg-tint text-accent')}
          >
            <AudioLines className="h-5 w-5" />
          </button>
        )}
        <button
          type="submit"
          disabled={!text.trim() || busy}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-accent text-accent-fg shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_30%,transparent)] transition hover:brightness-110 disabled:opacity-50"
          aria-label="Send"
        >
          <SendHorizontal className="h-5 w-5" />
        </button>
      </form>
    </div>
  )
}
