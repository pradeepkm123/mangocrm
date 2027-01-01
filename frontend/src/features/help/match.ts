import type { Article } from './articles'

/**
 * Matches a typed question to a how-to article. No network and no model: words are normalised,
 * short forms are expanded (inv → invoice), spelling mistakes are corrected against the words
 * the articles use (Damerau-Levenshtein: 1 edit for words of 4–6 letters, 2 for longer), and each
 * article is scored by the weight of the words it shares with the question.
 *
 * Callers pass only the articles the person may use, so nothing else can ever match.
 * Pure functions: `node` runs this file directly for the matcher check (no imports at runtime).
 */

/** Words that carry no meaning for matching. */
const STOP = new Set(
  'a an the to do does did i me my we our you your it is are was be can could would should will how what where when which who why please pls plz want wanna need needs help with for of in on at by from and or about this that there here some any get got give into up out kaise kya hai karna karne kare ka ki ke se mein me tell show explain way steps step'.split(' '),
)

/** Short forms, other spellings and words with the same meaning → the word the articles use. */
const SYN: Record<string, string> = {
  // billing
  inv: 'invoice', invc: 'invoice', invoic: 'invoice', invoicing: 'invoice', invoices: 'invoice', bills: 'bill', billing: 'bill',
  qt: 'quotation', qtn: 'quotation', quote: 'quotation', quot: 'quotation', quotations: 'quotation', estimation: 'estimate',
  pay: 'payment', pymt: 'payment', pmt: 'payment', paymt: 'payment', payments: 'payment', received: 'receive', receipt: 'receive', collection: 'collect', collected: 'collect',
  prod: 'product', prods: 'product', item: 'product', items: 'product', products: 'product', catalog: 'catalogue',
  inventory: 'stock', qty: 'quantity', godowns: 'godown', dispatches: 'dispatch', dispatched: 'dispatch',
  purchases: 'purchase', expenses: 'expense', vendors: 'vendor', suppliers: 'supplier',
  // sales
  leads: 'lead', enquiries: 'enquiry', inquiry: 'enquiry', inquiries: 'enquiry', prospects: 'prospect',
  fu: 'followup', fup: 'followup', followups: 'followup', followup: 'followup', follow: 'followup', followings: 'followup',
  cust: 'customer', customers: 'customer', clients: 'client',
  wa: 'whatsapp', whatsap: 'whatsapp', watsapp: 'whatsapp', whatsupp: 'whatsapp', whatapp: 'whatsapp',
  calls: 'call', calling: 'call', phones: 'phone', mobile: 'phone',
  // hr
  att: 'attendance', attend: 'attendance', attn: 'attendance', checkin: 'checkin', punchin: 'checkin', login: 'checkin',
  lv: 'leave', leaves: 'leave', holiday: 'holiday', holidays: 'holiday', hols: 'holiday',
  sal: 'salary', salaries: 'salary', payslip: 'payslip', payslips: 'payslip',
  employees: 'employee', members: 'member', users: 'user',
  // daily work
  todo: 'todo', todos: 'todo', tasks: 'task', reminders: 'reminder', remainder: 'reminder', remainders: 'reminder', alarm: 'alarm',
  notes: 'note', checklists: 'checklist',
  jobs: 'job', tickets: 'ticket', complaints: 'complaint', services: 'service',
  visits: 'visit', kms: 'km', kilometre: 'km', kilometres: 'km', kilometer: 'km', kilometers: 'km',
  // actions — weak on purpose (see ACTION)
  add: 'create', make: 'create', new: 'create', create: 'create', generate: 'create', raise: 'create', prepare: 'create',
  // summary
  summary: 'summary', summery: 'summary', overview: 'summary', stats: 'summary', figures: 'summary', numbers: 'summary', report: 'report', reports: 'report',
  monthly: 'month', months: 'month', mnth: 'month', todays: 'today',
  hi: 'hello', hey: 'hello', hii: 'hello', hai: 'hello', namaste: 'hello', vanakkam: 'hello',
  thanks: 'thank', thx: 'thank', ty: 'thank', thankyou: 'thank',
}

