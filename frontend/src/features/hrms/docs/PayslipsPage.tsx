import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { FileStack, Receipt, Search } from 'lucide-react'
import { ApiError, api, post, qs } from '@/lib/api'
import { fmtDateTime, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Figure } from '../ui'
import { plural, useDebounced, usePage } from '../util'
import { DocumentSheet } from './DocumentSheet'
import { BlockedLink, Callout, OpenButton } from './ui'
import type { Listed, PayslipList, PayslipRow, PayslipRun, PayslipState } from './types'
import { PAYSLIP_STATE, monthName, useOnce, useOpenDocument } from './util'

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

/** The months to choose from: this month and the 23 before it, newest first (India time). */
function monthChoices(): string[] {
  const [y, m] = ymd().slice(0, 7).split('-').map(Number)
  return Array.from({ length: 24 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1))
    return d.toISOString().slice(0, 7)
  })
}

/**
 * Payslip Files (HR and the Super Admin): one payslip PDF per employee, made from a finalised payroll month and kept in each person's
 * vault. Every figure is read from the payroll's stored snapshot by the server; this page shows no amount of its own. The existing
 * Payroll page is where a month is run and finalised, and is not touched.
 */
export default function PayslipsPage() {
  const qc = useQueryClient()
  const choices = monthChoices()
  const [params, setParams] = useSearchParams()
  const asked = params.get('month')
  // The month in the address, if it is one the list offers; otherwise last month, the one payroll has usually just finalised.
  const [month, setMonth] = useState(asked && MONTH.test(asked) && choices.includes(asked) ? asked : choices[1])
  const [state, setState] = useState<'' | PayslipState>('')
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([month, state, q]))
  const [open, setOpen] = useState<string | null>(null)
  const [run, setRun] = useState<PayslipRun | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const opener = useOpenDocument()

  const list = useQuery({
    queryKey: ['hrms', 'payslips', { month, state, q, page }],
    queryFn: () => api<Listed<PayslipList>>(`/hrms/payslips${qs({ month, status: state, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const meta = list.data?.meta
  const here = d && d.month === month ? d : undefined

  const generate = useMutation({
    mutationFn: () => post<PayslipRun>('/hrms/payslips/generate', { month }),
    onSuccess: (r) => {
      setRun(r)
      setRefused(null)
      toast.success(`Payslip files for ${r.label}: ${r.created} new, ${r.newVersions} new versions, ${r.unchanged} unchanged${r.failed.length ? `, ${r.failed.length} failed` : ''}.`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: (e) => {
      setRun(null)
      setRefused(e instanceof ApiError ? e.message : (e as Error).message)
    },
  })

  const run_ = useOnce((settled) => generate.mutate(undefined, { onSettled: settled }))
  const pick = (m: string) => {
    setMonth(m)
    setRun(null)
    setRefused(null)
    setParams((p) => { const n = new URLSearchParams(p); n.set('month', m); return n }, { replace: true })
  }
  const filtered = Boolean(state || q)
  const notFinalised = here && !here.finalised
  const lossy = run?.items.filter((i) => i.lossyLetters) || []

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Payslip Files"
        subtitle="One PDF payslip per employee, made from a finalised payroll month and filed in each person’s vault. Only HR and the Super Admin can see this page."
        actions={
          <Button onClick={() => { setRefused(null); run_() }} loading={generate.isPending} disabled={!here || !here.canGenerate} aria-describedby={notFinalised ? 'payslip-state' : undefined}>
            <Receipt className="h-4 w-4" aria-hidden /> Generate payslips
          </Button>
        }
      />
      <div className="space-y-4">
        <Callout tone="info" title="The figures come from a finalised payroll month">
          Every figure on a payslip is read from the payroll as it was finalised: nothing is recalculated here, and this page shows no amounts. Run and finalise a month on the <Link to="/payroll" className="font-bold text-accent underline">Payroll page</Link>, which this page does not change.
          A payslip is made again only when its payroll changed after it was made (a month reopened, adjusted and finalised again); otherwise it is left as it is. The payment date is not printed, because payroll does not record one.
        </Callout>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Payroll month">
            <Select value={month} onChange={(e) => pick(e.target.value)}>
              {choices.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
            </Select>
          </Field>
          <Field label="Show">
            <Select value={state} onChange={(e) => setState(e.target.value as '' | PayslipState)}>
              <option value="">Everyone</option>
              {(Object.keys(PAYSLIP_STATE) as PayslipState[]).map((s) => <option key={s} value={s}>{PAYSLIP_STATE[s].label}</option>)}
            </Select>
          </Field>
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or employee code" aria-label="Search the payslips" className="pl-9" />
            </div>
          </Field>
        </div>

        {opener.blocked && <BlockedLink link={opener.blocked} onClose={opener.clearBlocked} />}
        {refused && <Callout tone="bad" role="alert" title="The payslip files were not made">{refused}</Callout>}
        {run && (
          <Callout tone={run.failed.length ? 'warn' : 'ok'} role="status" title={`Payslip files for ${run.label}`}>
            <p>{plural(run.created, 'new payslip file')}, {plural(run.newVersions, 'new version')} (payroll changed since the last file), {run.unchanged} left as they were (nothing changed).</p>
            {run.failed.length > 0 && (
              <ul className="mt-1 list-disc pl-5" aria-label="Payslips that could not be made">
                {run.failed.map((f) => <li key={f.userId}><b>{f.name || 'An employee'}</b>: {f.reason}</li>)}
              </ul>
            )}
            {lossy.length > 0 && <p className="mt-1 text-xs">The PDF font prints Latin letters only: other letters in {lossy.map((i) => i.name || 'a name').join(', ')} print as “?”.</p>}
          </Callout>
        )}

        {list.error && !here ? <ErrorState error={list.error} onRetry={list.refetch} /> : !here ? <SkeletonRows rows={5} /> : notFinalised ? (
          <Callout tone="warn" role="status" title={`Payroll for ${here.label} is not finalised`}>
            <p id="payslip-state">Payroll for {here.label} is not finalised. Payslip files are made only from a finalised month. Finalise it on the Payroll page, or choose another month.</p>
          </Callout>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" aria-label={`The state of the payslip files for ${here.label}`}>
              <Figure label="Employees in the month" value={here.summary.employees} />
              <Figure label="Not generated" value={here.summary.none} tone={here.summary.none ? 'warn' : 'ok'} />
              <Figure label="Generated" value={here.summary.current} tone="ok" />
              <Figure label="Payroll changed since" value={here.summary.outdated} tone={here.summary.outdated ? 'warn' : undefined} />
              <Figure label="Revoked" value={here.summary.revoked} tone={here.summary.revoked ? 'bad' : undefined} />
            </div>
            {!here.items.length ? (
              <Panel>
                <Empty title={filtered ? 'Nobody matches' : `No payslips in ${here.label}`} icon={<FileStack className="h-6 w-6" />}>{filtered ? 'Try another state or name.' : 'The finalised payroll has no payslips for this month.'}</Empty>
              </Panel>
            ) : (
              <>
                <Panel pad={false}>
                  <ul className="divide-y divide-line" aria-label={`Payslips for ${here.label}`}>
                    {here.items.map((r) => <Row key={r.userId} r={r} month={here.label} busy={opener.busy === `${r.documentId}:`} onOpenFile={() => r.documentId && opener.open(r.documentId)} onRecord={() => r.documentId && setOpen(r.documentId)} />)}
                  </ul>
                </Panel>
                {meta && <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />}
              </>
            )}
          </>
        )}
      </div>
      {open && <DocumentSheet id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function Row({ r, month, busy, onOpenFile, onRecord }: { r: PayslipRow; month: string; busy: boolean; onOpenFile: () => void; onRecord: () => void }) {
  const s = PAYSLIP_STATE[r.state]
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 md:px-5">
      <div className="min-w-0 flex-1 basis-56">
        <b className="block break-words text-[14px]">{r.name}</b>
        <span className="block break-words text-xs text-dim">{[r.employeeCode, r.title, r.branch].filter(Boolean).join(' · ')}</span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge tone={s.tone}>{s.label}</Badge>
        {r.version ? <Badge>Version {r.version}</Badge> : null}
        {r.releasedAt && <Badge tone="info">Released</Badge>}
      </div>
      <span className="basis-40 text-xs text-faint">
        {r.state === 'none' ? 'No file yet' : r.state === 'outdated' ? 'Payroll changed after this file was made' : r.generatedAt ? `Made ${fmtDateTime(r.generatedAt)}` : ''}
      </span>
      {r.documentId && (
        <div className="flex flex-wrap gap-1.5">
          <OpenButton busy={busy} onClick={onOpenFile} label={`Open the payslip of ${r.name} for ${month} in a new tab`}>Open payslip</OpenButton>
          <Button size="sm" variant="ghost" className="min-h-9" onClick={onRecord} aria-label={`Open the document record of ${r.name}’s payslip for ${month}`}>Record</Button>
        </div>
      )}
    </li>
  )
}
