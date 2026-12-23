/**
 * A voice print: numbers that describe how a voice sounds (the shape of the vocal tract, from the
 * cepstrum of each 25 ms of speech, and the usual pitch), worked out in the browser from a recording.
 * Mango keeps the owner's print (encrypted, on the server) and compares each thing said in voice mode
 * with it, to answer only the owner's voice.
 *
 * This is a basic voice match, not a security check: a recording or a similar voice can pass it, and
 * a cold or a noisy room can fail it. Anything that changes money still needs the password.
 *
 * Pure functions: no browser APIs, so the same code is measured in Node.
 */

export const PRINT_VERSION = 1
const CEPS = 19 // cepstral coefficients c1..c19 (c0, the loudness, is left out)
const BANDS = 26
const LIFTER = 22
/** Length of a print: cepstral means and spreads, then pitch level and range. */
export const PRINT_DIMS = CEPS * 2 + 2

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len
    const wr = Math.cos(a)
    const wi = Math.sin(a)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k]
        const ui = im[i + k]
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr
        re[i + k] = ur + vr
        im[i + k] = ui + vi
        re[i + k + len / 2] = ur - vr
        im[i + k + len / 2] = ui - vi
        const t = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = t
      }
    }
  }
}

const mel = (f: number) => 2595 * Math.log10(1 + f / 700)
const hz = (m: number) => 700 * (10 ** (m / 2595) - 1)

function melBank(size: number, rate: number): Float64Array[] {
  const lo = mel(80)
  const hi = mel(Math.min(rate / 2, 7600))
  const pts = Array.from({ length: BANDS + 2 }, (_, i) => Math.floor(((size + 1) * hz(lo + ((hi - lo) * i) / (BANDS + 1))) / rate))
  return Array.from({ length: BANDS }, (_, b) => {
    const w = new Float64Array(size / 2 + 1)
    for (let k = pts[b]; k < pts[b + 1]; k++) w[k] = (k - pts[b]) / Math.max(1, pts[b + 1] - pts[b])
    for (let k = pts[b + 1]; k < pts[b + 2]; k++) w[k] = (pts[b + 2] - k) / Math.max(1, pts[b + 2] - pts[b + 1])
    return w
  })
}

/** Pitch of one frame by autocorrelation (70–400 Hz); 0 when it is not clearly voiced. */
function pitch(frame: Float64Array, rate: number): number {
  const minLag = Math.floor(rate / 400)
  const maxLag = Math.min(frame.length - 1, Math.ceil(rate / 70))
  let e = 0
  for (let i = 0; i < frame.length; i++) e += frame[i] * frame[i]
  if (e <= 0) return 0
  let best = 0
  let lag = 0
  for (let l = minLag; l <= maxLag; l++) {
    let s = 0
    for (let i = 0; i + l < frame.length; i++) s += frame[i] * frame[i + l]
    if (s > best) {
      best = s
      lag = l
    }
  }
  return lag && best / e > 0.45 ? rate / lag : 0
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : 0
}
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0
}

/**
 * The print of a recording (mono samples, -1..1). null when there is too little speech in it
 * (under about 0.6 s of voiced sound).
 */
export function voicePrint(samples: Float32Array, rate: number): number[] | null {
  const win = Math.round(rate * 0.025)
  const hop = Math.round(rate * 0.01)
  let size = 1
  while (size < win) size <<= 1
  const bank = melBank(size, rate)
  const hamming = Float64Array.from({ length: win }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (win - 1)))
  const bins = size / 2 + 1
  const spectra: Float64Array[] = []
  const f0s: number[] = []
  const re = new Float64Array(size)
  const im = new Float64Array(size)
  const raw = new Float64Array(win)
  for (let start = 0; start + win <= samples.length; start += hop) {
    re.fill(0)
    im.fill(0)
    for (let i = 0; i < win; i++) {
      raw[i] = samples[start + i]
      re[i] = (samples[start + i] - 0.97 * (start + i > 0 ? samples[start + i - 1] : 0)) * hamming[i]
    }
    fft(re, im)
    const p = new Float64Array(bins)
    for (let k = 0; k < bins; k++) p[k] = re[k] * re[k] + im[k] * im[k]
    spectra.push(p)
    f0s.push(pitch(raw, rate))
  }
  if (spectra.length < 60) return null
  // The room's steady noise: each frequency's level in the quietest tenth of the recording. It is
  // taken away from every frame (spectral subtraction), so a fan or traffic changes the print less.
  const energy = spectra.map((p) => p.reduce((a, x) => a + x, 0))
  const quiet = energy.map((e, i) => [e, i]).sort((a, b) => a[0] - b[0]).slice(0, Math.max(5, Math.floor(spectra.length / 10))).map(([, i]) => i)
  const noise = new Float64Array(bins)
  for (const i of quiet) for (let k = 0; k < bins; k++) noise[k] += spectra[i][k] / quiet.length
  const noiseEnergy = noise.reduce((a, x) => a + x, 0)
  const frames: { e: number; c: number[]; f0: number }[] = []
  spectra.forEach((p, i) => {
    const clean = p.map((x, k) => Math.max(x - 1.5 * noise[k], 0.02 * noise[k] + 1e-12))
    const logs = bank.map((w) => {
      let s = 0
      for (let k = 0; k < bins; k++) if (w[k]) s += w[k] * clean[k]
      return Math.log(s + 1e-10)
    })
    const c: number[] = []
    for (let k = 1; k <= CEPS; k++) {
      let s = 0
      for (let b = 0; b < BANDS; b++) s += logs[b] * Math.cos((Math.PI * k * (b + 0.5)) / BANDS)
      c.push(s * (1 + (LIFTER / 2) * Math.sin((Math.PI * k) / LIFTER)) * Math.sqrt(2 / BANDS))
    }
    frames.push({ e: energy[i] / (noiseEnergy + 1e-12), c, f0: f0s[i] })
  })
  // Speech: frames clearly above the noise (4 dB) and within 30 dB of the loudest.
  const loud = Math.max(...frames.map((f) => f.e))
  const speech = frames.filter((f) => f.e > 10 ** 0.4 && f.e > loud / 1000)
  if (speech.length < 50) return null
  const mean = Array.from({ length: CEPS }, (_, k) => speech.reduce((a, f) => a + f.c[k], 0) / speech.length)
  const sd = mean.map((m, k) => Math.sqrt(speech.reduce((a, f) => a + (f.c[k] - m) ** 2, 0) / speech.length))
  const f0 = speech.map((f) => f.f0).filter((x) => x > 0)
  const level = f0.length >= 10 ? Math.log2(median(f0)) : 0
  const range = f0.length >= 10 ? Math.log2(quantile(f0, 0.9) / Math.max(1, quantile(f0, 0.1))) : 0
  return [...mean, ...sd, level, range].map((x) => Math.round(x * 1e4) / 1e4)
}
