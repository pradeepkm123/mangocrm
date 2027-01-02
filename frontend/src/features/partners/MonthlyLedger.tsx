import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { BookOpen, Search } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Segmented, Select } from '@/components/ui/form'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { StaffLedger } from '@/features/billing/LedgerView'
import { fyOf, type LedgerPeriod } from '@/features/billing/ledger/useLedgerSheet'
import { Table, money, th } from '@/features/portal/ui'
import { Balance, MonthEntriesDialog, MonthsTable, type MonthRow, type MonthsOf } from '@/features/portal/trade/Months'

type Kind = 'distributor' | 'dealer' | 'vendor'
type Row = MonthRow & { kind: Kind; id: string; name: string; code: string; status: string }
type Page = { month: string; label: string; kinds: Kind[]; items: Row[]; total: number; page: number; limit: number }
type Who = { kind: Kind; id: string; name: string }
/** The account whose ledger is open, and the days it opens on. */
type Pick = { who: Who; period: LedgerPeriod; title: string }

const KIND_LABEL: Record<Kind, string> = { distributor: 'Distributor', dealer: 'Dealer', vendor: 'Vendor' }
const KIND_PLURAL: Record<Kind, string> = { distributor: 'Distributors', dealer: 'Dealers', vendor: 'Vendors' }

const LIMIT = 25
/** This month in India, as the server counts it: a browser in another time zone must not ask for a month that has not begun in India (the server refuses it). */
const thisMonth = () => ymd().slice(0, 7)
/** The last 24 months, newest first, as 'YYYY-MM' (India's calendar, as above). */
const recent = () => {
  const [y, m] = ymd().split('-').map(Number)
  return Array.from({ length: 24 }, (_, i) => {
    const t = new Date(Date.UTC(y, m - 1 - i, 1))
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`
  })
}
const nameOf = (ym: string) => new Date(`${ym}-15T12:00:00`).toLocaleString('en-IN', { month: 'long', year: 'numeric' })
const WORDS: Record<Kind, { owed: string }> = { distributor: { owed: 'Owed' }, dealer: { owed: 'Owed' }, vendor: { owed: 'Owed to vendor' } }

/**
 * Partners › Monthly ledger: every distributor, dealer and vendor, one month at a time, worked out by itself from their statements:
 * owed at the start, billed, paid, credited, owed at the end. Open one for all its months, and a month for its entries. Each row also
 * opens the ledger itself (the paper, as a PDF too) for that month or for the whole financial year.
 */
export default function MonthlyLedger() {
  const [month, setMonth] = useState(thisMonth())
  const [kind, setKind] = useState<'all' | Kind>('all')
  const [text, setText] = useState('')
  const [dq, setDq] = useState('')
  const [page, setPage] = useState(1)
  const [who, setWho] = useState<Who | null>(null)
  const [ledger, setLedger] = useState<Pick | null>(null)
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
            <Segmented<'all' | Kind> label="Who" value={kind} onChange={(v) => { setKind(v); setPage(1) }} options={[{ value: 'all', label: 'All' }, ...kinds.map((k) => ({ value: k, label: KIND_PLURAL[k] }))]} />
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
          Made by itself for every distributor, dealer and vendor: what was owed at the start of the month, what was billed, paid and credited, and what is owed at the end. A bill or payment corrected later changes its month and the ones after it. “Ledger” opens that month as a ledger page you can print; “Financial year” opens the whole year.
        </p>
        {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows rows={8} /> : !r.data.items.length ? (
          <Empty title="Nobody here">{dq ? 'Nothing matches this search.' : 'Distributors, dealers and vendors show here once they are added.'}</Empty>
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
                  <th className={th}><span className="sr-only">Ledger</span></th>
                </tr>
              }
            >
              {r.data.items.map((x) => (
                <tr key={`${x.kind}:${x.id}`} className="cursor-pointer border-t border-line hover:bg-s2/50" onClick={() => setWho({ kind: x.kind, id: x.id, name: x.name })}>
                  <td className={th}>
                    <button type="button" className="text-left font-semibold hover:text-accent" onClick={(e) => { e.stopPropagation(); setWho({ kind: x.kind, id: x.id, name: x.name }) }}>{x.name}</button>
                    <Badge tone="neutral" className="ml-2">{KIND_LABEL[x.kind]}</Badge>
                    {x.code && <span className="block text-xs text-faint">{x.code}</span>}
                  </td>
                  <td className={`${th} text-right tabular-nums`} data-label="At start"><Balance p={x.opening} /></td>
                  <td className={`${th} text-right tabular-nums`} data-label="Billed">{x.billed ? money(x.billed) : <span className="text-faint">—</span>}</td>
                  <td className={`${th} text-right tabular-nums`} data-label="Paid">{x.received ? money(x.received) : <span className="text-faint">—</span>}</td>
                  <td className={`${th} text-right tabular-nums`} data-label="Credited">{x.credited ? money(x.credited) : <span className="text-faint">—</span>}</td>
                  <td className={`${th} text-right font-semibold tabular-nums`} data-label="At end"><Balance p={x.closing} /></td>
                  <td className={`${th} text-right`} data-label="Ledger">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={`Ledger of ${x.name} for ${x.label}`}
                        onClick={(e) => { e.stopPropagation(); setLedger({ who: { kind: x.kind, id: x.id, name: x.name }, period: { mode: 'month', month: x.month }, title: x.label }) }}
                      >
                        <BookOpen className="h-3.5 w-3.5" /> Ledger
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Financial year ${fyText(x.month)} ledger of ${x.name}`}
                        onClick={(e) => { e.stopPropagation(); setLedger({ who: { kind: x.kind, id: x.id, name: x.name }, period: { mode: 'fy', fy: fyOf(`${x.month}-01`) }, title: `Financial year ${fyText(x.month)}` }) }}
                      >
                        Financial year
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </Table>
            <Pagination page={r.data.page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
          </>
        )}
      </div>
      <AccountMonths who={who} onClose={() => setWho(null)} onLedger={(w) => { setWho(null); setLedger({ who: w, period: { mode: 'fy', fy: fyOf(`${month}-01`) }, title: `Financial year ${fyText(month)}` }) }} month={month} />
      <LedgerWindow pick={ledger} month={month} onClose={() => setLedger(null)} />
    </Panel>
  )
}

