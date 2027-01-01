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

// ------------------------------------------------------------------ the coin sound of the Rewards page

const COIN_KEY = 'mf.coinSound'
/** Whether the partner has the coin sound on (it is on until they switch it off; kept on this device). */
export function coinSoundOn(): boolean {
  try {
    return localStorage.getItem(COIN_KEY) !== 'off'
  } catch {
    return true
  }
}
export function setCoinSound(on: boolean) {
  try {
    localStorage.setItem(COIN_KEY, on ? 'on' : 'off')
  } catch {
    // private mode: the choice lasts until the page is closed
  }
}

/** The audio context, running, or null when the browser has not allowed sound yet (no tap or key press on the page so far). */
async function running(): Promise<AudioContext | null> {
  const A = audioCtor()
  if (!A) return null
  try {
    ctx = ctx || new A()
    if (ctx.state === 'suspended') await Promise.race([ctx.resume(), new Promise((done) => setTimeout(done, 200))])
  } catch {
    return null
  }
  return ctx.state === 'running' ? ctx : null
}

/** One coin landing: a short ring of two metallic partials, of a pitch of its own. */
function clink(c: AudioContext, out: AudioNode, at: number, freq: number, level: number) {
  for (const [mult, gain] of [[1, 1], [2.76, 0.45]] as const) {
    const osc = c.createOscillator()
    const g = c.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(freq * mult, at)
    g.gain.setValueAtTime(0.0001, at)
    g.gain.exponentialRampToValueAtTime(level * gain, at + 0.004)
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.13)
    osc.connect(g).connect(out)
    osc.start(at)
    osc.stop(at + 0.16)
  }
}

/** A bright bell note (the "ka-ching" that ends the shower). */
function bell(c: AudioContext, out: AudioNode, at: number, freq: number, length: number, level: number) {
  for (const [type, mult, gain] of [['triangle', 1, 1], ['sine', 2, 0.35]] as const) {
    const osc = c.createOscillator()
    const g = c.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(freq * mult, at)
    g.gain.setValueAtTime(0.0001, at)
    g.gain.exponentialRampToValueAtTime(level * gain, at + 0.006)
    g.gain.exponentialRampToValueAtTime(0.0001, at + length)
    osc.connect(g).connect(out)
    osc.start(at)
    osc.stop(at + length + 0.05)
  }
}

/**
 * The sound of coins falling and a bell at the end, made with Web Audio (no file to download), as long as the coin animation.
 * `coins` is how many coins land (3 to 14); the first lands `lead` seconds from now (the coins on the page take about that long to
 * fall). Resolves to whether it played: false when the person has it switched off, the tab is hidden, or the browser has not
 * allowed sound yet (it needs a tap or key press on the page first).
 */
export async function playCoins(coins = 10, lead = 0.55): Promise<boolean> {
  if (!coinSoundOn() || (typeof document !== 'undefined' && document.hidden)) return false
  const c = await running()
  if (!c) return false
  const out = c.createGain()
  out.gain.value = 0.55
  out.connect(c.destination)
  const n = Math.max(3, Math.min(14, Math.round(coins)))
  const t0 = c.currentTime + Math.max(0.03, lead)
  for (let i = 0; i < n; i++) clink(c, out, t0 + i * 0.075 + Math.random() * 0.03, 2300 + Math.random() * 1400, 0.16 + Math.random() * 0.06)
  const end = t0 + n * 0.075 + 0.1
  bell(c, out, end, 1318.5, 0.35, 0.3) // E6
  bell(c, out, end + 0.1, 1975.5, 0.9, 0.32) // B6
  return true
}

/**
 * Plays `fn` (a sound) the next time the person taps or presses a key on the page, for a browser that did not allow it yet.
 * Returns a function that cancels it. Only one waits at a time.
 */
let waiting: (() => void) | null = null
export function onceAllowed(fn: () => void): () => void {
  waiting?.()
  const go = () => {
    off()
    fn()
  }
  const off = () => {
    window.removeEventListener('pointerdown', go)
    window.removeEventListener('keydown', go)
    if (waiting === off) waiting = null
  }
  window.addEventListener('pointerdown', go)
  window.addEventListener('keydown', go)
  waiting = off
  return off
}
