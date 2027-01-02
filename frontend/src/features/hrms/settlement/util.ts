import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, type QueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { ApiError, api, get, qs } from '@/lib/api'
import { fmtDate, inr } from '@/lib/utils'
import { useConfirm } from '@/components/ui/dialog'
import type { Tone } from '@/components/ui/misc'
import { useAuth } from '@/store/auth'
import { errMsg } from '../../shared'
import { asId, safeUrl } from '../util'
import type { Blocker, Difference, Direction, FinanceState, Line, Listed, Opened, Settlement, SettlementList, SettlementRow, SettlementSettings, Status } from './types'

// ---------- Words and colours of the states ----------

export const STATUS_TONE: Record<Status, Tone> = { draft: 'warn', verified: 'info', hr_approved: 'accent', approved: 'accent', paid: 'ok', released: 'ok', cancelled: 'neutral' }
/** The tabs of the list: every status the server has, in its order of life. The words are the server's. */
export const STATUS_TABS = ['all', 'draft', 'verified', 'hr_approved', 'approved', 'paid', 'released', 'cancelled'] as const
export const FINANCE_TONE: Record<FinanceState, Tone> = { posted: 'ok', pending: 'warn', failed: 'bad', billing_off: 'neutral', not_needed: 'neutral' }
export const FINANCE_NAME: Record<FinanceState, string> = {
  posted: 'Recorded in Finance',
  pending: 'Not in Finance yet',
  failed: 'Finance entry failed',
  billing_off: 'Billing is off',
  not_needed: 'Nothing for Finance',
}
/**
 * A settlement closed with nothing paid to the employee (the net was nil, or the employee owes the company): the server's word for its status is "Paid", which
 * would say the wrong thing in the list. The row carries the direction of what was recorded.
 */
export const closedUnpaid = (r: Pick<SettlementRow, 'status' | 'direction'>) => (r.status === 'paid' || r.status === 'released') && r.direction !== null && r.direction !== 'to_employee'
/** The status of a list row or of the open settlement in words: the server's, except that a settlement closed with nothing paid is not "Paid". */
export const rowStatusLabel = (r: Pick<SettlementRow, 'status' | 'direction' | 'statusLabel'>) => (closedUnpaid(r) ? (r.status === 'released' ? 'Closed, nothing paid; statement released' : 'Closed, nothing paid') : r.statusLabel)
export const DIRECTION_WORDS: Record<Direction, string> = { to_employee: 'Payable to the employee', from_employee: 'Payable by the employee', nil: 'Nothing to pay either way' }
export const KIND_WORDS = { system: 'Computed', manual: 'Typed by HR' } as const

/**
 * The limits the server puts on what is typed (settlement-catalog.js LIMITS). They only size the boxes and give a first warning: the server
 * checks again and its words are shown beside the field.
 */
export const LIMITS = { label: 120, reason: 300, note: 300, reference: 60, verifyNote: 300, cancelReason: 300, minReason: 5, maxRupees: 100_000_000 }

// ---------- Money, days and the server's own sentences ----------

/** Rupees from integer paise, with paise and Indian digit grouping; a negative amount has a minus sign ("−₹1,500.00"). Nothing is rounded here: the figure is the server's. */
export const money = (paise?: number | null) => (paise === null || paise === undefined ? '—' : paise < 0 ? `−${inr(-paise, { decimals: true })}` : inr(paise, { decimals: true }))

