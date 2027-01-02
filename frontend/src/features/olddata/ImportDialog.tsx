import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { ApiError, get, post } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button, buttonClass } from '@/components/ui/button'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Field, Select, Switch } from '@/components/ui/form'
import { Badge, Skeleton } from '@/components/ui/misc'
import { Callout, WRAP } from './ui'
import { pageHeading, useFocusTarget, useReturnFocus } from './hooks'
import { plainProblem, plural, refreshOld, rupeesText, useKey, useOldMeta, useSingle } from './util'
import type { CommitAnswer, HandledFile, HandledUpload, ImportBody, PreviewAnswer, PreviewRow, SheetsAnswer, Sums, Target } from './types'

/**
 * Read a spreadsheet (.xlsx, .xlsm or .csv) of an upload into the system, in three steps: choose the sheet and the row of headings, check every
 * row (nothing is stored), and commit. Customers and vendors go into the live lists through the Billing import; invoices, receipts and ledgers
 * go into the read-only register of old records. A wrong match of columns is fixed on the check, before anything is stored; a change of any
 * choice asks for a new check, so what is committed is exactly what was checked. Every count and total is the server's.
 */

const ACTION: Record<PreviewRow['action'], { label: string; tone: 'ok' | 'info' | 'warn' | 'bad' | 'neutral' }> = {
  create: { label: 'New', tone: 'ok' },
  update: { label: 'Update', tone: 'info' },
  skip: { label: 'Already there · skipped', tone: 'warn' },
  repeat: { label: 'Repeated row · skipped', tone: 'neutral' },
  error: { label: 'Problem', tone: 'bad' },
}
const NOUN: Record<Target, string> = { register: 'old records', customers: 'customers', vendors: 'vendors' }
/** The most columns of the sample of the sheet drawn at once (the rest are in the sheet). */
const SAMPLE_COLUMNS = 8

const stamp = (b: ImportBody) => JSON.stringify(b)

function Totals({ sums, kind }: { sums: Sums; kind: string }) {
  return (
    <p className="text-[13px]">
      <b>{sums.count.toLocaleString('en-IN')}</b> records
      {kind === 'ledger' ? (
        <>
          {' '}· debit <b>{rupeesText(sums.debit)}</b> · credit <b>{rupeesText(sums.credit)}</b>
        </>
      ) : (
        <>
          {' '}· amount <b>{rupeesText(sums.amount)}</b>
        </>
      )}
    </p>
  )
}

