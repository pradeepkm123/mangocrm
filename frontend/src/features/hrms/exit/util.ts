import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { ApiError, api, get, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useConfirm } from '@/components/ui/dialog'
import type { Tone } from '@/components/ui/misc'
import { useAuth } from '@/store/auth'
import { errMsg } from '../../shared'
import { asId, safeUrl } from '../util'
import type { CaseDetail, CaseStatus, ExitList, ExitSettings, ItemStatus, LetterState, LetterType, Listed, NoticeState, Opened, StepState } from './types'

// ---------- Words and colours of the states ----------

export const CASE_TONE: Record<CaseStatus, Tone> = { recorded: 'warn', under_review: 'info', approved: 'accent', completed: 'ok', withdrawn: 'neutral' }
/** The words of the five statuses until the list has been read (the server's own words replace them): a tab never shows an internal code such as under_review. */
export const STATUS_WORDS: Record<CaseStatus, string> = { recorded: 'Recorded', under_review: 'Reviewed, awaiting approval', approved: 'Approved, serving notice', completed: 'Completed', withdrawn: 'Withdrawn' }
export const NOTICE_TONE: Record<NoticeState, Tone> = { serving: 'info', last_day: 'warn', overdue: 'bad', completed: 'ok', withdrawn: 'neutral' }

/** How long is left of the notice, in words. `daysLeft` is the server's figure (from the last working day and today in India). */
export function noticeWords(state: NoticeState, daysLeft: number | null) {
  if (state === 'completed') return 'Completed'
  if (state === 'withdrawn') return 'Withdrawn'
  if (daysLeft === null) return '—'
  if (state === 'last_day' || daysLeft === 0) return 'Last working day is today'
  if (daysLeft > 0) return `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left`
  const n = Math.abs(daysLeft)
  return `${n} ${n === 1 ? 'day' : 'days'} overdue`
}
export const KIND_WORDS = { proposed: 'proposed', confirmed: 'confirmed', waived: 'notice waived' } as const

export const ITEM_STATUS: Record<ItemStatus, { label: string; tone: Tone }> = {
  pending: { label: 'Pending', tone: 'warn' },
  cleared: { label: 'Cleared', tone: 'ok' },
  waived: { label: 'Waived', tone: 'info' },
  not_applicable: { label: 'Not applicable', tone: 'neutral' },
}
export const STEP_STATE: Record<StepState, { label: string; tone: Tone }> = {
  done: { label: 'Done', tone: 'ok' },
  current: { label: 'Next', tone: 'accent' },
  pending: { label: 'Waiting', tone: 'neutral' },
  skipped: { label: 'Skipped', tone: 'neutral' },
}
export const LETTER_LABEL: Record<LetterType, string> = { relieving_letter: 'Relieving letter', experience_certificate: 'Experience certificate' }
export const LETTER_TYPES: LetterType[] = ['relieving_letter', 'experience_certificate']
export const LETTER_STATE: Record<LetterState['state'], { label: string; tone: Tone }> = {
  missing: { label: 'Not made', tone: 'neutral' },
  draft: { label: 'Draft', tone: 'warn' },
  approved: { label: 'Approved', tone: 'info' },
  released: { label: 'Released', tone: 'ok' },
  revoked: { label: 'Revoked', tone: 'bad' },
}
export const REHIRE_LABEL = { yes: 'Yes', no: 'No', conditional: 'Yes, on conditions' } as const
export const GROUP_ORDER = ['work', 'finance', 'assets', 'it', 'hr']

/** The papers of a case: PDFs and pictures (the server checks the first bytes, too). */
export const EXIT_FILES = { accept: /^(application\/pdf|image\/(jpeg|png|webp))$/, attr: 'application/pdf,image/jpeg,image/png,image/webp', kinds: 'a PDF or a picture (JPEG, PNG or WebP)' }
export const EXIT_PURPOSE = 'hr.exit'

// ---------- Words ----------

/**
 * Where an exit interview stands, in words. The server keeps the status `scheduled` for an interview whose words were saved before any day was fixed,
 * so "scheduled" is said only when there is a day ("Started" otherwise: the tracker says the same, "No exit interview yet").
 */
export function interviewWord(iv?: { status: 'scheduled' | 'completed'; scheduledFor: string | null } | null) {
  if (!iv) return 'Not scheduled'
  if (iv.status === 'completed') return 'Completed'
  return iv.scheduledFor ? 'Scheduled' : 'Started, no day fixed'
}

