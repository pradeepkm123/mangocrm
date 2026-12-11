import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { get, patch, post, put } from '@/lib/api'
import { useAuth } from '@/store/auth'
import { errMsg } from '../shared'

/** MangoFlo Guide: what GET /guide/today returns (see backend/src/modules/guide). */
export type Priority = 'critical' | 'high' | 'normal' | 'upcoming'
export type GuideItem = {
  key: string
  kind: string
  priority: Priority
  title: string
  reason: string
  params: Record<string, string | number | null>
  due: string | null
  time: string | null
  overdueDays: number
  record: { type: string; id: string; label?: string } | null
  module: string
  action: { label: string; to: string }
  guide: string | null
  score: number
  count?: number
}
export type GuideMode = 'beginner' | 'smart' | 'expert' | 'voice'
export type GuideLang = 'en' | 'ta' | 'hi'
export type GuidePrefs = { mode: GuideMode; voice: boolean; lang: GuideLang }
export type Done = { key: string; kind: string; title: string; how: string | null; at: string | null }
export type GuideToday = {
  date: string
  time: string
  user: { id: string; name: string; title: string | null; role: string | null; scope: string }
  next: GuideItem | null
  items: GuideItem[]
  hidden: { key: string; title: string; kind: string; why: 'snoozed' | 'dismissed'; until?: string }[]
  counts: Record<Priority, number> & { overdue: number; pending: number; completed: number }
  byKind: Record<string, number>
  schedule: { key: string; time: string; title: string; kind: string; to: string }[]
  completed: Done[]
  progress: { done: number; total: number }
  partial: string[]
  prefs: GuidePrefs
  firstVisit: boolean
  resume: { id: string; step: number; status: 'active' | 'paused'; path: string | null } | null
}
export type DaySummary = {
  date: string
  done: (Done & { priority: Priority })[]
  open: (Done & { priority: Priority })[]
  goneWithoutProof: number
  counts: { done: number; open: number; criticalOpen: number }
}

export const DEFAULT_PREFS: GuidePrefs = { mode: 'smart', voice: false, lang: 'en' }

/** Today's plan for the signed-in person. Refreshed by realtime changes and every minute (time-based items). */
export function useGuide(enabled = true) {
  const signedIn = useAuth((s) => !!s.profile)
  return useQuery({
    queryKey: ['guide', 'today'],
    queryFn: () => get<GuideToday>('/guide/today'),
    enabled: enabled && signedIn,
    refetchInterval: 60_000,
    staleTime: 10_000,
  })
}

export function useDaySummary(open: boolean, date?: string) {
  return useQuery({ queryKey: ['guide', 'day', date || 'today'], queryFn: () => get<DaySummary>(`/guide/day${date ? `?date=${date}` : ''}`), enabled: open })
}

/** Whether Mango may ask the outside AI provider set up on the server (GET /guide/ai). */
export type AiStatus = { enabled: boolean; provider?: string; model?: string; reason?: string }
export type AiAnswer = { text: string; items: GuideItem[]; refused?: boolean; provider: string; model: string }
export function useAiStatus() {
  const signedIn = useAuth((s) => !!s.profile)
  return useQuery({ queryKey: ['guide', 'ai'], queryFn: () => get<AiStatus>('/guide/ai'), enabled: signedIn, staleTime: 5 * 60_000 })
}
/** One question to the AI, answered from the person's own plan only (POST /guide/ask). */
export const askAi = (question: string, page?: string) => post<AiAnswer>('/guide/ask', { question: question.slice(0, 300), ...(page ? { page } : {}) })

export function useGuidePrefs() {
  const g = useGuide()
  return g.data?.prefs || DEFAULT_PREFS
}

function useRefresh() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['guide'] })
}

export function useSnooze() {
  const refresh = useRefresh()
  return useMutation({ mutationFn: (v: { key: string; for: '1h' | '3h' | 'tomorrow' }) => post('/guide/snooze', v), onSuccess: refresh, onError: errMsg })
}
export function useDismiss() {
  const refresh = useRefresh()
  return useMutation({ mutationFn: (key: string) => post('/guide/dismiss', { key }), onSuccess: refresh, onError: errMsg })
}
export function useRestore() {
  const refresh = useRefresh()
  return useMutation({ mutationFn: (key: string) => post('/guide/restore', { key }), onSuccess: refresh, onError: errMsg })
}
export function useSavePrefs() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (p: Partial<GuidePrefs>) => patch<GuidePrefs>('/guide/prefs', p),
    onSuccess: (prefs) => {
      qc.setQueryData<GuideToday>(['guide', 'today'], (g) => (g ? { ...g, prefs } : g))
      qc.invalidateQueries({ queryKey: ['guide', 'prefs'] })
    },
    onError: errMsg,
  })
}
export const saveWalkthrough = (id: string, body: { step: number; status: 'active' | 'paused' | 'done' | 'skipped'; path?: string }) => put(`/guide/walkthroughs/${id}`, body)

// ---------- Wording ----------

export const PRIORITY_LABEL: Record<Priority, string> = { critical: 'Critical', high: 'High', normal: 'Normal', upcoming: 'Upcoming' }
export const PRIORITY_TONE = { critical: 'bad', high: 'warn', normal: 'accent', upcoming: 'neutral' } as const

/** "Good morning" by the hour of an "HH:MM" time (IST from the server). */
export function greeting(hm?: string) {
  const h = Number((hm || new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit' })).slice(0, 2))
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** One plain sentence about what is waiting, from the real counts (never a made-up figure). */
export function summarySentence(g: GuideToday) {
  const parts: string[] = []
  if (g.counts.critical) parts.push(`${plural(g.counts.critical, 'urgent item')}`)
  if (g.counts.high) parts.push(`${g.counts.high} due today`)
  if (g.counts.normal) parts.push(`${plural(g.counts.normal, 'thing')} to move on`)
  const done = g.progress.done ? ` You have finished ${g.progress.done} so far.` : ''
  if (!parts.length) return g.counts.upcoming ? `Nothing is due today; ${plural(g.counts.upcoming, 'item')} coming up in the next few days.${done}` : `Nothing is waiting for you right now.${done}`
  return `You have ${parts.join(', ').replace(/, ([^,]*)$/, ' and $1')}.${done}`
}

export const fmtLongDate = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
export const time12 = (t?: string | null) => {
  if (!t) return ''
  const [h, m] = t.split(':').map(Number)
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** Who and when, under the greeting: designation (or role) and today's date. */
export const guideMeta = (g: GuideToday) => [g.user.title || g.user.role, fmtLongDate(g.date)].filter(Boolean).join(' · ')
