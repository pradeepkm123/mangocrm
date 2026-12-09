import { io, type Socket } from 'socket.io-client'
import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAuth } from '@/store/auth'
import { isRequest, useRequestAlerts } from '@/components/layout/request-alerts'
import { playChime } from './sound'
import type { Notification } from './types'

let socket: Socket | null = null

const ENTITY_KEYS: Record<string, string[][]> = {
  lead: [['leads'], ['lead'], ['dashboard'], ['tasks']],
  customer: [['customers'], ['customer']],
  service: [['services'], ['service'], ['dashboard'], ['customer']],
  billing: [['billing'], ['doc'], ['payments'], ['dashboard'], ['customer'], ['service']],
  task: [['tasks'], ['dashboard']],
  // Attendance, leave and holidays change the payroll month so far.
  attendance: [['attendance'], ['payroll']],
}

/** Connects with the current access token; server rooms are derived from the verified token. */
export function connectSocket(token: string, qc: QueryClient) {
  socket?.disconnect()
  socket = io(import.meta.env.VITE_API_URL || '', { path: '/socket.io', auth: { token }, transports: ['websocket', 'polling'] })
  socket.on('notification', (n: Notification) => {
    qc.invalidateQueries({ queryKey: ['notifications'] })
    // A request to decide (leave, attendance, discount…) pops up for the approver; the rest is a toast.
    if (isRequest(n)) useRequestAlerts.getState().push(n)
    else toast(n.title, { description: n.body })
    // Profile → Notification sound (on unless the person turned it off).
    if (useAuth.getState().profile?.user.prefs?.notifySound !== false) playChime()
  })
  socket.on('changed', ({ entity }: { entity: string }) => {
    // Known core entities map to their query keys; any other entity invalidates queries whose key starts with its name.
    for (const key of ENTITY_KEYS[entity] || [[entity]]) qc.invalidateQueries({ queryKey: key })
  })
  return socket
}

export function disconnectSocket() {
  socket?.disconnect()
  socket = null
}
