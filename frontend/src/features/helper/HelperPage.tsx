import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, ArrowUp, Info, ListChecks, Menu, Mic, PanelLeftClose, Route, Sparkles, Square, SquarePen, Trash2, Volume2, VolumeX, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { SkeletonRows } from '@/components/ui/misc'
import { answer as answerFor, question, type Answer } from './ask'
import { AnswerView, type AnswerCtx } from './Answer'
import type { HelperWho } from './Helper'
import { LOAD } from './journeys/load'
import { Rich } from './StageDetail'
import { useHelperChats } from './store'
import type { Stage } from './types'
import { speechFor } from './speech'
import { useSpeakAnswers } from './useSpeakAnswers'
import { useVoiceAsk, type VoiceAsk } from './useVoiceAsk'

const focus = 'outline-none focus-visible:ring-2 focus-visible:ring-accent'
const railItem = 'press flex h-10 w-full items-center gap-3 rounded-full px-3.5 text-left text-[13.5px] font-semibold'

/** Questions to start from: the everyday work this login can open first, then one from each other part of the process. */
function suggestionsFor(stages: Stage[], canOpen: (s: Stage) => boolean, n = 5): Stage[] {
  const open = stages.filter(canOpen)
  const daily = open.filter((s) => s.group === 'Every day').slice(0, 3)
  const seen = new Set(['Every day'])
  const rest = open.filter((s) => (seen.has(s.group) ? false : (seen.add(s.group), true)))
  return [...daily, ...rest].slice(0, n)
}

function Composer({ value, onChange, onSubmit, disabled, inputRef, large, mic, speech }: { value: string; onChange: (v: string) => void; onSubmit: () => void; disabled: boolean; inputRef: RefObject<HTMLInputElement | null>; large?: boolean; mic: VoiceAsk; speech: { speaking: boolean; step: number | null; stop: () => void; note: string | null } }) {
  const message = mic.hearing ? 'Listening… say your question. I will answer as soon as you stop.' : (mic.note ?? speech.note)
  const shown = Boolean(message) || speech.speaking
  const size = large ? 'h-12 w-12' : 'h-10 w-10'
  return (
    <div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit()
        }}
        className={cn('flex items-center gap-1.5 rounded-full bg-[var(--surface-opaque)] pl-6 pr-2 shadow-pop ring-1 ring-inset ring-edge focus-within:ring-2 focus-within:ring-accent', large ? 'h-16' : 'h-14', mic.hearing && 'ring-2 ring-bad')}
      >
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label="Ask the Helper a question"
          placeholder={mic.hearing ? 'Listening… say your question' : 'Ask how to do anything…'}
          maxLength={200}
          autoComplete="off"
          // The pill around it shows the focus ring; the app-wide :focus-visible outline would draw a second, square one inside it.
          style={{ outline: 'none' }}
          className={cn('min-w-0 flex-1 bg-transparent placeholder:text-faint', large ? 'text-[17px]' : 'text-[16px]')}
        />
        {mic.supported && (
          <button
            type="button"
            onClick={mic.toggle}
            aria-pressed={mic.hearing}
            aria-label={mic.hearing ? 'Stop listening and ask' : 'Ask by voice'}
            title={mic.hearing ? 'Done speaking: ask now' : 'Ask by voice: tap, then say your question'}
            className={cn('press relative grid shrink-0 place-items-center rounded-full', focus, size, mic.hearing ? 'bg-bad/15 text-bad' : 'text-dim hover:bg-hover hover:text-fg')}
          >
            {mic.hearing && <span aria-hidden className="absolute inset-0 animate-ping rounded-full bg-bad/25 motion-reduce:animate-none" />}
            <Mic aria-hidden className="relative h-5 w-5" />
          </button>
        )}
        <button type="submit" disabled={disabled || !value.trim()} aria-label="Send the question" className={cn('press grid shrink-0 place-items-center rounded-full bg-accent bg-[image:var(--accent-grad)] text-accent-fg disabled:opacity-40', focus, size)}>
          <ArrowUp className="h-5 w-5" />
        </button>
      </form>
      {/* Read out to screen readers too: what the mic is doing, why it could not listen or speak, or that an answer is being read. */}
      <p role="status" className={cn('px-6 text-[13px] leading-snug', shown ? 'mt-2.5' : 'sr-only', mic.hearing ? 'font-semibold text-bad' : 'text-dim')}>
        {message ?? (speech.speaking && (
          <>
            Reading the answer aloud{speech.step === null ? '.' : `: step ${speech.step + 1}.`}{' '}
            <button type="button" onClick={speech.stop} className={cn('rounded font-bold text-accent underline', focus)}>Stop</button>
          </>
        ))}
      </p>
    </div>
  )
}