export function ImportDialog({ upload, file, onClose, onUpload, onSeeRecords }: { upload: HandledUpload; file: HandledFile; onClose: () => void; onUpload: (u: HandledUpload) => void; onSeeRecords: (batchId: string) => void }) {
  useReturnFocus(pageHeading)
  const qc = useQueryClient()
  const key = useKey()
  const confirm = useConfirm()
  const meta = useOldMeta().data
  const reads = meta?.kinds.find((k) => k.key === upload.kind)?.reads ?? null

  const sheetsQ = useQuery({
    queryKey: key('sheets', upload.id, file.id),
    queryFn: () => get<SheetsAnswer>(`/old-data/${upload.id}/files/${file.id}/sheets`),
    // What the server found in the file does not change while the window is open: no read again on focus (each is a look at the whole file).
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const sheets = sheetsQ.data
  const target: Target | null = sheets?.target ?? null
  const live = target === 'customers' || target === 'vendors'

  const [sheet, setSheet] = useState<number | null>(null)
  const [headerRow, setHeaderRow] = useState<number | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [update, setUpdate] = useState(false)
  const [negatives, setNegatives] = useState(false)
  const [checked, setChecked] = useState<{ body: ImportBody; preview: PreviewAnswer } | null>(null)
  const [problem, setProblem] = useState('')
  const [result, setResult] = useState<CommitAnswer | null>(null)
  const auto = useRef(false)
  const resultHead = useFocusTarget<HTMLHeadingElement>()
  // The words of a refusal are drawn below the sample of the sheet: on a phone they would be out of sight, so they are brought into view.
  const problemBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (problem) problemBox.current?.scrollIntoView({ block: 'nearest' })
  }, [problem])

  const sheetIndex = sheet ?? sheets?.defaultSheet ?? 0
  const info = sheets?.sheets.find((s) => s.index === sheetIndex)
  const headingRow = headerRow ?? info?.suggestedHeaderRow ?? info?.rows[0]?.row ?? undefined
  const headers = checked?.preview.headers

  const body = (): ImportBody => {
    const m: Record<string, string> = {}
    for (const [field, k] of Object.entries(mapping)) m[field] = k ? headers?.find((h) => h.key === k)?.label ?? k : ''
    return {
      sheet: sheetIndex,
      ...(headingRow ? { headerRow: headingRow } : {}),
      ...(Object.keys(m).length ? { mapping: m } : {}),
      ...(live && update ? { update: true } : {}),
      ...(upload.kind === 'ledger' && negatives ? { negatives: true } : {}),
    }
  }

  const check = useMutation({
    mutationFn: (b: ImportBody) => post<PreviewAnswer>(`/old-data/${upload.id}/files/${file.id}/import/preview`, b),
    onSuccess: (preview, b) => {
      setProblem('')
      setChecked({ body: b, preview })
    },
    onError: (e) => {
      setChecked(null)
      setProblem((e as Error).message || 'The rows could not be checked.')
    },
  })
  const checkOnce = useSingle(check.mutateAsync)

  // The first look at the rows is made by itself, with the columns the server matched by their names.
  useEffect(() => {
    if (!sheets?.canImport || auto.current) return
    auto.current = true
    const s = sheets.sheets.find((x) => x.index === sheets.defaultSheet)
    const first = s?.suggestedHeaderRow ?? s?.rows[0]?.row
    checkOnce({ sheet: sheets.defaultSheet, ...(first ? { headerRow: first } : {}) })
  }, [sheets, checkOnce])

  const current = body()
  const stale = !checked || stamp(current) !== stamp(checked.body)
  const preview = checked?.preview
  const missing = preview ? preview.fields.filter((f) => f.required && !(f.key in mapping ? mapping[f.key] : preview.matched[f.key])) : []
  const toAdd = preview ? preview.creates + preview.updates : 0

  const commit = useMutation({
    mutationFn: (b: ImportBody) => post<CommitAnswer>(`/old-data/${upload.id}/files/${file.id}/import/commit`, b),
    onSuccess: (r) => {
      setResult(r)
      onUpload(r.upload)
      // What was read in changes these lists and, for customers and vendors, the company's live lists.
      refreshOld(qc, 'detail')
      qc.invalidateQueries({ queryKey: ['customers'] })
      qc.invalidateQueries({ queryKey: ['billing'] })
      toast.success(r.repeated ? 'This spreadsheet was already read in. Nothing was added again' : `The spreadsheet was read in: ${r.counts.created} added`)
      resultHead.focus()
    },
    onError: (e) => {
      setProblem((e as Error).message || 'The spreadsheet was not read in.')
      // Someone else may have read it in a moment ago: show how it stands.
      if (e instanceof ApiError && e.status === 409) refreshOld(qc)
    },
  })
  const commitOnce = useSingle(commit.mutateAsync)

  const asking = useRef(false)
  const press = async () => {
    if (!checked || stale || !toAdd || missing.length || asking.current) return
    setProblem('')
    if (live) {
      asking.current = true
      const r = await confirm({
        title: `Add these to your ${NOUN[target!]}?`,
        body: `${plural(checked.preview.creates, 'new record')}${checked.preview.updates ? ` and ${plural(checked.preview.updates, 'update')}` : ''} will be made in the live ${NOUN[target!]}, with the same rules as the Billing import. This cannot be undone from here: change or remove them on the ${target === 'customers' ? 'Customers' : 'Vendors'} page.`,
        confirm: 'Add them',
      }).finally(() => { asking.current = false })
      if (!r.ok) return
    }
    commitOnce(checked.body)
  }

  // A change of the sheet or of the row of headings makes a different reading: the columns start again.
  const chooseSheet = (i: number) => {
    setSheet(i)
    setHeaderRow(null)
    setMapping({})
  }
  const chooseHeading = (r: number) => {
    setHeaderRow(r)
    setMapping({})
  }

  const sample = useMemo(() => info?.rows ?? [], [info])
  const columns = Math.min(SAMPLE_COLUMNS, Math.max(0, ...sample.map((r) => r.cells.length)))
  const shown = preview ? preview.fields.filter((f) => preview.matched[f.key]).slice(0, 6) : []
  const unreadable = sheetsQ.isError
  const notRead = !unreadable && sheets && !sheets.canImport
  // Why the workbook could not be opened: the file itself (the server says so in words), or a failure of the moment that a second try may get over.
  const sheetsFail = sheetsQ.error instanceof ApiError ? sheetsQ.error : null
  const moment = !sheetsFail || sheetsFail.status >= 500 || sheetsFail.status === 429 || sheetsFail.status === 0
  const fileFault = Boolean(sheetsFail) && [400, 415, 422].includes(sheetsFail!.status)
  const sheetsWords = (sheetsQ.error as Error | null)?.message || ''
  // With no spreadsheet to read there is nothing to add: the button that would add is not drawn.
  const nothingToAdd = unreadable || Boolean(notRead)

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-4xl"
      title="Read a spreadsheet into the system"
      description={`${upload.kindLabel}: ${reads === 'register' ? 'read into the read-only register of old records' : reads === 'live' ? `read into the live ${target === 'vendors' ? 'Vendors' : 'Customers'} list` : 'not read into the system'}`}
      footer={
        result ? (
          <>
            {result.target === 'register' && result.counts.created > 0 && <Button variant="secondary" onClick={() => { onSeeRecords(result.batchId); onClose() }}>See these records</Button>}
            {live && result.counts.created + result.counts.updated > 0 && <Link to={result.target === 'vendors' ? '/billing?tab=vendors' : '/customers'} className={buttonClass({ variant: 'secondary' })}>Open {result.target === 'vendors' ? 'Vendors' : 'Customers'}</Link>}
            <Button onClick={onClose}>Done</Button>
          </>
        ) : nothingToAdd ? (
          <Button variant="secondary" onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button className={cn(commit.isPending && 'opacity-80')} aria-busy={commit.isPending} disabled={!preview || stale || !toAdd || missing.length > 0 || check.isPending} onClick={press}>
              {commit.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              {preview && !stale ? (live ? `Add ${plural(preview.creates, 'new record')}${preview.updates ? ` · update ${preview.updates}` : ''}` : `Add ${plural(preview.creates, 'record')} to the register`) : 'Add to the system'}
            </Button>
          </>
        )
      }
    >
      {sheetsQ.isLoading && (
        <div className="space-y-2" aria-busy="true" aria-label="Loading the spreadsheet">
          <Skeleton className="h-10" />
          <Skeleton className="h-32" />
        </div>
      )}

      {unreadable && (
        <div className="space-y-3">
          <Callout tone="bad" role="alert" title={fileFault ? 'This spreadsheet cannot be read' : moment ? 'The spreadsheet could not be opened just now' : 'The spreadsheet is not available'}>
            {sheetsWords}
          </Callout>
          {/* The server's words for a workbook it cannot read often say this already. */}
          {fileFault && !/filed as a document/i.test(sheetsWords) && <p className="text-[13px] text-dim">It can still be filed as a document with its details typed in.</p>}
          {moment && (
            <Button size="sm" variant="secondary" onClick={() => sheetsQ.refetch()}>
              Try again
            </Button>
          )}
        </div>
      )}

      {notRead && (
        <Callout tone="warn" role="status" title="Spreadsheets of this kind are filed, not read">
          A spreadsheet sent as “{upload.kindLabel}” is filed as a document with its details typed in. Only invoices, payment receipts, customer details, vendor details and ledgers are read into the system.
        </Callout>
      )}

      {sheets?.canImport && !result && (
        <div className="space-y-5">
          {target === 'register' ? (
            <Callout tone="info" title="The register of old records is read only">
              {meta?.liveBooks} {meta?.dedupe}
            </Callout>
          ) : (
            <Callout tone="info" title={`These go into your live ${NOUN[target!]}`}>
              The same import as the Billing Import Center: the same column names, rules and duplicate handling. Nothing is stored until you press the button below the check.
            </Callout>
          )}

          <section aria-label="Where to read" className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              {sheets.sheets.length > 1 && (
                <Field label="Sheet">
                  <Select value={sheetIndex} onChange={(e) => chooseSheet(Number(e.target.value))}>
                    {sheets.sheets.map((s) => (
                      <option key={s.index} value={s.index}>
                        {s.name}
                        {s.hidden ? ' (hidden)' : ''} · {plural(s.rowCount, 'row')}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {sample.length > 0 && (
                <Field label="Row with the column headings">
                  <Select value={headingRow ?? ''} onChange={(e) => chooseHeading(Number(e.target.value))}>
                    {sample.map((r) => (
                      <option key={r.row} value={r.row}>
                        Row {r.row}: {r.cells.filter((c) => String(c).trim()).slice(0, 3).join(' · ').slice(0, 60) || '(empty)'}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>
            {info?.more && <p className="text-xs text-dim">The sheet has more rows than are listed here; every row is read.</p>}
            {sample.length > 0 && (
              <div className="max-h-56 overflow-auto rounded-xl border border-line" tabIndex={0} role="region" aria-label="The first rows of the sheet">
                <table className="w-full text-xs">
                  <tbody>
                    {sample.map((r) => (
                      <tr key={r.row} className={cn('border-t border-line first:border-t-0', r.row === headingRow && 'bg-tint font-bold')}>
                        <th scope="row" className="w-10 px-2 py-1 text-left font-normal text-dim">{r.row}</th>
                        {Array.from({ length: columns }, (_, i) => (
                          <td key={i} className="max-w-36 truncate px-2 py-1">{String(r.cells[i] ?? '')}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            {live && <Switch checked={update} onChange={setUpdate} label={`Update ${NOUN[target!]} I already have`} hint={preview ? `Matched by ${preview.matchedBy}. Off: they are skipped.` : 'Off: they are skipped.'} />}
            {upload.kind === 'ledger' && <Switch checked={negatives} onChange={setNegatives} label="Accept negative debits and credits" hint="A reversal written with a minus sign or in brackets. Off: a negative is a problem row." />}
            <Button variant={stale ? 'primary' : 'secondary'} className={cn(check.isPending && 'opacity-80')} aria-busy={check.isPending} onClick={() => checkOnce(current)}>
              {check.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              {preview && !stale ? 'Check the rows again' : 'Check the rows'}
            </Button>
          </div>

          {problem && (
            <div ref={problemBox}>
              <Callout tone="bad" role="alert" title="Not done">{problem}</Callout>
            </div>
          )}

          {preview && (
            <section aria-label="The check" className="space-y-4" aria-busy={check.isPending}>
              {stale && <Callout tone="warn" role="status">You changed something since the last check. Check the rows again before adding them.</Callout>}

              <div>
                <h3 className="text-sm font-extrabold">Match the columns</h3>
                <p className="text-xs text-dim">They were matched by their names. Change any field to read a different column of the sheet.</p>
                <div className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-2">
                  {preview.fields.map((f) => {
                    const value = f.key in mapping ? mapping[f.key] : preview.matched[f.key] || ''
                    return (
                      <label key={f.key} className="flex items-center gap-2 text-[13px]">
                        <span className={cn('w-32 shrink-0 font-semibold sm:w-40', !value && 'text-dim')}>
                          {f.label}
                          {f.required && <span className="text-bad"> *</span>}
                        </span>
                        <Select
                          aria-label={`Column for ${f.label}`}
                          value={value}
                          onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value }))}
                          className={cn('h-10 min-w-0 flex-1 sm:h-9', f.required && !value && 'border-bad')}
                        >
                          <option value="">— Not in my sheet —</option>
                          {preview.headers.map((h) => (
                            <option key={h.key} value={h.key}>{h.label}</option>
                          ))}
                        </Select>
                      </label>
                    )
                  })}
                </div>
                {!!preview.unmatched.length && <p className={cn('mt-2 text-xs text-dim', WRAP)}>Not read: {preview.unmatched.join(', ')}</p>}
                {!!missing.length && <p className="mt-2 text-xs font-semibold text-bad">Choose the column for {missing.map((f) => f.label).join(', ')}.</p>}
              </div>

              <div>
                <div className="mb-2 flex flex-wrap gap-2 text-xs" aria-label="What the check found">
                  <Badge tone="neutral">{plural(preview.total, 'row')} read</Badge>
                  <Badge tone="ok">{preview.creates} new</Badge>
                  {live && <Badge tone="info">{preview.updates} to update</Badge>}
                  <Badge tone="warn">{preview.duplicates} skipped</Badge>
                  <Badge tone={preview.invalid ? 'bad' : 'neutral'}>{preview.invalid} with problems</Badge>
                </div>
                {preview.totals && (
                  <div className="mb-2 rounded-xl bg-s2 px-3 py-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-dim">What would be added</p>
                    <Totals sums={preview.totals} kind={upload.kind} />
                  </div>
                )}
                <div className="max-h-72 overflow-auto rounded-xl border border-line" tabIndex={0} role="region" aria-label="The rows, checked">
                  <table className="w-full min-w-[620px] text-xs">
                    <thead className="sticky top-0 bg-s2 text-left font-bold text-dim">
                      <tr>
                        <th className="px-2 py-1.5">Row</th>
                        {shown.map((f) => (
                          <th key={f.key} className="px-2 py-1.5">{f.label}</th>
                        ))}
                        <th className="px-2 py-1.5">Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((r) => (
                        <tr key={r.row} className={cn('border-t border-line align-top', r.action === 'error' && 'bg-bad-d')}>
                          <td className="px-2 py-1.5 text-dim">{r.row}</td>
                          {shown.map((f) => (
                            <td key={f.key} className="max-w-40 truncate px-2 py-1.5">{String(r.data?.[f.key] ?? '')}</td>
                          ))}
                          <td className="px-2 py-1.5">
                            <Badge tone={ACTION[r.action].tone}>{ACTION[r.action].label}</Badge>
                            {!!r.errors.length && <span className={cn('mt-0.5 block font-semibold text-bad', WRAP)}>{r.errors.map(plainProblem).join('; ')}</span>}
                            {!!r.notes?.length && <span className={cn('mt-0.5 block text-warn', WRAP)}>{r.notes.join('; ')}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {preview.total > preview.rows.length && <p className="mt-1 text-xs text-dim">Showing {preview.rows.length} rows, the ones with problems first; all {preview.total} were checked.</p>}
              </div>
            </section>
          )}
        </div>
      )}

      {result && (
        <div className="space-y-3">
          <Callout tone="ok" role="status">
            <h3 ref={resultHead.ref} tabIndex={-1} className="flex items-center gap-2 text-[15px] font-extrabold outline-none">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-ok" aria-hidden /> {result.repeated ? 'Already read in: nothing was added again' : 'The spreadsheet was read in'}
            </h3>
            <p className="mt-1 text-fg">
              {result.counts.created} added · {result.counts.updated} updated · {result.counts.skipped} skipped · {result.counts.invalid} not read
              {result.repeated ? '. These are the numbers of the first time.' : '.'}
            </p>
            {result.totals && result.target === 'register' && (
              <div className="mt-1 text-fg">
                <Totals sums={result.totals} kind={result.kind} />
              </div>
            )}
            {result.target === 'register' && <p className="mt-1">{meta?.liveBooks}</p>}
          </Callout>
          {!!result.errors.length && (
            <div>
              <p className="text-xs font-bold">Rows that were not read</p>
              <ul className="mt-1 max-h-40 list-disc overflow-y-auto pl-5 text-xs text-bad">
                {result.errors.map((e) => (
                  <li key={`${e.row}:${e.message}`} className={WRAP}>Row {e.row}: {plainProblem(e.message)}</li>
                ))}
              </ul>
            </div>
          )}
          {!!result.notes.length && (
            <div>
              <p className="text-xs font-bold">Saved, with a note</p>
              <ul className="mt-1 max-h-40 list-disc overflow-y-auto pl-5 text-xs text-warn">
                {result.notes.map((n) => (
                  <li key={`${n.row}:${n.message}`} className={WRAP}>Row {n.row}: {plainProblem(n.message)}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}
