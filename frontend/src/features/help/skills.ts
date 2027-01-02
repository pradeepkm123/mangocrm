/**
 * Mango's business skills (POST /assist/run): which one a sentence asks for, and with what. English,
 * plus common Tamil and Hindi words (in their own script, and as typed in English letters). Only
 * skills the server lists for this person (GET /assist/mango) are ever matched; the server checks
 * their permission and the company's level again on every run.
 *
 * Pure functions: no React, no network.
 */

export type SkillId =
  | 'leads.pending'
  | 'sales.compare'
  | 'finance.outstanding'
  | 'billing.invoice'
  | 'purchase.new'
  | 'finance.payment'
  | 'finance.credit'
  | 'hr.absent'
  | 'inventory.out'
  | 'service.assign'
  | 'tasks.delegate'
  | 'tasks.delegations'
  | 'exec.insights'
  | 'exec.summary'
  | 'memory.save'
  | 'memory.find'
  | 'memory.forget'
  | 'objectives.progress'
  | 'knowledge.answer'
  | 'forecast.stock'
  | 'forecast.payments'

export type Tone = 'ok' | 'warn' | 'bad'
/** One answer card (see the server's agents/common.js). */
export type SkillAnswer = {
  skill: SkillId
  agent: string
  level: number
  title: string
  say: string
  stats?: { label: string; value: string; note?: string; tone?: Tone }[]
  rows?: { title: string; sub?: string; right?: string; tone?: Tone; to?: string }[]
  more?: { label: string; to: string }
  open?: string
  choices?: { label: string; sub?: string; args: Record<string, unknown> }[]
  proposal?: { action: string; needs: 'confirm' | 'password'; args: Record<string, unknown> }
  done?: boolean
  empty?: boolean
}
export type MangoInfo = {
  settings: {
    maxLevel: number
    /** A lower level for one agent, or for one action, under maxLevel. */
    agents: Partial<Record<string, number>>
    skills: { id: string; level: number }[]
    /** The pause switch: everything at level 0, background work stopped. */
    paused: boolean
    briefing: { on: boolean; time: string }
    handsFree: boolean
    employeeVoices: boolean
  }
  skills: { id: SkillId; agent: string; level: number }[]
  /** Actions the person may do on their page that Mango does only with an approval. */
  ask: { id: SkillId; agent: string; level: number }[]
  voice: { allowed: boolean; enrolled: boolean; lock: boolean; samples: number; consentAt: string | null; updatedAt: string | null }
}
export type Ask = { skill: SkillId; args: Record<string, unknown> } | { skill: SkillId; missing: string }

const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{M}\p{N}@.,+\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
const HOW = /\b(how (do|can|to|should)|where (do|can|is)|steps to|guide me|explain|teach me|tutorial)\b/
const tidy = (s: string) => s.replace(/^[\s,.:-]+|[\s,.?!:-]+$/g, '').replace(/\s+/g, ' ').trim()
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** "5000", "5,000", "5 thousand", "1.5 lakh" → rupees; null when no amount. */
export function amountIn(s: string): number | null {
  const m = s.replace(/(\d),(?=\d)/g, '$1').match(/(\d+(?:\.\d+)?)\s*(k|thousand|lakh|lakhs|lac|crore|cr)?\b/i)
  if (!m) return null
  const n = Number(m[1]) * ({ k: 1e3, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, crore: 1e7, cr: 1e7 }[(m[2] || '').toLowerCase()] || 1)
  return n > 0 ? Math.round(n * 100) / 100 : null
}
const MODES: [RegExp, string][] = [
  [/\bupi|gpay|google pay|phonepe|paytm\b/, 'UPI'],
  [/\bcash\b/, 'Cash'],
  [/\bcard\b/, 'Card'],
  [/\bcheque|check\b/, 'Cheque'],
  [/\bbank|neft|rtgs|imps|transfer\b/, 'Bank transfer'],
]

/** "today" / "tomorrow" in a sentence → YYYY-MM-DD (India time). */
function dayIn(s: string): string | undefined {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  if (/\btomorrow\b|\bkal\b|நாளை|कल/.test(s)) return new Date(Date.parse(`${today}T00:00:00Z`) + 864e5).toISOString().slice(0, 10)
  return undefined
}

