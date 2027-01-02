import { useEffect, useRef } from 'react'
import type { Shipment } from '@/features/portal/dispatch'

/**
 * The comparison of the serial numbers scanned at a goods receipt with the vendor's dispatch list
 * (docs/VENDOR_SCM_PLAN.md, phase 4b), and the draft of a receipt kept on this device. The comparison is one pass
 * over Sets, so 5,000 serial numbers are as quick to compare as 50.
 */

const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, '')

export type CheckKind = 'correct' | 'wrong' | 'missing' | 'duplicate'
export type CheckRow = { serial: string; kind: CheckKind; line: string; note: string; received?: boolean }
export type CheckResult = { rows: CheckRow[]; counts: Record<CheckKind, number>; scanned: number; listed: number; received: string[] }
export type ScanLine = { lineId: string; name: string; tokens: string[] }


/** Serials as the server matches them: capitals, no spaces; one per line (or comma, semicolon, tab). */
export const scanTokens = (text: string) => text.split(/[\r\n,;\t]+/).map(norm).filter(Boolean)

/**
 * Scanned serials against what the vendor listed on its dispatches. `shipmentId`: the dispatch chosen; what it
 * listed and was not scanned is missing (with none chosen, nothing is known to be missing).
 */
export function compareSerials(shipments: Shipment[], shipmentId: string, lines: ScanLine[]): CheckResult {
  const listed = new Map<string, { lineId: string; lineName: string; status: string }>()
  const listedLines = new Set<string>()
  for (const s of shipments) {
    for (const l of s.lines) {
      if (l.serials.length) listedLines.add(l.lineId)
      for (const x of l.serials) listed.set(norm(x.serial), { lineId: l.lineId, lineName: l.name, status: x.status })
    }
  }
  const rows: CheckRow[] = []
  const counts: Record<CheckKind, number> = { correct: 0, wrong: 0, missing: 0, duplicate: 0 }
  const scannedAll = new Set<string>()
  const received: string[] = []
  let scanned = 0
  const push = (r: CheckRow) => { rows.push(r); counts[r.kind] += 1 }
  for (const line of lines) {
    const seen = new Map<string, number>()
    for (const t of line.tokens) seen.set(t, (seen.get(t) || 0) + 1)
    for (const [serial, times] of seen) {
      scanned += 1
      scannedAll.add(serial)
      const info = listed.get(serial)
      if (info && info.status === 'received') {
        received.push(serial)
        push({ serial, kind: 'duplicate', line: line.name, note: 'Already received on this order: it cannot be received again', received: true })
        continue
      }
      if (info && info.lineId === line.lineId) push({ serial, kind: 'correct', line: line.name, note: info.status === 'missing' ? 'Counted missing before: it came after all' : '' })
      else if (info) push({ serial, kind: 'wrong', line: line.name, note: `The vendor listed it for ${info.lineName}, not ${line.name}` })
      else if (listedLines.has(line.lineId)) push({ serial, kind: 'wrong', line: line.name, note: 'Not on the vendor’s list' })
      else push({ serial, kind: 'correct', line: line.name, note: 'The vendor listed no serial numbers for this item: not compared' })
      if (times > 1) push({ serial, kind: 'duplicate', line: line.name, note: `Scanned ${times} times: counted once` })
    }
  }
  const ship = shipments.find((s) => s.id === shipmentId)
  if (ship) {
    for (const l of ship.lines) {
      for (const x of l.serials) {
        const serial = norm(x.serial)
        if ((x.status === 'expected' || x.status === 'missing') && !scannedAll.has(serial)) push({ serial, kind: 'missing', line: l.name, note: x.status === 'missing' ? 'Counted missing before' : 'Listed by the vendor, not scanned' })
      }
    }
  }
  return { rows, counts, scanned, listed: listed.size, received }
}

// ------------------------------------------------------------------ one press at a time

/**
 * A press that cannot be made twice while the first is still out: a fast double click reaches the server once.
 * `once((done) => mutation.mutate(undefined, { onSettled: done }))`.
 */
export function usePressOnce() {
  const busy = useRef(false)
  return (run: (done: () => void) => void) => {
    if (busy.current) return
    busy.current = true
    run(() => { busy.current = false })
  }
}

// ------------------------------------------------------------------ drafts

/** What was typed into a goods receipt and not saved yet, kept on this device so a receipt can be done in several sittings. */
export type ReceiveDraft = {
  at: number; shipmentId: string; qty: Record<string, string>; serials: Record<string, string>; batch: Record<string, string>
  open: Record<string, boolean>; inspection: boolean; more: boolean; challanNo: string
}
const draftKey = (orderId: string) => `mf.receive-draft:${orderId}`

export function loadDraft(orderId: string): ReceiveDraft | null {
  try {
    const raw = localStorage.getItem(draftKey(orderId))
    const d = raw ? (JSON.parse(raw) as ReceiveDraft) : null
    return d && typeof d === 'object' && d.serials && typeof d.serials === 'object' ? d : null
  } catch {
    return null
  }
}

export function clearDraft(orderId: string) {
  try { localStorage.removeItem(draftKey(orderId)) } catch { /* storage unavailable */ }
}

/** Keeps the draft up to date a moment after the last change; nothing typed means no draft. */
export function useDraftSaver(orderId: string, draft: Omit<ReceiveDraft, 'at'>, enabled: boolean) {
  const typed = Object.values(draft.serials).some((v) => v.trim()) || Object.values(draft.qty).some((v) => Number(v) > 0)
  useEffect(() => {
    if (!enabled) return
    const t = window.setTimeout(() => {
      try {
        if (typed) localStorage.setItem(draftKey(orderId), JSON.stringify({ ...draft, at: Date.now() }))
        else localStorage.removeItem(draftKey(orderId))
      } catch { /* storage full or unavailable: the receipt still works, it is just not kept */ }
    }, 500)
    return () => window.clearTimeout(t)
  }, [orderId, enabled, typed, draft])
}
