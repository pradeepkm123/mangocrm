/**
 * Mango fills in a form by conversation ("add a new customer"): it asks for each field the form asks
 * for, takes several details from one sentence ("mobile 98400 12345, company Sample Traders"), lets
 * the person correct any of them ("change the phone to …"), skip the ones that are not required, and
 * stop. The fields, and which are required, come from the server (GET /assist/forms), built from the
 * create form's own validator; every answer is checked there too (POST /assist/forms/:key/check).
 * Nothing is saved until the person says yes, and then only through the usual create endpoint.
 *
 * Pure functions (no React, no network): HelpPanel runs the conversation and the checks.
 */

export type FieldKind = 'name' | 'text' | 'phone' | 'email' | 'pincode' | 'gstin' | 'choice' | 'amount' | 'customer'
export type FormField = { name: string; label: string; kind: FieldKind; options?: string[]; ask: boolean; required: boolean }
export type FormDef = { key: string; title: string; post: string; open: string; named: string[]; fields: FormField[] }

export type Draft = {
  form: string
  values: Record<string, string>
  /** How a value is shown and said when it is an id: a customer's name. */
  shown?: Record<string, string>
  skipped: string[]
  /** The field being asked; null while waiting for "yes, save it". */
  asking: string | null
  stage: 'filling' | 'confirm' | 'saving' | 'saved' | 'cancelled'
  /** A lead with the same phone or email exists, and the person said to save anyway. */
  allowDuplicate?: boolean
  /** The saved record, and where it opens. */
  saved?: { id: string; to: string }
}

/** What the person said, read against the form: a command, or values for fields. */
export type Heard =
  | { kind: 'cancel' }
  | { kind: 'yes' }
  | { kind: 'skip' }
  | { kind: 'anyway' }
  | { kind: 'values'; values: Record<string, string> }
  | { kind: 'unclear' }

const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{M}\p{N}@.+\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
/** Words people put around an answer: "please", "hey mango", "ok". */
const bare = (s: string) =>
  clean(s)
    .replace(/^(hey|hi|ok|okay|hello|vanakkam|namaste|namaskar)? ?mango\b ?/, '')
    .replace(/\b(please|pls|plz|kindly)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()

const CANCEL = /^(cancel|stop|never ?mind|forget it|quit|exit|abort|leave it)( it| this| that| the form)?$/
const YES = /^(yes|yeah|yep|yup|ya|ok|okay|sure|confirm|correct|right|go ahead|do it|done|haan|haa|ha|aama|aamaa|sari|save|save it|yes save|yes save it|yes please|add it|create it)$/
const SKIP = /^(skip|skip it|no|none|nothing|nope|not now|later|na|n a|nil|dont know|i dont know|not available|no thanks|leave blank|blank|empty|not there|there is none|no company)$/
const ANYWAY = /^(save|add|create)( it)? anyway$|^anyway$/

/** Words that name a field when someone says it ("his mobile number is …"); longest first. */
const ALIASES: Record<string, string[]> = {
  name: ['customer name', 'full name', 'name'],
  firstName: ['first name', 'name'],
  lastName: ['last name', 'surname', 'second name'],
  phone: ['mobile number', 'phone number', 'contact number', 'mobile no', 'phone no', 'mobile', 'phone', 'contact', 'number'],
  company: ['company name', 'company', 'firm name', 'firm', 'business name'],
  email: ['email address', 'email id', 'mail id', 'email', 'e mail', 'mail'],
  address: ['billing address', 'address'],
  city: ['city', 'town'],
  state: ['state'],
  pincode: ['pin code', 'pincode', 'postal code', 'zip code', 'zip', 'pin'],
  gstin: ['gst number', 'gstin number', 'gstin', 'gst no', 'gst'],
  interest: ['interested in', 'requirement', 'interest', 'looking for', 'needs'],
  priority: ['priority'],
  location: ['location', 'area', 'place'],
  source: ['source', 'came from', 'came through'],
  value: ['expected value', 'deal value', 'value', 'budget', 'amount'],
  customerId: ['customer name', 'customer'],
  issueType: ['problem', 'issue', 'complaint', 'fault'],
  product: ['product', 'model', 'device'],
  description: ['details', 'description', 'notes'],
}

const DIGIT: Record<string, string> = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' }

/** A number said next: digits, or digits spelled out ("nine eight …"). */
const NUMBER_NEXT = /^(?:(?:about|around|approx|approximately|rs\.?|rupees|inr)\s+)?(?:[+\d]|(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|double|triple)\b)/
/**
 * Does what follows a field's name look like that field's value? A shop called "Sample Mobiles" or
 * "Sample Phone Stores" names no mobile number: only a number after "mobile" does.
 */
function looksLike(f: FormField, after: string): boolean {
  const a = after.trim()
  switch (f.kind) {
    case 'phone':
    case 'pincode': {
      // At least six digits in a row ("Sample Number One Traders" has one).
      const run = a.split(' ').findIndex((w) => !(DIGIT[w] !== undefined || w === 'double' || w === 'triple' || /^[+\d-]+$/.test(w)))
      return spokenDigits(a.split(' ').slice(0, run < 0 ? undefined : run).join(' ')).length >= 6
    }
    case 'amount':
    case 'gstin':
      return NUMBER_NEXT.test(a)
    case 'email':
      return /^\S+@|^\S+ at\b/.test(a)
    default:
      return true
  }
}

/** "nine eight four double zero …" → "98400…" (speech often spells numbers out). */
export function spokenDigits(s: string): string {
  const words = clean(s).split(' ')
  let out = ''
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    const times = w === 'double' ? 2 : w === 'triple' ? 3 : 0
    if (times && i + 1 < words.length) {
      const d = DIGIT[words[i + 1]] ?? (/^\d$/.test(words[i + 1]) ? words[i + 1] : '')
      if (d) {
        out += d.repeat(times)
        i += 1
        continue
      }
    }
    if (DIGIT[w] !== undefined) out += DIGIT[w]
    else if (/^[\d+-]+$/.test(w)) out += w.replace(/-/g, '')
  }
  return out
}

