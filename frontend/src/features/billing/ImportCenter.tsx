import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckCircle2, FileSpreadsheet, RefreshCw, Upload } from 'lucide-react'
import { post } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Segmented, Select, Switch } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { ExportButton, refreshBilling } from './kit'
import { xlsxToCsv } from './xlsx'
import type { CsvAction, CsvCommit, CsvKind, CsvPreview } from './types'

const KINDS: { key: CsvKind; label: string; perm: string; noun: string }[] = [
  { key: 'products', label: 'Products', perm: 'products.create', noun: 'products' },
  { key: 'customers', label: 'Customers', perm: 'customers.create', noun: 'customers' },
  { key: 'vendors', label: 'Vendors', perm: 'vendors.create', noun: 'vendors' },
]
const MAX_CSV = 900_000

const ACTION: Record<CsvAction, { label: string; tone: 'ok' | 'info' | 'warn' | 'bad' | 'neutral' }> = {
  create: { label: 'New', tone: 'ok' },
  update: { label: 'Update', tone: 'info' },
  skip: { label: 'Exists · skipped', tone: 'warn' },
  repeat: { label: 'Repeated row · skipped', tone: 'neutral' },
  error: { label: 'Error', tone: 'bad' },
}

/** File → CSV text: .xlsx is read in the browser; .csv as it is. */
async function fileToCsv(f: File) {
  const n = f.name.toLowerCase()
  if (n.endsWith('.xls')) throw new Error('Old .xls files cannot be read. In Excel use File › Save as › Excel workbook (.xlsx) or CSV, then choose that file.')
  if (n.endsWith('.xlsx')) {
    if (f.size > 8_000_000) throw new Error('The workbook is too large (max ~5,000 rows)')
    return xlsxToCsv(f)
  }
  if (f.size > MAX_CSV) throw new Error('The file is too large (max ~5,000 rows)')
  return f.text()
}

/**
 * Import products, customers or vendors from an Excel or CSV file: choose the file, check how its
 * columns were matched (and fix any), see every row checked, then import — skipping or updating
 * records that already exist.
 */
