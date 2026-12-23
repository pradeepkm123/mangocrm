import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, BarChart3, Compass, LayoutList, Loader2, Mic, MicOff, RotateCcw, SendHorizontal, Sparkles, X } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { ApiError, get, qs } from '@/lib/api'
import { APP_NAME, cn, greetName, ymd } from '@/lib/utils'
import type { Profile } from '@/lib/types'
import { ARTICLES, START_TOPICS, type Article, type HelpAccess, type Step } from './articles'
import { INVENTORY_ARTICLE, WARRANTY_ARTICLE, reply, type PeriodKey, type StoreFocus } from './match'
import { SummaryCard, type Period, type Summary } from './Summary'
import { InventoryCard, StoreCard, WarrantyCard, type InventoryFigures } from './InventoryCards'
import { periodRange } from './periods'
import type { Connection, Dispatches, Stock, StoreSales, WarrantyCheck } from '../warehouse/types'
import { Mascot } from '../guide/Mascot'
import { askAi, useAiStatus, useGuide, type GuideToday } from '../guide/data'
import { answerFrom, asItem, flowsOnPage, guideIntent, myFlows, type GuideAnswer, type GuideIntent } from '../guide/assist'
import { AssistAnswer } from '../guide/AssistAnswer'
import { canListen, listen } from '../guide/listen'
import { effectiveLang, sayItem, speak } from '../guide/voice'
import { flowById } from '../guide/tour/flows'
import { useTour } from '../guide/tour/store'

type Msg =
  | { id: string; from: 'me'; text: string }
  | { id: string; from: 'bot'; kind: 'hello' | 'none' | 'topics' }
  | { id: string; from: 'bot'; kind: 'text'; text: string }
  | { id: string; from: 'bot'; kind: 'article'; article: string }
  | { id: string; from: 'bot'; kind: 'suggest'; articles: string[] }
  | { id: string; from: 'bot'; kind: 'summary'; data: Summary; at: string }
  | { id: string; from: 'bot'; kind: 'inventory'; data: InventoryFigures; at: string }
  | { id: string; from: 'bot'; kind: 'warranty'; data: WarrantyCheck }
  | { id: string; from: 'bot'; kind: 'store'; data: Extract<StoreSales, { found: true }>; focus: StoreFocus; period: PeriodKey; demo: boolean; at: string }
  /** No store had the name typed (or several did): the stores to pick from. */
  | { id: string; from: 'bot'; kind: 'stores'; text: string; names: string[]; focus: StoreFocus; period: PeriodKey }
  | { id: string; from: 'bot'; kind: 'error'; text: string; period: Period }
  | { id: string; from: 'bot'; kind: 'guide'; intent: GuideIntent; answer: GuideAnswer }
  | { id: string; from: 'bot'; kind: 'ai'; answer: GuideAnswer }
type Bot = Extract<Msg, { from: 'bot' }>
/** Omit that keeps each member of a union apart. */
type NewBot = Bot extends infer B ? (B extends Bot ? Omit<B, 'id'> : never) : never

/**
 * `ask`: send this as a question; `flow`: start that MangoFlo Guide walkthrough; `figures`: Inventory
 * Sales figures; `store`: that store's sales or fastest-moving products (by its exact name).
 */
