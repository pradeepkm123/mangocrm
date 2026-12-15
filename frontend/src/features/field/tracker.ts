import { useSyncExternalStore } from 'react'
import { ApiError, post } from '@/lib/api'
import { isApp, loadNative } from '@/lib/app'
import { watchPosition } from '@/lib/geo'
import { useAuth } from '@/store/auth'

/**
 * Live GPS track for a running field day. The watcher lives at module level, so it keeps running
 * while the person moves around the app; it stops when the day ends, the server says the day is
 * not running, or the user signs out. Points are buffered and sent in batches every
 * `trackingIntervalSec`; the server filters bad fixes and measures the distance.
 * Browsers pause location in background tabs and with the screen off, so the page says so. In the
 * Android app the phone records the points instead (FieldTracker, also with the screen off) and
 * this module collects them on every beat.
 */
type Point = { lat: number; lng: number; accuracy: number; at: string }
export type TrackerState = { on: boolean; lastFixAt: string | null; accuracy: number | null; sent: number; queued: number; error: string | null }

let state: TrackerState = { on: false, lastFixAt: null, accuracy: null, sent: 0, queued: 0, error: null }
const listeners = new Set<() => void>()
const set = (p: Partial<TrackerState>) => {
  state = { ...state, ...p }
  listeners.forEach((l) => l())
}

let stopWatch: (() => void) | null = null
let timer: ReturnType<typeof setInterval> | undefined
let buf: Point[] = []
let lastKept = 0
let flushing = false
let everyMs = 60_000
let lastFix: { point: Point; seenAt: number } | null = null

/** The tracker's latest fix if it arrived within `maxAgeMs` — check-in/out can use it instead of asking again. */
export const recentFix = (maxAgeMs = 20_000) => (lastFix && Date.now() - lastFix.seenAt <= maxAgeMs ? lastFix.point : null)

/** In the app: move the points the phone recorded into the buffer. */
async function collectFromPhone() {
  const { points } = await (await loadNative()).FieldTracker.takePoints()
  if (!points.length) return
  buf.push(...points)
  buf = buf.slice(-2000)
  const p = points[points.length - 1]
  lastFix = { point: p, seenAt: Date.now() }
  set({ lastFixAt: p.at, accuracy: p.accuracy, queued: buf.length, error: null })
}

export async function flushTrack() {
  if (flushing) return
  flushing = true
  try {
    if (isApp()) await collectFromPhone().catch((e: Error) => set({ error: e.message }))
    if (!buf.length) return
    const batch = buf.splice(0, 500)
    set({ queued: buf.length })
    try {
      const r = await post<{ active: boolean; accepted: number }>('/field/track', { points: batch })
      set({ sent: state.sent + r.accepted, error: null })
      if (!r.active) stopTracking(false)
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        buf = [...batch, ...buf].slice(-2000) // offline: keep and retry on the next beat
        set({ queued: buf.length, error: 'Offline — points will be sent when you are back online' })
      } else {
        set({ error: (e as Error).message })
        if (e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 402)) stopTracking(false)
      }
    }
  } finally {
    flushing = false
  }
}

export function startTracking(intervalSec = 60) {
  everyMs = Math.max(15, intervalSec) * 1000
  if (stopWatch) return
  if (isApp()) {
    stopWatch = watchOnPhone(intervalSec)
    timer = setInterval(flushTrack, everyMs)
    set({ on: true, error: null })
    return
  }
  stopWatch = watchPosition(
    (p) => {
      const now = Date.now()
      lastFix = { point: { lat: p.lat, lng: p.lng, accuracy: p.accuracy ?? 0, at: p.at || new Date(now).toISOString() }, seenAt: now }
      if (now - lastKept < Math.min(everyMs / 3, 20_000)) return
      lastKept = now
      buf.push({ lat: Number(p.lat.toFixed(6)), lng: Number(p.lng.toFixed(6)), accuracy: p.accuracy ?? 0, at: p.at || new Date().toISOString() })
      set({ lastFixAt: p.at || new Date().toISOString(), accuracy: p.accuracy ?? null, queued: buf.length, error: null })
    },
    (e) => set({ error: e.message }),
  )
  timer = setInterval(flushTrack, everyMs)
  set({ on: true, error: null })
}

/** The app records points itself, with the screen off too; this page sends them (flushTrack). */
function watchOnPhone(intervalSec: number) {
  void loadNative()
    .then((n) => n.FieldTracker.start({ intervalSec }))
    .catch((e: Error) => set({ error: e.message }))
  return () => void loadNative().then((n) => n.FieldTracker.stop())
}

export function stopTracking(flush = true) {
  if (flush) void flushTrack()
  stopWatch?.()
  stopWatch = null
  lastFix = null
  clearInterval(timer)
  timer = undefined
  set({ on: false })
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && stopWatch) void flushTrack()
  })
  useAuth.subscribe((s) => {
    if (!s.token && stopWatch) {
      buf = []
      stopTracking(false)
    }
  })
}

export const useTracker = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
