import { io, type Socket } from 'socket.io-client'
import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { refreshSession } from '@/lib/api'
import { API_URL } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { isRequest, useRequestAlerts } from '@/components/layout/request-alerts'
import { playChime } from './sound'
import type { Notification } from './types'

let socket: Socket | null = null

/** Notice types whose text names the person who is leaving: their pop-up carries the title alone. */
const HR_PRIVATE_TOAST = /^hrms\.(exit|settlement)\./

const ENTITY_KEYS: Record<string, string[][]> = {
  lead: [['leads'], ['lead'], ['dashboard'], ['tasks']],
  customer: [['customers'], ['customer']],
  service: [['services'], ['service'], ['dashboard'], ['customer']],
  // 'procure': Buying's lists (purchase orders, requests, receipts, claims), so an order the vendor has just answered shows it at once.
  billing: [['billing'], ['procure'], ['doc'], ['payments'], ['dashboard'], ['customer'], ['service']],
  task: [['tasks'], ['dashboard']],
  // Attendance, leave and holidays change the payroll month so far.
  attendance: [['attendance'], ['payroll']],
}

/** The query cache the live events refresh; kept so a sign-out from anywhere can empty it. */
let liveClient: QueryClient | null = null

/**
 * Connects with the current access token; server rooms are derived from the verified token. A reconnect asks for the token of the
 * login that is signed in at that moment (a refreshed one, never the token of a login that has signed out).
 */
export function connectSocket(token: string, qc: QueryClient) {
  socket?.disconnect()
  liveClient = qc
  socket = io(API_URL, { path: '/socket.io', auth: (cb) => cb({ token: useAuth.getState().token ?? token }), transports: ['websocket', 'polling'] })
  const mine = socket
  // The handshake is refused as "unauthorized" when the access token ran out while the connection was down (a laptop that slept, a
  // network that dropped): the server does not let that connection try again by itself, so take a fresh token and connect once more.
  // Anything else (two-factor not set up yet, a login switched off) is left alone: the next request tells the person.
  let lastRetry = 0
  mine.on('connect_error', (err) => {
    if (socket !== mine || err.message !== 'unauthorized' || Date.now() - lastRetry < 30_000) return
    lastRetry = Date.now()
    void refreshSession().then((t) => { if (t && socket === mine) mine.connect() })
  })
  mine.on('notification', (n: Notification) => {
    // Only the connection of the login that is signed in speaks: one that was closed at sign-out never shows anything again.
    if (socket !== mine) return
    refreshBell(qc, n)
    // A notice to a partner's portal login (a claim, an order, a payment) is a change in what that login sees: its lists refresh at once.
    if (n.type?.startsWith('portal.')) qc.invalidateQueries({ queryKey: ['portal'] })
    // A request to decide (leave, attendance, discount…) pops up for the approver; the rest is a toast.
    if (isRequest(n)) useRequestAlerts.getState().push(n)
    // The pop-up is seen by anyone looking at the screen: an exit or a settlement notice shows only its title (its body names the person),
    // and the bell holds the whole text for the HR person who opens it.
    else if (HR_PRIVATE_TOAST.test(n.type)) toast(n.title)
    else toast(n.title, { description: n.body })
    // Profile → Notification sound (on unless the person turned it off).
    if (useAuth.getState().profile?.user.prefs?.notifySound !== false) playChime()
  })
  // A notice made while the connection was down is never pushed again: when the connection comes back the bell asks for its list at once
  // (otherwise it waits for the two-minute refresh or for the window to be looked at again).
  mine.io.on('reconnect', () => { if (socket === mine) void qc.invalidateQueries({ queryKey: ['notifications'] }) })
  // Mango's action log and approval queue (sent to the person concerned and to settings managers).
  socket.on('ai.activity', () => qc.invalidateQueries({ queryKey: ['mango', 'actions'] }))
  socket.on('mango.approvals', () => qc.invalidateQueries({ queryKey: ['mango', 'approvals'] }))
  socket.on('changed', ({ entity }: { entity: string }) => {
    changedSoon.add(entity)
    // A burst of changes (a to-do given to a whole team, an import) refreshes each list once, not once per record.
    changedTimer ??= setTimeout(() => flushChanged(qc), 250)
  })
  return socket
}

/**
 * The bell asks for its list again when a notice arrives. A list that is already on its way (the first one after signing in, on a slow
 * connection) is not asked for a second time by React Query, and it may have been read before the notice was stored: when it lands
 * without the notice, ask once more, so the bell holds what the pop-up announced.
 */
function refreshBell(qc: QueryClient, n: Notification) {
  const key = ['notifications']
  const holds = () => (qc.getQueryData<{ items: { id: string }[] }>(key)?.items ?? []).some((i) => i.id === n.id)
  void qc.invalidateQueries({ queryKey: key }).then(() => { if (!holds()) void qc.invalidateQueries({ queryKey: key }) })
}

const changedSoon = new Set<string>()
let changedTimer: ReturnType<typeof setTimeout> | undefined
function flushChanged(qc: QueryClient) {
  const entities = [...changedSoon]
  changedSoon.clear()
  changedTimer = undefined
  // Known core entities map to their query keys; any other entity invalidates queries whose key starts with its name.
  const keys = new Map<string, string[]>()
  for (const e of entities) for (const key of ENTITY_KEYS[e] || [[e]]) keys.set(key.join('\u0000'), key)
  for (const key of keys.values()) qc.invalidateQueries({ queryKey: key })
  // Almost any change can add to or clear someone's plan for today (MangoFlo Guide): refresh it once things settle.
  if (entities.some((e) => e !== 'guide')) refreshGuideSoon(qc)
}

let guideTimer: ReturnType<typeof setTimeout> | undefined
/** One refresh of today's plan after a burst of changes, not one per change. */
export function refreshGuideSoon(qc: QueryClient, ms = 1200) {
  clearTimeout(guideTimer)
  guideTimer = setTimeout(() => qc.invalidateQueries({ queryKey: ['guide'] }), ms)
}

export function disconnectSocket() {
  clearTimeout(changedTimer)
  changedTimer = undefined
  changedSoon.clear()
  clearTimeout(guideTimer)
  socket?.disconnect()
  socket = null
}

// Whatever ends a login (the menu, "sign out everywhere", a session the server no longer accepts, deleting the account) closes this
// login's live connection and empties what it loaded, so the next login on this browser starts from nothing: its bell, its counts and its
// lists are its own.
useAuth.subscribe((state, prev) => {
  if (prev.token && !state.token) {
    disconnectSocket()
    liveClient?.clear()
    // A pop-up still on the screen is the last login's too.
    toast.dismiss()
  }
})