type StoreAsk = { name: string; focus: StoreFocus; period: PeriodKey }
type Chip = { label: string; summary?: Period; article?: string; topics?: true; ask?: string; flow?: string; figures?: true; store?: StoreAsk }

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
  const qc = useQueryClient()
  const { pathname } = useLocation()
  const prefs = useGuide().data?.prefs
  const aiOn = !!useAiStatus().data?.enabled
  const input = useRef<HTMLInputElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const titleId = useId()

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
    const fromBot = !busy && lastEl?.dataset.msg === 'bot'
    el.scrollTo({ top: fromBot && !restored.current ? Math.min(end, lastEl.offsetTop - 64) : end, behavior: restored.current ? 'auto' : 'smooth' })
    restored.current = false
  }, [msgs, busy])

  const push = (...m: Msg[]) => setMsgs((xs) => [...xs, ...m].slice(-MAX_MESSAGES))
  const bot = (m: NewBot): Msg => ({ ...m, id: newId() }) as Msg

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
      if (intent === 'next' && g.prefs.voice && g.next && g.next.priority !== 'upcoming') {
        const lang = effectiveLang(g.prefs.lang)
        speak(sayItem(g.next, lang), lang)
      }
    } catch (e) {
      push(bot({ from: 'bot', kind: 'text', text: `I couldn’t load your plan: ${(e as Error).message || 'something went wrong'}.` }))
    } finally {
      setBusy(false)
    }
  }

  /** Questions MangoFlo's own rules and articles cannot answer go to the AI, when the server has one set up. */
  async function fromAi(q: string) {
    setBusyText('Thinking it over…')
    setBusy(true)
    try {
      const page = /^\/[A-Za-z0-9/_?=&%.-]*$/.test(pathname) ? pathname : undefined
      const r = await askAi(q, page)
      push(bot({ from: 'bot', kind: 'ai', answer: { text: r.text, items: r.items.map(asItem), ai: !r.refused } }))
    } catch (e) {
      if (e instanceof ApiError && e.status === 503) {
        void qc.invalidateQueries({ queryKey: ['guide', 'ai'] })
        push(bot({ from: 'bot', kind: 'none' }))
      } else push(bot({ from: 'bot', kind: 'text', text: (e as Error).message || 'The AI did not answer. Try again in a minute.' }))
    } finally {
      setBusy(false)
    }
  }

  function answer(q: string) {
    const intent = guideIntent(q)
    if (intent) return void guide(intent, q)
    const r = reply(q, mine)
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

  function send(e?: FormEvent) {
    e?.preventDefault()
    const q = text.trim()
    if (!q || busy) return
    setText('')
    push({ id: newId(), from: 'me', text: q })
    answer(q)
  }

  function pick(c: Chip) {
    if (busy) return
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
    else if (c.summary) void summary(c.summary)
    else if (c.article) push(bot({ from: 'bot', kind: 'article', article: c.article }))
    else if (c.topics) push(bot({ from: 'bot', kind: 'topics' }))
  }

  /** Ask by voice (in the guide's language); what is heard is sent like a typed question. */
  function toggleMic() {
    if (hearing) return stopListening.current()
    setHeardError('')
    setHearing(true)
    stopListening.current = listen(prefs?.lang || 'en', {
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

  const clear = () => {
    setMsgs([{ id: newId(), from: 'bot', kind: 'hello' }])
    focusIn()
  }

  // Esc closes from inside the panel, or when focus is nowhere in particular (a clicked chip or link
  // went away). Other dialogs keep their own Esc: focus is inside them then.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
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
  const startChips = (): Chip[] => [guideChips[0], { label: 'Guide me', ask: 'guide me' }, ...summaryChips, ...figuresChips, ...START_TOPICS.map(articleChip).filter((c): c is Chip => !!c).slice(0, 7), { label: 'All topics', topics: true }]
  function chipsFor(m: Bot): Chip[] {
    switch (m.kind) {
      case 'article': {
        const rel = (byId.get(m.article)?.related || []).map(articleChip).filter((c): c is Chip => !!c).slice(0, 3)
        const inventory = m.article.startsWith('inventory-') && m.article !== 'inventory-connect'
        return [...(inventory ? figuresChips : []), ...rel, { label: 'All topics', topics: true }]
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
      case 'guide':
      case 'ai':
        return <AssistAnswer a={m.answer} onNavigate={onNavigate} />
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
          <Mascot state={hearing ? 'listening' : busy ? 'thinking' : 'idle'} size={36} label={false} />
        </span>
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-[16px] font-extrabold tracking-tight">
          {APP_NAME} Help
        </h2>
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
            <div key={m.id} data-msg="bot" className="space-y-2.5">
              <Bubble wide={m.kind === 'article' || m.kind === 'summary' || m.kind === 'inventory' || m.kind === 'warranty' || m.kind === 'store' || (m.kind === 'guide' && !!(m.answer.items?.length || m.answer.done?.length))}>{content(m)}</Bubble>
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
          placeholder={hearing ? 'Listening…' : 'Ask anything… e.g. what’s next?'}
          className="h-11 min-w-0 flex-1 rounded-full border border-line bg-s2 px-4 text-[14px] text-fg outline-none transition placeholder:text-faint focus:border-accent focus:bg-surface focus:ring-4 focus:ring-[var(--ring)]"
        />
        {canListen() && (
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
