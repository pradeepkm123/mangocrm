import type { CaseDetail, Missing } from './types'
import { fmtDay } from './util'

/** What stands between an approved case and its closing, read from the case (the server checks again when the button is pressed and its list is the one shown then). */
export function blockersOf(c: CaseDetail): Missing[] {
  const out: Missing[] = []
  if ((c.notice.daysLeft ?? 0) > 0) out.push({ key: 'last_day', label: `The last working day (${fmtDay(c.lastWorkingDay)}) has not come yet` })
  for (const i of c.clearance.items) if (i.status === 'pending') out.push({ key: i.key, label: `Clearance: ${i.label}` })
  if (!c.letters.released) out.push({ key: 'letters', label: 'The relieving letter and the experience certificate are not both released' })
  if (c.settlement.registered && !c.settlement.paid) out.push({ key: 'settlement', label: `Full and final settlement: ${c.settlement.label}` })
  return out
}

/** What stands between an approved case and its letters, read from the case (the server checks again, and its list is the one shown when it refuses). */
export function letterBlockers(c: CaseDetail): Missing[] {
  const out: Missing[] = []
  if (c.status !== 'approved') out.push({ key: 'approval', label: 'The Super Admin has not approved the resignation yet' })
  for (const i of c.clearance.items) if (i.status === 'pending') out.push({ key: i.key, label: `Clearance: ${i.label}` })
  if (c.settlement.registered && !c.settlement.paid) out.push({ key: 'settlement', label: `Full and final settlement: ${c.settlement.label}` })
  return out
}

/** What a forced closing went past, in words (the server keeps keys: a clearance item's key, or last_day, letters, settlement). */
export function bypassedWords(c: CaseDetail, keys: string[]): string {
  const words: Record<string, string> = {
    last_day: 'the last working day had not come',
    letters: 'the two letters were not both released',
    settlement: 'the full and final settlement',
  }
  return keys.map((k) => words[k] ?? c.clearance.items.find((i) => i.key === k)?.label ?? k.replace(/_/g, ' ')).join(', ')
}
