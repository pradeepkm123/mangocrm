import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ApiError, api, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import type { Tone } from '@/components/ui/misc'
import type { Listed, PolicyList, Status } from './types'

// ---------- Words and colours ----------

export const STATUS: Record<Status, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'warn' },
  current: { label: 'Current', tone: 'ok' },
  retired: { label: 'Retired', tone: 'neutral' },
}
export const STATUS_ORDER: Status[] = ['draft', 'current', 'retired']
export const asStatus = (v: string | null): '' | Status => (STATUS_ORDER.includes(v as Status) ? (v as Status) : '')

/** A day (`YYYY-MM-DD`) in words, or a dash. */
export const fmtDay = (d?: string | null) => (d ? fmtDate(`${d}T12:00:00Z`) : '—')

/** What each recorded action of a policy is called in the history. */
export const ACTION_TEXT: Record<string, { label: string; tone: Tone }> = {
  'hrms.policy.create': { label: 'Created', tone: 'ok' },
  'hrms.policy.edit': { label: 'Details changed', tone: 'info' },
  'hrms.policy.version': { label: 'Version added', tone: 'ok' },
  'hrms.policy.status': { label: 'Status changed', tone: 'warn' },
  'hrms.policy.open': { label: 'A version was opened', tone: 'neutral' },
  'hrms.policy.view': { label: 'Looked at', tone: 'neutral' },
}

/** Which page changes a setting, by where the server says it is changed. The address itself is always the server's. */
export function whereLabel(where: string) {
  if (where.startsWith('/hrms/exits')) return 'Resignations'
  if (where.startsWith('/hrms/settlements')) return 'Full & Final Settlement'
  if (where.startsWith('/hrms/templates')) return 'Document Templates (Letter settings)'
  if (where.startsWith('/hrms/assets')) return 'Asset Dashboard (Settings)'
  if (where.startsWith('/hrms/grievances')) return 'Complaints & Grievances'
  return 'the page that holds it'
}
/** An address from the server that may be followed: a path in this app, nothing else (no other site, no `javascript:`). */
export const appPath = (p?: string | null) => (p && /^\/hrms\/[A-Za-z0-9/_?=&.-]*$/.test(p) ? p : undefined)

// ---------- The paper of a version ----------

/** A policy paper is a PDF or a Word file (.docx), up to the 10 MB of every upload. */
export const PAPER = {
  maxBytes: 10 * 1024 * 1024,
  accept: /^(application\/pdf|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/,
  attr: 'application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.pdf,.docx',
  kinds: 'a PDF or a Word file (.docx)',
}
export const paperKind = (mime?: string | null) => (mime === 'application/pdf' ? 'PDF' : mime ? 'Word' : 'File')

// ---------- Data ----------

/** A 409: someone else changed the policy first. The server's own words are shown, and the policy is read again. */
export const isConflict = (e: unknown) => e instanceof ApiError && e.status === 409

/**
 * The counts by status, the categories, the limits and the purpose a paper is uploaded with: one small request the page, its dialogs and
 * the sheet share. The server decides what these are; nothing here lists them.
 */
export const usePolicyMeta = () =>
  useQuery({
    queryKey: ['hrms', 'policies', 'meta'],
    queryFn: () => api<Listed<PolicyList>>(`/hrms/policies${qs({ limit: 1 })}`),
    select: (r) => r.data,
    staleTime: 60_000,
  })

/**
 * Sends an action once however fast the button is pressed: a press that comes before the first one is answered is dropped (a button's
 * busy state shows only after a repaint, and a quick double press would create two policies or add two versions).
 */
export function useSingle<V>(run: (v: V) => Promise<unknown>) {
  const sent = useRef(false)
  return useCallback((v: V) => {
    if (sent.current) return
    sent.current = true
    // The failure is shown by the action itself; here it only has to end the wait.
    run(v).catch(() => undefined).finally(() => { sent.current = false })
  }, [run])
}

/** A control switched off while it works takes keyboard focus with it: when the work ends and focus is lost, it goes to `target`. */
export function useRefocus(busy: boolean, target: RefObject<HTMLElement | null>) {
  const was = useRef(false)
  useEffect(() => {
    if (busy) {
      was.current = true
      return
    }
    if (!was.current) return
    was.current = false
    const a = document.activeElement
    if (!a || a === document.body) target.current?.focus()
  }, [busy, target])
}
