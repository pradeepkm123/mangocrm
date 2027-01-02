import { useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { ExportButton } from '@/features/billing/kit'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { PartnerPick, useDebounced } from './kit'
import { ENTRY_LABEL, ENTRY_TONE, pts, signed, type Entry, type EntryKind, type Stage } from './types'

const LIMIT = 25
const FILE_MAX = 5000
type Page = { items: Entry[]; total: number; page: number; limit: number; totals: { in: number; out: number } }
const KINDS = Object.keys(ENTRY_LABEL) as EntryKind[]

/**
 * Transactions: every line of every distributor's and dealer's points ledger in one list, newest first.
 * Filter by partner, kind of partner, kind of entry, points in or out, dates and a search; the same filters
 * make the CSV file. A line is never edited: a mistake is put right by a new entry, and a hand entry always
 * shows its reason and who made it.
 */
export default function TransactionsTab() {
  const can = useCan()
  const [partner, setPartner] = useState<{ id: string; name: string }[]>([])
  const [kind, setKind] = useState<'' | Stage>('')
  const [entry, setEntry] = useState<'' | EntryKind>('')
  const [direction, setDirection] = useState<'' | 'in' | 'out'>('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const dq = useDebounced(q)
  const badDates = !!from && !!to && from > to
  const filters = { partnerId: partner[0]?.id, partnerKind: kind || undefined, kind: entry || undefined, direction: direction || undefined, from: from || undefined, to: to || undefined, q: dq || undefined }
  const list = useQuery({
    queryKey: ['rewards', 'ledger', 'all', filters, page],
    queryFn: () => get<Page>(`/rewards/ledger${qs({ ...filters, page, limit: LIMIT })}`),
    enabled: !badDates,
    placeholderData: keepPreviousData,
  })
  const change = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1) }
  const pages = Math.max(1, Math.ceil((list.data?.total || 0) / LIMIT))
  const total = list.data?.total || 0
  const tooMany = total > FILE_MAX
  return (
    <Panel>
      <div className="mb-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <div className="md:col-span-2">
          <Field label="Search">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input className="pl-9" value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} placeholder="Partner, reason, number or person" aria-label="Search transactions" />
            </div>
          </Field>
        </div>
        <PartnerPick label="One partner" value={partner} onChange={change(setPartner)} />
        <Field label="Distributors or dealers">
          <Segmented label="Distributors or dealers" value={kind} onChange={change(setKind)} options={[{ value: '', label: 'All' }, { value: 'distributor', label: 'Distributors' }, { value: 'dealer', label: 'Dealers' }]} />
        </Field>
        <Field label="Kind of entry">
          <Select value={entry} onChange={(e) => { setEntry(e.target.value as '' | EntryKind); setPage(1) }} aria-label="Kind of entry">
            <option value="">Every kind</option>
            {KINDS.map((k) => <option key={k} value={k}>{ENTRY_LABEL[k]}</option>)}
          </Select>
        </Field>
        <Field label="Points">
          <Segmented label="Points in or out" value={direction} onChange={change(setDirection)} options={[{ value: '', label: 'All' }, { value: 'in', label: 'In' }, { value: 'out', label: 'Out' }]} />
        </Field>
        <div className="grid grid-cols-2 gap-3 md:col-span-2">
          <Field label="From"><Input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1) }} /></Field>
          <Field label="To"><Input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1) }} /></Field>
        </div>
      </div>
      {badDates && <p className="mb-3 text-xs text-bad">Choose a start date on or before the end date.</p>}
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data ? <SkeletonRows /> : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]" data-testid="rewards-tx-summary">
            <span><b className="tabular-nums">{total.toLocaleString('en-IN')}</b> <span className="text-dim">line{total === 1 ? '' : 's'}</span></span>
            <span className="text-ok"><b className="tabular-nums">{list.data.totals.in ? `+${pts(list.data.totals.in)}` : '0'}</b> <span className="text-dim">points in</span></span>
            <span className="text-bad"><b className="tabular-nums">{list.data.totals.out ? `−${pts(list.data.totals.out)}` : '0'}</b> <span className="text-dim">points out</span></span>
            <span className="flex-1" />
            {can('reports.export') && total > 0 && !tooMany && <ExportButton size="sm" path={`/rewards/ledger/export${qs(filters)}`} filename="points-transactions.csv" label="CSV file" />}
          </div>
          {tooMany && <p className="mb-3 text-xs text-dim">{total.toLocaleString('en-IN')} lines match, and a file holds at most {FILE_MAX.toLocaleString('en-IN')}. Choose fewer dates, one partner or one kind of entry to download them.</p>}
          {!list.data.items.length ? (
            <Empty title="No transactions match">{dq || partner.length || kind || entry || direction || from || to ? 'Try other dates or clear a filter.' : 'Points appear here when a sale gives some, or when points are added or taken by hand.'}</Empty>
          ) : (
            <>
              {/* On a phone each line is a card; from a tablet up it is a row of the table. */}
              <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line md:hidden" data-testid="rewards-tx-cards">
                {list.data.items.map((e) => <Card key={e.id} e={e} />)}
              </ul>
              <div className="hidden overflow-x-auto rounded-xl border border-line md:block">
                <table className="w-full min-w-[980px] text-[13px]">
                  <thead className="bg-s2 text-left text-xs font-bold text-dim">
                    <tr>
                      <th scope="col" className="px-3 py-2">Date</th>
                      <th scope="col" className="px-3 py-2">Partner</th>
                      <th scope="col" className="px-3 py-2">Entry</th>
                      <th scope="col" className="px-3 py-2 text-right">Points</th>
                      <th scope="col" className="px-3 py-2 text-right">Balance after</th>
                      <th scope="col" className="px-3 py-2">What happened</th>
                      <th scope="col" className="px-3 py-2">Sale or order</th>
                      <th scope="col" className="px-3 py-2">Done by</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {list.data.items.map((e) => <Row key={e.id} e={e} />)}
                  </tbody>
                </table>
              </div>
              <Pagination page={page} pages={pages} total={total} onPage={setPage} />
            </>
          )}
        </>
      )}
    </Panel>
  )
}

