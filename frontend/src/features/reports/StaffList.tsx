import type { ReactNode } from 'react'
import { CalendarCheck, ChevronRight, Fuel, History as HistoryIcon, IndianRupee, MapPin, Phone, Receipt, ScrollText, Target, Trophy, Wrench } from 'lucide-react'
import { inr } from '@/lib/utils'
import { Avatar } from '@/components/ui/misc'
import { num, plural } from './format'
import { Tile } from './parts'
import { tableColumns } from './columns'
import type { Columns, Figures, Leader, StaffReport, StaffRow } from './types'

const ic = 'h-[18px] w-[18px]'

/** The eight figures for everyone in the dates picked; a tile shows only when its figure may be seen. */
export function TeamTiles({ cols, t }: { cols: Columns; t: Figures }) {
  const tiles: ReactNode[] = []
  if (cols.leads) tiles.push(<Tile key="leads" testId="tile-leads" icon={<Target className={ic} />} label="New leads" value={num(t.leads)} sub={`${num(t.converted)} converted · ${plural(t.followups || 0, 'follow-up')}`} />)
  if (cols.billing) {
    tiles.push(<Tile key="quotes" testId="tile-quotations" icon={<ScrollText className={ic} />} tone="info" label="Quotations" value={num(t.quotations?.n)} sub={inr(t.quotations?.value)} />)
    tiles.push(<Tile key="invoices" testId="tile-invoices" icon={<Receipt className={ic} />} tone="info" label="Invoices" value={num(t.invoices?.n)} sub={inr(t.invoices?.value)} />)
  }
  if (cols.calls) tiles.push(<Tile key="calls" testId="tile-calls" icon={<Phone className={ic} />} tone="ok" label="Calls" value={num(t.calls?.n)} sub={`${num(t.calls?.minutes)} min`} />)
  if (cols.services) tiles.push(<Tile key="services" testId="tile-services" icon={<Wrench className={ic} />} tone="warn" label="Services done" value={num(t.servicesDone)} sub={`${num(t.servicesOpen)} open now`} />)
  if (cols.money) tiles.push(<Tile key="money" testId="tile-collected" icon={<IndianRupee className={ic} />} tone="ok" label="Money collected" value={inr(t.collected?.total)} sub={`${inr(t.collected?.cash)} cash`} />)
  if (cols.field) {
    tiles.push(<Tile key="visits" testId="tile-visits" icon={<MapPin className={ic} />} tone="bad" label="Field visits" value={num(t.visits)} sub={`${num(t.km)} km`} />)
    tiles.push(<Tile key="travel" testId="tile-travel" icon={<Fuel className={ic} />} tone="bad" label="Travel claim" value={inr(t.travel?.total)} sub={`${inr(t.travel?.allowance)} allowance · ${inr(t.travel?.petrol)} petrol`} />)
  }
  if (!tiles.length && cols.attendance) tiles.push(<Tile key="present" icon={<CalendarCheck className={ic} />} tone="ok" label="Present days" value={num(t.attendance?.present)} sub={`${num(t.attendance?.late)} late`} />)
  return <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="team-tiles">{tiles}</div>
}

function Small({ title, l, line, onOpen }: { title: string; l?: Leader; line: (l: NonNullable<Leader>) => string; onOpen: (id: string) => void }) {
  return (
    <button
      type="button"
      disabled={!l}
      onClick={() => l && onOpen(l.id)}
      className="flex min-w-0 items-center gap-3 rounded-[22px] border border-card-line bg-surface p-4 text-left shadow-panel transition enabled:hover:-translate-y-0.5 enabled:hover:shadow-pop disabled:cursor-default print:shadow-none"
      aria-label={l ? `${title}: ${l.name}, ${line(l)}. Open details` : `${title}: nobody yet`}
    >
      {l ? <Avatar name={l.name} size="sm" className="h-10 w-10 shrink-0" /> : <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-s2 text-faint" aria-hidden><Trophy className="h-4 w-4" /></span>}
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-bold uppercase tracking-wider text-faint">{title}</span>
        <span className="block truncate text-[14px] font-extrabold">{l ? l.name : 'Nobody yet'}</span>
        <span className="block truncate text-[12px] text-dim">{l ? line(l) : 'Nothing in these dates'}</span>
      </span>
    </button>
  )
}

/** Who is ahead: most leads converted (the big card), most calls, most collected, most services done. */
export function Highlights({ h, onOpen }: { h: StaffReport['highlights']; onOpen: (id: string) => void }) {
  const smalls = [
    'calls' in h && <Small key="calls" title="Most calls" l={h.calls} line={(l) => l.sub} onOpen={onOpen} />,
    'collected' in h && <Small key="collected" title="Most collected" l={h.collected} line={(l) => `${inr(l.value)} · ${l.sub}`} onOpen={onOpen} />,
    'services' in h && <Small key="services" title="Most services done" l={h.services} line={(l) => l.sub} onOpen={onOpen} />,
  ].filter(Boolean)
  if (!('converted' in h) && !smalls.length) return null
  const c = h.converted
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,2fr)]" data-testid="highlights">
      {'converted' in h && (
        <div className="relative overflow-hidden rounded-[22px] bg-accent p-5 text-accent-fg shadow-[0_14px_30px_color-mix(in_srgb,var(--accent)_32%,transparent)] print:border print:border-line print:bg-transparent print:text-fg print:shadow-none" data-testid="highlight-converted">
          <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.14em] opacity-90"><Trophy className="h-3.5 w-3.5" aria-hidden /> Highest leads converted</span>
          {c ? (
            <button type="button" onClick={() => onOpen(c.id)} className="mt-3 flex w-full items-center gap-3 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-white/70" aria-label={`Highest leads converted: ${c.name}, ${c.value} won. Open details`}>
              <Avatar name={c.name} className="h-12 w-12 shrink-0 ring-2 ring-white/40" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[18px] font-extrabold leading-tight">{c.name}</span>
                <span className="block truncate text-[12.5px] opacity-90">{c.role}</span>
              </span>
              <span className="text-right">
                <b className="block text-[30px] font-extrabold leading-none tabular-nums">{c.value}</b>
                <span className="text-[11.5px] font-semibold opacity-90">won</span>
              </span>
            </button>
          ) : (
            <p className="mt-3 text-[15px] font-bold">No leads won in these dates yet</p>
          )}
          {c && <p className="mt-3 text-[12.5px] font-semibold opacity-90">{c.sub}</p>}
        </div>
      )}
      {!!smalls.length && <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">{smalls}</div>}
    </div>
  )
}