/** A day (`YYYY-MM-DD`) in words, or a dash. */
export const fmtDay = (d?: string | null) => (d ? fmtDate(`${d}T12:00:00Z`) : '—')
/**
 * A sentence the server wrote (a step of the tracker, a line of the history, a list of what is missing), with its ISO days ("2027-01-29") written the way the
 * pages show a day ("29 Jan 2027"). Only the look of the text changes. A case number such as EXT-2027-0006 is not a day and a moment with a time is left as it is.
 * Never for what a person typed.
 */
export const words = (text?: string | null) => (text || '').replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, y: string, m: string, d: string) => fmtDay(`${y}-${m}-${d}`))
/** A person as "Asha Rao (EMP101)". */
export const who = (p?: { name: string; employeeCode?: string | null } | null, fallback = 'a former employee') => (p ? `${p.name}${p.employeeCode ? ` (${p.employeeCode})` : ''}` : fallback)
/** "3 of 10 completed, 30%": the server's numbers. */
export const progressText = (p: { completed: number; total: number; percent: number }) => `${p.completed} of ${p.total} completed, ${p.percent}%`
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
/** What a person holds, in words: "2 open leads, 1 customer, 4 open to-dos". */
export function holdingText(c?: { leads?: number; customers?: number; tasks?: number } | null) {
  if (!c) return ''
  const parts = [c.leads ? plural(c.leads, 'open lead') : '', c.customers ? plural(c.customers, 'customer') : '', c.tasks ? plural(c.tasks, 'open to-do') : ''].filter(Boolean)
  return parts.join(', ')
}

// ---------- The signed-in person ----------

/** The person using the page, as the rules need them (the Super Admin's role key is tenant_admin). */
export function useMe() {
  const p = useAuth((s) => s.profile)
  return { id: p?.user.id || '', superAdmin: p?.role.key === 'tenant_admin' }
}

// ---------- The address bar ----------

/** A record id in the address bar (`?exit=<id>`): only a real id counts. Changing it changes what is shown, and a link to the page you are on works. */
export function useUrlId(name: string): [string | null, (id: string | null) => void] {
  const [params, setParams] = useSearchParams()
  const id = asId(params.get(name))
  const set = useCallback(
    (next: string | null) => setParams((p) => {
      const n = new URLSearchParams(p)
      if (next) n.set(name, next)
      else n.delete(name)
      return n
    }, { replace: !next }),
    [name, setParams],
  )
  return [id, set]
}

/** A chosen tab, kept in the address (`?status=approved`): anything not in `valid` is the fallback. */
export function useParam<T extends string>(name: string, valid: readonly T[], fallback: T): [T, (v: T) => void] {
  const [params, setParams] = useSearchParams()
  const raw = params.get(name) ?? ''
  const value = (valid as readonly string[]).includes(raw) ? (raw as T) : fallback
  const set = (v: T) => setParams((p) => {
    const n = new URLSearchParams(p)
    if (v === fallback) n.delete(name)
    else n.set(name, v)
    return n
  }, { replace: true })
  return [value, set]
}

// ---------- Data ----------

/**
 * One case, read for the open panel only. Every read of a case is recorded in the audit history by the server, so it is read when the
 * panel opens and again only when a change was made or the person asks: no background reads, and no copy kept after the panel closed.
 * The key is outside `hrms` on purpose: the live refresh that follows every change invalidates `hrms` queries and would read the case again.
 */
export const caseKey = (id: string) => ['exit-case', id] as const
export const useCase = (id: string) =>
  useQuery({
    queryKey: caseKey(id),
    queryFn: () => get<CaseDetail>(`/hrms/exits/${id}`),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: 'always',
  })

/** The reasons to choose from, the statuses, today's date in India and the counts: one small request the page and its dialogs share. */
export const useExitMeta = (enabled = true) =>
  useQuery({
    queryKey: ['hrms', 'exit', 'meta'],
    queryFn: () => api<Listed<ExitList>>(`/hrms/exits${qs({ limit: 1 })}`),
    select: (r) => r.data,
    staleTime: 60_000,
    enabled,
  })

export const useExitSettings = (enabled = true) => useQuery({ queryKey: ['hrms', 'exit', 'settings'], queryFn: () => get<ExitSettings>('/hrms/exits/settings'), enabled })

/** The server says 409 when someone else changed the case first: the panel must read it again and show the state it is in now. */
export const isStale = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 409

