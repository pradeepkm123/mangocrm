import { useCallback, useRef, useState } from 'react'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { ApiError, api, get, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useConfirm } from '@/components/ui/dialog'
import type { Tone } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { safeUrl } from '../util'
import type { AccessAction, DocList, DocSource, DocStatus, EmailResult, Expiry, Listed, Opened, PayslipState } from './types'

// ---------- Words and colours ----------

export const DOC_STATUS: Record<DocStatus, { label: string; tone: Tone; hint: string }> = {
  draft: { label: 'Draft', tone: 'warn', hint: 'Waiting for approval. Its PDF carries a DRAFT watermark.' },
  approved: { label: 'Approved', tone: 'info', hint: 'Approved, not yet released.' },
  released: { label: 'Released', tone: 'ok', hint: 'Released for HR to hand over.' },
  revoked: { label: 'Revoked', tone: 'bad', hint: 'Withdrawn. The record and every version are kept.' },
}

export const EXPIRY: Record<Exclude<Expiry, null | 'valid'>, { label: string; tone: Tone }> = {
  expired: { label: 'Expired', tone: 'bad' },
  expiring: { label: 'Expires soon', tone: 'warn' },
}

export const SOURCE_TEXT: Record<DocSource, string> = {
  generated: 'Made from a letter template',
  uploaded: 'A scanned paper filed by HR',
  payslip: 'A payslip file made from a finalised payroll month',
}

/**
 * Where a document came from. A "generated" one without a template is a form the system made when HR recorded another step (an asset
 * handover or return form): the server makes a letter again only from a template, so the panel must not offer it for these.
 */
export const sourceText = (d: { source: DocSource; template: { name: string | null } | null }) =>
  d.source === 'generated' && !d.template ? 'A form made by the system when HR recorded a step, such as an asset handover' : `${SOURCE_TEXT[d.source]}${d.template?.name ? `: ${d.template.name}` : ''}`

/**
 * The server answers 409 when someone else changed the document first ("Open it again and retry"). The message says so, but the screen
 * still shows the old state and its buttons: a refused action refetches what is on screen, so the panel and the list tell the truth.
 */
export function refreshOnConflict(qc: QueryClient, e: unknown) {
  if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: ['hrms'] })
}

/**
 * One start at a time. A mutation's own `isPending` reaches the button only after a repaint, so a fast double click would send the
 * request twice (two recorded pay looks, two releases, two payslip runs). `start` gets a function to call when the request settles.
 */
export function useOnce(start: (settled: () => void) => void) {
  const busy = useRef(false)
  return () => {
    if (busy.current) return
    busy.current = true
    start(() => { busy.current = false })
  }
}

/**
 * The page-wide confirmation dialog, with focus handed back to the button that asked when the person backs out. The dialog lives
 * outside the panel that asked, so without this Escape or Cancel leaves a keyboard or screen-reader user on the panel's first control.
 */
export function useAsk() {
  const confirm = useConfirm()
  return useCallback(
    async (o: Parameters<typeof confirm>[0]) => {
      const from = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
      const r = await confirm(o)
      if (!r.ok && from) setTimeout(() => { if (from.isConnected && !(from as HTMLButtonElement).disabled) from.focus() }, 60)
      return r
    },
    [confirm],
  )
}

export const PAYSLIP_STATE: Record<PayslipState, { label: string; tone: Tone }> = {
  none: { label: 'Not generated', tone: 'neutral' },
  current: { label: 'Generated', tone: 'ok' },
  outdated: { label: 'Payroll changed since', tone: 'warn' },
  revoked: { label: 'Revoked', tone: 'bad' },
}

/** How the access log words each touch of a document. */
export const ACCESS_TEXT: Record<AccessAction, string> = {
  view: 'Opened',
  download: 'Downloaded',
  modify: 'Changed',
  release: 'Released',
  approve: 'Approved',
  revoke: 'Revoked',
  generate: 'Made',
}
export const accessTone = (a: AccessAction): Tone => (a === 'revoke' ? 'bad' : a === 'release' || a === 'approve' ? 'ok' : a === 'view' || a === 'download' ? 'info' : 'neutral')

