import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Two made-up voices, written as WAV files for Chromium's fake microphone
 * (--use-file-for-fake-audio-capture), so the voice lock can be tested with real sound in a test
 * browser. Each is a string of vowel sounds from a pulse train through three formant filters, with
 * short pauses: "low" is a deeper voice (pitch 118 Hz, longer vocal tract), "high" a higher one
 * (215 Hz, formants 17% higher). Nothing is recorded from a person, and nothing is committed: the
 * files are made in the temp folder when a test needs them.
 */

const RATE = 16000
// F1, F2, F3 (Hz) of a few vowels, for an adult male vocal tract.
const VOWELS: [number, number, number][] = [
  [730, 1090, 2440], // a
  [270, 2290, 3010], // i
  [300, 870, 2240], // u
  [530, 1840, 2480], // e
  [570, 840, 2410], // o
  [660, 1720, 2410], // ae
]
const ORDER = [0, 3, 1, 4, 2, 5, 0, 1, 3, 2, 4, 0, 5, 3]

/** A small, repeatable random number source, so each file is the same every time. */
function random(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

function synth(pitch: number, tract: number, seed: number): Float32Array {
  const rnd = random(seed)
  const out: number[] = []
  for (const v of ORDER) {
    // A syllable: ~230 ms of voice with a gentle fall in pitch, then a pause.
    const n = Math.round(RATE * (0.2 + rnd() * 0.06))
    const f = VOWELS[v].map((x) => x * tract)
    const bw = [80, 110, 150]
    const coef = f.map((fr, i) => {
      const c = -Math.exp((-2 * Math.PI * bw[i]) / RATE)
      const b = 2 * Math.exp((-Math.PI * bw[i]) / RATE) * Math.cos((2 * Math.PI * fr) / RATE)
      return { a: 1 - b - c, b, c, y1: 0, y2: 0 }
    })
    let phase = 0
    for (let i = 0; i < n; i++) {
      const t = i / n
      const f0 = pitch * (1.06 - 0.12 * t) * (1 + (rnd() - 0.5) * 0.01)
      phase += f0 / RATE
      let x = 0
      if (phase >= 1) {
        phase -= 1
        x = 1
      }
      x += (rnd() - 0.5) * 0.02
      for (const r of coef) {
        const y = r.a * x + r.b * r.y1 + r.c * r.y2
        r.y2 = r.y1
        r.y1 = y
        x = y
      }
      const env = Math.min(1, i / (RATE * 0.02), (n - i) / (RATE * 0.04))
      out.push(x * env)
    }
    const gap = Math.round(RATE * (0.07 + rnd() * 0.05))
    for (let i = 0; i < gap; i++) out.push((rnd() - 0.5) * 0.0004)
  }
  const peak = out.reduce((m, x) => Math.max(m, Math.abs(x)), 0) || 1
  return Float32Array.from(out, (x) => (x / peak) * 0.6)
}

function wav(samples: Float32Array): Buffer {
  const data = Buffer.alloc(samples.length * 2)
  samples.forEach((x, i) => data.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(x * 32767))), i * 2))
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVE', 8)
  head.write('fmt ', 12)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20) // PCM
  head.writeUInt16LE(1, 22) // mono
  head.writeUInt32LE(RATE, 24)
  head.writeUInt32LE(RATE * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

/** The path of a WAV file with this voice in it, made now. */
export function voiceFile(voice: 'low' | 'high'): string {
  const dir = join(tmpdir(), 'mangoflo-e2e-voices')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${voice}.wav`)
  writeFileSync(file, wav(voice === 'low' ? synth(118, 1, 7) : synth(215, 1.17, 11)))
  return file
}

/** Chromium flags for a fake microphone that plays this voice over and over. */
export const fakeMic = (file: string) => ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${file}`]
