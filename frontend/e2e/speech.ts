import type { Page } from '@playwright/test'

/**
 * Stands in for the browser's speech recognition and speech synthesis (a test browser has no
 * microphone or speakers): what Mango says is kept, and "heard" is the next phrase the test gives.
 * The microphone itself is a separate matter: see voices.ts for a fake one with a real voice in it.
 * `silent`: a browser whose speech never starts (no voice, or broken).
 */
export async function fakeSpeech(page: Page, { silent = false } = {}) {
  await page.addInitScript((silent) => {
    type Rec = { onresult: ((e: unknown) => void) | null; onerror: ((e: unknown) => void) | null; onend: (() => void) | null }
    const w = window as unknown as { __spoken: string[]; __heard: string[]; SpeechRecognition: unknown }
    w.__spoken = []
    w.__heard = []
    // Hears the next phrase the test gives, once one is given.
    class FakeRecognition implements Rec {
      lang = ''
      interimResults = false
      maxAlternatives = 1
      continuous = false
      onresult: Rec['onresult'] = null
      onerror: Rec['onerror'] = null
      onend: Rec['onend'] = null
      done = false
      start() {
        const tick = () => {
          if (this.done) return
          const t = w.__heard.shift()
          if (t === undefined) return void setTimeout(tick, 50)
          this.done = true
          this.onresult?.({ results: [Object.assign([{ transcript: t }], { isFinal: true })] })
          this.onend?.()
        }
        setTimeout(tick, 50)
      }
      stop() {
        if (this.done) return
        this.done = true
        this.onend?.()
      }
      abort() {
        this.stop()
      }
    }
    w.SpeechRecognition = FakeRecognition
    // Says nothing aloud: keeps what was said, starts and ends at once, as a browser reports it.
    const synth = {
      paused: false,
      speaking: false,
      pending: false,
      speak: (u: { text: string; onstart: (() => void) | null; onend: (() => void) | null }) => {
        w.__spoken.push(u.text)
        if (silent) return
        setTimeout(() => u.onstart?.(), 10)
        setTimeout(() => u.onend?.(), 30)
      },
      cancel() {},
      pause() {},
      resume() {},
      getVoices: () => [],
      addEventListener() {},
      removeEventListener() {},
    }
    Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true })
  }, silent)
  return {
    /** Everything Mango has said aloud so far. */
    saidAloud: () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.join('\n')),
    /** Mango hears this as the next thing said. */
    hear: (t: string) => page.evaluate((x) => (window as unknown as { __heard: string[] }).__heard.push(x), t),
  }
}
