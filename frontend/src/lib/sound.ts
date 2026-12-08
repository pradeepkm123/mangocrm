/**
 * A short two-note chime made with Web Audio (no sound file to download).
 * Browsers only allow audio after the person has interacted with the page, so the
 * audio context is created on the first tap or key press and reused after that.
 */
type AudioCtor = typeof AudioContext
let ctx: AudioContext | null = null
let lastAt = 0

function audioCtor(): AudioCtor | null {
  if (typeof window === 'undefined') return null
  return window.AudioContext || (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext || null
}

function unlock() {
  const A = audioCtor()
  if (!A) return
  try {
    ctx = ctx || new A()
    if (ctx.state === 'suspended') ctx.resume().catch(() => undefined)
  } catch {
    ctx = null
  }
}

/** Call once at start-up: prepares audio on the first interaction. */
export function initSound() {
  if (typeof window === 'undefined') return
  const once = () => {
    unlock()
    window.removeEventListener('pointerdown', once)
    window.removeEventListener('keydown', once)
  }
  window.addEventListener('pointerdown', once)
  window.addEventListener('keydown', once)
}

function note(c: AudioContext, freq: number, start: number, length: number) {
  const osc = c.createOscillator()
  const gain = c.createGain()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(freq, start)
  gain.gain.setValueAtTime(0.0001, start)
  gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02)
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length)
  osc.connect(gain).connect(c.destination)
  osc.start(start)
  osc.stop(start + length + 0.05)
}

/** Plays the chime. Silent if the browser has not allowed audio yet; at most one chime every 1.5 s. */
export function playChime() {
  const now = Date.now()
  if (now - lastAt < 1500) return
  lastAt = now
  if (!ctx) unlock()
  const c = ctx
  if (!c || c.state !== 'running') return
  const t = c.currentTime + 0.01
  note(c, 880, t, 0.22)
  note(c, 1318.5, t + 0.12, 0.32)
}
