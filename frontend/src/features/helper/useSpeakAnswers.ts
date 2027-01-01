import { useCallback, useEffect, useRef, useState } from 'react'
import { canSpeak, speak, stopSpeaking } from '@/features/guide/voice'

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
  /** Reads this message's text, taking over from anything being read. */
  say: (msgId: number, text: string) => void
  stop: () => void
  /** Something to tell the person (the browser could not speak). Cleared by the next reading. */
  note: string | null
}

/**
 * The Helper's voice: the browser's own speech (guide/voice.ts, the same as Mango's; nothing is recorded or sent
 * to MangoFlo). It reads in English, since the guide is English. Reading ends when the page is left.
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
  const [speaking, setSpeaking] = useState<number | null>(null)
  const [note, setNote] = useState<string | null>(null)
  /** The message being read; a reading that is no longer this one changes nothing when it ends. */
  const current = useRef<number | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      current.current = null
      if (canSpeak()) stopSpeaking()
    }
  }, [])

  const stop = useCallback(() => {
    current.current = null
    setSpeaking(null)
    if (canSpeak()) stopSpeaking()
  }, [])

  const say = useCallback((msgId: number, text: string) => {
    if (!canSpeak()) return
    current.current = msgId
    setSpeaking(msgId)
    setNote(null)
    void speak(text, 'en').then((result) => {
      if (current.current !== msgId || !alive.current) return
      current.current = null
      setSpeaking(null)
      if (result === 'failed') setNote('I cannot speak out loud in this browser right now. The answer is on the screen.')
    })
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

  return { supported, readAloud, setReadAloud, speaking, say, stop, note }
}
