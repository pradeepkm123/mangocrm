import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/misc'
import { Figure } from '../ui'
import { fmtDay, humanise, numText, paiseText } from './util'

/**
 * The totals of a report, exactly as the server worked them out. Their shape differs by report (a count, an amount in paise, a list of
 * labelled counts, a map of counts), so this prints what is there by its shape and adds nothing: the browser never sums, counts or derives
 * a figure, and a figure it does not know the shape of is left out rather than guessed. An amount in paise is shown as rupees with Indian
 * digit grouping, which is the only arithmetic there is. For an estimate report every amount says Estimate.
 */

type Item = { key: string; label: string; value: string }
type Line = { label: string; parts: { label: string; value: string }[] }
type Group = { key: string; title: string; lines: Line[] }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** The name of a figure from its key: `earningsPaise` is "Earnings" (an amount), `byAge` is "By age". */
const labelOf = (key: string, estimate: boolean) => `${humanise(key.replace(/Paise$/, ''))}${estimate && key.endsWith('Paise') ? ' (estimate)' : ''}`

function scalar(key: string, v: unknown): string | null {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (typeof v === 'number') return key.endsWith('Paise') ? paiseText(v) : numText(v)
  if (typeof v === 'string') return DAY.test(v) ? fmtDay(v) : key === 'who' && /^[a-z_]+$/.test(v) ? humanise(v) : v
  return null
}

/** The first text field of a labelled count names its line; the numbers after it are its values. */
const NAME_KEYS = ['label', 'name', 'key', 'type']

function linesOf(list: unknown[]): Line[] | null {
  const lines: Line[] = []
  for (const el of list) {
    if (!isObject(el)) return null
    const nameKey = NAME_KEYS.find((k) => typeof el[k] === 'string' && el[k])
    const name = nameKey ? String(el[nameKey]) : ''
    const parts = Object.entries(el)
      .filter(([k, v]) => k !== nameKey && k !== 'id' && typeof v === 'number')
      .map(([k, v]) => ({ label: humanise(k), value: numText(v as number) }))
    lines.push({ label: nameKey === 'key' ? humanise(name) : name, parts })
  }
  return lines
}

export function Totals({ totals, estimate }: { totals: Record<string, unknown>; estimate: boolean }) {
  const figures: Item[] = []
  const notes: string[] = []
  const groups: Group[] = []
  let about = ''
  for (const [key, v] of Object.entries(totals)) {
    if (key === 'estimate' && v === true) continue
    // The title of the announcement a people list is about (any length) is named above the figures, never left as a stray line of words among the notes.
    if (key === 'announcement' && typeof v === 'string') {
      about = v
      continue
    }
    if (typeof v === 'string' && (key === 'note' || key === 'notice' || v.length > 40)) {
      notes.push(v)
      continue
    }
    if (Array.isArray(v)) {
      if (v.every((x) => typeof x === 'number' || typeof x === 'string')) figures.push({ key, label: labelOf(key, estimate), value: v.length ? v.join(', ') : '—' })
      else {
        const lines = linesOf(v)
        if (lines) groups.push({ key, title: labelOf(key, estimate), lines })
      }
      continue
    }
    if (isObject(v)) {
      const lines: Line[] = Object.entries(v).flatMap(([k, x]) => (typeof x === 'number' ? [{ label: humanise(k), parts: [{ label: '', value: numText(x) }] }] : []))
      if (lines.length) groups.push({ key, title: labelOf(key, estimate), lines })
      continue
    }
    const text = scalar(key, v)
    if (text !== null) figures.push({ key, label: labelOf(key, estimate), value: text })
  }
  if (!figures.length && !groups.length && !notes.length && !about) return null
  return (
    <div className="space-y-4" aria-label={estimate ? 'Totals (estimate)' : 'Totals'} role="group">
      {about && <p className="text-[13px] [overflow-wrap:anywhere]"><span className="text-faint">Announcement: </span><b>{about}</b></p>}
      {figures.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" role="list" aria-label="Figures">
          {figures.map((f) => <div key={f.key} role="listitem" className="min-w-0 [overflow-wrap:anywhere]"><Figure label={f.label} value={f.value} /></div>)}
        </div>
      )}
      {groups.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {groups.map((g) => (
            <section key={g.key} aria-labelledby={`tot-${g.key}`} className="min-w-0 rounded-2xl border border-line bg-surface px-3.5 py-3">
              <h4 id={`tot-${g.key}`} className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">{g.title}</h4>
              <ul className="divide-y divide-line">
                {g.lines.map((l, i) => (
                  <li key={`${l.label}-${i}`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5 text-[13px]">
                    <span className="min-w-0 flex-1 font-semibold [overflow-wrap:anywhere]">{l.label || '—'}</span>
                    {l.parts.length > 0 && (
                      <span className={cn('text-right tabular-nums', l.parts.length > 1 ? 'text-xs text-dim' : 'font-extrabold')}>
                        {l.parts.map((p, j) => <span key={j} className={cn('ml-2 inline-block', l.parts.length > 1 && 'first:ml-0')}>{l.parts.length > 1 && <span>{p.label}: </span>}<b className="font-extrabold text-fg">{p.value}</b></span>)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {notes.map((n, i) => <p key={i} className="text-xs text-dim [overflow-wrap:anywhere]">{n}</p>)}
      {estimate && <Badge tone="warn">Every amount here is an estimate</Badge>}
    </div>
  )
}
