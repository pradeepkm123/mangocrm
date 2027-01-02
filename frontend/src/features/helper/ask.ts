import { normalise, understand, words } from '../help/match'
import type { Journey, Stage } from './types'

/**
 * The Helper's "Ask" box. A question is answered from the guide of the account that is signed in and from
 * nothing else: the stages of that account's journey (journeys/*.ts), which were written from the real
 * screens. No network and no model, so it can never show another account's pages or data, and it never
 * invents a step. What the question does not match is said plainly, with the stages that come closest.
 *
 * The matching itself (spelling mistakes, short forms, synonyms) is the Help panel's matcher (help/match.ts).
 */

export type Answer =
  | { kind: 'stage'; id: string; others: string[] }
  | { kind: 'next'; from: string; id: string | null }
  | { kind: 'pages'; ids: string[] }
  | { kind: 'close'; ids: string[] }
  | { kind: 'hello' }
  | { kind: 'thanks' }
  | { kind: 'none' }

const ANSWER_AT = 3
const CLEAR_LEAD = 1.25
const SUGGEST_AT = 2.5
/** Other stages offered under an answer: at least this share of the best one's score. */
const NEAR = 0.6
/** The share of a question's meaningful words the guide must know before the Helper answers it. */
const COVERAGE = 0.5
/** Between stages that fit about equally ("check in" is Attendance for most people, Field Visits for field staff), the one this login can open comes first. */
const OPENABLE = 0.75
/** Added for each word of a question that is also a word of the stage's title. */
const TITLE = 0.5

const plain = (t: string) => t.replace(/\*\*/g, '')

/** Words that tie many stages together ('see', 'read', 'take'): they never decide an answer alone. */
const GENERIC = new Set(['see', 'read', 'take', 'keep', 'handle', 'clear', 'write', 'know', 'get', 'give', 'make', 'use', 'open', 'look', 'start', 'show', 'view', 'check', 'find', 'record', 'send'])
/** Plural-looking words that are one word in the guide ("goods", "sales", "news"). */
const KEEP = /^(goods|sales|news|series|address|business|process|status|access|express|class|pass|cross|loss|gross|bonus|focus|bias)$/i

