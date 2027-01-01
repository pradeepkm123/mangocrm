import type { Answer } from './ask'
import type { Journey, Stage } from './types'

/**
 * What the Helper says out loud for an answer: the same guide as on the screen, in the words a person
 * says (the **bold** marks are dropped, each step is announced by its number). Nothing is added that the
 * guide of this account does not say, and a step for a page the login cannot open is explained the same way.
 */
const plain = (t: string) => t.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
const sentence = (t: string) => (/[.!?…]$/.test(t) ? t : `${t}.`)

function stageSpeech(s: Stage, openable: boolean, next?: Stage): string {
  return [
    sentence(plain(s.title)),
    sentence(plain(s.summary)),
    openable ? '' : `Your role does not open this page. ${s.who === 'You' ? 'Ask your administrator.' : `${s.who} does this.`}`,
    'Here are the steps.',
    ...s.steps.map((t, i) => `Step ${i + 1}. ${sentence(plain(t))}`),
    s.note ? sentence(plain(s.note)) : '',
    next ? `Next comes: ${sentence(plain(next.title))}` : '',
  ]
    .filter(Boolean)
    .join(' ')
}

export function speechFor(answer: Answer, c: { journey: Journey; canOpen: (s: Stage) => boolean }): string {
  const stages = c.journey.stages
  const by = (id: string | null) => (id ? stages.find((s) => s.id === id) ?? null : null)
  switch (answer.kind) {
    case 'stage': {
      const s = by(answer.id)
      return s ? stageSpeech(s, c.canOpen(s), stages[stages.indexOf(s) + 1]) : 'I could not find that stage.'
    }
    case 'next': {
      const from = by(answer.from)
      const s = by(answer.id)
      if (!s) return `That was the last stage of the guide${from ? `, ${plain(from.title)}` : ''}.`
      return `${from ? `After ${plain(from.title)} comes:` : 'The next stage is:'} ${stageSpeech(s, c.canOpen(s))}`
    }
    case 'pages':
    case 'close': {
      const list = answer.ids.map(by).filter((x): x is Stage => Boolean(x))
      if (!list.length) return 'Your login cannot open any page of this guide yet. Ask your administrator.'
      const titles = list.slice(0, 5).map((s) => sentence(plain(s.title))).join(' ')
      return `${answer.kind === 'close' ? 'These are the closest.' : `Your login can open the pages of ${list.length} stages.`} Pick one on the screen to hear the steps. ${titles}`
    }
    case 'hello':
      return 'Hello! Ask me how to do something in your work and I will guide you step by step.'
    case 'thanks':
      return 'You are welcome. Ask again whenever you are not sure what comes next.'
    case 'none':
      return 'I did not find that in the guide for your account. I only explain the pages your login can use, so try other words, or pick one of the questions on the screen.'
  }
}