/** Two words that mean one thing. */
const PAIRS: Record<string, string> = {
  'follow up': 'followup', 'call back': 'callback', 'check in': 'checkin', 'punch in': 'checkin', 'check out': 'checkout', 'punch out': 'checkout',
  'to do': 'todo', 'pay slip': 'payslip', 'salary slip': 'payslip', 'week off': 'weekoff', 'what s app': 'whatsapp', 'whats app': 'whatsapp',
  'f u': 'followup', 'thank you': 'thank',
  // The Inventory Sales page ("inventory" alone also means the Billing Desk's own stock).
  'inventory sales': 'inventorysales', 'stock sales': 'inventorysales', 'store sales': 'storesales',
}

/** Action words help separate "add product" from "product stock" but never decide alone. */
const ACTION = 'create'
const WEIGHT = { key: 3, title: 2, also: 1 }
/** Fuzzy matches count a little less than exact ones. */
const TYPO = 0.9
const PREFIX = 0.8

export function normalise(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/(\p{L})[-'’](\p{L})/gu, '$1$2') // to-do → todo, follow-up → followup, what's → whats
    // \p{M}: Tamil and Hindi vowel signs stay, so "சரி" and "हाँ" are still words (Latin accents went above).
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
}

/** Damerau-Levenshtein distance (optimal string alignment), giving up above `max`. */
export function distance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      rowMin = Math.min(rowMin, d[i][j])
    }
    if (rowMin > max) return max + 1
  }
  return d[a.length][b.length]
}

const allowedEdits = (word: string) => (word.length < 4 ? 0 : word.length <= 6 ? 1 : 2)

type Term = { term: string; fuzzy: number }

/** Words that only mean something as part of a pair ("check" in "check in"); known to the corrector. */
const PAIR_PARTS = [...new Set(Object.keys(PAIRS).flatMap((k) => k.split(' ')))].filter((w) => w.length >= 4)

/** The words articles are scored on: every article word plus every expansion. */
export function vocabulary(articles: Article[]): Set<string> {
  const v = new Set<string>(Object.values(SYN))
  for (const a of articles) for (const t of [...words(a.keys), ...words(a.title), ...words(a.also || '')]) v.add(t)
  return v
}

/** Raw text → canonical words (no spelling correction): used for article text. */
export function words(text: string): string[] {
  return pairUp(normalise(text).split(' ').filter(Boolean)).map((w) => SYN[w] || w).filter((w) => !STOP.has(w))
}

function pairUp(ws: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < ws.length; i++) {
    const two = i + 1 < ws.length ? PAIRS[`${ws[i]} ${ws[i + 1]}`] : undefined
    const three = i + 2 < ws.length ? PAIRS[`${ws[i]} ${ws[i + 1]} ${ws[i + 2]}`] : undefined
    if (three) { out.push(three); i += 2 }
    else if (two) { out.push(two); i += 1 }
    else out.push(ws[i])
  }
  return out
}

/** One typed word → the word it most likely means, and how sure that is (1 = exact). */
function correct(word: string, known: Set<string>, candidates: string[]): Term | null {
  const direct = (w: string) => (SYN[w] ? SYN[w] : known.has(w) ? w : null)
  const exact = direct(word) ?? (word.length > 3 && word.endsWith('s') ? direct(word.slice(0, -1)) : null) ?? (word.length > 4 && word.endsWith('es') ? direct(word.slice(0, -2)) : null)
  if (exact) return { term: exact, fuzzy: 1 }
  if (/^\d+$/.test(word)) return null
  const max = allowedEdits(word)
  if (max) {
    let best: { term: string; rank: number } | null = null
    for (const cand of candidates) {
      const d = distance(word, cand, max)
      if (d > max) continue
      // Ties: a word that starts with the typed one, then the same first letter.
      const rank = d * 10 - (cand.startsWith(word) ? 5 : 0) - (cand[0] === word[0] ? 2 : 0)
      if (!best || rank < best.rank) best = { term: SYN[cand] || cand, rank }
    }
    if (best) return { term: best.term, fuzzy: TYPO }
  }
  if (word.length >= 4) {
    const starts = candidates.filter((v) => v.startsWith(word)).sort((a, b) => a.length - b.length)
    if (starts.length) return { term: SYN[starts[0]] || starts[0], fuzzy: PREFIX }
  }
  return null
}

