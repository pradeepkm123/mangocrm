import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Download, FileUp, Search } from 'lucide-react'
import { api, download, get, post } from '@/lib/api'
import { cn, fmtDate, inr, ymd, addDays } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/misc'
import { errMsg } from '../shared'
import type { BillingSettings, CsvCommit, CsvKind, CsvPreview } from './types'

export const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'] as const
export const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28]

/** Paise → "₹1,234.50". */
export const money = (p?: number | null) => (Number(p) < 0 ? `−${inr(-Number(p), { decimals: true })}` : inr(p, { decimals: true }))
/** A YYYY-MM-DD picked in a date input → ISO at noon IST (so the day never shifts). */
export const isoOf = (d: string) => new Date(`${d}T12:00:00+05:30`).toISOString()
/** ISO/Date → YYYY-MM-DD in IST. */
export const ymdOf = (d?: string | null) => (d ? ymd(new Date(d)) : '')
/** Populated ref (object) or bare id → display name. */
export const refName = (r: unknown, key = 'name') => (r && typeof r === 'object' ? String((r as Record<string, unknown>)[key] ?? '') : '')
export const refId = (r: unknown) => (r && typeof r === 'object' ? String((r as { id?: string }).id ?? '') : r ? String(r) : '')
/** Digits and one dot only, for rupee inputs. */
export const rupeeInput = (v: string) => v.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
/** Signed rupee inputs (opening balances). */
export const signedInput = (v: string) => v.replace(/[^0-9.-]/g, '').replace(/(?!^)-/g, '').replace(/(\..*)\./g, '$1')

/** Everything billing-related shares the 'billing' query prefix; products and docs have their own. */
export function refreshBilling(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['billing'] })
  qc.invalidateQueries({ queryKey: ['products'] })
  qc.invalidateQueries({ queryKey: ['doc'] })
}

export const useBillingSettings = () => useQuery({ queryKey: ['billing', 'settings'], queryFn: () => get<BillingSettings>('/billing/settings'), staleTime: 60_000 })

type PickAccount = { id: string; name: string; kind: 'cash' | 'bank'; isDefault: boolean }
export function useAccountPick() {
  const can = useCan()
  const allowed = ['accounts.view', 'payments.create', 'purchases.edit', 'expenses.create', 'expenses.edit'].some(can)
  return useQuery({ queryKey: ['billing', 'accounts', 'pick'], queryFn: () => get<PickAccount[]>('/billing/accounts/pick'), enabled: allowed, staleTime: 60_000 })
}

/** Cash/bank account for a money movement. Empty = the default account for the payment mode. */
export function AccountSelect({ value, onChange, mode, label = 'Paid from / into', className }: { value: string; onChange: (v: string) => void; mode?: string; label?: string; className?: string }) {
  const { data } = useAccountPick()
  if (!data?.length) return null
  const fallback = data.find((a) => a.kind === (mode === 'Cash' ? 'cash' : 'bank') && a.isDefault) || data.find((a) => a.kind === (mode === 'Cash' ? 'cash' : 'bank'))
  return (
    <Field label={label} className={className} hint={!value && fallback ? `Default for ${mode || 'this mode'}: ${fallback.name}` : undefined}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Default account</option>
        {data.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} ({a.kind === 'cash' ? 'Cash' : 'Bank'})
          </option>
        ))}
      </Select>
    </Field>
  )
}

/** Debounced search box. */
export function SearchBox({ value, onChange, placeholder, className }: { value: string; onChange: (v: string) => void; placeholder: string; className?: string }) {
  const [q, setQ] = useState(value)
  const t = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => setQ(value), [value])
  return (
    <div className={cn('relative min-w-48 flex-1', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
      <Input
        type="search"
        className="pl-9"
        value={q}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => {
          setQ(e.target.value)
          clearTimeout(t.current)
          const v = e.target.value
          t.current = setTimeout(() => onChange(v), 300)
        }}
      />
    </div>
  )
}

// ---------------- Date ranges ----------------
export type Range = { from: string; to: string }
const fyStart = (d: string) => {
  const [y, m] = d.split('-').map(Number)
  return `${m >= 4 ? y : y - 1}-04-01`
}
export const PRESETS: { key: string; label: string; range: () => Range }[] = [
  { key: 'month', label: 'This month', range: () => ({ from: `${ymd().slice(0, 7)}-01`, to: ymd() }) },
  {
    key: 'last_month',
    label: 'Last month',
    range: () => {
      const end = addDays(`${ymd().slice(0, 7)}-01`, -1)
      return { from: `${end.slice(0, 7)}-01`, to: end }
    },
  },
  {
    key: 'quarter',
    label: 'This quarter',
    range: () => {
      const t = ymd()
      const [y, m] = t.split('-').map(Number)
      const qm = Math.floor((m - 1) / 3) * 3 + 1
      return { from: `${y}-${String(qm).padStart(2, '0')}-01`, to: t }
    },
  },
  { key: 'fy', label: 'This financial year', range: () => ({ from: fyStart(ymd()), to: ymd() }) },
  {
    key: 'last_fy',
    label: 'Last financial year',
    range: () => {
      const start = fyStart(ymd())
      return { from: fyStart(addDays(start, -1)), to: addDays(start, -1) }
    },
  },
  { key: '30d', label: 'Last 30 days', range: () => ({ from: addDays(ymd(), -29), to: ymd() }) },
  { key: '12m', label: 'Last 12 months', range: () => ({ from: `${addDays(`${ymd().slice(0, 7)}-01`, -320).slice(0, 7)}-01`, to: ymd() }) },
]
export const presetRange = (key: string) => (PRESETS.find((p) => p.key === key) || PRESETS[0]).range()