export function ImportCenter({ open, onOpenChange, initial }: { open: boolean; onOpenChange: (o: boolean) => void; initial?: CsvKind }) {
  const qc = useQueryClient()
  const can = useCan()
  const kinds = KINDS.filter((k) => can(k.perm))
  const [kind, setKind] = useState<CsvKind>(initial || 'products')
  const [csv, setCsv] = useState('')
  const [name, setName] = useState('')
  const [reading, setReading] = useState(false)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [update, setUpdate] = useState(false)
  const [preview, setPreview] = useState<CsvPreview | null>(null)
  const [result, setResult] = useState<CsvCommit | null>(null)
  const [drag, setDrag] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const reset = () => {
    setCsv('')
    setName('')
    setMapping({})
    setUpdate(false)
    setPreview(null)
    setResult(null)
  }
  const allowed = kinds.map((k) => k.key).join(',')
  useEffect(() => {
    if (!open) return
    reset()
    const list = allowed.split(',') as CsvKind[]
    setKind(initial && list.includes(initial) ? initial : list[0] || 'products')
  }, [open, initial, allowed])

  const check = useMutation({
    mutationFn: (b: { csv: string; mapping: Record<string, string>; update: boolean }) => post<CsvPreview>(`/billing/import/${kind}/preview`, b),
    onSuccess: setPreview,
    onError: (e) => {
      setPreview(null)
      errMsg(e)
    },
  })
  const { mutate: runCheck } = check
  useEffect(() => {
    if (csv) runCheck({ csv, mapping, update })
  }, [csv, mapping, update, runCheck])

  const commit = useMutation({
    mutationFn: () => post<CsvCommit>(`/billing/import/${kind}/commit`, { csv, mapping, update }),
    onSuccess: (r) => {
      setResult(r)
      const noun = KINDS.find((k) => k.key === kind)!.noun
      toast.success(`${r.created} ${noun} added${r.updated ? `, ${r.updated} updated` : ''}`)
      refreshBilling(qc)
      qc.invalidateQueries({ queryKey: ['customers'] })
    },
    onError: errMsg,
  })

  const pick = async (f?: File | null) => {
    if (!f) return
    setReading(true)
    try {
      const text = await fileToCsv(f)
      if (text.length > MAX_CSV) throw new Error('The file is too large (max ~5,000 rows)')
      setMapping({})
      setResult(null)
      setName(f.name)
      setCsv(text)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not read this file')
    } finally {
      setReading(false)
      if (input.current) input.current.value = ''
    }
  }

  const chooseKind = (k: CsvKind) => {
    setKind(k)
    reset()
  }
  const current = KINDS.find((k) => k.key === kind)!
  const headerLabel = (key: string | null) => preview?.headers.find((h) => h.key === key)?.label
  const missingRequired = preview?.fields.filter((f) => f.required && !preview.matched[f.key]) || []
  const shown = preview ? preview.fields.filter((f) => preview.matched[f.key]).slice(0, 6) : []

  if (!kinds.length) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange} title="Import">
        <p className="text-sm text-dim">You do not have permission to add products, customers or vendors.</p>
      </Dialog>
    )
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Import from Excel or CSV"
      description="Bring your product list, customers or vendors from another billing app or a spreadsheet."
      className="max-w-4xl"
      footer={
        result ? (
          <>
            <Button variant="secondary" onClick={reset}>
              Import another file
            </Button>
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button disabled={!preview?.valid || check.isPending || !!missingRequired.length} loading={commit.isPending} onClick={() => commit.mutate()}>
              {preview?.updates ? `Import ${preview.creates} new · update ${preview.updates}` : `Import ${preview?.valid || 0} ${current.noun}`}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented label="What to import" value={kind} onChange={chooseKind} options={kinds.map((k) => ({ value: k.key, label: k.label }))} />
        <ExportButton path={`/billing/import/${kind}/template`} filename={`${kind}-template.csv`} label="Download template" size="sm" />
      </div>

      {!csv && !result && (
        <>
          <ol className="mt-5 grid gap-3 text-[13px] sm:grid-cols-3">
            {[
              ['Export your list', `From your old billing app or Tally, export ${current.noun} to Excel or CSV. No file? Download our template and fill it in.`],
              ['Choose the file', 'Excel (.xlsx) or CSV. The first row must be the column names; the first sheet is read.'],
              ['Check, then import', 'Fix how columns were matched, see every row checked, and decide what to do with ones you already have.'],
            ].map(([t, d], i) => (
              <li key={t} className="flex gap-3 rounded-2xl border border-line bg-s2 p-3">
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent text-xs font-extrabold text-white">{i + 1}</span>
                <span>
                  <b className="block">{t}</b>
                  <span className="text-dim">{d}</span>
                </span>
              </li>
            ))}
          </ol>
          <button
            type="button"
            onClick={() => input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault()
              setDrag(true)
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDrag(false)
              pick(e.dataTransfer.files?.[0])
            }}
            className={cn(
              'mt-4 flex w-full flex-col items-center gap-2 rounded-3xl border-2 border-dashed px-6 py-10 text-center transition',
              drag ? 'border-accent bg-tint' : 'border-line hover:border-accent hover:bg-hover',
            )}
          >
            <span className="grid h-12 w-12 place-items-center rounded-2xl bg-tint text-accent">{reading ? <RefreshCw className="h-6 w-6 animate-spin" /> : <Upload className="h-6 w-6" />}</span>
            <span className="text-[15px] font-extrabold">{reading ? 'Reading the file…' : 'Choose an Excel or CSV file'}</span>
            <span className="text-xs text-faint">or drop it here · .xlsx or .csv · up to 5,000 rows</span>
          </button>
          <input ref={input} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" aria-label="Excel or CSV file" onChange={(e) => pick(e.target.files?.[0])} />
        </>
      )}

      {csv && !result && (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-s2 px-3 py-2 text-[13px]">
            <FileSpreadsheet className="h-4 w-4 text-accent" />
            <b className="min-w-0 flex-1 truncate">{name}</b>
            {preview && <span className="text-dim">{preview.total} rows</span>}
            <Button variant="ghost" size="sm" onClick={() => input.current?.click()}>
              Choose another file
            </Button>
            <input ref={input} type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" aria-label="Excel or CSV file" onChange={(e) => pick(e.target.files?.[0])} />
          </div>

          {preview && (
            <section>
              <h3 className="text-sm font-extrabold">Match the columns</h3>
              <p className="text-xs text-faint">We matched what we could by the column names. Change any field to read a different column of your file.</p>
              <div className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-2">
                {preview.fields.map((f) => {
                  const col = preview.matched[f.key]
                  return (
                    <label key={f.key} className="flex items-center gap-2 text-[13px]">
                      <span className={cn('w-40 shrink-0 font-semibold', !col && 'text-faint')}>
                        {f.label}
                        {f.required && <span className="text-bad"> *</span>}
                      </span>
                      <Select
                        aria-label={`Column for ${f.label}`}
                        value={col || ''}
                        onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value }))}
                        className={cn('h-9 flex-1', f.required && !col && 'border-bad')}
                      >
                        <option value="">— Not in my file —</option>
                        {preview.headers.map((h) => (
                          <option key={h.key} value={h.key}>
                            {h.label}
                          </option>
                        ))}
                      </Select>
                    </label>
                  )
                })}
              </div>
              {!!preview.unmatched.length && <p className="mt-2 text-xs text-faint">Not imported: {preview.unmatched.join(', ')}</p>}
              {!!missingRequired.length && <p className="mt-2 text-xs font-semibold text-bad">Choose the column for {missingRequired.map((f) => f.label).join(', ')}.</p>}
            </section>
          )}

          {preview && (
            <Switch
              checked={update}
              onChange={setUpdate}
              label={`Update ${current.noun} I already have`}
              hint={`Matched by ${preview.matchedBy}. Only the columns in your file are changed${kind === 'products' ? '; stock never changes here — use Stock in / out' : ''}. Off: they are skipped.`}
            />
          )}

          {check.isPending && <p className="text-sm text-dim">Checking rows…</p>}
          {preview && (
            <section>
              <div className="mb-2 flex flex-wrap gap-2 text-xs">
                <Badge tone="ok">{preview.creates} new</Badge>
                {update && <Badge tone="info">{preview.updates} to update</Badge>}
                {!!preview.duplicates && <Badge tone="warn">{preview.duplicates} skipped</Badge>}
                {!!preview.invalid && <Badge tone="bad">{preview.invalid} with errors</Badge>}
              </div>
              <div className="max-h-72 overflow-auto rounded-xl border border-line">
                <table className="w-full min-w-[620px] text-xs">
                  <thead className="sticky top-0 bg-s2 text-left font-bold text-dim">
                    <tr>
                      <th className="px-2 py-1.5">Row</th>
                      {shown.map((f) => (
                        <th key={f.key} className="px-2 py-1.5" title={`From “${headerLabel(preview.matched[f.key])}”`}>
                          {f.label}
                        </th>
                      ))}
                      <th className="px-2 py-1.5">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((r) => (
                      <tr key={r.row} className={cn('border-t border-line align-top', r.action === 'error' && 'bg-bad-d')}>
                        <td className="px-2 py-1.5 text-faint">{r.row}</td>
                        {shown.map((f) => (
                          <td key={f.key} className="max-w-40 truncate px-2 py-1.5">
                            {String(r.data?.[f.key] ?? '')}
                          </td>
                        ))}
                        <td className="px-2 py-1.5">
                          <Badge tone={ACTION[r.action].tone}>{ACTION[r.action].label}</Badge>
                          {!!r.errors.length && <span className="mt-0.5 block font-semibold text-bad">{r.errors.join('; ')}</span>}
                          {!!r.notes?.length && <span className="mt-0.5 block text-warn">{r.notes.join('; ')}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.total > preview.rows.length && <p className="mt-1 text-xs text-faint">Showing the first {preview.rows.length} rows; all {preview.total} are checked.</p>}
            </section>
          )}
        </div>
      )}

      {result && (
        <div className="mt-5 rounded-2xl border border-line bg-s2 p-4 text-[13.5px]">
          <p className="flex items-center gap-2 font-extrabold">
            <CheckCircle2 className="h-5 w-5 text-ok" /> Import finished
          </p>
          <p className="mt-1">
            {result.created} added · {result.updated} updated · {result.skipped} skipped · {result.invalid} not imported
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
          {!!result.notes?.length && (
            <>
              <p className="mt-3 text-xs font-semibold">Saved, with a note</p>
              <ul className="mt-1 max-h-40 list-disc overflow-y-auto pl-5 text-xs text-warn">
                {result.notes.map((n) => (
                  <li key={`${n.row}:${n.message}`}>
                    Row {n.row}: {n.message}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Dialog>
  )
}
