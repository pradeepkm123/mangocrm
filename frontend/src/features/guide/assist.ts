import { FLOWS, flowById } from './tour/flows'
import { canGuide } from './tour/store'
import type { GuideItem, GuideToday } from './data'

/**
 * MangoFlo Guide in the Help panel: questions about the person's own day ("what's next?", "what is
 * overdue?", "guide me through recording a payment") are answered from today's plan — the same
 * permission-scoped data as the dashboard, never anything else. English, plus common Tamil and Hindi
 * phrasings. Anything else falls through to the Help guides.
 */

export type GuideIntent = 'next' | 'pending' | 'overdue' | 'schedule' | 'done' | 'continue' | 'page' | 'guide'

const HOW = /\bhow\b|எப்படி|कैसे/i
const RULES: [GuideIntent, RegExp][] = [
  ['guide', /\b(guide|walk|show|teach) me\b|\bstep by step\b|வழிகாட்டு|सिखा|गाइड कर/i],
  ['continue', /^(please )?(continue|resume|carry on)\b|தொடர|जारी रख/i],
  ['page', /\bthis (page|screen)\b|\bwhere am i\b|\bexplain (this|the page)\b|இந்த பக்க|(यह|ये|इस) (पेज|स्क्रीन)/i],
  ['next', /\bwhat(['’]?s| is)? next\b|\bnext (task|step|thing|job|work)\b|\bwhat (should|do|shall) i do\b|\bwhere (do|should) i start\b|\bstart my day\b|அடுத்து|अगला|आगे क्या|अब क्या/i],
  ['overdue', /\boverdue\b|\blate\b|\bmissed\b|\bdelay|தாமத|देरी|लेट|छूट गए/i],
  ['schedule', /\bschedule\b|\bmeetings?\b|\bcalendar\b|\bappointments?\b|அட்டவணை|சந்திப்பு|मीटिंग|शेड्यूल/i],
  ['done', /\bdone today\b|\bwhat (did|have) i (do|done|finish)|\bcompleted\b|\bfinished\b|\bmy progress\b|முடிந்த|पूरे किए|हो गया क्या/i],
  ['pending', /\bpending\b|\bleft to do\b|\bwhat(['’]?s| is) left\b|\bmy (work|tasks|plan|day)\b|\btoday['’]?s plan\b|\bplan for today\b|நிலுவை|மீதம்|बाकी|पेंडिंग/i],
]

/** The guidance question asked, if any. "How do I schedule a meeting" stays a Help question. */
export function guideIntent(q: string): GuideIntent | null {
  for (const [intent, re] of RULES) {
    if (!re.test(q)) continue
    if (HOW.test(q) && intent !== 'guide' && intent !== 'page') return null
    return intent
  }
  return null
}

const FLOW_WORDS: [string, RegExp][] = [
  ['field-checkin', /\bfield\b|\bvisit\b|களப்|फ़ील्ड|फील्ड|विज़िट/i],
  ['log-followup', /follow[\s-]?up|ஃபாலோ|फ़ॉलो|फॉलो/i],
  ['convert-quotation', /\bconvert|quotation to invoice|\b(make|create|raise) (an |the )?invoice|மேற்கோள்|कोटेशन/i],
  ['record-payment', /\bpayment|\bpaid\b|\bcollect|பணம்|भुगतान|पेमेंट/i],
  ['assign-technician', /\bassign|\btechnician|\ballocate|டெக்னீஷியன்|टेक्नीशियन/i],
  ['start-job', /\bstart (the |a )?(job|work)\b|\bbegin (the |a )?job\b|வேலையைத் தொடங்க|काम शुरू/i],
  ['approve-leave', /\bleave\b|விடுப்பு|छुट्टी/i],
  ['decide-call', /\bcalls?\b|அழைப்பு|कॉल/i],
  ['attendance-checkin', /check[\s-]?in|\battendance\b|வருகை|हाज़िरी|हाजिरी|चेक-?इन/i],
  ['create-lead', /\blead\b|\benquiry\b|\binquiry\b|லீட்|लीड/i],
]

/** Which walkthrough a "guide me…" question is about (null: not clear). */
export const flowFor = (q: string) => FLOW_WORDS.find(([, re]) => re.test(q))?.[0] || null

/** Walkthroughs this person may run (for "which one?" chips). */
export const myFlows = () => FLOWS.filter((f) => canGuide(f.id))

/** Walkthroughs that happen on this page. */
export const flowsOnPage = (path: string) => myFlows().filter((f) => f.steps[0]?.page?.test(path))

export type AnswerItem = { key: string; title: string; reason?: string; priority?: GuideItem['priority']; time?: string | null; to: string; guide?: string | null }
/** `ai`: written by the outside AI provider (shown as such), not by MangoFlo's own rules. */
export type GuideAnswer = { text: string; ai?: boolean; items?: AnswerItem[]; done?: { title: string; how: string | null }[]; flows?: string[]; start?: { flow: string; to?: string; step?: number } }

export const asItem = (i: GuideItem): AnswerItem => ({ key: i.key, title: i.title, reason: i.reason, priority: i.priority, time: i.time, to: i.action.to, guide: i.guide })
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The answer, from today's plan. */
export function answerFrom(intent: Exclude<GuideIntent, 'page'>, g: GuideToday, q = ''): GuideAnswer {
  const now = g.items.filter((i) => i.priority !== 'upcoming')
  switch (intent) {
    case 'next': {
      const n = g.next && g.next.priority !== 'upcoming' ? g.next : null
      if (!n) return { text: g.progress.done ? `Nothing is waiting right now: ${plural(g.progress.done, 'item')} done today.` : 'Nothing is waiting for you right now.', items: g.next ? [asItem(g.next)] : [] }
      return { text: `Start with **${n.title}**. ${n.reason}`, items: [asItem(n)] }
    }
    case 'pending': {
      if (!now.length) return { text: 'Nothing is pending on your plan for today.' }
      const { critical, high } = g.counts
      return { text: `${plural(g.counts.pending, 'thing')} on your plan today${critical || high ? ` (${[critical && `${critical} critical`, high && `${high} high`].filter(Boolean).join(', ')})` : ''}. The first ones:`, items: now.slice(0, 5).map(asItem) }
    }
    case 'overdue': {
      const late = g.items.filter((i) => i.overdueDays > 0)
      if (!late.length) return { text: 'Nothing on your plan is overdue.' }
      return { text: `${plural(late.length, 'item')} overdue, the most urgent first:`, items: late.slice(0, 5).map(asItem) }
    }
    case 'schedule': {
      if (!g.schedule.length) return { text: 'Nothing on your plan has a set time today.' }
      return { text: 'Today, with a time set:', items: g.schedule.map((s) => ({ key: s.key, title: s.title, time: s.time, to: s.to })) }
    }
    case 'done': {
      if (!g.completed.length) return { text: 'Nothing on today’s plan is marked done yet. An item counts once its record shows it is done.' }
      return { text: `${plural(g.completed.length, 'item')} done today:`, done: g.completed.map((d) => ({ title: d.title, how: d.how })) }
    }
    case 'continue': {
      const r = g.resume
      const f = r && flowById(r.id)
      if (!r || !f || !canGuide(r.id)) return { text: 'There is no walkthrough to continue. Pick one to start:', flows: myFlows().map((x) => x.id) }
      return { text: `Continuing **${f.title}** from step ${r.step + 1} of ${f.steps.length}.`, start: { flow: r.id, step: r.step, to: r.path || undefined } }
    }
    case 'guide': {
      const id = flowFor(q)
      const f = id && flowById(id)
      if (!f) return { text: myFlows().length ? 'Which one shall I walk you through?' : 'There are no walkthroughs for the work your role includes.', flows: myFlows().map((x) => x.id) }
      if (!canGuide(f.id)) return { text: `“${f.title}” is for work your role does not include.` }
      // For work on one record, start at the record on today's plan, if there is one.
      const onPlan = g.items.find((i) => i.guide === f.id)
      return { text: `Starting **${f.title}**: ${f.outcome} Follow the highlighted steps; each one moves on when you have done it.`, start: { flow: f.id, to: onPlan?.action.to } }
    }
  }
}