/** Preset + custom from/to. Empty `from` means "from the beginning" when allowAll is set. */
export function DateRange({ value, onChange, allowAll, className }: { value: Range; onChange: (r: Range) => void; allowAll?: boolean; className?: string }) {
  const match = PRESETS.find((p) => {
    const r = p.range()
    return r.from === value.from && r.to === value.to
  })
  const preset = !value.from && allowAll ? 'all' : match?.key || 'custom'
  return (
    <div className={cn('flex flex-wrap items-end gap-2', className)}>
      <Field label="Period" className="w-44">
        <Select
          value={preset}
          onChange={(e) => {
            const k = e.target.value
            if (k === 'all') onChange({ from: '', to: ymd() })
            else if (k !== 'custom') onChange(presetRange(k))
          }}
        >
          {allowAll && <option value="all">All time</option>}
          {PRESETS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
          <option value="custom">Custom range</option>
        </Select>
      </Field>
      <Field label="From" className="w-40">
        <Input type="date" value={value.from} max={value.to} onChange={(e) => onChange({ ...value, from: e.target.value })} />
      </Field>
      <Field label="To" className="w-40">
        <Input type="date" value={value.to} min={value.from || undefined} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} />
      </Field>
    </div>
  )
}

// ---------------- Small display pieces ----------------
export function Stat({ label, value, sub, tone, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: 'ok' | 'bad' | 'warn'; className?: string }) {
  return (
    <div className={cn('min-w-0 rounded-2xl border border-line bg-surface p-4', className)}>
      <div className="truncate text-[11.5px] font-bold uppercase tracking-wider text-faint">{label}</div>
      <div className={cn('mt-1 truncate text-[22px] font-extrabold tabular-nums tracking-tight', tone === 'ok' && 'text-ok', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn')}>{value}</div>
      {sub && <div className="mt-0.5 truncate text-xs text-dim">{sub}</div>}
    </div>
  )
}

export const StockBadge = ({ state, stock, unit }: { state?: string | null; stock?: number; unit?: string }) =>
  state ? (
    <Badge tone={state === 'out' ? 'bad' : state === 'low' ? 'warn' : 'ok'}>
      {stock ?? 0} {unit || ''} · {state === 'out' ? 'Out of stock' : state === 'low' ? 'Low' : 'In stock'}
    </Badge>
  ) : (
    <span className="text-xs text-faint">Not tracked</span>
  )

export const periodLabel = (r: { from?: string | null; to: string }) => (r.from ? `${fmtDate(`${r.from}T12:00:00+05:30`)} – ${fmtDate(`${r.to}T12:00:00+05:30`)}` : `Up to ${fmtDate(`${r.to}T12:00:00+05:30`)}`)

/** Download a CSV/PDF from the API with a toast on failure. */
export function ExportButton({ path, filename, label = 'Export', size = 'md' }: { path: string; filename: string; label?: string; size?: 'sm' | 'md' }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button
      variant="secondary"
      size={size}
      loading={busy}
      onClick={async () => {
        setBusy(true)
        try {
          await download(path, filename)
        } catch (e) {
          errMsg(e)
        } finally {
          setBusy(false)
        }
      }}
    >
      <Download className="h-4 w-4" /> {label}
    </Button>
  )
}

/** Open an API PDF in a new tab (the request needs the bearer token, so fetch it as a blob). */
export async function openPdf(path: string) {
  const w = window.open('', '_blank')
  try {
    const res = await api<Response>(path, { raw: true })
    const url = URL.createObjectURL(await res.blob())
    if (w) w.location.href = url
    else window.location.href = url
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (e) {
    w?.close()
    errMsg(e)
  }
}

// ---------------- CSV import (preview → commit) ----------------
const KIND_LABEL: Record<CsvKind, string> = { products: 'products', customers: 'customers', vendors: 'vendors' }

export function CsvImportDialog({ kind, open, onOpenChange }: { kind: CsvKind; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [text, setText] = useState('')
  const [name, setName] = useState('')
  const [preview, setPreview] = useState<CsvPreview | null>(null)
  const [result, setResult] = useState<CsvCommit | null>(null)
  useEffect(() => {
    if (open) {
      setText('')
      setName('')
      setPreview(null)
      setResult(null)
    }
  }, [open])
  const check = useMutation({ mutationFn: (csv: string) => post<CsvPreview>(`/billing/import/${kind}/preview`, { csv }), onSuccess: setPreview, onError: errMsg })
  const commit = useMutation({
    mutationFn: () => post<CsvCommit>(`/billing/import/${kind}/commit`, { csv: text }),
    onSuccess: (r) => {
      setResult(r)
      toast.success(`Imported ${r.created} ${KIND_LABEL[kind]}`)
      refreshBilling(qc)
      qc.invalidateQueries({ queryKey: ['customers'] })
    },
    onError: errMsg,
  })
  const pick = async (f?: File) => {
    if (!f) return
    if (f.size > 900_000) return toast.error('The file is too large (max ~5,000 rows)')
    const t = await f.text()
    setText(t)
    setName(f.name)
    setResult(null)
    check.mutate(t)
  }
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Import ${KIND_LABEL[kind]}`}
      description="Upload a CSV file. You will see every row checked before anything is saved."
      className="max-w-3xl"
      footer={
        result ? (
          <Button onClick={() => onOpenChange(false)}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button disabled={!preview?.valid} loading={commit.isPending} onClick={() => commit.mutate()}>
              Import {preview?.valid || 0} row{preview?.valid === 1 ? '' : 's'}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-wrap items-end gap-3">
        <Field label="CSV file" hint={name || 'First row must be the column names'} className="min-w-60 flex-1">
          <Input type="file" accept=".csv,text/csv" onChange={(e) => pick(e.target.files?.[0])} />
        </Field>
        <ExportButton path={`/billing/import/${kind}/template`} filename={`${kind}-template.csv`} label="Template" size="sm" />
      </div>
      {check.isPending && <p className="mt-4 text-sm text-dim">Checking rows…</p>}
      {result && (
        <div className="mt-4 rounded-2xl border border-line bg-s2 p-4 text-[13.5px]">
          <p className="font-bold">
            {result.created} created · {result.skipped} skipped as duplicates · {result.invalid} not imported
          </p>
          {!!result.errors.length && (
            <ul className="mt-2 max-h-40 list-disc overflow-y-auto pl-5 text-xs text-bad">
              {result.errors.map((e) => (
                <li key={e.row}>
                  Row {e.row}: {e.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {preview && !result && (
        <div className="mt-4">
          <div className="mb-2 flex flex-wrap gap-2 text-xs">
            <Badge>{preview.total} rows</Badge>
            <Badge tone="ok">{preview.valid} ready</Badge>
            {!!preview.invalid && <Badge tone="bad">{preview.invalid} with errors</Badge>}
            {!!preview.duplicates && <Badge tone="warn">{preview.duplicates} already exist (skipped)</Badge>}
          </div>
          <div className="max-h-80 overflow-auto rounded-xl border border-line">
            <table className="w-full min-w-[560px] text-xs">
              <thead className="sticky top-0 bg-s2 text-left font-bold text-dim">
                <tr>
                  <th className="px-2 py-1.5">Row</th>
                  {preview.columns.slice(0, 6).map((c) => (
                    <th key={c} className="px-2 py-1.5">
                      {c}
                    </th>
                  ))}
                  <th className="px-2 py-1.5">Check</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.row} className={cn('border-t border-line align-top', r.errors.length && 'bg-bad-d', r.duplicate && 'bg-warn-d')}>
                    <td className="px-2 py-1.5 text-faint">{r.row}</td>
                    {preview.columns.slice(0, 6).map((c) => (
                      <td key={c} className="max-w-40 truncate px-2 py-1.5">
                        {String(r.data?.[c] ?? '')}
                      </td>
                    ))}
                    <td className="px-2 py-1.5">{r.errors.length ? <span className="font-semibold text-bad">{r.errors.join('; ')}</span> : r.duplicate ? <span className="text-warn">Exists</span> : <span className="text-ok">OK</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.total > preview.rows.length && <p className="mt-1 text-xs text-faint">Showing the first {preview.rows.length} rows; all {preview.total} are checked.</p>}
        </div>
      )}
    </Dialog>
  )
}

export function ImportButton({ kind, size = 'md' }: { kind: CsvKind; size?: 'sm' | 'md' }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="secondary" size={size} onClick={() => setOpen(true)}>
        <FileUp className="h-4 w-4" /> Import
      </Button>
      <CsvImportDialog kind={kind} open={open} onOpenChange={setOpen} />
    </>
  )
}

/** Ledger/statement/report table cell for an amount (blank when zero). */
export const Amt = ({ v, strong, blankZero }: { v?: number | null; strong?: boolean; blankZero?: boolean }) =>
  blankZero && !v ? <span className="text-faint">—</span> : <span className={cn('tabular-nums', strong && 'font-bold')}>{money(v)}</span>
