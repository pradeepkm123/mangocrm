import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { AlertTriangle, Building2, Loader2, LocateFixed, MapPin, Search, Target as TargetIcon, UserPlus, X } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { getPosition, type GeoPoint } from '@/lib/geo'
import { cn, fmtYmd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented } from '@/components/ui/form'
import { Badge } from '@/components/ui/misc'
import { recentFix } from './tracker'
import type { TargetHit } from './types'

/**
 * Gets the current position when `active` turns on — the live tracker's fix if it is under 20 s
 * old, otherwise a fresh reading. `retry` always asks the device again.
 */
export function usePosition(active: boolean) {
  const [pos, setPos] = useState<GeoPoint | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const run = useCallback((fresh = true) => {
    setError(null)
    const fix = fresh ? null : recentFix()
    if (fix) {
      setPos(fix)
      return
    }
    setLoading(true)
    getPosition({ enableHighAccuracy: true, timeout: 20000, maximumAge: fresh ? 0 : 10000 })
      .then((p) => setPos(p))
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])
  useEffect(() => {
    if (!active) return
    setPos(null)
    run(false)
  }, [active, run])
  const retry = useCallback(() => run(true), [run])
  return { pos, error, loading, retry }
}

export function LocationStatus({ pos, error, loading, retry, minAccuracy }: ReturnType<typeof usePosition> & { minAccuracy?: number }) {
  if (loading) return <p className="flex items-center gap-2 rounded-xl bg-s2 px-3 py-2 text-[13px] text-dim" role="status"><Loader2 className="h-4 w-4 animate-spin" /> Getting your location…</p>
  if (error)
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-bad-d px-3 py-2 text-[13px] text-bad" role="alert">
        <AlertTriangle className="h-4 w-4 shrink-0" /> <span className="min-w-0 flex-1">{error}</span>
        <Button size="sm" variant="secondary" onClick={retry}>Try again</Button>
      </div>
    )
  if (!pos) return null
  const weak = minAccuracy && pos.accuracy && pos.accuracy > minAccuracy
  return (
    <p className={cn('flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-[13px]', weak ? 'bg-warn-d text-warn' : 'bg-ok-d text-ok')} role="status">
      <LocateFixed className="h-4 w-4" /> Location found · accurate to {pos.accuracy ?? '?'} m
      {weak && <span>— weak signal; move to an open spot for a better fix.</span>}
      <button type="button" onClick={retry} className="ml-auto text-xs font-bold underline">Refresh</button>
    </p>
  )
}

export function Stat({ label, value, hint, color, children }: { label: string; value: ReactNode; hint?: ReactNode; color?: string; children?: ReactNode }) {
  return (
    <div className="stat-tab rounded-[18px] border border-line bg-surface px-3.5 pb-3 pt-3" style={{ ['--c' as string]: color || 'var(--accent)' }}>
      <small className="block truncate text-[11.5px] font-bold text-dim">{label}</small>
      <b className="mt-0.5 block text-[22px] font-extrabold leading-tight tracking-tight tabular-nums">{value}</b>
      {hint && <span className="mt-0.5 block text-[11.5px] text-faint">{hint}</span>}
      {children}
    </div>
  )
}

export const targetLink = (t: { kind: 'customer' | 'lead'; id: string }) => (t.kind === 'lead' ? `/leads/${t.id}` : `/customers/${t.id}`)

/** The customer or lead of a visit: a link to it, or plain text when this login cannot open it (`open: false`). */
export function TargetName({ t, className, children }: { t: { kind: 'customer' | 'lead'; id: string; open?: boolean }; className: string; children: ReactNode }) {
  return t.open === false
    ? <b className={className} title={`Your login cannot open this ${t.kind}`}>{children}</b>
    : <Link to={targetLink(t)} className={cn(className, 'hover:text-accent')}>{children}</Link>
}

export type NewRecord = { kind: 'customer' | 'lead'; name: string; company: string; phone: string; address: string }
export type Picked = { mode: 'existing'; target: TargetHit } | { mode: 'new'; record: NewRecord } | null

/** Where a customer or lead stands: a lead's stage, priority and assignee, then its past visits. */
const hitFacts = (h: TargetHit) => [
  h.stage, h.priority && `${h.priority} priority`, h.assignee && `Assigned to ${h.assignee}`,
  h.visits ? `${h.visits} visit${h.visits === 1 ? '' : 's'}${h.lastVisit ? ` · last ${fmtYmd(h.lastVisit)}` : ''}` : 'Not visited yet',
].filter(Boolean).join(' · ')

