import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { Input, Segmented, Select } from '@/components/ui/form'
import { Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Table, money, th } from '@/features/portal/ui'
import { Balance, MonthEntriesDialog, MonthsTable, type MonthRow, type MonthsOf } from '@/features/portal/trade/Months'

type Kind = 'distributor' | 'vendor'
type Row = MonthRow & { kind: Kind; id: string; name: string; code: string; status: string }
type Page = { month: string; label: string; kinds: Kind[]; items: Row[]; total: number; page: number; limit: number }
type Who = { kind: Kind; id: string; name: string }

const LIMIT = 25
const thisMonth = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
/** The last 24 months, newest first, as 'YYYY-MM'. */
const recent = () => {
  const out: string[] = []
  const d = new Date()
  for (let i = 0; i < 24; i++) {
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
    d.setDate(1)
    d.setMonth(d.getMonth() - 1)
  }
  return out
}
const nameOf = (ym: string) => new Date(`${ym}-15T12:00:00`).toLocaleString('en-IN', { month: 'long', year: 'numeric' })
const WORDS: Record<Kind, { owed: string }> = { distributor: { owed: 'Owed' }, vendor: { owed: 'Owed to vendor' } }

/**
 * Partners › Monthly ledger: every distributor and vendor, one month at a time, worked out by itself from their statements:
 * owed at the start, billed, paid, credited, owed at the end. Open one for all its months, and a month for its entries.
 */
export default function MonthlyLedger() {
  const [month, setMonth] = useState(thisMonth())
  const [kind, setKind] = useState<'all' | Kind>('all')
  const [text, setText] = useState('')
  const [dq, setDq] = useState('')
  const [page, setPage] = useState(1)
  const [who, setWho] = useState<Who | null>(null)
  useEffect(() => {
    const t = setTimeout(() => { setDq(text.trim()); setPage(1) }, 300)
    return () => clearTimeout(t)
  }, [text])
  const r = useQuery({
    queryKey: ['partners', 'ledger-months', month, kind, dq, page],
    queryFn: () => get<Page>(`/partners/ledger/months${qs({ month, kind: kind === 'all' ? undefined : kind, q: dq || undefined, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const kinds = r.data?.kinds || ['distributor']
  return (
    <Panel
      pad={false}
      title="Monthly ledger"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {kinds.length > 1 && (
            <Segmented label="Who" value={kind} onChange={(v) => { setKind(v); setPage(1) }} options={[{ value: 'all', label: 'All' }, { value: 'distributor', label: 'Distributors' }, { value: 'vendor', label: 'Vendors' }]} />
          )}
          <Select aria-label="Month" value={month} onChange={(e) => { setMonth(e.target.value); setPage(1) }}>
            {recent().map((m) => (
              <option key={m} value={m}>{nameOf(m)}</option>
            ))}
          </Select>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-faint" aria-hidden />
            <Input className="pl-8" placeholder="Search by name" aria-label="Search by name" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
        </div>
      }
    >
      <div className="p-4 pt-0">
        <p className="mb-3 text-xs text-dim">
          Made by itself for every distributor and vendor: what was owed at the start of the month, what was billed, paid and credited, and what is owed at the end. A bill or payment corrected later changes its month and the ones after it.
        </p>
        {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows rows={8} /> : !r.data.items.length ? (
          <Empty title="Nobody here">{dq ? 'Nothing matches this search.' : 'Distributors and vendors show here once they are added.'}</Empty>
        ) : (
          <>
            <Table
              min={760}
              stack
              head={
                <tr>
                  <th className={th}>Account</th>
                  <th className={`${th} text-right`}>At start</th>
                  <th className={`${th} text-right`}>Billed</th>
                  <th className={`${th} text-right`}>Paid</th>
                  <th className={`${th} text-right`}>Credited</th>
                  <th className={`${th} text-right`}>At end</th>
                </tr>
              }
            >
              {r.data.items.map((x) => (
                <tr key={`${x.kind}:${x.id}`} className="cursor-pointer border-t border-line hover:bg-s2/50" onClick={() => setWho({ kind: x.kind, id: x.id, name: x.name })}>
                  <td className={th}>
                    <button type="button" className="text-left font-semibold hover:text-accent" onClick={(e) => { e.stopPropagation(); setWho({ kind: x.kind, id: x.id, name: x.name }) }}>{x.name}</button>
                    <Badge tone="neutral" className="ml-2">{x.kind === 'vendor' ? 'Vendor' : 'Distributor'}</Badge>
                    {x.code && <span className="block text-xs text-faint">{x.code}</span>}
                  </td>
                  <td className={`${th} text-right tabular-nums`} data-label="At start"><Balance p={x.opening} /></td>
                  <td className={`${th} text-right tabular-nums`} data-label="Billed">{x.billed ? money(x.billed) : <span className="text-faint">—</span>}</td>
                  <td className={`${th} text-right tabular-nums`} data-label="Paid">{x.received ? money(x.received) : <span className="text-faint">—</span>}</td>
                  <td className={`${th} text-right tabular-nums`} data-label="Credited">{x.credited ? money(x.credited) : <span className="text-faint">—</span>}</td>
                  <td className={`${th} text-right font-semibold tabular-nums`} data-label="At end"><Balance p={x.closing} /></td>
                </tr>
              ))}
            </Table>
            <Pagination page={r.data.page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
          </>
        )}
      </div>
      <AccountMonths who={who} onClose={() => setWho(null)} />
    </Panel>
  )
}

/** All the months of one distributor or vendor, and the entries of a month. */
function AccountMonths({ who, onClose }: { who: Who | null; onClose: () => void }) {
  const base = who ? `/partners/ledger/months/${who.kind}/${who.id}` : ''
  const q = useQuery({ queryKey: ['partners', 'ledger-months', 'one', who?.kind, who?.id], queryFn: () => get<MonthsOf>(`${base}${qs({ months: 36 })}`), enabled: !!who })
  const [open, setOpen] = useState<MonthRow | null>(null)
  const words = who ? WORDS[who.kind] : {}
  return (
    <Sheet open={!!who} onOpenChange={(o) => !o && onClose()} title={who ? who.name : 'Ledger'} description={who ? `${who.kind === 'vendor' ? 'Vendor' : 'Distributor'} · month by month` : undefined}>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={6} /> : (
        <>
          <MonthsTable months={q.data.months} words={words} onOpen={setOpen} />
          <MonthEntriesDialog url={base} title={who?.name || ''} month={open} onClose={() => setOpen(null)} words={words} />
        </>
      )}
    </Sheet>
  )
}