/** A day (`YYYY-MM-DD`) in words, or a dash. */
export const fmtDay = (d?: string | null) => (d ? fmtDate(`${d}T12:00:00Z`) : '—')

/** "2026-12" as "December 2026". */
export const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** `last_working_day` as "Last working day". */
export const humanise = (name: string) => {
  const t = name.replace(/_/g, ' ')
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** A person as "Asha Rao (EMP101)". */
export const personText = (e?: { name: string; employeeCode?: string | null } | null) => (e ? `${e.name}${e.employeeCode ? ` (${e.employeeCode})` : ''}` : 'a former employee')

/**
 * Where a missing detail of a letter is put right. The server names the detail (`key`); this says which page holds it. An
 * `extra.` value is typed in the letter form itself, so it has no other place.
 */
export function fixFor(key: string, userId?: string): { label: string; to: string } | null {
  if (key.startsWith('extra.')) return null
  if (['employee_code', 'department', 'join_date'].includes(key)) return userId ? { label: 'Open the employee record', to: `/hrms/employees/${userId}` } : null
  if (key === 'signatory_name' || key === 'signatory_title') return { label: 'Open the letter settings', to: '/hrms/templates?tab=settings' }
  return { label: 'Open Team and edit the member', to: '/team' }
}

/** What a release's email answer says, in one plain sentence (see EmailResult). */
export function emailText(e: EmailResult) {
  if (!e.requested) return 'No email was asked for.'
  // The server's own note already says it ("Mail is not set up, so nothing was emailed. Hand the document over..."): it is not said twice.
  if (e.status === 'mail not configured') return e.note || 'Mail is not set up for this company, so nothing was emailed.'
  // Only a message that went with its PDF is called delivered; everything else says why nothing was emailed.
  if (e.delivered && e.attached) return 'The PDF was emailed to the employee as an attachment.'
  return `The PDF was not emailed${e.reason ? `: ${e.reason}` : ''}. ${e.note || ''}`.trim()
}

// ---------- Data ----------

/**
 * The counts by status, the document types and today's date: one small request the pages and their dialogs share.
 * The types come from the server (it decides what is a letter, a scan or a system-made file); nothing here lists them.
 */
export const useDocMeta = () =>
  useQuery({
    queryKey: ['hrms', 'docs', 'meta'],
    queryFn: () => api<Listed<DocList>>(`/hrms/documents${qs({ limit: 1 })}`),
    select: (r) => r.data,
    staleTime: 60_000,
  })

export type Blocked = { url: string; title: string; version: number; seconds: number }

/**
 * Opens one version of a document in a new tab through the audited opener (`GET /hrms/documents/:id/open`): the link is asked
 * for only when the button is pressed, the look is recorded by the server before it answers, and the link it gives lasts five
 * minutes. The tab is opened on the press itself so a pop-up blocker lets it through, and is sent to the link once the server
 * answers. When the browser still refuses a new tab, `blocked` holds the link to offer on the page instead.
 */
export function useOpenDocument() {
  const [busy, setBusy] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<Blocked | null>(null)
  const running = useRef(false)
  const open = async (id: string, version?: number) => {
    if (running.current) return
    running.current = true
    setBlocked(null)
    const tab = window.open('', '_blank')
    if (tab) {
      tab.opener = null
      tab.document.title = 'Opening the document…'
    }
    setBusy(`${id}:${version ?? ''}`)
    try {
      const r = await get<Opened>(`/hrms/documents/${id}/open${qs({ version })}`)
      const url = safeUrl(r.url)
      if (!url) throw new Error('The server gave a link that cannot be opened.')
      if (tab) tab.location.href = url
      else setBlocked({ url, title: r.document.title, version: r.document.version, seconds: r.expiresInSeconds })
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
