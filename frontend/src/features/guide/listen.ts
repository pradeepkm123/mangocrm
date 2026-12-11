import type { GuideLang } from './data'
import { LANG_TAG } from './voice'

/**
 * Speaking a question to Mango: the browser's own speech recognition (Chrome and Edge send the audio
 * to their speech service; nothing goes to MangoFlo). Only while the person holds the mic on.
 */
type Recognition = {
  lang: string
  interimResults: boolean
  maxAlternatives: number
  continuous: boolean
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
type RecognitionCtor = new () => Recognition

const ctor = (): RecognitionCtor | null => {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor }
  return w.SpeechRecognition || w.webkitSpeechRecognition || null
}

export const canListen = () => !!ctor()

const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone permission is off for this site.',
  'service-not-allowed': 'Speech recognition is not allowed in this browser.',
  'no-speech': 'I did not hear anything. Try again.',
  'audio-capture': 'No microphone was found.',
  network: 'Speech recognition needs an internet connection.',
  'language-not-supported': 'This browser cannot recognise that language.',
}

/** Starts listening; calls onText with what was heard (live, then final). Returns stop(). */
export function listen(lang: GuideLang, on: { text: (t: string, final: boolean) => void; error: (msg: string) => void; end: () => void }) {
  const C = ctor()
  if (!C) {
    on.error('This browser cannot listen. Type your question instead.')
    on.end()
    return () => {}
  }
  const r = new C()
  r.lang = LANG_TAG[lang]
  r.interimResults = true
  r.maxAlternatives = 1
  r.continuous = false
  r.onresult = (e) => {
    const res = Array.from(e.results)
    const text = res.map((x) => x[0]?.transcript || '').join(' ').trim()
    on.text(text, res.every((x) => x.isFinal))
  }
  r.onerror = (e) => {
    if (e.error !== 'aborted') on.error(ERRORS[e.error] || 'Listening stopped.')
  }
  r.onend = () => on.end()
  r.start()
  return () => r.stop()
}