const DAY = /\b(\d{4})-(\d{2})-(\d{2})\b/g
const MONTH = /\b(\d{4})-(0[1-9]|1[0-2])\b/g
const monthName = (y: string, m: string) => new Date(`${y}-${m}-15T12:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' })
/** A day (`YYYY-MM-DD`) in words, or a dash. */
export const fmtDay = (d?: string | null) => (d ? fmtDate(`${d}T12:00:00Z`) : '—')
/** A month (`YYYY-MM`) in words. */
export const fmtMonth = (m: string) => { const [y, mm] = m.split('-'); return y && mm ? monthName(y, mm) : m }
/**
 * A sentence the server wrote, with its ISO days and months and its "Rs." written the way the pages show them ("15 Jan 2027", "January 2027", "₹"). Only the look
 * of the text changes: the figures and the words are the server's.
 */
export const words = (text?: string | null) =>
  (text || '')
    .replace(DAY, (_, y: string, m: string, d: string) => fmtDay(`${y}-${m}-${d}`))
    .replace(MONTH, (_, y: string, m: string) => monthName(y, m))
    .replace(/\bRs\.\s?/g, '₹')
/** A person as "Asha Rao (EMP101)". */
export const who = (p?: { name: string; employeeCode?: string | null } | null, fallback = 'a former employee') => (p ? `${p.name}${p.employeeCode ? ` (${p.employeeCode})` : ''}` : fallback)
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const PLAIN_RUPEES = /^\d+(\.\d{1,2})?$/
/** Commas only where a comma belongs: in threes (1,500 or 1,500,000) or the Indian way (1,50,000 or 99,99,999.99). */
const GROUPED_RUPEES = /^(\d{1,3}(,\d{3})+|\d{1,2}(,\d{2})+,\d{3})(\.\d{1,2})?$/
/**
 * A number of rupees typed in a box: whole rupees or up to two decimals, with or without commas in the places they belong. Anything else is null.
 * "12,50" is not a figure (it would be read as 1250 rupees by a person who meant twelve rupees fifty), so a comma anywhere else is refused.
 */
export function parseRupees(text: string): number | null {
  const t = text.trim()
  if (!PLAIN_RUPEES.test(t) && !GROUPED_RUPEES.test(t)) return null
  const n = Number(t.replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}
/** Integer paise as the text of an amount box ("1500" or "1500.5"): for filling a box from a figure the server gave. */
export const rupeesText = (paise: number) => String(paise / 100)

/** What the server says is wrong with the figures, one line each (the differences of a stale settlement). */
export function differenceText(d: Difference): string {
  if (d.key === 'last_day') return `Last working day: was ${fmtDay(d.was)}, now ${fmtDay(d.now)}`
  const label = words(d.label)
  if (d.change === 'new') return `${label}: a new figure, ${money(d.nowPaise)}`
  if (d.change === 'gone') return `${label}: no longer applies (it was ${money(d.storedPaise)})`
  return `${label}: was ${money(d.storedPaise)}, now ${money(d.nowPaise)}`
}

/** The tags of the assets a settlement names as unreturned, damaged or lost (an asset recovery must name one of them in its reason). */
export const assetTags = (s: Settlement) => s.lines.filter((l) => l.info && l.basis?.tag).map((l) => String(l.basis?.tag))

/** The lines of each block: earnings, deductions and the information lines (an asset line carries no amount). */
export const blocks = (lines: Line[]) => ({
  earnings: lines.filter((l) => l.side === 'earning' && !l.info),
  deductions: lines.filter((l) => l.side === 'deduction' && !l.info),
  info: lines.filter((l) => l.info),
})

// ---------- The signed-in person ----------

/** The person using the page, as the rules need them (the Super Admin's role key is tenant_admin). */
export function useMe() {
  const p = useAuth((s) => s.profile)
  return { id: p?.user.id || '', superAdmin: p?.role.key === 'tenant_admin' }
}

// ---------- The address bar ----------

/** A record id in the address bar (`?settlement=<id>`): only a real id counts. Changing it changes what is shown, and a link to the page you are on works. */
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
 * One settlement, read for the open panel only. Every read of a settlement is recorded in the audit history by the server, so it is read when the
 * panel opens and again only when a change was made or the person asks: no background reads, and no copy kept after the panel closed. The key is
 * outside `hrms` on purpose: the live refresh that follows every change invalidates `hrms` queries and would read it again.
 */
export const settlementKey = (id: string) => ['hrms-settlement', id] as const
export const useSettlement = (id: string) =>
  useQuery({
    queryKey: settlementKey(id),
    queryFn: () => get<Settlement>(`/hrms/settlements/${id}`),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: 'always',
  })

/** The counts by status, the words of the statuses and today's date in India: the list's own first page, shared with the dialogs that need today. */
export const useSettlementMeta = (enabled = true) =>
  useQuery({
    queryKey: ['hrms', 'settlement', 'meta'],
    queryFn: () => api<Listed<SettlementList>>(`/hrms/settlements${qs({ limit: 1 })}`),
    select: (r) => r.data,
    staleTime: 60_000,
    enabled,
  })

export const useSettlementSettings = () => useQuery({ queryKey: ['hrms', 'settlement', 'settings'], queryFn: () => get<SettlementSettings>('/hrms/settlements/settings') })

/** A change was made to a settlement (or something under it): the lists and counts are read again, the panel is read by its own code. */
export const refreshLists = (qc: QueryClient) => qc.invalidateQueries({ queryKey: ['hrms'] })

/**
 * The settlement a step gave back, laid over the one on the screen. A step answers without the fresh comparison with the records (the
 * warnings, the notes and the "still agrees with its sources" check belong to the last read), so while the settlement is open those stay
 * what the last read said; a closed settlement has none.
 */
export function mergeRead(prev: Settlement | undefined, next: Settlement): Settlement {
  if (!prev || next.freshness || !next.can.edit) return next
  return { ...next, freshness: prev.freshness, warnings: prev.warnings, notes: prev.notes }
}

// ---------- Refusals ----------

/** The server says 409 when someone else changed the settlement first, or when it is not ready: the panel must read it again and show the state it is in now. */
export const isStale = (e: unknown): e is ApiError => e instanceof ApiError && e.status === 409

/**
 * A request whose outcome is not known: it got no answer (the connection dropped or timed out: status 0) or the server or a gateway in front of it failed
 * (5xx, 408) after it may have done the work. Any other refusal (400, 403, 404, 409, 422, 429) is the server saying that it did NOT do it.
 */
export const outcomeUnknown = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.status === 408 || e.status >= 500

/** What a 409 carries besides its words: the differences of SETTLEMENT_STALE, the blockers of SETTLEMENT_NOT_READY. */
export type Told = { message: string; code: string; differences: Difference[]; blockers: Blocker[] }
export function told(e: ApiError): Told {
  const d = e.details as { differences?: Difference[]; blockers?: Blocker[] } | undefined
  return { message: e.message, code: e.code, differences: Array.isArray(d?.differences) ? d.differences : [], blockers: Array.isArray(d?.blockers) ? d.blockers : [] }
}

// ---------- Guards ----------

/**
 * Sends a mutation once however fast the button is pressed: a press that comes before the first request is answered is dropped (the
 * button's busy state shows only after a repaint, so a quick double press would send two requests). For the payment this is the rule that
 * matters most: the screen never sends a payment twice.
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

/**
 * Field errors the server sent (a 422), kept by field name (`ops.0.reason` is the field `reason`), and the toast for anything else, or for an error about a
 * field the form does not show (`shown` lists the fields beside which an error can be read).
 */
export function useFieldErrors() {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const onError = (e: unknown, shown: string[] = []) => {
    const fields = e instanceof ApiError ? Object.fromEntries(Object.entries(e.fieldErrors()).map(([k, v]) => [k.replace(/^ops\.\d+\./, ''), v])) : {}
    setErrors(fields)
    if (!Object.keys(fields).some((k) => shown.includes(k))) errMsg(e)
  }
  return { errors, setErrors, onError, clear: () => setErrors({}) }
}

/** One step of the flow as a mutation that is sent once, whose 409 is handed to the panel and whose success gives the settlement back. */
export function useStep<V>({ run, onDone, onStale, onError }: {
  run: (v: V) => Promise<Settlement>
  onDone: (s: Settlement) => void
  onStale: (e: ApiError) => void
  /** May be async: the step stays "pending" (and cannot be sent again) until it has finished. */
  onError?: (e: unknown) => void | Promise<void>
}) {
  const m = useMutation({
    mutationFn: run,
    onSuccess: onDone,
    onError: (e) => (isStale(e) ? onStale(e) : (onError ?? errMsg)(e)),
  })
  return { send: useSingle((v: V) => m.mutateAsync(v)), pending: m.isPending }
}

const PRESS_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick'] as const
type Press = { x: number; y: number; at: number }
/**
 * Swallows a second press at the spot where one was just made. A confirm question closes on the first press of a double click, so the second one
 * falls through to what is underneath: outside the panel it closes the whole panel, inside it it can press another button. (The same happens on the
 * way in: the second press of a double click on the button that opens the question can land on the question's own button.) Only presses within a
 * few pixels of the last one and for a moment are stopped, before anything else on the page (a dialog that closes when pressed outside) sees
 * them. The keyboard and a press anywhere else are not touched.
 */
export function ignoreRepeatPress(last: Press | null, ms = 450) {
  if (!last || performance.now() - last.at > 800) return
  const stop = (e: Event) => {
    const p = e as MouseEvent
    if (Math.hypot(p.clientX - last.x, p.clientY - last.y) > 32) return
    e.stopImmediatePropagation()
    e.preventDefault()
  }
  for (const k of PRESS_EVENTS) window.addEventListener(k, stop, true)
  setTimeout(() => { for (const k of PRESS_EVENTS) window.removeEventListener(k, stop, true) }, ms)
}

/**
 * `confirm()` that gives focus back. The question is opened from state, not from a button Radix knows, so when it closes (Escape, Cancel)
 * there is nowhere to send focus and a keyboard user lands at the top of the page. This puts it back on what had it, when that is still
 * on the page and nothing else has taken focus in the meantime.
 */
export function useAsk() {
  const confirm = useConfirm()
  // Where and when the mouse was last pressed (the keyboard leaves it old).
  const pressed = useRef<Press | null>(null)
  useEffect(() => {
    const note = (e: PointerEvent) => { pressed.current = { x: e.clientX, y: e.clientY, at: performance.now() } }
    window.addEventListener('pointerdown', note, true)
    return () => window.removeEventListener('pointerdown', note, true)
  }, [])
  return useCallback(
    async (...args: Parameters<typeof confirm>) => {
      const from = document.activeElement
      ignoreRepeatPress(pressed.current)
      const answer = await confirm(...args)
      ignoreRepeatPress(pressed.current)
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

const TAKEN_OVER = ['keydown', 'pointerdown'] as const
type Watch = { owner: 'step' | 'opener'; end: () => void }
/** The watch that is on (there is one panel at a time, so one watch at a time). */
let watching: Watch | null = null

/**
 * Watches the page itself and gives focus to `target` as soon as focus is lost and `target` can take it.
 *
 * Focus is lost at times nobody can name beforehand: a question or dialog that was answered keeps focus until its closing animation ends and then lets it
 * fall to the page; the panel draws the new state some moments after the answer came; a button is switched off while the lists are read again. A check made
 * once, or for a few seconds, misses the slow ones on a slow machine. So each change to the page (something added or removed, a control switched on or off,
 * a dialog starting to close) checks where focus is. Lost means: on the page body, on the panel's own frame, on something that is gone or switched off.
 * Focus on a real control (or in another dialog that is open) is left alone, and focus in a dialog that is closing is waited out.
 *
 * The watch ends when the person presses a key or the mouse (focus is then theirs), when `once` is set and focus has been given, and when the returned
 * function is called. A watch for the step that was just done (`owner: 'step'`) is never replaced by one for the control that opened a dialog.
 */
function watchFocus(owner: Watch['owner'], target: () => HTMLElement | null, { once }: { once: boolean }) {
  if (owner === 'opener' && watching?.owner === 'step') return () => undefined
  watching?.end()
  let frame = 0
  let timer = 0
  const look = () => {
    frame = 0
    const on = document.activeElement
    const to = target()
    // The control that opened a dialog is gone with its panel: nothing is left to give focus to.
    if (owner === 'opener' && !to?.isConnected) { end(); return }
    const panel = to?.closest('[role=dialog]') ?? null
    const lost = !on || on === document.body || !on.isConnected || on === panel || (on as Partial<HTMLButtonElement>).disabled === true
    // A dialog that is closing still holds focus until it is gone: the page changes then, and this looks again (and on a timer, should it not).
    if (!lost && on.closest('[data-state=closed]')) { timer = window.setTimeout(schedule, 100); return }
    if (lost && to && to.isConnected && !(to as Partial<HTMLButtonElement>).disabled) {
      to.focus()
      if (once && document.activeElement === to) end()
    }
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(look) }
  const watcher = new MutationObserver(schedule)
  watcher.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'data-state', 'hidden', 'inert', 'aria-hidden'] })
  const mine: Watch = { owner, end: () => end() }
  function end() {
    watcher.disconnect()
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    for (const k of TAKEN_OVER) window.removeEventListener(k, end, true)
    if (watching === mine) watching = null
  }
  for (const k of TAKEN_OVER) window.addEventListener(k, end, true)
  watching = mine
  schedule()
  return end
}

/**
 * Gives keyboard focus to a steady control of the panel (`handle`: the "Read again" button) once a step is done, when what had it is gone (a button that
 * was pressed is switched off while it saves and is not offered any more once the step is done), so focus does not fall to the top of the page. See
 * `watchFocus`: the watch stays on until the person presses a key or the mouse, because the slow part is not always over when focus is first seen on a
 * control that is about to go.
 */
export function useFocusBack() {
  const handle = useRef<HTMLButtonElement | null>(null)
  const stop = useRef<(() => void) | null>(null)
  const focus = useCallback(() => {
    stop.current = watchFocus('step', () => handle.current, { once: false })
  }, [])
  useEffect(() => () => stop.current?.(), [])
  return { handle, focus }
}

/**
 * For a dialog of the panel (a line, a confirmation, the payment): when it goes, focus is given back to the control that had it when it opened. The
 * dialog is opened from state and has no trigger, and Radix gives focus back only to a trigger; the hook every panel of the HRMS uses for this does
 * nothing while another dialog is open, and the panel that holds this dialog always is. Nothing is done when the step of the dialog was completed (the
 * panel then gives focus to `useFocusBack`'s control) or when that control is gone or switched off.
 */
export function useOpenerFocus() {
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  useEffect(() => () => { watchFocus('opener', () => opener, { once: true }) }, [opener])
}

export type Blocked = { url: string; title: string; seconds: number }

/**
 * Opens the statement in a new tab through the audited opener: the short-lived link is asked for only when the button is pressed (the server
 * records the look before it answers) and is never kept. The tab is opened on the press itself so a pop-up blocker lets it through, and is sent to
 * the link when the server answers. When the browser still refuses a new tab, `blocked` holds the link to offer on the page instead; it is dropped
 * when it has run out.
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