/** A typed question → canonical words (each once) and the words nothing matched. */
export function understand(query: string, vocab: Set<string>): { terms: Term[]; unknown: string[] } {
  const known = new Set([...vocab, ...PAIR_PARTS])
  const candidates = [...known, ...Object.keys(SYN).filter((k) => k.length >= 4)]
  const raw = pairUp(normalise(query).split(' ').filter(Boolean))
  const first = raw.map((w) => (STOP.has(w) ? { term: w, fuzzy: 1, stop: true } : { ...(correct(w, known, candidates) ?? { term: w, fuzzy: 0 }), stop: false }))
  const terms: Term[] = []
  const unknown: string[] = []
  for (let i = 0; i < first.length; i++) {
    // Pair again after correction: "folow up" → "follow up" → followup.
    const pair = i + 1 < first.length ? PAIRS[`${first[i].term} ${first[i + 1].term}`] : undefined
    if (pair) {
      terms.push({ term: SYN[pair] || pair, fuzzy: Math.min(first[i].fuzzy || 1, first[i + 1].fuzzy || 1) })
      i += 1
      continue
    }
    const t = first[i]
    if (t.stop) continue
    if (t.fuzzy > 0 && vocab.has(t.term)) terms.push({ term: t.term, fuzzy: t.fuzzy })
    else unknown.push(raw[i])
  }
  const seen = new Set<string>()
  return { terms: terms.filter((t) => (seen.has(t.term) ? false : (seen.add(t.term), true))), unknown }
}

type Index = Map<string, number>
const cache = new WeakMap<Article, Index>()
function index(a: Article): Index {
  let m = cache.get(a)
  if (m) return m
  m = new Map()
  const put = (text: string, w: number) => {
    for (const t of words(text)) m!.set(t, Math.max(m!.get(t) || 0, t === ACTION ? 1 : w))
  }
  put(a.also || '', WEIGHT.also)
  put(a.title, WEIGHT.title)
  put(a.keys, WEIGHT.key)
  cache.set(a, m)
  return m
}

