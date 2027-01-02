import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api, get, qs } from '@/lib/api'
import { fmtDate, inr } from '@/lib/utils'
import type { Tone } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { asId, safeUrl } from '../util'
import type { AssetList, AssignmentStatus, AuditResult, Listed, RepairStatus, Status, Warranty } from './types'

// ---------- Words and colours of the states ----------

export const STATUS_TONE: Record<Status, Tone> = {
  available: 'ok',
  assigned: 'info',
  under_repair: 'warn',
  missing: 'bad',
  quarantine: 'warn',
  retired: 'neutral',
}

export const CONDITION_TONE: Record<string, Tone> = { new: 'ok', good: 'ok', fair: 'info', poor: 'warn', damaged: 'bad' }

export const ASSIGNMENT_STATUS: Record<AssignmentStatus, { label: string; tone: Tone }> = {
  active: { label: 'With the employee', tone: 'info' },
  return_pending: { label: 'Return waiting for approval', tone: 'warn' },
  closed: { label: 'Returned', tone: 'neutral' },
}

export const REPAIR_STATUS: Record<RepairStatus, { label: string; tone: Tone }> = {
  requested: { label: 'Requested', tone: 'warn' },
  in_repair: { label: 'In repair', tone: 'info' },
  completed: { label: 'Completed', tone: 'ok' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

export const AUDIT_RESULT: Record<AuditResult, { label: string; tone: Tone }> = {
  not_checked: { label: 'Not checked', tone: 'neutral' },
  found: { label: 'Found', tone: 'ok' },
  missing: { label: 'Not found', tone: 'bad' },
  wrong_place: { label: 'In the wrong place', tone: 'warn' },
  damaged: { label: 'Damaged', tone: 'warn' },
}

/** The kinds of entry in an asset's movement history (the server's list); the words are only labels. */
export const EVENT_LABEL: Record<string, string> = {
  registered: 'Registered',
  assigned: 'Assigned',
  acknowledged: 'Acknowledged',
  return_recorded: 'Return recorded',
  return_approved: 'Return approved',
  return_rejected: 'Return sent back',
  repair_requested: 'Repair requested',
  repair_started: 'Repair started',
  repair_completed: 'Repair completed',
  repair_cancelled: 'Repair cancelled',
  moved: 'Moved',
  condition_changed: 'Condition changed',
  marked_missing: 'Marked missing',
  found: 'Found',
  retired: 'Retired',
  audited: 'Audited',
  edited: 'Edited',
}
export const eventTone = (t: string): Tone => (/missing|rejected|cancelled/.test(t) ? 'bad' : /approved|completed|found|registered/.test(t) ? 'ok' : /repair|retired|condition/.test(t) ? 'warn' : 'neutral')

/**
 * What HR can do to an asset's status by hand. This mirrors the server's own table (MANUAL_MOVES in assets-catalog.js) so the page offers only what
 * will be accepted; the server still decides, and its refusal is shown in its own words.
 */
export const MANUAL_MOVES: Record<Status, Exclude<Status, 'assigned' | 'under_repair'>[]> = {
  available: ['quarantine', 'retired', 'missing'],
  assigned: ['missing'],
  quarantine: ['available', 'retired', 'missing'],
  missing: ['available', 'quarantine', 'retired'],
  under_repair: [],
  retired: [],
}

/** The plain name of a move: the same target reads differently from different starting points. */
export function moveLabel(from: Status, to: string) {
  if (to === 'available') return from === 'missing' ? 'It was found' : 'Release from quarantine'
  if (to === 'quarantine') return 'Move to quarantine'
  if (to === 'retired') return 'Retire it'
  return 'Mark it missing'
}

// ---------- Words ----------

/** A day (`YYYY-MM-DD`) in words, or a dash. */
export const fmtDay = (d?: string | null) => (d ? fmtDate(`${d}T12:00:00Z`) : '—')
/** Rupees from integer paise, with paise shown. */
export const rupees = (paise?: number | null) => (paise === null || paise === undefined ? '—' : inr(paise, { decimals: true }))
/** A person as "Asha Rao (EMP101)". */
export const who = (p?: { name: string; employeeCode?: string | null } | null, fallback = 'a former employee') => (p ? `${p.name}${p.employeeCode ? ` (${p.employeeCode})` : ''}` : fallback)

/** Where a warranty stands, in words. */
export function warrantyText(w: Warranty) {
  if (w.state === 'none' || w.daysLeft === null) return 'No warranty date'
  if (w.state === 'expired') return `Ended ${Math.abs(w.daysLeft)} ${Math.abs(w.daysLeft) === 1 ? 'day' : 'days'} ago`
  if (w.daysLeft === 0) return 'Ends today'
  return `Ends in ${w.daysLeft} ${w.daysLeft === 1 ? 'day' : 'days'}`
}

/** "laptop" of a list of names joined for a sentence: "a, b and c". */
export const sentence = (list: string[]) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`)

// ---------- Data ----------

/**
 * The counts by status and the lists the forms choose from (categories, conditions, outcomes, limits): one small request the pages and
 * their dialogs share. The server decides what these are; nothing here lists them.
 */
export const useAssetMeta = () =>
  useQuery({
    queryKey: ['hrms', 'assets', 'meta'],
    queryFn: () => api<Listed<AssetList>>(`/hrms/assets${qs({ limit: 1 })}`),
    select: (r) => r.data,
    staleTime: 60_000,
  })

export type Blocked = { url: string; title: string; seconds: number }
type Opened = { url: string; expiresInSeconds: number; name?: string; document?: { title: string; version: number } }

/**
 * Opens a confidential file or form in a new tab through the audited opener: the short-lived link is asked for only when the button is
 * pressed (the server records the look before it answers) and is never stored. The tab is opened on the press itself so a pop-up blocker
 * lets it through, and is sent to the link when the server answers. When the browser still refuses a new tab, `blocked` holds the link to
 * offer on the page instead; it works for a few minutes.
 */
export function useOpenLink() {
  const [busy, setBusy] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<Blocked | null>(null)
  const running = useRef(false)
  // The link is good for a few minutes only: when it has run out the page stops offering it (it is never kept longer than it works).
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

/**
 * Sends a mutation once however fast the button is pressed: a press that comes before the first request is answered is dropped. The
 * button's own busy state is too late for a quick double click (it shows a moment after the press), and two requests would make two of
 * a thing, or have the second refused and shown as an error over the first one's success.
 */
export function useSingle<V>(mutateAsync: (v: V) => Promise<unknown>) {
  const sent = useRef(false)
  return useCallback((v: V) => {
    if (sent.current) return
    sent.current = true
    // The failure is already shown by the mutation's own onError; here it only has to end the wait.
    mutateAsync(v).catch(() => undefined).finally(() => { sent.current = false })
  }, [mutateAsync])
}

/**
 * The record a page has open, kept in the address as `?open=<id>`, so it survives a reload, can be sent to a colleague, and the Back button closes it.
 * Opening adds one step to the history (Back undoes it); closing from the page takes that step back, or, when the address was opened as it was
 * (a link, a reload), removes the id in place. The old keys a notice used (`?asset=`, `?assignment=`, `?repair=`) still open the record, and are
 * turned into `?open=`. Returns `[open id, set it, true when the address carries an id that is not a record id at all]`.
 */
export function useOpenParam(legacyKey: string): [string | null, (id: string | null) => void, boolean] {
  const [params, setParams] = useSearchParams()
  const { state } = useLocation()
  const navigate = useNavigate()
  const raw = params.get('open')
  const old = params.get(legacyKey)
  const id = asId(raw) || (raw ? null : asId(old))
  const junk = Boolean(raw) && !asId(raw)
  const pushed = Boolean((state as { openPushed?: boolean } | null)?.openPushed)
  const present = raw !== null || old !== null
  const set = useCallback((next: string | null) => {
    if (next) {
      setParams((p) => { const n = new URLSearchParams(p); n.delete(legacyKey); n.set('open', next); return n }, { replace: present, state: { openPushed: present ? pushed : true } })
    } else if (pushed) {
      navigate(-1)
    } else {
      setParams((p) => { const n = new URLSearchParams(p); n.delete(legacyKey); n.delete('open'); return n }, { replace: true })
    }
  }, [legacyKey, navigate, present, pushed, setParams])
  // An address that still has the old key is rewritten to `?open=` at once (in place: no step is added to the history).
  const legacyId = raw ? null : asId(old)
  useEffect(() => {
    if (legacyId) setParams((p) => { const n = new URLSearchParams(p); n.delete(legacyKey); n.set('open', legacyId); return n }, { replace: true, state })
  }, [legacyId, legacyKey, setParams, state])
  return [id, set, junk]
}

/** What an asset photograph may be (the server accepts JPEG, PNG and WebP, up to 10 MB). */
export const ASSET_PHOTOS = { accept: /^image\/(jpeg|png|webp)$/, attr: 'image/jpeg,image/png,image/webp', kinds: 'a picture (JPEG, PNG or WebP)' }

/** The address of one file of an asset, opened through the audited opener. */
export const filePath = (assetId: string, fileId: string) => `/hrms/assets/${assetId}/files/${fileId}`
/** The address of a handover or return form, opened through the audited opener. */
export const formPath = (assignmentId: string, stage: 'handover' | 'return') => `/hrms/assets/assignments/${assignmentId}/handover${qs({ stage })}`
