import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { ArrowLeft, Download, Play, SearchX } from 'lucide-react'
import { ApiError, api, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { Callout } from '../docs/ui'
import { useBranches } from '../../settings/Branches'
import { useAuditedRead } from '../audited'
import { plural } from '../util'
import { Filters, type Picks } from './Filters'
import { ReportTable } from './ReportTable'
import { Totals } from './Totals'
import type { Catalogue, ReportDef, Run } from './types'
import { NO_COUNT, clean, downloadReport, problems, sameValues, truncatedText, useRefocus, useSingle, type Values } from './util'

const SIZES = [25, 50]

/** What the server said about a branch when it held the caller to one. */
function HeldToBranch({ id }: { id: string }) {
  const name = useBranches().data?.find((b) => b.id === id)?.name
  return <p className="text-xs text-dim">This report is held to {name ? `the ${name} branch` : 'your branch'}: the server shows a person held to a branch only that branch, whatever is chosen.</p>
}

/**
 * One report: its filters (drawn from the catalogue), the run, the table with the server's columns, its totals and notes, paging and the
 * CSV. Nothing runs until the person presses Run: a run of some reports is recorded in the audit history, so it is never made ahead of
 * time, never on a keystroke and never again by the page on its own (no refetch on focus, none after a change somewhere else). The
 * file is asked for only when Download is pressed and is never kept.
 */
export function Workspace({ report, reports, limits, onChoose }: { report: ReportDef; reports: ReportDef[]; limits: Catalogue['limits']; onChoose: (key: string) => void }) {
  const [values, setValues] = useState<Values>({})
  const [picks, setPicks] = useState<Picks>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [applied, setApplied] = useState<Values | null>(null)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(SIZES[0])
  const [filed, setFiled] = useState<{ text: string; cut: boolean } | null>(null)
  const [exporting, setExporting] = useState(false)
  const runButton = useRef<HTMLButtonElement>(null)
  const exportButton = useRef<HTMLButtonElement>(null)
  const region = useRef<HTMLDivElement>(null)
  const paged = useRef(false)
  const pressed = useRef(false)

  // Not under "hrms": a change HR makes somewhere would refresh every "hrms" query, and a refresh of a report is another recorded look. A read that
  // is answered is not made again by anything but the person (focus, a retry, an invalidation of every query): see useAuditedRead.
  const run = useAuditedRead({
    queryKey: ['hr-report-run', report.key, applied, page, size],
    queryFn: () => api<Run>(`/hrms/reports/${encodeURIComponent(report.key)}${qs({ ...applied, page, limit: size })}`),
    enabled: applied !== null,
    keepPrevious: true,
  })
  const d = run.data?.data
  const meta = run.data?.meta
  const dirty = applied !== null && !sameValues(clean(values), applied)
  const fieldsRefused = run.error instanceof ApiError && run.error.status === 422 ? run.error.fieldErrors() : {}
  const shownErrors = { ...(dirty ? {} : fieldsRefused), ...errors }
  useRefocus(run.isFetching, runButton)
  useRefocus(exporting, exportButton)
  // The run has ended (or there was nothing to run): the next press is allowed.
  useEffect(() => {
    if (!run.isFetching) pressed.current = false
  }, [run.isFetching])
  // Paging onto the last or first page switches the pressed button off: keyboard focus goes to the table instead of the top of the page.
  useEffect(() => {
    if (run.isFetching || !paged.current) return
    paged.current = false
    const on = document.activeElement
    if (!on || on === document.body || (on instanceof HTMLButtonElement && on.disabled)) region.current?.focus()
  }, [run.isFetching])
  const goPage = (p: number) => {
    paged.current = true
    setPage(p)
  }
  // "Try again" after a refusal: one request however fast it is pressed (a second refetch would cancel the first and be a second recorded look).
  const retry = () => {
    if (pressed.current) return
    pressed.current = true
    void run.refetch()
  }
  // A run that was refused while the table of an earlier run is still on screen: the refusal is shown (the rows are not the run that was asked for).
  const refused = run.isError && !run.isFetching && Boolean(d)

  const change = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value }))
    setErrors((e) => (e[key] ? { ...e, [key]: '' } : e))
  }

  const apply = () => {
    const bad = problems(report.filters, values)
    setErrors(bad)
    if (Object.keys(bad).length) return
    if (pressed.current) return
    pressed.current = true
    const next = clean(values)
    setFiled(null)
    if (applied && sameValues(applied, next) && page === 1) {
      void run.refetch()
      return
    }
    setApplied(next)
    setPage(1)
  }

  const send = useSingle(async () => {
    if (!applied) return
    setExporting(true)
    try {
      const r = await downloadReport(`/hrms/reports/${encodeURIComponent(report.key)}/export${qs(applied)}`, `hr-report-${report.key}.csv`)
      if (r.truncated) {
        const text = truncatedText(r.rows, limits.exportRows)
        setFiled({ text, cut: true })
        toast.warning(text)
      } else {
        setFiled({ text: `The file ${r.name} holds every row of this report.`, cut: false })
        toast.success('The CSV was downloaded')
      }
    } catch (e) {
      errMsg(e)
    } finally {
      setExporting(false)
    }
  })

  const sizes = [...SIZES, limits.pageSize].filter((n, i, a) => n <= limits.pageSize && a.indexOf(n) === i)
  const notice = d?.report.notice || report.notice
  const heldTo = typeof d?.filters.branchId === 'string' && d.filters.branchId !== (applied?.branchId || '') ? d.filters.branchId : null
  const noCount = NO_COUNT.has(report.key)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Link to="/hrms/reports" className="inline-flex min-h-9 items-center gap-1.5 text-[13px] font-bold text-accent hover:underline">
          <ArrowLeft className="h-4 w-4" aria-hidden /> All reports
        </Link>
        <Field label="Report" className="min-w-0 flex-1 sm:max-w-md">
          <Select value={report.key} onChange={(e) => onChoose(e.target.value)}>
            {reports.map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}
          </Select>
        </Field>
      </div>

      <Panel>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[19px] font-extrabold tracking-tight [overflow-wrap:anywhere]">{report.title}</h2>
          {report.estimate && <Badge tone="warn">ESTIMATE</Badge>}
          {report.recordsEachLook && <Badge tone="info">Every look is recorded</Badge>}
        </div>
        <p className="mt-1 text-[13px] text-dim [overflow-wrap:anywhere]">{report.counts}</p>
        <div className="mt-3 space-y-2">
          {report.estimate && (
            <Callout tone="warn" title="ESTIMATE: for planning only">
              Every figure in this report is an estimate worked out for planning. It is never an amount to recover from anyone, and the full and final settlement never uses it. Nothing here is posted to any account.
            </Callout>
          )}
          {notice && <Callout tone={report.estimate ? 'warn' : 'info'}>{notice}</Callout>}
          {report.recordsEachLook && <Callout tone="info">This report shows amounts, so every time it is run the look is recorded in the audit history, before it is shown.</Callout>}
        </div>

        <form className="mt-4" aria-label={`Filters for ${report.title}`} noValidate onSubmit={(e) => { e.preventDefault(); apply() }}>
          <Filters
            defs={report.filters}
            values={values}
            errors={shownErrors}
            picks={picks}
            onChange={change}
            onPick={(k, p) => setPicks((x) => ({ ...x, [k]: p }))}
          />
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button ref={runButton} type="submit" loading={run.isFetching}>
              <Play className="h-4 w-4" aria-hidden /> {applied === null ? 'Run the report' : dirty ? 'Apply the filters' : 'Run it again'}
            </Button>
            {dirty && <span className="text-xs font-semibold text-warn">The filters changed: the table below is still the earlier run.</span>}
          </div>
          <p className="mt-3 text-xs text-faint">
            A report is run only when you press the button. {report.exportable && <>Downloading the CSV is recorded in the audit history before the file is given{noCount ? ', without a count of its rows' : ''}. The file holds at most {limits.exportRows.toLocaleString('en-IN')} rows{report.estimate ? ', and its file name says ESTIMATE' : ''}.</>}
          </p>
        </form>
      </Panel>

      {applied === null ? (
        <Panel><Empty title="Nothing has been run yet" icon={<Play className="h-6 w-6" />}>Set the filters you want, or none, and press Run the report.</Empty></Panel>
      ) : run.error && !d ? (
        Object.keys(fieldsRefused).length ? (
          <Callout tone="bad" role="alert" title="The report was not run">{(run.error as Error).message}. The words beside the filters say what to change.</Callout>
        ) : (
          <ErrorState error={run.error} onRetry={retry} />
        )
      ) : !d || !meta ? (
        <SkeletonRows rows={5} />
      ) : (
        <div className="space-y-4" aria-busy={run.isFetching}>
          {refused && <ErrorState error={run.error} onRetry={retry} />}
          <p role="status" aria-live="polite" className="text-[13px] font-bold">
            {run.isFetching ? 'Running the report…' : refused ? 'This run was refused: the rows below are from the earlier run.' : `${plural(meta.total, 'row')} in this report${report.estimate ? ' (ESTIMATE)' : ''}`}
          </p>
          {heldTo && <HeldToBranch id={heldTo} />}
          {d.notes.filter((n) => n !== notice).length > 0 && (
            <Callout tone="warn" title="Read this with the report">
              <ul className="list-disc space-y-1 pl-4">{d.notes.filter((n) => n !== notice).map((n, i) => <li key={i}>{n}</li>)}</ul>
            </Callout>
          )}
          {d.truncated && (
            <Callout tone="warn" role="status" title="This report was cut short">
              Counted from the first {(d.cap ?? limits.readRows).toLocaleString('en-IN')} records, so the rows and the totals do not cover them all. Narrow the report with a date range, a branch or another filter.
            </Callout>
          )}
          {d.totals && Object.keys(d.totals).length > 0 && (
            <Panel title={report.estimate ? 'Totals (ESTIMATE)' : 'Totals'}>
              <Totals totals={d.totals} estimate={report.estimate} />
            </Panel>
          )}
          {meta.total === 0 ? (
            <Panel><Empty title="No rows match" icon={<SearchX className="h-6 w-6" />}>Nothing in the company matches these filters. Change them and press Apply the filters.</Empty></Panel>
          ) : (
            <Panel pad={false}>
              <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-4 md:px-5">
                <Field label="Rows per page" className="w-40">
                  <Select value={String(size)} onChange={(e) => { setSize(Number(e.target.value)); setPage(1) }}>
                    {sizes.map((n) => <option key={n} value={n}>{n}</option>)}
                  </Select>
                </Field>
                <div className="flex flex-wrap items-center gap-2">
                  {report.exportable && (
                    <Button ref={exportButton} variant="secondary" loading={exporting} disabled={dirty} onClick={() => send(undefined)} aria-describedby="report-export-note">
                      <Download className="h-4 w-4" aria-hidden /> Download CSV
                    </Button>
                  )}
                </div>
              </div>
              <p id="report-export-note" className="px-4 pt-2 text-xs text-faint md:px-5">
                {dirty ? 'Apply the filters first: the file holds the report as it was last run.' : `The file holds this report as shown (every page, at most ${limits.exportRows.toLocaleString('en-IN')} rows). The export is recorded in the audit history${noCount ? ', without a count of its rows' : ''}.${report.estimate ? ' The file name says ESTIMATE and its figures are estimates.' : ''}`}
              </p>
              {filed && (
                <div className="px-4 pt-3 md:px-5">
                  <Callout tone={filed.cut ? 'warn' : 'ok'} role="status">{filed.text}</Callout>
                </div>
              )}
              <div className="p-4 md:p-5">
                {report.estimate && <p className="mb-2 text-xs font-extrabold uppercase tracking-wider text-warn">Estimate: every figure in this table is a planning estimate</p>}
                <ReportTable regionRef={region} title={report.title} columns={d.columns} rows={d.rows} estimate={report.estimate} faded={run.isFetching} />
                <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={goPage} />
              </div>
            </Panel>
          )}
        </div>
      )}
    </div>
  )
}