export type Scored = { article: Article; score: number }
export function score(terms: Term[], articles: Article[]): Scored[] {
  return articles
    .map((article) => {
      const ix = index(article)
      return { article, score: terms.reduce((s, t) => s + (ix.get(t.term) || 0) * t.fuzzy, 0) }
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
}

export type Reply =
  | { kind: 'answer'; article: Article; score: number }
  | { kind: 'suggest'; articles: Article[] }
  | { kind: 'summary'; period: 'today' | 'month' }
  | { kind: 'inventory' }
  | { kind: 'warranty'; code: string }
  | { kind: 'store'; focus: StoreFocus; store: string; period: PeriodKey }
  | { kind: 'create'; form: FormKey }
  | { kind: 'hello' }
  | { kind: 'thanks' }
  | { kind: 'none' }

/**
 * "Add a new customer", "new lead": Mango fills in that form by conversation. The how-to guide for
 * it is in the list only for people who may add one, so nobody else is offered the form. "How do I
 * add a customer" still gets the guide.
 */
export type FormKey = 'customer' | 'lead' | 'service'
export const FORM_ARTICLE: Record<FormKey, string> = { customer: 'customers', lead: 'add-lead', service: 'service-job' }
const CREATE =
  /\b(?:add|create|new|register|make|enter|save)(?:\s+(?:a|an|the|one|new|another|fresh|me|up))*\s+(customer|client|party|lead|enquiry|inquiry|prospect|service ticket|ticket|service request|service job|complaint)\b/
const HOW = /\b(how|where|steps?|guide|explain|teach|way|can i|should i|what is|tutorial)\b/

/** A store's sales report, or the products that move fastest (sell most). */
export type StoreFocus = 'sales' | 'fast'
export type PeriodKey = 'today' | 'yesterday' | 'week' | 'month' | 'lastmonth' | 'days30' | 'year' | 'all'

/** An answer needs one strong word (or two weaker ones) and a clear lead over the next article. */
const ANSWER_AT = 2.5
const CLEAR_LEAD = 1.4
/** Below this nothing is close enough to suggest. */
const SUGGEST_AT = 1.5

/**
 * Inventory Sales (the inventory software): its guide is in the list only for people who may open the
 * page, and the warranty check's only for those who may check warranties, so the figures and the
 * check below are offered to nobody else.
 */
export const INVENTORY_ARTICLE = 'inventory-software'
export const WARRANTY_ARTICLE = 'warranty-check'
/** What the inventory figures are about: "inventory sales summary", "stock today", "dispatches this month". */
const INVENTORY_WORDS = new Set(['inventorysales', 'stock', 'dispatch', 'warehouse'])
/** Words that ask for figures rather than steps: "how much stock", "total dispatches". */
const FIGURE_WORDS = new Set(['much', 'many', 'total', 'count', 'figure', 'figures'])
const WARRANTY_WORDS = ['warranty', 'serial', 'barcode']

/**
 * A serial number or barcode in the question: letters and digits together, or 6 or more digits (with
 * `digitsOnly`). A QR code's text counts up to its first comma, as on the Warranty check.
 */
export function serialIn(query: string, digitsOnly = true): string | null {
  for (const raw of query.split(/\s+/)) {
    const w = raw.split(',')[0].replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')
    if (w.length < 4 || w.length > 60 || !/^[A-Za-z0-9][A-Za-z0-9/_.-]*$/.test(w) || !/\d/.test(w)) continue
    if (/[A-Za-z]/.test(w) || (digitsOnly && w.length >= 6)) return w
  }
  return null
}

/** "moving fast", "fast moving", "top selling", "best sellers", "most sold", "high demand". */
const FAST =
  /\b(fast\w*|quick\w*)\b.*\b(mov\w*|sell\w*|sold)\b|\b(mov\w*|sell\w*)\b.*\b(fast\w*|quick\w*)\b|\b(top|best|most|highest|high)\s+(\w+\s+)?(selling|sold|moving|sellers?|movers?|demand)\b|\bbest\s?sellers?\b/
const SALES = /\b(sales|sale|sold|selling|revenue|business|turnover)\b/
const REPORT = /\b(reports?|summary|performance|details)\b/
/** Words that say a store is meant, without naming one. */
const STORE_WORDS = new Set('shop shops store stores branch branches showroom outlet outlets warehouse warehouses godown godowns depot counter location place area'.split(' '))
/** Words of a store-sales question that are not the store's name. */
const NOT_A_NAME = new Set(
  [
    'sales sale sold sell sells selling seller sellers revenue business turnover report reports summary details detail performance status figures figure numbers',
    'fast fastest faster quick quickly moving move moves movement mover movers top best most highest high demand product products item items model models',
    'which need know want list see check find much many total count units unit value inventory stock also only just now currently sir madam',
    'today todays yesterday week weeks weekly month months monthly year years yearly last past previous this current all time overall ever till date far days day',
    'target targets goal goals growth trend trends graph chart analysis compare comparison data kindly provide share send wise per each every brand brands category categories person persons people staff',
  ]
    .join(' ')
    .split(' '),
)

/** The period a question asks about, if it names one. */
export function periodIn(query: string): PeriodKey | null {
  const n = normalise(query)
  if (/\b(all time|overall|ever|till date|so far|since start)\b/.test(n)) return 'all'
  if (/\b(last|previous|past) month\b/.test(n)) return 'lastmonth'
  if (/\byesterday\b/.test(n)) return 'yesterday'
  if (/\btodays?\b/.test(n)) return 'today'
  if (/\b(30|thirty) days\b/.test(n)) return 'days30'
  if (/\bweek\b|\bweekly\b|\b7 days\b/.test(n)) return 'week'
  if (/\bmonth\b|\bmonthly\b/.test(n)) return 'month'
  if (/\byear\b|\byearly\b/.test(n)) return 'year'
  return null
}

/** The store a question names ("sales report on north depot shop" → "north"); '' when none. */
export function storeIn(query: string, vocab: Set<string>): string {
  return normalise(query)
    .split(' ')
    .filter((w) => w && !STOP.has(w) && !NOT_A_NAME.has(w) && !STORE_WORDS.has(w) && !/^\d+$/.test(w) && !vocab.has(SYN[w] || w))
    .join(' ')
}

/**
 * What to answer. `articles` must already be limited to what the person may use. `stores: false`
 * leaves out store sales (the answer to give when no store has the name typed).
 */
export function reply(query: string, articles: Article[], { stores = true } = {}): Reply {
  const vocab = vocabulary(articles)
  for (const w of ['summary', 'today', 'month', 'hello', 'thank']) vocab.add(w)
  const { terms, unknown } = understand(query, vocab)
  const has = (w: string) => terms.some((t) => t.term === w)
  const SUMMARY_WORDS = ['today', 'month', 'summary', 'report', 'hello', 'thank']
  const content = terms.filter((t) => !SUMMARY_WORDS.includes(t.term))
  const period = has('month') ? 'month' : 'today'

  // "check warranty CV2410A00123", or the serial number alone: the warranty of that unit.
  if (articles.some((a) => a.id === WARRANTY_ARTICLE)) {
    const asked = WARRANTY_WORDS.some(has)
    // Alone, only something that looks like a serial number: 8 or more letters and digits together.
    const alone = !asked && query.trim().split(/\s+/).length === 1 ? serialIn(query, false) : null
    const code = asked ? serialIn(query) : alone && alone.length >= 8 ? alone : null
    if (code) return { kind: 'warranty', code }
  }

  // "Hey Mango, add a new customer": that form, by conversation.
  {
    const n = normalise(query)
    const m = n.match(CREATE)
    if (m && !HOW.test(n)) {
      const form: FormKey = /^(customer|client|part)/.test(m[1]) ? 'customer' : /^(service|ticket|complaint)/.test(m[1]) ? 'service' : 'lead'
      if (articles.some((a) => a.id === FORM_ARTICLE[form])) return { kind: 'create', form }
    }
  }

  // "sales report on north depot", "which product is moving fast in north": that store's sales, from
  // the inventory software ("moving fast" with no store: the whole company's).
  if (stores && articles.some((a) => a.id === INVENTORY_ARTICLE)) {
    const n = normalise(query)
    const store = storeIn(query, vocab)
    if (FAST.test(n)) return { kind: 'store', focus: 'fast', store, period: periodIn(query) || 'days30' }
    const shop = n.split(' ').some((w) => STORE_WORDS.has(w))
    if (store && (SALES.test(n) || (shop && REPORT.test(n)))) return { kind: 'store', focus: 'sales', store, period: periodIn(query) || 'month' }
  }

  // "today summary", "this month summary", "summary", or just "today" / "this month" / "today report".
  if (has('summary') && !content.length) return { kind: 'summary', period }
  if ((has('today') || has('month')) && !content.length && !unknown.length) return { kind: 'summary', period }

  // "inventory sales summary", "how much stock", "dispatches today": the inventory software's figures.
  const figures = has('summary') || has('today') || has('month') || normalise(query).split(' ').some((w) => FIGURE_WORDS.has(w))
  const about = content.filter((t) => !FIGURE_WORDS.has(t.term))
  if (figures && about.length && about.every((t) => INVENTORY_WORDS.has(t.term)) && articles.some((a) => a.id === INVENTORY_ARTICLE)) return { kind: 'inventory' }

  // Only spelling guesses and as many words we don't know: too unsure to answer ("fly a kite").
  if (terms.length && terms.every((t) => t.fuzzy < 1) && unknown.length >= terms.length) return { kind: 'none' }

  const ranked = score(terms, articles)
  const [top, second] = ranked
  if (top && top.score >= ANSWER_AT && top.score >= (second?.score || 0) * CLEAR_LEAD) return { kind: 'answer', article: top.article, score: top.score }
  if (top && top.score >= SUGGEST_AT) {
    const floor = Math.max(1, top.score / 2)
    return { kind: 'suggest', articles: ranked.filter((s) => s.score >= floor).slice(0, 3).map((s) => s.article) }
  }
  if (has('hello') && !content.length) return { kind: 'hello' }
  if (has('thank') && !content.length) return { kind: 'thanks' }
  return { kind: 'none' }
}