/** "45,000", "45 thousand", "1.5 lakh", "2 crore" → "45000"; '' when there is no amount. */
export function spokenAmount(s: string): string {
  const m = clean(s.replace(/(\d),(?=\d)/g, '$1')).match(/(\d+(?:\.\d+)?)\s*(k|thousand|lakh|lakhs|lac|lacs|crore|crores|cr)?\b/)
  if (!m) return ''
  const n = Number(m[1]) * ({ k: 1e3, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, cr: 1e7 }[m[2] as string] || 1)
  return String(Math.round(n))
}

/** "ravi at example dot com" → "ravi@example.com". */
export function spokenEmail(s: string): string {
  const t = clean(s)
    .replace(/\s+at the rate( of)?\s+|\s+at\s+/g, '@')
    .replace(/\s+dot\s+/g, '.')
    .replace(/\s+underscore\s+/g, '_')
    .replace(/\s+/g, '')
  const m = t.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/)
  return m ? m[0] : t
}

/** Words spoken in small letters ("sample traders") → "Sample Traders"; mixed case is kept. */
const titleCase = (s: string) => (s === s.toLowerCase() ? s.replace(/(^|\s)(\p{L})/gu, (_, sp: string, c: string) => sp + c.toUpperCase()) : s)

/** One field's value from what was said for it. '' when nothing usable was said. */
export function valueFor(field: FormField, said: string): string {
  const raw = said.trim().replace(/^(it is|its|it s|is|the|their|his|her)\s+/i, '').replace(/[.\s]+$/, '')
  switch (field.kind) {
    case 'phone': {
      const d = spokenDigits(raw)
      return d.replace(/^\+?91(?=\d{10}$)/, '')
    }
    case 'pincode':
      return spokenDigits(raw)
    case 'email':
      return spokenEmail(raw)
    case 'gstin':
      return raw.replace(/[\s-]/g, '').toUpperCase()
    case 'amount':
      return spokenAmount(raw)
    case 'choice': {
      const w = clean(raw)
      return field.options?.find((o) => new RegExp(`\\b${o.toLowerCase()}\\b`).test(w)) || raw
    }
    case 'name':
      return titleCase(raw.replace(/\s+/g, ' '))
    case 'customer':
      return raw.replace(/\s+/g, ' ')
    default:
      return field.name === 'company' || field.name === 'city' || field.name === 'state' ? titleCase(raw) : raw
  }
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Details named in a sentence: "mobile 98400 12345 and company Sample Traders" → { phone, company }.
 * An email address or GSTIN counts even without its name.
 */
export function namedValues(form: FormDef, said: string): Record<string, string> {
  return parse(form, said).values
}

/** The named details, and the words before the first of them ("Ravi, mobile …" → "ravi"). */
function parse(form: FormDef, said: string): { values: Record<string, string>; rest: string } {
  const text = ` ${clean(said)} `
  const out: Record<string, string> = {}
  const byName = new Map(form.fields.map((f) => [f.name, f]))
  // Every place a field is named, longest names first, without overlaps.
  const spots: { field: string; start: number; end: number }[] = []
  const names = form.fields.flatMap((f) => (ALIASES[f.name] || [f.label.toLowerCase()]).map((a) => ({ field: f.name, alias: a }))).sort((a, b) => b.alias.length - a.alias.length)
  for (const { field, alias } of names) {
    const re = new RegExp(`\\s${esc(alias)}(?:\\s+(?:is|=|:|as|was))?\\s`, 'g')
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0
      const end = start + m[0].length - 1
      if (spots.some((s) => start < s.end && end > s.start)) continue
      if (!looksLike(byName.get(field)!, text.slice(end))) continue
      spots.push({ field, start, end })
    }
  }
  spots.sort((a, b) => a.start - b.start)
  spots.forEach((s, i) => {
    const until = spots[i + 1]?.start ?? text.length
    let v = text.slice(s.end, until).trim()
    v = v.replace(/\s*(,|and|with|his|her|their|the|also)$/g, '').replace(/\s*(,|and|with|his|her|their|the|also)$/g, '').trim()
    const f = byName.get(s.field)
    const value = f && v ? valueFor(f, v) : ''
    if (f && value && !out[s.field]) out[s.field] = value
  })
  let rest = (spots.length ? text.slice(0, spots[0].start) : text).trim()
  // Without a name before them.
  if (byName.has('email') && !out.email) {
    const m = said.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/)
    if (m) {
      out.email = m[0].toLowerCase()
      rest = rest.replace(m[0].toLowerCase(), ' ')
    }
  }
  if (byName.has('gstin') && !out.gstin) {
    const m = said.toUpperCase().match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/)
    if (m) {
      out.gstin = m[0]
      rest = rest.replace(m[0].toLowerCase(), ' ')
    }
  }
  if (byName.has('phone') && !out.phone) {
    const m = said.match(/(?:\+?91[\s-]?)?\b\d[\d\s-]{8,13}\d\b/)
    const d = m ? m[0].replace(/[\s-]/g, '').replace(/^\+?91(?=\d{10}$)/, '') : ''
    if (d.length >= 10 && d.length <= 13) {
      out.phone = d
      rest = rest.replace(clean(m![0]), ' ')
    }
  }
  // "called Sample Traders" / "named …": the record's name.
  // The name ends where another detail starts: "mobile 98…" (a number must follow, as in "Sample
  // Mobiles" it is part of the name), a bare number, or "company …".
  const called = said.match(/\b(?:named|called|name is|name's)\s+(.+?)(?=,|\s+and\s+|\s+with\s+|\s+from\s+|\s+(?:mobile|phone|contact|number)(?:\s+(?:number|no))?(?:\s+(?:is|:))?\s+(?:[+\d]|(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|double|triple)\b)|\s+\+?\d[\d\s-]{7,}\d|\s+company|$)/i)
  if (called && !form.named.some((n) => out[n])) Object.assign(out, splitName(form, called[1]))
  if (form.named.length > 1 && out[form.named[0]] && !out[form.named[1]]) Object.assign(out, splitName(form, out[form.named[0]]))
  return { values: out, rest: rest.replace(/\s+/g, ' ').replace(/^(and|with|,)\s+|\s+(and|with|,)$/g, '').trim() }
}

/** A full name into the form's name fields: a lead's first and last name, a customer's one name. */
export function splitName(form: FormDef, name: string): Record<string, string> {
  const n = titleCase(name.trim().replace(/\s+/g, ' '))
  if (!n) return {}
  if (form.named.length < 2) return { [form.named[0]]: n }
  const [first, ...rest] = n.split(' ')
  return rest.length ? { [form.named[0]]: first, [form.named[1]]: rest.join(' ') } : { [form.named[0]]: first }
}

/** The details in the sentence that started the form: "add a customer called … mobile …". */
export function fromStart(form: FormDef, said: string): Record<string, string> {
  return namedValues(form, said)
}

/** What a reply means while the form is open. */
export function hear(form: FormDef, d: Draft, said: string): Heard {
  const b = bare(said)
  if (!b) return { kind: 'unclear' }
  if (CANCEL.test(b)) return { kind: 'cancel' }
  if (ANYWAY.test(b)) return { kind: 'anyway' }
  if (d.stage === 'confirm' && YES.test(b)) return { kind: 'yes' }
  const asked = d.asking ? form.fields.find((f) => f.name === d.asking) : null
  if (asked && SKIP.test(b)) return { kind: 'skip' }
  // "change the phone to …", "no, the name is …": named details win over the question asked.
  const { values: named, rest } = parse(form, said.replace(/^\s*no[,.]?\s+/i, '').replace(/\b(change|update|correct|make|set)\s+(the\s+)?/i, '').replace(/\s+to\s+/i, ' is '))
  if (asked) {
    if (asked.name in named) return { kind: 'values', values: named }
    if (Object.keys(named).length) {
      // "Ravi, mobile 98400 12345": the words before the named details answer the question.
      const own = rest ? (asked.kind === 'name' && form.named[0] === asked.name ? splitName(form, valueFor(asked, rest)) : { [asked.name]: valueFor(asked, rest) }) : {}
      return { kind: 'values', values: { ...Object.fromEntries(Object.entries(own).filter(([, v]) => v)), ...named } }
    }
    // The answer to the question: a lead's full name fills both of its name fields.
    if (asked.kind === 'name' && form.named[0] === asked.name && !d.values[form.named[1] ?? '']) return { kind: 'values', values: splitName(form, valueFor(asked, said)) }
    const v = valueFor(asked, said)
    return v ? { kind: 'values', values: { [asked.name]: v } } : { kind: 'unclear' }
  }
  return Object.keys(named).length ? { kind: 'values', values: named } : { kind: 'unclear' }
}

/** The next field to ask: the first asked field without a value that was not skipped. */
export function nextField(form: FormDef, d: Pick<Draft, 'values' | 'skipped'>): FormField | null {
  return form.fields.find((f) => f.ask && !d.values[f.name] && !d.skipped.includes(f.name)) || null
}

const article = (w: string) => (/^[aeiou]/i.test(w) ? 'an' : 'a')

/** Mango's question for a field. */
export function question(form: FormDef, f: FormField): string {
  if (f.kind === 'choice' && f.options?.length) return `Is this ${form.title} ${f.options.slice(0, -1).join(', ')} or ${f.options[f.options.length - 1]}?${f.required ? '' : ' (Say “skip” to leave it.)'}`
  return `What is the ${form.title}’s ${f.label}?${f.required ? '' : ' (Say “skip” if there is none.)'}`
}

/** What the person is asked to say before saving. */
export const confirmText = (form: FormDef) => `All the ${form.title} details are ready. Shall I save this ${form.title}?`

/** The record's name as said back: "Sample Traders", "Ravi Kumar". */
export const recordName = (form: FormDef, values: Record<string, string>, shown: Record<string, string> = {}) => form.named.map((n) => shown[n] || values[n]).filter(Boolean).join(' ')

/** Optional details not asked one by one, offered before saving ("Add email"). */
export const extras = (form: FormDef, d: Draft) => form.fields.filter((f) => !f.ask && !d.values[f.name])

/** "a customer" / "an enquiry". */
export const aTitle = (form: FormDef) => `${article(form.title)} ${form.title}`

/** A new draft, with what the first sentence already said. */
export function startDraft(form: FormDef, said: string): Draft {
  const values = fromStart(form, said)
  const d: Draft = { form: form.key, values, skipped: [], asking: null, stage: 'filling' }
  const next = nextField(form, d)
  return next ? { ...d, asking: next.name } : { ...d, stage: 'confirm' }
}

/** The draft after some values were accepted (checked): asks the next field, or for "yes". */
export function advance(form: FormDef, d: Draft): Draft {
  const next = nextField(form, d)
  return next ? { ...d, asking: next.name, stage: 'filling' } : { ...d, asking: null, stage: 'confirm' }
}

/** The body for the create endpoint: the given values only (empty ones left out). */
export function body(form: FormDef, d: Draft): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of form.fields) if (d.values[f.name]) out[f.name] = d.values[f.name]
  if (d.allowDuplicate) out.allowDuplicate = true
  return out
}