// ---------- Guards ----------

/**
 * Sends a mutation once however fast the button is pressed: a press that comes before the first request is answered is dropped (the
 * button's busy state shows only after a repaint, so a quick double press would send two requests).
 */
export function useSingle<V>(mutateAsync: (v: V) => Promise<unknown>) {
  const sent = useRef(false)
  return useCallback((v: V) => {
    if (sent.current) return
    sent.current = true
    // The failure is shown by the mutation's own onError; here it only has to end the wait.
    mutateAsync(v).catch(() => undefined).finally(() => { sent.current = false })
  }, [mutateAsync])
}

/** Field errors the server sent (a 422), kept by field name, and the toast for anything else. */
export function useFieldErrors() {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const onError = (e: unknown) => {
    setErrors(e instanceof ApiError ? e.fieldErrors() : {})
    errMsg(e)
  }
  return { errors, onError, clear: () => setErrors({}) }
}

/**
 * `confirm()` that gives focus back. The question is opened from state, not from a button Radix knows, so when it closes (Escape, Cancel)
 * there is nowhere to send focus and a keyboard user lands at the top of the page. This puts it back on what had it, when that is still
 * on the page and nothing else has taken focus in the meantime.
 */
export function useAsk() {
  const confirm = useConfirm()
  return useCallback(
    async (...args: Parameters<typeof confirm>) => {
      const from = document.activeElement
      const answer = await confirm(...args)
      const until = Date.now() + 3000
      const look = () => {
        const now = document.activeElement
        if (!(from instanceof HTMLElement) || from === document.body || !from.isConnected || from === now) return
        if (!now || now === document.body || now.contains(from)) from.focus()
        else if (Date.now() < until && now.closest('[role=dialog],[role=alertdialog]') !== from.closest('[role=dialog],[role=alertdialog]')) setTimeout(look, 40)
      }
      setTimeout(look, 0)
      return answer
    },
    [confirm],
  )
}

/**
 * Gives keyboard focus to a steady control of the panel when what had it is gone (a button that was pressed is disabled while it saves, or
 * is not offered any more once the step is done), so focus does not fall to the top of the page.
 */
export function useFocusBack() {
  const handle = useRef<HTMLButtonElement | null>(null)
  const focus = useCallback(() => {
    setTimeout(() => {
      const on = document.activeElement
      if (!on || on === document.body || !on.isConnected) handle.current?.focus()
    }, 160)
  }, [])
  return { handle, focus }
}

export type Blocked = { url: string; title: string; seconds: number }

/**
 * Opens a confidential paper or a letter in a new tab through the audited opener: the short-lived link is asked for only when the button is
 * pressed (the server records the look before it answers) and is never stored. The tab is opened on the press itself so a pop-up blocker lets
 * it through, and is sent to the link when the server answers. When the browser still refuses a new tab, `blocked` holds the link to offer on
 * the page instead; it is dropped when it has run out.
 */
export function useOpenLink() {
  const [busy, setBusy] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<Blocked | null>(null)
  const running = useRef(false)
  useEffect(() => {
    if (!blocked) return
    const timer = setTimeout(() => setBlocked(null), Math.max(1, blocked.seconds) * 1000)
    return () => clearTimeout(timer)
  }, [blocked])
  const open = async (key: string, path: string, title: string) => {
    if (running.current) return
    running.current = true
    setBlocked(null)
    const tab = window.open('', '_blank')
    if (tab) {
      tab.opener = null
      tab.document.title = 'Opening…'
    }
    setBusy(key)
    try {
      const r = await get<Opened>(path)
      const url = safeUrl(r.url)
      if (!url) throw new Error('The server gave a link that cannot be opened.')
      if (tab) tab.location.href = url
      else setBlocked({ url, title, seconds: r.expiresInSeconds })
    } catch (e) {
      tab?.close()
      errMsg(e)
    } finally {
      running.current = false
      setBusy(null)
    }
  }
  return { open, busy, blocked, clearBlocked: () => setBlocked(null) }
}

/** The address of one paper of a case (a supporting paper or the evidence of a clearance item), opened through the audited opener. */
export const paperPath = (caseId: string, fileId: string) => `/hrms/exits/${caseId}/files/${fileId}`

/** A change was made to a case (or something under it): the lists and counts are read again, the panel is read by its own code. */
export const refreshLists = (qc: QueryClient) => qc.invalidateQueries({ queryKey: ['hrms'] })