/** Everyone's figures, a Total row, and Details › / History for each person. */
export function StaffTable({ data, onDetails, onHistory }: { data: StaffReport; onDetails: (id: string) => void; onHistory: (r: StaffRow) => void }) {
  const cols = tableColumns(data.columns)
  return (
    <div className="relative overflow-x-auto print:overflow-visible">
      <table className="w-full min-w-[900px] text-[13px] print:min-w-0 print:text-[10px]" data-testid="staff-table">
        <thead>
          <tr className="border-b border-line">
            <th className="sticky left-0 z-[1] bg-surface py-2.5 pl-5 pr-3 text-left align-bottom text-[10.5px] font-bold uppercase tracking-wider text-faint md:pl-6">Person</th>
            {cols.map((c) => <th key={c.key} scope="col" title={c.group} className="max-w-[92px] px-2 py-2.5 text-right align-bottom text-[10.5px] font-bold uppercase leading-tight tracking-wider text-faint">{c.head}</th>)}
            <th className="no-print py-2.5 pr-5 md:pr-6"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.id} className="border-b border-line last:border-0 hover:bg-hover/50" data-testid={`staff-row-${r.id}`}>
              <th scope="row" className="sticky left-0 z-[1] bg-surface py-2.5 pl-5 pr-3 text-left font-normal md:pl-6">
                <span className="flex items-center gap-2.5">
                  <Avatar name={r.name} size="sm" className="h-8 w-8 shrink-0 print:hidden" />
                  <span className="min-w-0">
                    <span className="block max-w-[180px] truncate font-bold">{r.name}</span>
                    <span className="block max-w-[180px] truncate text-[11.5px] text-faint">{r.role || '—'}</span>
                  </span>
                </span>
              </th>
              {cols.map((c) => <td key={c.key} className="whitespace-nowrap px-2 py-2.5 text-right">{c.cell(r)}</td>)}
              <td className="no-print whitespace-nowrap py-2.5 pl-2 pr-5 text-right md:pr-6">
                <span className="inline-flex gap-1.5">
                  <button type="button" onClick={() => onDetails(r.id)} className="inline-flex h-8 items-center gap-0.5 rounded-lg bg-tint px-2.5 text-[12px] font-bold text-accent transition hover:brightness-95" aria-label={`Details for ${r.name}`}>
                    Details <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" onClick={() => onHistory(r)} className="inline-flex h-8 items-center gap-1 rounded-lg border border-line px-2.5 text-[12px] font-bold text-dim transition hover:border-accent hover:text-accent" aria-label={`History of ${r.name}`}>
                    <HistoryIcon className="h-3.5 w-3.5" /> History
                  </button>
                </span>
              </td>
            </tr>
          ))}
          {!data.rows.length && (
            <tr><td colSpan={cols.length + 2} className="py-10 text-center text-[13px] text-faint">Nobody to show here.</td></tr>
          )}
        </tbody>
        {data.rows.length > 1 && (
          <tfoot>
            <tr className="border-t-2 border-line bg-s2/60 font-extrabold" data-testid="staff-total">
              <th scope="row" className="sticky left-0 z-[1] bg-s2 py-2.5 pl-5 pr-3 text-left md:pl-6">Total · {plural(data.rows.length, 'person', 'people')}</th>
              {cols.map((c) => <td key={c.key} className="whitespace-nowrap px-2 py-2.5 text-right">{c.cell(data.totals)}</td>)}
              <td className="no-print" />
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}
