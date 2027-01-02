import { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/form'
import { Badge, Pagination, type Tone } from '@/components/ui/misc'
import type { CheckKind, CheckResult } from './serialCompare'

/**
 * The counts of a serial-number comparison as filters, and the serial numbers a page at a time, never drawn whole
 * (the comparison itself is serialCompare.ts). `more`: the person said more will be scanned later, so what is not
 * scanned yet is "still to scan", not missing.
 */
const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, '')

const KIND: Record<CheckKind, [string, Tone]> = { correct: ['Correct', 'ok'], wrong: ['Wrong', 'bad'], missing: ['Missing', 'warn'], duplicate: ['Duplicate', 'warn'] }
type Show = CheckKind | 'problems' | 'all'
const PAGE = 25

/**
 * The counts as filters, and the serial numbers a page at a time. `more`: the person said more will be scanned
 * later, so what is not scanned yet is "still to scan", not missing.
 */
export function SerialCheck({ result, more, onTakeOut }: { result: CheckResult; more: boolean; onTakeOut?: (serials: string[]) => void }) {
  const { counts } = result
  const problems = counts.wrong + counts.missing + counts.duplicate
  const [show, setShow] = useState<Show>(problems ? 'problems' : 'correct')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  // A list that turns out to have no problems shows the correct ones, and one that gets a problem shows it.
  const was = useRef(problems > 0)
  useEffect(() => {
    if (was.current !== problems > 0) { setShow(problems ? 'problems' : 'correct'); setPage(1) }
    was.current = problems > 0
  }, [problems])
  const needle = norm(q)
  const shown = useMemo(() => result.rows.filter((r) => (show === 'all' || (show === 'problems' ? r.kind !== 'correct' : r.kind === show)) && (!needle || r.serial.includes(needle))), [result.rows, show, needle])
  const pages = Math.max(1, Math.ceil(shown.length / PAGE))
  const at = Math.min(page, pages)
  const chip = (value: Show, label: string, n: number, tone: string) => (
    <button
      key={value}
      type="button"
      aria-pressed={show === value}
      onClick={() => { setShow(value); setPage(1) }}
      className={cn('rounded-xl border px-3 py-1.5 text-left text-[12.5px] font-semibold transition-colors', show === value ? 'border-accent bg-tint text-accent' : 'border-line hover:bg-hover')}
    >
      <span className={cn('mr-1.5 text-[15px] font-extrabold tabular-nums', n > 0 ? tone : 'text-faint')}>{n.toLocaleString('en-IN')}</span>
      {label}
    </button>
  )
  return (
    <section aria-label="Serial numbers checked against the vendor’s list" className="grid gap-2 rounded-xl border border-card-line p-3">
      <p className="text-[13px]">
        <b>{result.scanned.toLocaleString('en-IN')}</b> scanned{result.listed > 0 ? <> against the vendor’s list of <b>{result.listed.toLocaleString('en-IN')}</b></> : null}
        {problems === 0 ? <span className="text-ok"> · all correct</span> : null}
      </p>
      <div className="flex flex-wrap gap-2">
        {chip('correct', 'Correct', counts.correct, 'text-ok')}
        {chip('wrong', 'Wrong', counts.wrong, 'text-bad')}
        {chip('missing', more ? 'Still to scan' : 'Missing', counts.missing, 'text-warn')}
        {chip('duplicate', 'Duplicate', counts.duplicate, 'text-warn')}
        {chip('all', 'All', result.rows.length, 'text-fg')}
      </div>
      {counts.wrong > 0 && <p className="text-xs text-dim">Wrong serial numbers are received too and wait for inspection. “Report to vendor now” on the receipt sends them back.</p>}
      {result.received.length > 0 && onTakeOut && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-bad">
          {result.received.length} already received on this order: they cannot be received twice.
          <Button size="sm" variant="secondary" onClick={() => onTakeOut(result.received)}>Take them out of the list</Button>
        </p>
      )}
      <label className="relative block">
        <span className="sr-only">Find a serial number in the list</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
        <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} placeholder="Find a serial number" className="pl-9" />
      </label>
      {shown.length ? (
        <>
          <ul className="grid max-h-[22rem] gap-1 overflow-y-auto sm:grid-cols-2" aria-label="Serial numbers">
            {shown.slice((at - 1) * PAGE, at * PAGE).map((r) => (
              <li key={`${r.kind}:${r.serial}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg bg-s2 px-2 py-1 text-[12.5px]">
                <span className="break-all font-mono">{r.serial}</span>
                <Badge tone={KIND[r.kind][1]}>{r.kind === 'missing' && more ? 'Still to scan' : KIND[r.kind][0]}</Badge>
                {r.note && <span className="w-full text-xs text-dim">{r.note}</span>}
              </li>
            ))}
          </ul>
          <Pagination page={at} pages={pages} total={shown.length} onPage={setPage} />
        </>
      ) : (
        <p className="text-[12.5px] text-dim">{needle ? 'No serial number like that in this view.' : show === 'problems' || show === 'all' ? 'Nothing to show yet.' : `No ${KIND[show as CheckKind]?.[0].toLowerCase() ?? ''} serial numbers.`}</p>
      )}
    </section>
  )
}

