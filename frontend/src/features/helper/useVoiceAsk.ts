import { useCallback, useEffect, useRef, useState } from 'react'
import { canListen, listen } from '@/features/guide/listen'

/** What the ask box needs to draw its mic. */
export type VoiceAsk = {
  /** False where the browser has no speech recognition (the mic is then left out). */
  supported: boolean
  hearing: boolean
  /** Something to tell the person (no microphone, nothing heard, ...). Cleared by the next try. */
  note: string | null
  /** Tap to start listening; tap again to finish at once. */
  toggle: () => void
  /** Stops listening without asking (a typed question took over). */
  cancel: () => void
}

/**
 * Asking the Helper by voice. Tap the mic and say the question: what is heard shows in the ask box as it is
 * spoken, and the question is asked the moment the browser has the whole sentence, so the answer comes at once
 * without pressing anything. The guide is in English, so the browser listens for English (India).
 * The browser's own speech recognition does the listening (guide/listen.ts): nothing is sent to MangoFlo.
 */
export function useVoiceAsk({ send, draft }: { send: (text: string) => void; draft: (text: string) => void }): VoiceAsk {
  const [hearing, setHearing] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const stop = useRef<(() => void) | null>(null)
  const heard = useRef('')
  /** This listen is over: its question was sent, or it was cancelled. Late events from the browser are then ignored. */
  const over = useRef(true)
  const alive = useRef(true)
  const latest = useRef({ send, draft })

  useEffect(() => {
    latest.current = { send, draft }
  })
  useEffect(() => {
    alive.current = true
    return () => {
      // Leaving the page ends the listening and asks nothing.
      alive.current = false
      over.current = true
      stop.current?.()
    }
  }, [])

  const finish = useCallback(() => {
    if (over.current) return
    over.current = true
    const text = heard.current.trim()
    stop.current?.()
    if (!alive.current) return
    setHearing(false)
    if (text) latest.current.send(text)
    else setNote('I did not hear anything. Try again.')
  }, [])

  const start = useCallback(() => {
    heard.current = ''
    over.current = false
    setNote(null)
    setHearing(true)
    latest.current.draft('')
    stop.current = listen('en', {
      text: (t, final) => {
        if (over.current || !alive.current) return
        heard.current = t
        latest.current.draft(t)
        // The whole sentence is in: ask now, without waiting for the browser to close the microphone.
        if (final) finish()
      },
      error: (msg) => {
        if (!alive.current) return
        over.current = true
        setHearing(false)
        setNote(msg)
      },
      end: () => {
        // Some browsers end without marking the last words final: what was heard is still the question.
        finish()
        if (alive.current) setHearing(false)
      },
    })
  }, [finish])

  const cancel = useCallback(() => {
    if (over.current) return
    over.current = true
    stop.current?.()
    setHearing(false)
    setNote(null)
  }, [])

  const toggle = useCallback(() => (hearing ? finish() : start()), [hearing, finish, start])

  return { supported: canListen(), hearing, note, toggle, cancel }
}