/** Plural to singular for the words of the guide, so "products" and "product" are the same word to the matcher. */
const singular = (t: string) => t.replace(/\b([a-z]{4,})\b/gi, (w) => (KEEP.test(w) ? w : /ies$/i.test(w) ? w.slice(0, -3) + 'y' : /(ss|us|is|ous)$/i.test(w) || !/s$/i.test(w) ? w : w.slice(0, -1)))
/** The guide's text as the matcher reads it: no **bold**, no possessive ("partner’s" is "partner"), singular words. */
const clean = (t: string) => singular(plain(t).replace(/[’']s\b/g, ''))

/** Everyday words people type for what the guide words another way; added to the stage's weak words so the question finds it. */
const ALSO: [RegExp, string][] = [
  [/\b(people|team|logins?)\b/, 'employee staff member user'],
  [/\bvendors?\b/, 'supplier'],
  [/\b(dealers?|distributors?)\b/, 'reseller partner'],
  [/\b(returns?|shortages?|damaged|claims?|replacement)\b/, 'damaged broken defective faulty return refund'],
  [/\b(bills?|invoices?)\b/, 'receipt'],
  [/\bpayments?\b/, 'pay paid'],
  [/\bcredit\b/, 'limit loan'],
  [/\bwarranty\b/, 'guarantee'],
  [/\bservice\b/, 'repair technician fix'],
  [/\b(stock|goods)\b/, 'inventory'],
]

/** One stage as the scorer reads it. */
type Entry = {
  id: string
  /** Words of the title and of the "ask" phrases, with their weight (the matcher's own: a typed word that is one of these decides). */
  strong: Map<string, number>
  /** Words of the rest of the stage's text (weak: they can only support an answer). */
  weak: Set<string>
  /** Words of the title alone: a question that uses them asks for this stage by name. */
  title: Set<string>
  /** The "ask" phrases of two or more words: a question that holds all the words of one is a strong match. */
  phrases: string[][]
}
type Index = { entries: Entry[]; vocab: Set<string>; idf: Map<string, number> }

const cache = new WeakMap<Journey, Index>()
function indexOf(j: Journey): Index {
  const hit = cache.get(j)
  if (hit) return hit
  const entries: Entry[] = j.stages.map((s) => {
    const strong = new Map<string, number>()
    const put = (text: string) => {
      for (const w of words(clean(text))) strong.set(w, Math.max(strong.get(w) ?? 0, w === 'create' ? 1 : GENERIC.has(w) ? 0.5 : 3))
    }
    put(s.title)
    const phrases: string[][] = []
    for (const p of (s.ask ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
      put(p)
      const ws = words(clean(p))
      if (ws.length >= 2) phrases.push(ws)
    }
    const rest = plain([s.group, s.who, s.page ?? '', s.summary, ...s.steps, s.note ?? ''].join(' '))
    const extra = ALSO.filter(([re]) => re.test(`${s.title} ${rest}`.toLowerCase())).map(([, w]) => w).join(' ')
    const weak = new Set(words(clean(`${rest} ${extra}`)).filter((w) => !strong.has(w)))
    return { id: s.id, strong, weak, phrases, title: new Set(words(clean(s.title))) }
  })
  const vocab = new Set<string>(['hello', 'thank'])
  const df = new Map<string, number>()
  for (const e of entries) {
    for (const w of e.strong.keys()) { vocab.add(w); df.set(w, (df.get(w) ?? 0) + 1) }
    for (const w of e.weak) vocab.add(w)
  }
  // A word that marks one stage is worth more than one that marks many ("customer" is in six titles).
  const n = Math.max(2, entries.length)
  const idf = new Map<string, number>()
  for (const [w, c] of df) idf.set(w, 1 + Math.log(n / c) / Math.log(n))
  const ix = { entries, vocab, idf }
  cache.set(j, ix)
  return ix
}

const NEXT = /\b(next|then what|what then|what after|what comes after|after that|afterwards|what now|and then)\b/
const PAGES = /\b(what can i (open|do|use|see)|which pages|what pages|my pages|all stages|the whole process|full process|everything)\b/
const CLOSE = /^(bye|goodbye|ok thanks|okay thanks)\b/

/**
 * @param last the stage the previous answer was about, so "what next?" can follow it
 * @param canOpen whether this login may open a stage's page (the same rule the stage list uses)
 */
export function answer(query: string, journey: Journey, canOpen: (s: Stage) => boolean, last: string | null): Answer {
  const n = normalise(query)
  if (!n) return { kind: 'none' }
  const stages = journey.stages
  if (PAGES.test(n)) return { kind: 'pages', ids: stages.filter(canOpen).map((s) => s.id) }
  if (NEXT.test(n) && last) {
    const i = stages.findIndex((s) => s.id === last)
    return { kind: 'next', from: last, id: i >= 0 && i + 1 < stages.length ? stages[i + 1].id : null }
  }

  const ix = indexOf(journey)
  // "companies" is "company" in the guide.
  const { terms, unknown } = understand(query.replace(/\b([a-z]{3,})ies\b/gi, '$1y'), ix.vocab)
  const has = (w: string) => terms.some((t) => t.term === w)
  const content = terms.filter((t) => t.term !== 'hello' && t.term !== 'thank')
  if (CLOSE.test(n) && !content.length) return { kind: 'thanks' }
  if (!content.length) {
    if (has('hello')) return { kind: 'hello' }
    if (has('thank')) return { kind: 'thanks' }
    return { kind: 'none' }
  }
  // Only spelling guesses and as many words nothing matched: too unsure to answer.
  if (terms.every((t) => t.fuzzy < 1) && unknown.length >= terms.length) return { kind: 'none' }
  // Words the guide never uses crowd out the few it does ("book a flight ticket to delhi"): too little of the question is understood to answer it.
  if (unknown.length && terms.length / (terms.length + unknown.length) < COVERAGE) return { kind: 'none' }

  const asked = new Set(content.map((t) => t.term))
  const openable = new Set(stages.filter(canOpen).map((s) => s.id))
  const ranked = ix.entries
    .map((e) => {
      let sum = 0
      let decisive = false
      for (const t of content) {
        const w = e.strong.get(t.term)
        if (w !== undefined) {
          sum += w * (ix.idf.get(t.term) ?? 1) * t.fuzzy
          // Stages share words ("check in" is in three of them): the one named by it in its title is the answer.
          if (e.title.has(t.term)) sum += TITLE * t.fuzzy
          if (w >= 3 && (t.fuzzy >= 1 || (t.fuzzy >= 0.9 && !unknown.length))) decisive = true
        } else if (e.weak.has(t.term)) sum += t.fuzzy
      }
      // A phrase the stage lists, said in full ("new employee", "stock arrived"), settles ties between stages that share one word.
      for (const p of e.phrases) if (p.every((w) => asked.has(w))) { sum += 1.5 * p.length; decisive = true }
      if (decisive && openable.has(e.id)) sum += OPENABLE
      return { id: e.id, sum, decisive }
    })
    .filter((r) => r.decisive && r.sum >= SUGGEST_AT)
    .sort((x, y) => y.sum - x.sum)
  const [top, second] = ranked
  if (!top) return { kind: 'none' }
  const near = ranked.filter((r) => r.sum >= top.sum * NEAR).slice(1, 3).map((r) => r.id)
  return { kind: 'stage', id: top.id, others: top.sum >= ANSWER_AT && top.sum >= (second?.sum ?? 0) * CLEAR_LEAD ? ranked.slice(1, 3).filter((r) => r.sum >= SUGGEST_AT).map((r) => r.id) : near }
}

/** What to offer when nothing matched, or before the first question: the first stages this login can open. */
export function startersFor(journey: Journey, canOpen: (s: Stage) => boolean, n = 4): Stage[] {
  const open = journey.stages.filter(canOpen)
  return (open.length ? open : journey.stages).slice(0, n)
}

/** A title speaks to the reader ("Add your own dealers"); the question is the reader's own ("… my own dealers"). */
const asker = (t: string) =>
  t
    .replace(/\b(from|to|for|with|of|on|at|by|about|than)\s+you\b/gi, (_, p: string) => `${p} me`)
    .replace(/\byourself\b/gi, 'myself')
    .replace(/\byours\b/gi, 'mine')
    .replace(/\byour\b/gi, 'my')
    .replace(/\byou\b/gi, 'I')

/**
 * "Follow up your enquiry…" → "How do I follow up my enquiry…?" (the question a stage answers). A stage whose title is not an action
 * writes its own `question`.
 */
export const question = (s: { title: string; question?: string }) => {
  if (s.question) return s.question
  const t = asker(s.title)
  return `How do I ${t.charAt(0).toLowerCase()}${t.slice(1)}?`
}