const PAGE = 20

/**
 * Pick the customer or lead being visited: a list of the latest customers and leads opens with the
 * field, with their details, and typing searches both; with create rights a new one can be added.
 * While a phone number is typed for a new record it is checked against existing customers and leads.
 */
export function TargetPicker({ value, onChange, allowCreate = false, invalid }: { value: Picked; onChange: (p: Picked) => void; allowCreate?: boolean; invalid?: boolean }) {
  const can = useCan()
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<'all' | 'customer' | 'lead'>('all')
  const [limit, setLimit] = useState(PAGE)
  useEffect(() => {
    const t = setTimeout(() => { setDq(q.trim()); setLimit(PAGE) }, 250)
    return () => clearTimeout(t)
  }, [q])
  const search = dq.length >= 2 ? dq : ''
  const hits = useQuery({
    queryKey: ['field', 'targets', search, kind, limit],
    queryFn: () => get<TargetHit[]>(`/field/targets${qs({ q: search, kind: kind === 'all' ? '' : kind, limit })}`),
    enabled: open, placeholderData: (prev) => prev,
  })
  const kinds = [can('customers.create') && 'customer', can('leads.create') && 'lead'].filter(Boolean) as ('customer' | 'lead')[]
  const both = can('customers.view') && can('leads.view')
  const more = (hits.data?.length ?? 0) >= limit && limit < 100

  if (value?.mode === 'existing') {
    const t = value.target
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
        {t.kind === 'lead' ? <TargetIcon className="h-4 w-4 shrink-0 text-accent" /> : <Building2 className="h-4 w-4 shrink-0 text-accent" />}
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[13.5px]">{t.label}</b>
          <span className="block text-xs text-dim">{[t.kind === 'lead' ? 'Lead' : 'Customer', t.company, t.phone, t.address].filter(Boolean).join(' · ')}</span>
          {t.visits !== undefined && <span className="block text-xs text-faint">{hitFacts(t)}</span>}
        </div>
        <button type="button" onClick={() => onChange(null)} className="rounded-lg p-1 text-faint hover:bg-hover" aria-label="Choose someone else">
          <X className="h-4 w-4" />
        </button>
      </div>
    )
  }
  if (value?.mode === 'new') return <NewRecordForm value={value.record} kinds={kinds} onChange={(record) => onChange({ mode: 'new', record })} onCancel={() => onChange(null)} onUseExisting={(target) => onChange({ mode: 'existing', target })} />

  // The list sits in the form, not over it, so a dialog's scrolling body never cuts it off.
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
        <Input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} placeholder="Search customer or lead — name, company, phone" className="pl-9" aria-invalid={invalid} aria-expanded={open} />
      </div>
      {open && (
        <div className="mt-2 overflow-hidden rounded-xl border border-line bg-surface">
          <div className="flex flex-wrap items-center gap-2 border-b border-line py-1.5 pl-3 pr-1.5">
            {/* On a phone the filter moves to its own line, under the title and the close button. */}
            <span className="min-w-0 flex-auto truncate text-xs font-bold text-dim">{search ? `Matching “${search}”` : 'Latest customers and leads'}</span>
            {both && <Segmented className="order-last sm:order-none" label="Show" value={kind} onChange={(k) => { setKind(k); setLimit(PAGE) }} options={[{ value: 'all', label: 'All' }, { value: 'customer', label: 'Customers' }, { value: 'lead', label: 'Leads' }]} />}
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-1.5 text-faint hover:bg-hover" aria-label="Hide the list">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="max-h-72 overflow-y-auto p-1">
            {hits.isError && <p className="px-3 py-2 text-xs text-bad">Could not load customers and leads. <button type="button" className="font-bold underline" onClick={() => hits.refetch()}>Try again</button></p>}
            {!hits.data && hits.isFetching && <p className="flex items-center gap-2 px-3 py-2 text-xs text-faint"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…</p>}
            {hits.data?.length === 0 && <p className="px-3 py-2 text-xs text-faint">{search ? 'No customer or lead found' : 'No customers or leads yet'}</p>}
            {hits.data?.map((h) => (
              <button type="button" key={`${h.kind}-${h.id}`} onClick={() => { onChange({ mode: 'existing', target: h }); setOpen(false); setQ('') }} className="block w-full rounded-lg px-3 py-2 text-left hover:bg-hover">
                <span className="flex items-center gap-2">
                  <b className="min-w-0 flex-1 truncate text-[13px]">{h.label}</b>
                  <Badge tone={h.kind === 'lead' ? 'accent' : 'info'}>{h.kind === 'lead' ? 'Lead' : 'Customer'}</Badge>
                </span>
                <span className="block text-xs text-dim">{[h.company, h.phone, h.address].filter(Boolean).join(' · ') || 'No company, phone or address on record'}</span>
                <span className="block text-xs text-faint">{hitFacts(h)}</span>
              </button>
            ))}
            {more && (
              <button type="button" onClick={() => setLimit((n) => Math.min(100, n + PAGE))} disabled={hits.isFetching} className="flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-[13px] font-bold text-accent hover:bg-hover disabled:opacity-60">
                {hits.isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Show more
              </button>
            )}
            {(hits.data?.length ?? 0) >= 100 && <p className="px-3 py-1.5 text-[11.5px] text-faint">Type a name, company or phone to find others.</p>}
          </div>
          {allowCreate && kinds.length > 0 && (
            <div className="border-t border-line p-1">
              {kinds.map((k) => (
                <button type="button" key={k} onClick={() => { onChange({ mode: 'new', record: { kind: k, name: /^[\d\s+-]+$/.test(q) ? '' : q.trim(), company: '', phone: /^[\d\s+-]{6,}$/.test(q) ? q.trim() : '', address: '' } }); setOpen(false) }} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-bold text-accent hover:bg-hover">
                  <UserPlus className="h-4 w-4" /> New {k}{q.trim() && !/^[\d\s+-]+$/.test(q) ? ` “${q.trim()}”` : ''}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function NewRecordForm({ value, kinds, onChange, onCancel, onUseExisting }: { value: NewRecord; kinds: ('customer' | 'lead')[]; onChange: (r: NewRecord) => void; onCancel: () => void; onUseExisting: (t: TargetHit) => void }) {
  const [dp, setDp] = useState(value.phone)
  useEffect(() => {
    const t = setTimeout(() => setDp(value.phone), 350)
    return () => clearTimeout(t)
  }, [value.phone])
  const digits = dp.replace(/\D/g, '')
  const dups = useQuery({ queryKey: ['field', 'targets', 'phone', digits], queryFn: () => get<TargetHit[]>(`/field/targets${qs({ phone: dp })}`), enabled: digits.length >= 7 })
  const set = (k: keyof NewRecord, v: string) => onChange({ ...value, [k]: v })
  return (
    <div className="rounded-xl border border-line p-3">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <b className="flex-1 text-[13.5px]">New {value.kind}</b>
        {kinds.length > 1 && <Segmented value={value.kind} onChange={(k) => set('kind', k)} options={kinds.map((k) => ({ value: k, label: k === 'lead' ? 'Lead' : 'Customer' }))} />}
        <Button size="sm" variant="ghost" onClick={onCancel}>Search instead</Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name"><Input value={value.name} onChange={(e) => set('name', e.target.value)} maxLength={140} autoFocus /></Field>
        <Field label="Company / shop"><Input value={value.company} onChange={(e) => set('company', e.target.value)} maxLength={140} /></Field>
        <Field label="Phone"><Input value={value.phone} onChange={(e) => set('phone', e.target.value)} inputMode="tel" maxLength={20} /></Field>
        <Field label="Address / area"><Input value={value.address} onChange={(e) => set('address', e.target.value)} maxLength={300} /></Field>
      </div>
      {!!dups.data?.length && (
        <div className="mt-3 rounded-xl bg-warn-d px-3 py-2 text-[13px] text-warn" role="alert">
          <p className="font-bold">This phone number is already in the CRM:</p>
          <ul className="mt-1 space-y-1">
            {dups.data.map((d) => (
              <li key={`${d.kind}-${d.id}`} className="flex flex-wrap items-center gap-2">
                <MapPin className="h-3.5 w-3.5" /> <span className="min-w-0 flex-1 truncate">{d.kind === 'lead' ? 'Lead' : 'Customer'} · {d.label}{d.company ? ` · ${d.company}` : ''}</span>
                {d.visible ? <Button size="sm" variant="secondary" onClick={() => onUseExisting(d)}>Visit this {d.kind}</Button> : <span className="text-xs">(not in your list)</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