/**
 * The Helper page: the Helper as a full page, laid out like a chat assistant. A rail on the left (new chat, the
 * whole process, recent chats), a greeting and a big ask box in the middle, questions to start from, and answers
 * that guide step by step. It answers from the guide of the signed-in account only (ask.ts), so it never shows a
 * step for a page this login cannot open. Chats live in memory while the app is open (store.ts).
 */
export function HelperPage({ who, name, exit }: { who: HelperWho; name: string; exit: () => void }) {
  const journey = useQuery({ queryKey: ['helper', 'journey', who.kind], queryFn: LOAD[who.kind], staleTime: Infinity, retry: 1 })
  const storeKind = useHelperChats((s) => s.kind)
  const storeChats = useHelperChats((s) => s.chats)
  const storeActive = useHelperChats((s) => s.activeId)
  // Chats made by another kind of login (this browser was used as someone else before) are never shown, and are dropped on arrival.
  const mine = storeKind === null || storeKind === who.kind
  const chats = mine ? storeChats : []
  const activeId = mine ? storeActive : null
  useEffect(() => {
    useHelperChats.getState().forKind(who.kind)
  }, [who.kind])
  const { add, newChat, open, remove } = useHelperChats.getState()
  const active = chats.find((c) => c.id === activeId) ?? null
  const [view, setView] = useState<'chat' | 'process'>('chat')
  const [drawer, setDrawer] = useState(false)
  const [railHidden, setRailHidden] = useState(false)
  const [q, setQ] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const lastAsked = useRef<HTMLDivElement>(null)
  const data = journey.data
  const stages = useMemo(() => data?.stages ?? [], [data])
  const suggestions = useMemo(() => suggestionsFor(stages, who.canOpen), [stages, who])
  const starters = suggestions.length ? suggestions : stages.slice(0, 4)

  // "What next?" follows the stage the last answer was about.
  const lastAbout = (() => {
    const msgs = active?.msgs ?? []
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]
      if (m.from !== 'helper') continue
      if (m.answer.kind === 'stage') return m.answer.id
      if (m.answer.kind === 'next' && m.answer.id) return m.answer.id
    }
    return null
  })()

  const speaker = useSpeakAnswers()
  /** The answer just added is read aloud when the question was spoken (or reading aloud is on); otherwise what was being read stops. */
  const readNew = (a: Answer, byVoice: boolean) => {
    const st = useHelperChats.getState()
    const msgs = st.chats.find((c) => c.id === st.activeId)?.msgs
    const id = msgs?.[msgs.length - 1]?.id
    if (data && id !== undefined && speaker.supported && (byVoice || speaker.readAloud)) speaker.say(id, speechFor(a, { journey: data, canOpen: who.canOpen }))
    else speaker.stop()
  }
  const ask = (text: string, byVoice = false) => {
    const t = text.trim()
    if (!t || !data) return
    const a = answerFor(t, data, who.canOpen, lastAbout)
    add(t, a)
    readNew(a, byVoice)
    setQ('')
    setView('chat')
  }
  // The mic: what is said fills the ask box and is asked at once (and answered aloud). A typed question takes over from it.
  const voice = useVoiceAsk({ send: (t) => ask(t, true), draft: setQ })
  const submit = (text: string) => {
    voice.cancel()
    ask(text)
  }
  // The mic never listens to the Helper's own voice: starting it stops the reading.
  const mic: VoiceAsk = { ...voice, toggle: () => { if (!voice.hearing) speaker.stop(); voice.toggle() } }
  const speech = { speaking: speaker.speaking !== null, step: speaker.step, stop: speaker.stop, note: speaker.note }
  const show = (s: Stage) => {
    const a: Answer = { kind: 'stage', id: s.id, others: [] }
    add(question(s.title), a)
    readNew(a, false)
    setView('chat')
  }
  const fresh = () => {
    voice.cancel()
    speaker.stop()
    newChat()
    setView('chat')
    setDrawer(false)
    setQ('')
  }
  const askMango = who.askMango
  // A customer may not be signed in: the pages are the company's own, not MangoFlo's app.
  const customer = who.kind === 'customer'

  // Focus the ask box on arrival (once the guide has loaded and the box is there), for a new chat, and when returning from the process list.
  const loaded = !!data
  useEffect(() => {
    if (view === 'chat') field.current?.focus()
  }, [view, activeId, loaded])
  // A new question scrolls to itself, so a long answer is read from its first line.
  const count = active?.msgs.length ?? 0
  useEffect(() => {
    if (count) lastAsked.current?.scrollIntoView({ block: 'start' })
  }, [count, activeId])
  useEffect(() => {
    if (!drawer) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawer(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawer])

  const ctx: AnswerCtx | null = data ? { journey: data, canOpen: who.canOpen, href: who.href, show, browse: () => setView('process'), starters, askMango, reading: speaker.speaking === null ? null : { msgId: speaker.speaking, step: speaker.step } } : null
  const lastMine = (active?.msgs ?? []).reduce((at, m, i) => (m.from === 'me' ? i : at), -1)
  const home = !active && view === 'chat'

  const rail = (
    <aside
      aria-label="Helper menu"
      className={cn(
        'glass-frosted fixed inset-y-0 left-0 z-40 flex w-[288px] max-w-[86vw] flex-col gap-1 p-3 transition-transform duration-200 md:static md:z-auto md:max-w-none md:translate-x-0 md:rounded-none md:border-y-0 md:border-l-0 md:shadow-none',
        drawer ? 'translate-x-0' : '-translate-x-full',
        railHidden && 'md:hidden',
      )}
    >
      <div className="flex items-center gap-2.5 px-1.5 pb-2 pt-1">
        <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-accent bg-[image:var(--accent-grad)] text-accent-fg">
          <Route className="h-5 w-5" strokeWidth={2.1} />
        </span>
        <span className="min-w-0 flex-1 text-[17px] font-extrabold">Helper</span>
        <button type="button" onClick={() => { setRailHidden(true); setDrawer(false) }} aria-label="Hide the menu" className={cn('press grid h-9 w-9 place-items-center rounded-full text-dim hover:bg-hover hover:text-fg', focus)}>
          <PanelLeftClose className="h-[18px] w-[18px]" />
        </button>
      </div>
      <button type="button" onClick={fresh} aria-current={home ? 'page' : undefined} className={cn(railItem, focus, home ? 'bg-tint text-accent' : 'hover:bg-hover')}>
        <SquarePen aria-hidden className="h-[18px] w-[18px]" /> New chat
      </button>
      <button type="button" onClick={() => { setView('process'); setDrawer(false) }} aria-current={view === 'process' ? 'page' : undefined} className={cn(railItem, focus, view === 'process' ? 'bg-tint text-accent' : 'hover:bg-hover')}>
        <ListChecks aria-hidden className="h-[18px] w-[18px]" /> The whole process
      </button>

      <h2 className="px-3.5 pb-1 pt-5 text-[12px] font-extrabold uppercase tracking-wider text-faint">Recent</h2>
      <nav aria-label="Recent chats" className="scrollbar-thin -mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {chats.length === 0 ? (
          <p className="px-3.5 py-2 text-[13px] leading-snug text-faint">Your questions will show here.</p>
        ) : (
          <ul className="space-y-0.5">
            {chats.map((c) => {
              const on = c.id === activeId && view === 'chat'
              return (
                <li key={c.id} className="group relative">
                  <button type="button" onClick={() => { speaker.stop(); open(c.id); setView('chat'); setDrawer(false) }} aria-current={on ? 'page' : undefined} className={cn(railItem, 'pr-11', focus, on ? 'bg-tint text-accent' : 'hover:bg-hover')}>
                    <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  </button>
                  <button type="button" onClick={() => { if (c.id === activeId) speaker.stop(); remove(c.id) }} aria-label={`Delete the chat “${c.title}”`} className={cn('press absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full text-faint opacity-0 hover:bg-hover hover:text-bad focus-visible:opacity-100 group-hover:opacity-100 max-md:opacity-100', focus)}>
                    <Trash2 aria-hidden className="h-4 w-4" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </nav>

      <div className="space-y-1 border-t border-line pt-3">
        <p className="flex gap-2 px-3.5 pb-1 text-[12px] leading-snug text-faint">
          <Info aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Chats stay on this screen while the app is open, and are cleared when you sign out.
        </p>
        <button type="button" onClick={exit} className={cn(railItem, focus, 'hover:bg-hover')}>
          <ArrowLeft aria-hidden className="h-[18px] w-[18px]" /> Back to {who.back ?? 'MangoFlo'}
        </button>
      </div>
    </aside>
  )

  return (
    <div className="app-frame flex h-dvh overflow-hidden text-fg">
      <div className="aurora no-print" aria-hidden>
        <i />
        <i />
        <i />
      </div>
      {drawer && <div className="fixed inset-0 z-30 bg-[var(--scrim)] md:hidden" onClick={() => setDrawer(false)} aria-hidden />}
      <div className="relative z-[1] flex min-w-0 flex-1">
        {rail}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex items-center gap-2 px-3 py-3 sm:px-5">
            <button type="button" onClick={() => { setDrawer(true); setRailHidden(false) }} aria-label="Open the menu" className={cn('press grid h-10 w-10 place-items-center rounded-full text-dim hover:bg-hover hover:text-fg', focus, !railHidden && 'md:hidden')}>
              <Menu className="h-5 w-5" />
            </button>
            {railHidden && <span className="hidden text-[17px] font-extrabold md:block">Helper</span>}
            <div className="ml-auto flex items-center gap-1.5">
              {speaker.supported && (
                <button
                  type="button"
                  onClick={() => speaker.setReadAloud(!speaker.readAloud)}
                  aria-pressed={speaker.readAloud}
                  aria-label="Read answers aloud"
                  title={speaker.readAloud ? 'Every answer is read aloud. Tap to turn it off.' : 'Answers to your spoken questions are read aloud. Tap to have every answer read aloud.'}
                  className={cn('press grid h-10 w-10 place-items-center rounded-full', focus, speaker.readAloud ? 'bg-tint text-accent' : 'text-dim hover:bg-hover hover:text-fg')}
                >
                  {speaker.readAloud ? <Volume2 aria-hidden className="h-5 w-5" /> : <VolumeX aria-hidden className="h-5 w-5" />}
                </button>
              )}
              {askMango && (
                <button type="button" onClick={askMango} className={cn('press inline-flex h-10 items-center gap-2 rounded-full border border-line px-4 text-[13.5px] font-bold text-accent hover:bg-hover', focus)}>
                  <Sparkles aria-hidden className="h-4 w-4" /> <span className="max-sm:sr-only">Ask Mango</span>
                </button>
              )}
              <button type="button" onClick={exit} aria-label="Close the Helper and go back" title={`Back to ${who.back ?? 'MangoFlo'}`} className={cn('press grid h-10 w-10 place-items-center rounded-full text-dim hover:bg-hover hover:text-fg', focus)}>
                <X className="h-5 w-5" />
              </button>
            </div>
          </header>

          <main id="helper-main" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {journey.isPending ? (
              <div className="mx-auto max-w-3xl px-5 py-10"><SkeletonRows /></div>
            ) : journey.isError || !data || !ctx ? (
              <div className="mx-auto max-w-md px-5 py-16 text-center">
                <p className="text-[16px] font-bold">The guide could not be loaded.</p>
                <button type="button" onClick={() => journey.refetch()} className={cn('press mt-3 inline-flex h-10 items-center rounded-full border border-line px-5 text-[13.5px] font-bold hover:bg-hover', focus)}>Try again</button>
              </div>
            ) : view === 'process' ? (
              <div className="page-in mx-auto max-w-3xl px-5 pb-16 pt-4">
                <h1 className="text-[26px] font-extrabold leading-tight">{data.title}</h1>
                <p className="mt-2 text-[15px] leading-relaxed text-dim">{data.intro}</p>
                {[...new Set(stages.map((s) => s.group))].map((g) => (
                  <section key={g} aria-label={g} className="mt-7">
                    <h2 className="pb-2 text-[12px] font-extrabold uppercase tracking-wider text-faint">{g}</h2>
                    <ul className="space-y-2">
                      {stages.filter((s) => s.group === g).map((s) => {
                        const ok = who.canOpen(s)
                        return (
                          <li key={s.id}>
                            <button type="button" onClick={() => show(s)} className={cn('press flex w-full items-center gap-3 rounded-2xl bg-surface px-4 py-3 text-left ring-1 ring-inset ring-edge hover:bg-hover', focus, !ok && 'opacity-75')}>
                              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-tint text-[13px] font-extrabold text-accent">{stages.indexOf(s) + 1}</span>
                              <span className="min-w-0 flex-1">
                                <span className="block text-[14.5px] font-bold leading-snug">{s.title}</span>
                                <span className="block truncate text-[12.5px] font-semibold text-faint">{ok ? s.who : `${s.who} · not part of your role`}</span>
                              </span>
                              <ArrowRight aria-hidden className="h-4 w-4 shrink-0 text-faint" />
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  </section>
                ))}
                {data.rules.length > 0 && (
                  <section aria-label="Good to know" className="mt-8 rounded-3xl bg-tint p-5">
                    <h2 className="text-[12px] font-extrabold uppercase tracking-wider text-accent">Good to know</h2>
                    <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[14px] leading-relaxed marker:text-accent">
                      {data.rules.map((r, i) => (
                        <li key={i}><Rich text={r} /></li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            ) : !active ? (
              <div className="page-in mx-auto flex min-h-full max-w-3xl flex-col justify-center px-5 pb-16 pt-4">
                <h1 className="text-[38px] font-extrabold leading-[1.1] tracking-tight sm:text-[52px]">
                  <span className="bg-[linear-gradient(90deg,var(--accent),var(--accent-2))] bg-clip-text text-transparent">Hello, {name}</span>
                  <span className="mt-1 block text-[28px] font-bold tracking-normal text-dim sm:text-[38px]">How can I guide you today?</span>
                </h1>
                <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-dim">
                  {customer
                    ? `Ask how to do anything on ${who.back ? `the ${who.back} pages` : 'these pages'} and I will take you through it step by step.`
                    : `Ask how to do anything in MangoFlo and I will take you through it step by step. You are signed in as ${who.line}.`}
                </p>
                <div className="mt-8">
                  <Composer value={q} onChange={setQ} onSubmit={() => submit(q)} disabled={false} inputRef={field} large mic={mic} speech={speech} />
                </div>
                <h2 className="mb-2 mt-8 px-1 text-[12px] font-extrabold uppercase tracking-wider text-faint">Try asking</h2>
                <ul>
                  {starters.map((s) => (
                    <li key={s.id}>
                      <button type="button" onClick={() => show(s)} className={cn('press flex w-full items-center gap-3.5 rounded-2xl px-3 py-3 text-left text-[15px] font-semibold hover:bg-hover', focus)}>
                        <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-tint text-accent">
                          <Route className="h-[18px] w-[18px]" />
                        </span>
                        <span className="min-w-0 flex-1">{question(s.title)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div role="log" aria-label="Conversation with the Helper" aria-live="polite" className="mx-auto max-w-3xl space-y-7 px-5 pb-10 pt-4">
                {active.msgs.map((m, i) =>
                  m.from === 'me' ? (
                    <div key={m.id} ref={i === lastMine ? lastAsked : undefined} className="flex scroll-mt-2 justify-end">
                      <p className="max-w-[85%] rounded-3xl rounded-br-lg bg-tint px-5 py-3 text-[15px] font-semibold leading-snug">{m.text}</p>
                    </div>
                  ) : (
                    <div key={m.id} className="flex items-start gap-3.5">
                      <span aria-hidden className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent bg-[image:var(--accent-grad)] text-accent-fg">
                        <Route className="h-[18px] w-[18px]" strokeWidth={2.1} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <AnswerView answer={m.answer} c={ctx} msgId={m.id} />
                        {speaker.supported && (
                          <button
                            type="button"
                            onClick={() => (speaker.speaking === m.id ? speaker.stop() : speaker.say(m.id, speechFor(m.answer, ctx)))}
                            aria-label={speaker.speaking === m.id ? 'Stop reading' : 'Read this answer aloud'}
                            className={cn('press mt-2 inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-bold', focus, speaker.speaking === m.id ? 'bg-tint text-accent' : 'text-dim hover:bg-hover hover:text-fg')}
                          >
                            {speaker.speaking === m.id ? <Square aria-hidden className="h-3.5 w-3.5 fill-current" /> : <Volume2 aria-hidden className="h-4 w-4" />}
                            {speaker.speaking === m.id ? 'Stop' : 'Listen'}
                          </button>
                        )}
                      </div>
                    </div>
                  ),
                )}
              </div>
            )}
          </main>

          {(active || view === 'process') && data && (
            <footer className="px-4 pb-4 pt-2 sm:px-6">
              <div className="mx-auto max-w-3xl">
                <Composer value={q} onChange={setQ} onSubmit={() => submit(q)} disabled={false} inputRef={field} mic={mic} speech={speech} />
                <p className="mt-2 px-2 text-center text-[12px] leading-snug text-faint">
                  {askMango ? 'Answers come from the guide for your role and show only pages your login can open. For your own figures and records, ask Mango.' : customer ? 'Answers come from the guide for these pages.' : 'Answers come from the guide for your account and only point to pages you can open.'}
                </p>
              </div>
            </footer>
          )}
        </div>
      </div>
    </div>
  )
}