/** What follows "for …" / "from …" / "to …" up to the next detail. The dot of "Mr." / "Dr." does not end the name. */
const after = (s: string, words: string) => {
  const m = s.replace(/\b(mr|mrs|ms|dr|smt|shri)\.\s*/g, '$1 ').match(new RegExp(`\\b(?:${words})\\s+(.+?)(?=\\s+(?:by|via|through|in|of|for|from|with|on|amount|rs|rupees|₹)\\b|[,.]|$)`))
  return m ? tidy(m[1].replace(/^(the|a|an|mr|mrs|ms|m s)\s+/, '')) : ''
}

/** The id of the record whose page is open: /services/<id>, /customers/<id>. */
export const pageId = (pathname: string, base: string) => pathname.match(new RegExp(`^/${base}/([a-f0-9]{24})(?:/|$)`))?.[1] || null

/**
 * The skill a sentence asks for, among `mine`. A skill that needs something not said (which ticket)
 * comes back with `missing`, for Mango to ask.
 */
export function skillIntent(said: string, mine: Set<string>, pathname = '/'): Ask | null {
  const s = clean(said)
  if (!s || HOW.test(s)) return null
  const has = (id: SkillId) => mine.has(id)

  // ---- Memory: "remember that …", "what do you know about …", "forget …"
  if (has('memory.save')) {
    // On what was said (not the cleaned words): the note keeps its own capitals and figures.
    const m = said.trim().match(/^(?:(?:hey|ok|okay)?\s*mango[\s,]+)?(?:please\s+)?(?:remember|note down|make a note|keep in mind|yaad rakho|yaad rakhna|நினைவில் வை\S*|याद रख\S*)(?:\s+(?:that|this|ki))?[\s,:-]+(.{3,})$/i)
    if (m) {
      const FOR_ALL = /\b(for (everyone|everybody|all|the (whole )?company|the team)|company note)\b/i
      const text = tidy(m[1].replace(FOR_ALL, ''))
      if (text.length >= 3) return { skill: 'memory.save', args: { text: cap(text).slice(0, 500), scope: FOR_ALL.test(m[1]) ? 'company' : 'me' } }
    }
  }
  if (has('memory.forget')) {
    const m = s.match(/^(?:please\s+)?forget\s+(?:the\s+)?(?:note\s+)?(?:about\s+|that\s+)?(.{2,})$/)
    if (m && !/^(it|that|this|everything)$/.test(m[1])) return { skill: 'memory.forget', args: { q: tidy(m[1]) } }
  }
  if (has('memory.find')) {
    const m = s.match(/\bwhat (?:do|did) you (?:know|remember|have) (?:about|on|for) (.+)$/) || s.match(/\b(?:any )?notes? (?:about|on|for) (.+)$/)
    if (m) return { skill: 'memory.find', args: { q: tidy(m[1]) } }
    if (/\b(what (have|did) i (asked|ask|told|tell) you to remember|what do you remember|my notes|show (my )?notes|your notes)\b/.test(s)) return { skill: 'memory.find', args: {} }
  }

  // ---- Forecasts: "when will the cameras run out?", "who may pay late?" (before the summary: "predict" is asked here too)
  const soonWords = /\b(will|going to|when|how (long|soon)|soon|next (week|month)|forecast|predict\w*)\b/.test(s)
  const runOut = /\b(run(s|ning)? out|go(es)? out of stock)\b/.test(s) || (/\bstock\b/.test(s) && /\b(last|finish(es)?|forecast|predict\w*)\b/.test(s))
  if (has('forecast.stock') && ((soonWords && runOut && !/\b(pay|payment|invoice|target)\b/.test(s)) || /எப்போது தீரும்|कब ख़त्म|कब खत्म|kab khatam/.test(s))) {
    return { skill: 'forecast.stock', args: {} }
  }
  if (has('forecast.payments') && /\b(who|which customers?|customers?)\b.*\b(pay|paying) late\b|\b(late payers?|payment risk|risk of (late )?payment|likely to pay late|may not pay|might not pay)\b|தாமதமாக.*(பணம்|செலுத்த)|देर से (भुगतान|पेमेंट)|late payment kaun/.test(s)) {
    return { skill: 'forecast.payments', args: {} }
  }

  // ---- Executive: the business summary, what needs attention
  if (has('exec.summary') && /\b(business summary|complete (business )?summary|full (business )?summary|morning briefing|daily briefing|briefing|how is (my|the|our) business|business (today|status|update)|summary of (the |my )?business|executive summary)\b|வணிக(ச்)? சுருக்கம்|कारोबार का (हाल|सारांश)|बिज़नेस समरी|business ka haal/.test(s)) {
    return { skill: 'exec.summary', args: {} }
  }
  if (has('exec.insights') && /\b(what needs (my )?attention|needs attention|any (problems?|issues?|risks?|alerts?|warnings?)|what should i (worry|focus|look) (about|on|at)|predict\w*|insights?|red flags?|what is going wrong)\b|கவனிக்க வேண்டியது|ध्यान देने/.test(s)) {
    return { skill: 'exec.insights', args: {} }
  }

  // ---- Targets: "how are we doing on our targets?", "are we on track this month?"
  if (has('objectives.progress') && (/\b(targets?|objectives?|goals?)\b/.test(s) && /\b(how|status|progress|doing|on track|at risk|behind|show|our|my|this month|reached)\b/.test(s) || /\bare we on track\b|இலக்கு|लक्ष्य|target kitna/.test(s))) {
    return { skill: 'objectives.progress', args: {} }
  }
  // ---- Company documents: "what is our refund policy?", "company policy on leave"
  // (A question about doing something to a policy in the product, such as writing one, adding a version or making it current, is a how-to for the help articles.)
  const policyWork = /\b(write|writing|add|create|creating|upload|retire|draft)\b.{0,30}\bpolic(y|ies)\b|\bpolic(y|ies) versions?\b|\bmake (a |the |this )?polic(y|ies) current\b/.test(s)
  if (has('knowledge.answer') && !policyWork && /\b(polic(y|ies)|procedure|our (rules?|process|terms)|company (rules?|documents?|policy)|according to (our|the company s?) (documents?|policy))\b|கொள்கை|नीति/.test(s)) {
    return { skill: 'knowledge.answer', args: { question: tidy(said).slice(0, 300) } }
  }

  // ---- Service: "assign this installation to an available technician"
  if (has('service.assign') && /\b(assign|allot|allocate|give)\b/.test(s) && /\b(technician|engineer|tech|someone available|available person)\b/.test(s)) {
    const n = s.match(/\b(?:ticket|job|installation|complaint|service)\s*(?:no\.?|number|#)?\s*(\d{1,7})\b/)?.[1] || s.match(/#\s*(\d{1,7})\b/)?.[1]
    const here = pageId(pathname, 'services')
    if (n) return { skill: 'service.assign', args: { service: n } }
    if (here) return { skill: 'service.assign', args: { service: here } }
    return { skill: 'service.assign', missing: 'ticket' }
  }

  // ---- Tasks: "assign a follow-up task to the sales team", "how are the to-dos I gave going?"
  if (has('tasks.delegations') && /\b(delegated|to[ -]?dos? i (gave|assigned)|tasks? i (gave|assigned)|status of (the )?(delegated|team) (tasks?|to[ -]?dos?)|who (has|have) not (done|finished))\b/.test(s)) {
    return { skill: 'tasks.delegations', args: {} }
  }
  if (has('tasks.delegate')) {
    const m = s.match(/^(?:please\s+)?(?:assign|give|delegate|send|allot)\s+(?:a\s+|an\s+|the\s+)?(.+?)\s+(?:task\s+|to[ -]?do\s+|reminder\s+)?to\s+(.+)$/)
    if (m) {
      const title = tidy(m[1].replace(/\b(task|to[ -]?do|reminder)$/, '')).replace(/^follow ?-?up$/, 'Follow up')
      const to = tidy(m[2].replace(/\b(today|tomorrow|for today|for tomorrow|by tomorrow)\b/g, ''))
      if (title.length >= 2 && to) return { skill: 'tasks.delegate', args: { title: cap(title).slice(0, 300), to: to.slice(0, 120), ...(dayIn(s) ? { date: dayIn(s) } : {}) } }
    }
  }

  // ---- Finance
  if (has('finance.payment') && /\b(record|receive[d]?|got|add|enter|log|take|collect(ed)?)\b.*\b(payment|amount|money|cash)\b|\bpayment (of|received)\b/.test(s)) {
    const amount = amountIn(s)
    const customer = after(s, 'from')
    const mode = MODES.find(([re]) => re.test(s))?.[1]
    if (amount && customer) return { skill: 'finance.payment', args: { customer: customer.slice(0, 120), amount, ...(mode ? { mode } : {}) } }
    if (amount || customer) return { skill: 'finance.payment', missing: amount ? 'customer' : 'amount' }
  }
  if (has('finance.credit') && /\b(approve|allow|accept)\b.*\bcredit\b|\bcredit (requests?|approvals?)\b/.test(s)) {
    const customer = after(s, 'for|of')
    return { skill: 'finance.credit', args: customer && !/^(today|now)$/.test(customer) ? { customer } : {} }
  }
  if (has('finance.outstanding') && /\b(outstanding|pending|due|unpaid|overdue|balance)\s+(payments?|amounts?|dues|invoices?|money|bills?|collections?)\b|\b(who|which customers?) (owe|owes|has not paid|have not paid|hasnt paid|havent paid)\b|\breceivables?\b|\bpayments? (outstanding|pending|due)\b|நிலுவை|பாக்கி|बकाया|पेमेंट बाकी|baki payment|payment baki/.test(s)) {
    return { skill: 'finance.outstanding', args: {} }
  }
  if (has('billing.invoice') && /\b(create|make|raise|new|prepare|generate|start|open)\b.*\binvoices?\b|\binvoice (for|to)\b/.test(s)) {
    const customer = after(s, 'for|to')
    return { skill: 'billing.invoice', args: customer && !/^(him|her|them|this customer|the customer)$/.test(customer) ? { customer } : {} }
  }
  if (has('purchase.new') && /\b(create|make|raise|new|prepare|generate|start|place|open)\b.*\b(purchase order|purchase|po)\b/.test(s)) {
    const vendor = after(s, 'from|with|to')
    return { skill: 'purchase.new', args: vendor ? { vendor } : {} }
  }

  // ---- Sales: "compare this month's sales with last month"
  if (has('sales.compare') && (/\b(compare|comparison|versus|vs|against)\b.*\b(sales?|revenue|billing|business)\b|\b(sales?|revenue|billing)\b.*\b(compared?|versus|vs|against)\b|\b(sales?|revenue)\b.*\b(last|previous) month\b|\bhow (are|is) (my |our |the )?(sales|revenue)\b|\bsales (growth|trend)\b/.test(s) || /விற்பனை.*(ஒப்பி|கடந்த மாத)|बिक्री.*(तुलना|पिछले महीने)|sales compare/.test(s))) {
    return { skill: 'sales.compare', args: {} }
  }

  // ---- HR: "who is absent today?"
  if (has('hr.absent') && (/\b(who|anyone|anybody|which (staff|people|employees)|how many)\b.*\b(absent|on leave|not (come|came|in)|didnt come|did not come|not checked in|missing)\b|\babsent (today|people|staff|list)\b|\battendance today\b|\b(kaun|kon)\b.*\b(absent|nahi aaya|nahi aaye|chutti)\b/.test(s) || /வரவில்லை|விடுப்பில்|अनुपस्थित|गैरहाजिर|नहीं आया|नहीं आए|छुट्टी पर/.test(s))) {
    return { skill: 'hr.absent', args: {} }
  }

  // ---- Inventory: "which products are out of stock?"
  if (has('inventory.out') && (/\b(out of stock|no stock|zero stock|stock ?outs?|not in stock|stock (finished|over|khatam|nahi)|finished stock|running low|low stock)\b/.test(s) || /இருப்பு இல்லை|ஸ்டாக் இல்லை|स्टॉक (में )?नहीं|स्टॉक खत्म|आउट ऑफ स्टॉक/.test(s))) {
    return { skill: 'inventory.out', args: {} }
  }

  // ---- CRM: "show all pending enquiries"
  if (has('leads.pending') && (/\b(pending|open|new|active|current)\s+(enquir\w*|inquir\w*|leads?|prospects?)\b|\b(enquir\w*|inquir\w*|leads?)\b.*\b(pending|open|waiting)\b/.test(s) || /விசாரணை|पूछताछ|लीड्स?/.test(s))) {
    return { skill: 'leads.pending', args: {} }
  }
  return null
}

/** Mango's question for something a skill still needs. */
export const missingText: Record<string, string> = {
  ticket: 'Which ticket? Open it, or say its number, for example “assign ticket 123 to an available technician”.',
  amount: 'How much, and from which customer? For example “record a payment of 5,000 from Sample Traders by UPI”.',
  customer: 'From which customer? For example “record a payment of 5,000 from Sample Traders”.',
}
