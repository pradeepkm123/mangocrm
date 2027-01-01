import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowUp, ChevronDown, Route, Sparkles, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useUi } from '@/store/ui'
import { SkeletonRows } from '@/components/ui/misc'
import { answer as answerFor, startersFor } from './ask'
import { AskView, type Msg } from './Chat'
import { Rich, StageDetail } from './StageDetail'
import { LOAD } from './journeys/load'
import type { JourneyKind, Stage } from './types'

/** What a shell tells the Helper about the signed-in account. */
export type HelperWho = {
  kind: JourneyKind
  /** Under the title: who this is, e.g. "Priya · Managing Director · Demo Services Pvt Ltd". */
  line: string
  /** Whether this login can open the stage's page (its role and plan: the same rule as its menu). */
  canOpen: (s: Stage) => boolean
  /** Where the stage's Open button goes (null: no button). */
  href: (s: Stage) => string | null
  /** Staff: a way to ask Mango a question from the panel. */
  askMango?: () => void
  /** 'phone': the round button floats on phones only (the shell has a sidebar with its own); 'always': on every screen. */
  floating: 'phone' | 'always'
  /** A full page the button opens instead of the panel (staff: '/helper', see HelperPage.tsx). */
  page?: string
  /** Where "back" leads on that page, as in "Back to …" (default: MangoFlo). */
  back?: string
}

/** The stage each account's panel was left at, so reopening it after "Open" continues where the person was. */
const lastStage = new Map<JourneyKind, string | null>()
/** The conversation of each account's Ask tab, kept while the app stays open (never stored on disk; cleared at sign-out). */
const threads = new Map<JourneyKind, Msg[]>()
let nextMsg = 1

/** The round button, in the sidebar's foot (desktop) or floating at the bottom left (phones). */
function Disc({ shown, onClick, className, label = 'Helper', page }: { shown: boolean; onClick: () => void; className?: string; label?: string; page?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={page ? undefined : shown}
      aria-haspopup={page ? undefined : 'dialog'}
      aria-label={shown ? 'Close the Helper' : 'Open the Helper: how the whole process works for your account'}
      title={shown ? 'Close the Helper' : `${label}: how the whole process works for you`}
      className={cn(
        'press no-print isolate grid shrink-0 place-items-center rounded-full text-accent-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_8px_22px_color-mix(in_srgb,var(--accent)_38%,transparent)] hover:brightness-110',
        shown ? 'glass-clear !text-fg !shadow-none' : 'bg-accent bg-[image:var(--accent-grad)]',
        className,
      )}
    >
      {shown ? <X className="h-5 w-5" /> : <Route className="h-[22px] w-[22px]" strokeWidth={2.1} />}
    </button>
  )
}

/** The Helper's button inside a sidebar's foot. With `to` it opens that page (the Helper page); without, the panel. */
export function HelperRailButton({ collapsed, to }: { collapsed?: boolean; to?: string }) {
  const open = useUi((s) => s.helperOpen)
  const setOpen = useUi((s) => s.setHelper)
  const navigate = useNavigate()
  return <Disc shown={!to && open} page={!!to} onClick={() => (to ? navigate(to) : setOpen(!open))} className={collapsed ? 'mx-auto h-11 w-11' : 'h-11 w-11'} />
}

function GroupHeading({ children }: { children: string }) {
  return <h3 className="px-1 pb-1 pt-4 text-[11px] font-extrabold uppercase tracking-wider text-faint first:pt-1">{children}</h3>
}

function StageRow({ n, s, open, onToggle, openable, href, onNavigate }: { n: number; s: Stage; open: boolean; onToggle: () => void; openable: boolean; href: string | null; onNavigate: () => void }) {
  const id = useId()
  return (
    <li className={cn('rounded-2xl ring-1 ring-inset ring-edge', open ? 'bg-surface' : 'bg-[color-mix(in_srgb,var(--surface)_60%,transparent)]', !openable && 'opacity-80')}>
      <h4>
        <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={id} className="press flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left">
          <span aria-hidden className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-full text-[12px] font-extrabold', openable ? 'bg-tint text-accent' : 'bg-[color-mix(in_srgb,var(--text)_8%,transparent)] text-faint')}>
            {n}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-bold leading-snug">{s.title}</span>
            <span className="block truncate text-[11.5px] font-semibold text-faint">{openable ? s.who : `${s.who} · not part of your role`}</span>
          </span>
          <ChevronDown aria-hidden className={cn('h-4 w-4 shrink-0 text-faint transition-transform', open && 'rotate-180')} />
        </button>
      </h4>
      {open && (
        <div id={id} className="px-3 pb-3 pl-[52px]">
          <StageDetail s={s} openable={openable} href={href} onNavigate={onNavigate} />
        </div>
      )}
    </li>
  )
}