/** '2026-27': the financial year a month ('2026-12') is in. */
const fyText = (ym: string) => {
  const y = fyOf(`${ym}-01`)
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`
}

/**
 * The ledger of one account for the days picked, as the server makes it (the Account layout for a vendor, the Tally layout for a
 * distributor or a dealer, switchable) with Print and Download. A distributor's or a dealer's ledger is its customer account: the
 * statement the list already reads names it (`party.ledgerId`), so the window asks for that first.
 */
function LedgerWindow({ pick, month, onClose }: { pick: Pick | null; month: string; onClose: () => void }) {
  const who = pick?.who ?? null
  const customer = !!who && who.kind !== 'vendor'
  const account = useQuery({
    queryKey: ['partners', 'ledger-months', 'account', who?.kind, who?.id],
    queryFn: () => get<{ party: { ledgerId: string } }>(`/partners/ledger/months/${who!.kind}/${who!.id}/${month}`),
    enabled: customer,
    staleTime: 5 * 60_000,
  })
  const id = who ? (customer ? account.data?.party.ledgerId : who.id) : undefined
  return (
    <Dialog open={!!pick} onOpenChange={(o) => !o && onClose()} className="max-w-4xl" title={who ? `Ledger · ${who.name}` : 'Ledger'} description={pick ? `${KIND_LABEL[pick.who.kind]} · ${pick.title}` : undefined}>
      {account.error ? (
        <ErrorState error={account.error} onRetry={() => void account.refetch()} />
      ) : !pick || !id ? (
        <SkeletonRows rows={6} />
      ) : (
        <StaffLedger key={`${who!.kind}:${id}:${JSON.stringify(pick.period)}`} kind={customer ? 'customer' : 'vendor'} id={id} period={pick.period} />
      )}
    </Dialog>
  )
}

/** All the months of one distributor, dealer or vendor, and the entries of a month. */
function AccountMonths({ who, onClose, onLedger, month }: { who: Who | null; onClose: () => void; onLedger: (w: Who) => void; month: string }) {
  const base = who ? `/partners/ledger/months/${who.kind}/${who.id}` : ''
  const q = useQuery({ queryKey: ['partners', 'ledger-months', 'one', who?.kind, who?.id], queryFn: () => get<MonthsOf>(`${base}${qs({ months: 36 })}`), enabled: !!who })
  const [open, setOpen] = useState<MonthRow | null>(null)
  const words = who ? WORDS[who.kind] : {}
  return (
    <Sheet open={!!who} onOpenChange={(o) => !o && onClose()} title={who ? who.name : 'Ledger'} description={who ? `${KIND_LABEL[who.kind]} · month by month` : undefined}>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={6} /> : (
        <>
          <div className="mb-3 flex justify-end">
            <Button size="sm" variant="secondary" onClick={() => who && onLedger(who)}>
              <BookOpen className="h-3.5 w-3.5" /> Ledger for financial year {fyText(month)}
            </Button>
          </div>
          <MonthsTable months={q.data.months} words={words} onOpen={setOpen} />
          <MonthEntriesDialog url={base} title={who?.name || ''} month={open} onClose={() => setOpen(null)} words={words} />
        </>
      )}
    </Sheet>
  )
}
