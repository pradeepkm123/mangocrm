import { useEffect, useRef, useState } from 'react'
import { MIC } from './recorder'

/**
 * The microphone's level as a waveform, while Mango listens: read from the microphone in this browser
 * (Web Audio), drawn and dropped; nothing is recorded or sent anywhere. Without microphone access it
 * draws a flat line. `speaking` (and not `live`): a moving wave in the same colour while Mango talks
 * (the browser does not give the voice's own sound), still when motion is reduced. Neither (Mango
 * thinking): a flat line.
 */
export function VoiceWave({ live, speaking = false, className }: { live: boolean; speaking?: boolean; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const analyser = useRef<AnalyserNode | null>(null)
  const [ready, setReady] = useState(false)

  // One microphone stream for as long as voice mode is on.
  useEffect(() => {
    let stream: MediaStream | null = null
    let ctx: AudioContext | null = null
    let gone = false
    ;(async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) return
        // The voice lock's own settings, so this stream does not change what its recording hears.
        stream = await navigator.mediaDevices.getUserMedia({ audio: MIC })
        if (gone) return stream.getTracks().forEach((t) => t.stop())
        ctx = new AudioContext()
        const a = ctx.createAnalyser()
        a.fftSize = 256
        a.smoothingTimeConstant = 0.75
        ctx.createMediaStreamSource(stream).connect(a)
        analyser.current = a
        setReady(true)
      } catch {
        /* no microphone access: the flat line stays */
      }
    })()
    return () => {
      gone = true
      analyser.current = null
      stream?.getTracks().forEach((t) => t.stop())
      void ctx?.close().catch(() => {})
    }
  }, [])

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const g = c.getContext('2d')
    if (!g) return
    const accent = getComputedStyle(c).getPropertyValue('--accent').trim() || '#f59e0b'
    const faint = getComputedStyle(c).getPropertyValue('--line').trim() || '#e5e7eb'
    const data = new Uint8Array(128)
    let frame = 0
    const BARS = 40
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const draw = () => {
      const dpr = window.devicePixelRatio || 1
      const w = c.clientWidth
      const h = c.clientHeight
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr)
        c.height = Math.round(h * dpr)
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, w, h)
      const a = analyser.current
      const on = live && a
      if (on) a.getByteFrequencyData(data)
      const talking = speaking && !live
      const t = still ? 0 : performance.now()
      const gap = 2
      const bw = Math.max(1.5, (w - gap * (BARS - 1)) / BARS)
      g.fillStyle = on || talking ? accent : faint
      for (let i = 0; i < BARS; i++) {
        // Speech sits in the lower bins: spread them over the bars, mirrored from the middle.
        const k = Math.abs(i - (BARS - 1) / 2) / (BARS / 2)
        // Talking: taller in the middle, rising and falling like a voice.
        const v = on ? data[Math.floor(k * 48)] / 255 : talking ? (0.15 + 0.55 * (1 - k) ** 1.5) * (0.55 + 0.45 * Math.sin(t / 150 + k * 9) * Math.sin(t / 410 + i * 0.7)) : 0
        const bh = Math.max(2, v * (h - 4))
        const x = i * (bw + gap)
        const y = (h - bh) / 2
        g.beginPath()
        g.roundRect(x, y, bw, bh, bw / 2)
        g.fill()
      }
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [live, speaking, ready])

  return <canvas ref={canvas} className={className} aria-hidden />
}