function Panel({ who, onClose, onNavigate }: { who: HelperWho; onClose: () => void; onNavigate: () => void }) {
  const titleId = useId()
  const box = useRef<HTMLDivElement>(null)
  const journey = useQuery({ queryKey: ['helper', 'journey', who.kind], queryFn: LOAD[who.kind], staleTime: Infinity, retry: 1 })
  const stages = journey.data?.stages ?? []
  const firstOpen = stages.find((s) => who.canOpen(s))?.id ?? stages[0]?.id
  const [openId, setOpenId] = useState<string | null | undefined>(() => lastStage.get(who.kind))
  // A remembered stage that is no longer in the guide falls back to the first one the person can open.
  const current = openId === undefined || (openId !== null && stages.length > 0 && !stages.some((s) => s.id === openId)) ? firstOpen : openId
  const choose = (id: string | null) => {
    lastStage.set(who.kind, id)
    setOpenId(id)
  }
  useEffect(() => {
    box.current?.focus()
  }, [])
  const [msgs, setMsgsState] = useState<Msg[]>(() => threads.get(who.kind) ?? [])
  const [tab, setTab] = useState<'guide' | 'ask'>(() => ((threads.get(who.kind)?.length ?? 0) > 0 ? 'ask' : 'guide'))
  const [q, setQ] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const setMsgs = (next: Msg[]) => {
    threads.set(who.kind, next)
    setMsgsState(next)
  }
  const lastAbout = (() => {
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]
      if (m.from !== 'helper') continue
      if (m.answer.kind === 'stage') return m.answer.id
      if (m.answer.kind === 'next' && m.answer.id) return m.answer.id
    }
    return null
  })()
  const ask = (text: string) => {
    const t = text.trim()
    if (!t || !journey.data) return
    const a = answerFor(t, journey.data, who.canOpen, lastAbout)
    setMsgs([...msgs, { id: nextMsg++, from: 'me', text: t }, { id: nextMsg++, from: 'helper', answer: a }])
    setQ('')
    setTab('ask')
  }
  const show = (s: Stage) => {
    setMsgs([...msgs, { id: nextMsg++, from: 'me', text: s.title }, { id: nextMsg++, from: 'helper', answer: { kind: 'stage', id: s.id, others: [] } }])
    setTab('ask')
  }
  const groups: { name: string; items: { s: Stage; n: number }[] }[] = []
  stages.forEach((s, i) => {
    let g = groups.find((x) => x.name === s.group)
    if (!g) groups.push((g = { name: s.group, items: [] }))
    g.items.push({ s, n: i + 1 })
  })
  return (
    <div
      ref={box}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}
      className={cn(
        // Frosted glass like the Mango panel; a bottom sheet on phones, a card at the bottom left from tablets up.
        'glass-frosted no-print fixed inset-x-0 bottom-0 z-40 flex h-[min(88dvh,720px)] flex-col overflow-hidden rounded-t-[28px] pb-[env(safe-area-inset-bottom)] outline-none',
        // Above the round button (which stays visible, turned into a close button), whether the menu is wide or icons only.
        'md:inset-x-auto md:bottom-[136px] md:left-4 md:h-[min(760px,calc(100dvh-152px))] md:w-[440px] md:rounded-[28px] md:pb-0',
      )}
    >
      <div className="flex items-center gap-3 border-b border-line px-4 py-3">
        <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-accent bg-[image:var(--accent-grad)] text-accent-fg">
          <Route className="h-5 w-5" strokeWidth={2.1} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-[15px] font-extrabold leading-tight">Helper · your process</h2>
          <p className="truncate text-[12px] font-semibold text-faint">{who.line}</p>
        </div>
        <button type="button" onClick={onClose} className="grid h-10 w-10 place-items-center rounded-xl border border-line text-dim hover:bg-hover hover:text-fg" aria-label="Close the Helper">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex items-center gap-1.5 px-4 pt-3">
        {(['guide', 'ask'] as const).map((t) => (
          <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)} className={cn('press h-8 rounded-full px-3.5 text-[12.5px] font-bold', tab === t ? 'bg-tint text-accent' : 'text-dim hover:bg-hover')}>
            {t === 'guide' ? 'The whole process' : 'Ask a question'}
          </button>
        ))}
        {tab === 'ask' && msgs.length > 0 && (
          <button type="button" onClick={() => { setMsgs([]); field.current?.focus() }} className="press ml-auto h-8 rounded-full px-3 text-[12px] font-semibold text-faint hover:bg-hover hover:text-fg">Clear</button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
        {journey.isPending ? (
          <SkeletonRows />
        ) : journey.isError || !journey.data ? (
          <div className="rounded-2xl bg-tint p-4 text-center text-[13px]">
            <p className="font-bold">The guide could not be loaded.</p>
            <button type="button" onClick={() => journey.refetch()} className="press mt-2 inline-flex h-9 items-center rounded-full border border-line px-4 text-[12.5px] font-bold hover:bg-hover">Try again</button>
          </div>
        ) : (
          tab === 'ask' ? (
            <AskView msgs={msgs} line={who.line} c={{ journey: journey.data, canOpen: who.canOpen, href: who.href, onNavigate, show, askMango: who.askMango, starters: startersFor(journey.data, who.canOpen) }} />
          ) : (
          <>
            <h3 className="text-[17px] font-extrabold leading-snug">{journey.data.title}</h3>
            <p className="mt-1.5 text-[13px] leading-relaxed text-dim">{journey.data.intro}</p>
            {groups.map((g) => (
              <section key={g.name} aria-label={g.name}>
                <GroupHeading>{g.name}</GroupHeading>
                <ul className="space-y-2">
                  {g.items.map(({ s, n }) => (
                    <StageRow key={s.id} n={n} s={s} open={current === s.id} onToggle={() => choose(current === s.id ? null : s.id)} openable={who.canOpen(s)} href={who.href(s)} onNavigate={onNavigate} />
                  ))}
                </ul>
              </section>
            ))}
            {journey.data.rules.length > 0 && (
              <section aria-label="Good to know" className="mt-5 rounded-2xl bg-tint p-4">
                <h3 className="text-[12px] font-extrabold uppercase tracking-wider text-accent">Good to know</h3>
                <ul className="mt-2 list-disc space-y-1.5 pl-4 text-[13px] leading-relaxed marker:text-accent">
                  {journey.data.rules.map((r, i) => (
                    <li key={i}>
                      <Rich text={r} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
          )
        )}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          ask(q)
        }}
        className="flex items-center gap-2 border-t border-line px-4 py-2.5"
      >
        <input
          ref={field}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Ask the Helper a question"
          placeholder="Ask how to do anything…"
          maxLength={200}
          autoComplete="off"
          className="h-10 min-w-0 flex-1 rounded-full border border-line bg-surface px-4 text-[13.5px] outline-none placeholder:text-faint focus:border-accent"
        />
        <button type="submit" disabled={!q.trim() || !journey.data} aria-label="Send the question" className="press grid h-10 w-10 shrink-0 place-items-center rounded-full bg-accent bg-[image:var(--accent-grad)] text-accent-fg disabled:opacity-40">
          <ArrowUp className="h-4 w-4" />
        </button>
      </form>
      {who.askMango && (
        <div className="border-t border-line px-4 py-2.5">
          <button type="button" onClick={who.askMango} className="press inline-flex h-9 w-full items-center justify-center gap-2 rounded-full border border-line text-[12.5px] font-bold text-accent hover:bg-hover">
            <Sparkles className="h-4 w-4" /> Have a question? Ask Mango
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * The Helper: a round button at the bottom left that opens "how the whole process works for this account".
 * A shell mounts it once with who is signed in; sidebars put HelperRailButton in their foot, and on phones
 * (or everywhere, in a shell without a sidebar) a round button floats at the bottom left above the tab bar.
 * Its panel and the Mango panel are never open together (store/ui.ts).
 */
export function HelperHost({ who }: { who: HelperWho }) {
  // An account with a Helper page never opens the panel: its buttons go to the page.
  const open = useUi((s) => s.helperOpen) && !who.page
  const mangoOpen = useUi((s) => s.helpOpen)
  const setOpen = useUi((s) => s.setHelper)
  const navigate = useNavigate()
  const opener = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (open) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
  }, [open])
  const close = useCallback(() => {
    setOpen(false)
    // Back to the button that opened it, once the panel has gone.
    requestAnimationFrame(() => opener.current?.focus())
  }, [setOpen])
  // "Open" goes to the page and puts the panel away, so the page is not half covered; the disc brings it back at the same stage.
  const navigated = useCallback(() => setOpen(false), [setOpen])
  // Signing out (the shell goes) must not leave it open for the next login.
  useEffect(
    () => () => {
      setOpen(false)
      threads.clear()
      lastStage.clear()
    },
    [setOpen],
  )
  return (
    <>
      {open && (
        <>
          {/* Phones: dim the page behind the sheet; tapping it closes the sheet. */}
          <div className="scrim no-print fixed inset-0 z-40 bg-[var(--scrim)] md:hidden" data-state="open" onClick={close} aria-hidden />
          <Panel who={who} onClose={close} onNavigate={navigated} />
        </>
      )}
      <Disc
        shown={open}
        page={!!who.page}
        onClick={() => (who.page ? navigate(who.page) : open ? close() : setOpen(true))}
        className={cn(
          'fixed left-3 z-40 h-13 w-13 bottom-[calc(84px+env(safe-area-inset-bottom))]',
          who.floating === 'phone' ? 'md:hidden' : 'md:bottom-5 md:left-5',
          // On a phone the disc goes while its own sheet or the Mango sheet is open (they would cover each other).
          (open || mangoOpen) && 'max-md:hidden',
        )}
      />
    </>
  )
}
