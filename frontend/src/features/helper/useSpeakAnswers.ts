import { useCallback, useEffect, useRef, useState } from 'react'
import { canSpeak, speak, stopSpeaking } from '@/features/guide/voice'
import type { SpeechPart } from './speech'

const KEY = 'mangoflo.helper.readAloud'

/** What the page needs to read answers aloud. */
export type Speaker = {
  /** False where the browser has no speech (nothing about reading aloud is then shown). */
  supported: boolean
  /** Every answer is read aloud. Off: only answers to spoken questions, and the ones the person asks to hear. */
  readAloud: boolean
  setReadAloud: (on: boolean) => void
  /** The id of the message being read just now. */
  speaking: number | null
  /** The step of that message the voice is on (from 0), or null while it reads something that is not a step. */
  step: number | null
  /** Reads this message, a part at a time, taking over from anything being read. */
  say: (msgId: number, parts: SpeechPart[]) => void
  stop: () => void
  /** Something to tell the person (the browser could not speak). Cleared by the next reading. */
  note: string | null
}

/**
 * The Helper's voice: the browser's own speech (guide/voice.ts, the same as Mango's; nothing is recorded or sent
 * to MangoFlo). It reads in English, since the guide is English, one part at a time so that the page can follow
 * along (`step`). Reading ends when the page is left.
 */
export function useSpeakAnswers(): Speaker {
  const supported = canSpeak()
  // Only a preference of this browser (never about the person or their data), so it is kept here.
  const [readAloud, setRead] = useState(() => {
    try {
      return localStorage.getItem(KEY) === '1'
    } catch {
      return false
    }
  })
  const [reading, setReading] = useState<{ id: number; step: number | null } | null>(null)
  const [note, setNote] = useState<string | null>(null)
  /** Counts the readings: one that is no longer the latest (stopped, or taken over) changes nothing when it ends. */
  const run = useRef(0)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      run.current += 1
      if (canSpeak()) stopSpeaking()
    }
  }, [])

  const stop = useCallback(() => {
    run.current += 1
    setReading(null)
    if (canSpeak()) stopSpeaking()
  }, [])

  const say = useCallback(async (msgId: number, parts: SpeechPart[]) => {
    if (!canSpeak()) return
    const mine = ++run.current
    const current = () => run.current === mine && alive.current
    setNote(null)
    for (const part of parts) {
      setReading({ id: msgId, step: part.step ?? null })
      const result = await speak(part.text, 'en')
      if (!current()) return
      // Stopped some other way, or the browser could not say it: the reading ends here.
      if (result !== 'done') {
        setReading(null)
        if (result === 'failed') setNote('I cannot speak out loud in this browser right now. The answer is on the screen.')
        return
      }
    }
    setReading(null)
  }, [])

  const setReadAloud = useCallback(
    (on: boolean) => {
      setRead(on)
      try {
        localStorage.setItem(KEY, on ? '1' : '0')
      } catch {
        // Not kept between visits; it still applies now.
      }
      if (!on) stop()
    },
    [stop],
  )

  return { supported, readAloud, setReadAloud, speaking: reading?.id ?? null, step: reading?.step ?? null, say, stop, note }
}