/** The sale, return, gift order, coupon or target an entry came from, as a link to where it is handled. A dash in the table when there is none; nothing on a card. */
function Source({ e, dash }: { e: Entry; dash?: boolean }) {
  const can = useCan()
  const r = e.ref
  const link = (to: string, text: string) => <Link to={to} className="font-semibold text-accent hover:underline">{text}</Link>
  // A gift request, a coupon and a target carry their own number too, so they are told apart before a sale is.
  if (r.orderId) return link('/rewards?tab=orders', r.number || 'Gift request')
  if (r.couponId) return link('/rewards?tab=coupons', r.number || 'Coupon')
  if (r.targetId) return link('/rewards?tab=targets', 'Sales target')
  if (r.transferId || r.number) {
    // The partner screens list sales under Billing: without it the number is shown as words.
    return can('billing.view') ? link(r.seller === 'distributor' ? '/partners?view=downstream' : '/partners?view=sales', r.number || 'Sale') : <span>{r.number || 'Sale'}</span>
  }
  return dash ? <span className="text-faint">—</span> : null
}

/** What happened, and for points by hand the reason that was given. */
function What({ e }: { e: Entry }) {
  return (
    <>
      <span className="block">{e.text}</span>
      {e.kind === 'adjusted' && e.note && <span className="mt-0.5 block text-xs text-dim"><span className="font-bold">Reason:</span> {e.note}</span>}
      {e.ref.returnNumber && <span className="mt-0.5 block text-xs text-dim">Return {e.ref.returnNumber}</span>}
    </>
  )
}

/** One line on a phone: the kind and date, the partner, the points and the balance after, what happened, where it came from and who did it. */
function Card({ e }: { e: Entry }) {
  return (
    <li className="px-3 py-3 text-[13px]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone={ENTRY_TONE[e.kind]}>{ENTRY_LABEL[e.kind]}</Badge>
            <span className="text-xs text-faint">{fmtDateTime(e.at)}</span>
          </div>
          <b className="mt-1.5 block">{e.partner?.name || '—'}</b>
          {e.partner?.kind && <span className="text-xs capitalize text-faint">{e.partner.kind}</span>}
        </div>
        <div className="shrink-0 text-right">
          <b className={cn('block text-[15px] tabular-nums', e.points > 0 ? 'text-ok' : e.points < 0 ? 'text-bad' : 'text-dim')}>{signed(e.points)}</b>
          <span className="block text-[11.5px] tabular-nums text-faint">Balance {pts(e.balance)}</span>
        </div>
      </div>
      <p className="mt-2 text-dim"><What e={e} /></p>
      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <Source e={e} />
        <span className="text-dim">{e.byName ? `By ${e.byName}` : 'By the programme'}</span>
      </p>
    </li>
  )
}

function Row({ e }: { e: Entry }) {
  return (
    <tr className="align-top">
      <td className="whitespace-nowrap px-3 py-2.5 text-dim">{fmtDateTime(e.at)}</td>
      <td className="px-3 py-2.5">
        <b className="block">{e.partner?.name || '—'}</b>
        {e.partner?.kind && <span className="text-xs capitalize text-faint">{e.partner.kind}</span>}
      </td>
      <td className="px-3 py-2.5"><Badge tone={ENTRY_TONE[e.kind]}>{ENTRY_LABEL[e.kind]}</Badge></td>
      <td className={cn('whitespace-nowrap px-3 py-2.5 text-right font-bold tabular-nums', e.points > 0 ? 'text-ok' : e.points < 0 ? 'text-bad' : 'text-dim')}>{signed(e.points)}</td>
      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{pts(e.balance)}</td>
      <td className="max-w-[340px] px-3 py-2.5"><What e={e} /></td>
      <td className="whitespace-nowrap px-3 py-2.5"><Source e={e} dash /></td>
      <td className="px-3 py-2.5 text-dim">{e.byName || <span className="text-faint">The programme</span>}</td>
    </tr>
  )
}
