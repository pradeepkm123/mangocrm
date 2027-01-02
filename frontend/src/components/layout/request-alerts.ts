import { create } from 'zustand'
import type { Notification } from '@/lib/types'
import { useAuth } from '@/store/auth'

/**
 * Notifications that ask the reader to decide something, with the label of the button that opens
 * it. The server sends them only to the people who can decide (approvers, managers), so they pop
 * up instead of a toast. Updates about a decision use other types (e.g. "leave.approved",
 * "service.discount_decided"), so they stay toasts.
 */
export const REQUEST_TYPES: Record<string, string> = {
  'leave.request': 'Open requests',
  'service.discount': 'Open ticket',
  'materials.request': 'Open ticket',
  'billing.credit_request': 'Open approvals',
  'calls.ignore_request': 'Open calls',
  'mango.approval_request': 'Open approvals',
}
export const isRequest = (n: Pick<Notification, 'type'>) => Object.hasOwn(REQUEST_TYPES, n.type)

type RequestAlerts = {
  /** Requests that arrived while the app was open, oldest first; the first one is on screen. */
  queue: Notification[]
  push: (n: Notification) => void
  /** Takes the one on screen away (it stays unread in the bell). */
  next: () => void
}

export const useRequestAlerts = create<RequestAlerts>((set) => ({
  queue: [],
  push: (n) => set((s) => (s.queue.some((x) => x.id === n.id) ? s : { queue: [...s.queue, n].slice(-20) })),
  next: () => set((s) => ({ queue: s.queue.slice(1) })),
}))

// A pop-up is for the login it reached: when that login ends (the session was closed by the server, say), or another login signs in on
// this browser, none of its requests is left to be shown to the next person.
useAuth.subscribe((s, prev) => {
  if (s.profile?.user.id !== prev.profile?.user.id) useRequestAlerts.setState({ queue: [] })
})
