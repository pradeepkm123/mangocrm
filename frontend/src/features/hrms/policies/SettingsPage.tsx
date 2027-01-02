import { useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { get } from '@/lib/api'
import { Button, buttonClass } from '@/components/ui/button'
import { Badge, ErrorState, PageHeader, Panel, Skeleton } from '@/components/ui/misc'
import { fmtDateTime } from '@/lib/utils'
import { Callout } from '../assets/ui'
import { useAuditedRead } from '../audited'
import { PolicyTabs } from './PolicyTabs'
import type { SettingsOverview, SettingsSection } from './types'
import { appPath, useRefocus, whereLabel } from './util'

type Row = { label: string; value: ReactNode }
type Values = Record<string, unknown>

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const list = (v: unknown): Values[] => (Array.isArray(v) ? v.filter((x): x is Values => Boolean(x) && typeof x === 'object') : [])
const days = (n: number | null) => (n === null ? '—' : `${n} ${n === 1 ? 'day' : 'days'}`)
const yesNo = (v: unknown) => (v === true ? 'Yes' : 'No')
/** A name in the middle of a sentence starts with a small letter, unless it opens with letters that are capitals on purpose (ID card, SIM card). */
const lower = (t: string) => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t)

/** A field the page does not know by name is shown by what it is called, never dropped and never guessed at. */
const humanise = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase())
function generic(values: Values): Row[] {
  return Object.entries(values).map(([k, v]) => ({
    label: humanise(k),
    value: typeof v === 'boolean' ? yesNo(v) : typeof v === 'string' || typeof v === 'number' ? String(v) : v === null || v === undefined ? '—' : Array.isArray(v) ? v.map((x) => (typeof x === 'object' && x ? Object.values(x).filter((y) => typeof y === 'string' || typeof y === 'number').join(' · ') : String(x))).join('; ') || '—' : '—',
  }))
}

/** What each section holds, in words: the values are the server's, and only their labels are written here. */
function rowsOf(s: SettingsSection): Row[] {
  const v = s.values as Values
  switch (s.key) {
    case 'exit_notice':
      return [
        {
          label: 'Notice period',
          value: `${days(num(v.noticeDays))} ${v.noticeDaysIsDefault ? '(the standard: the company has not set its own)' : `(set by the company; the standard is ${days(num(v.defaultNoticeDays))})`}`,
        },
        ...list(v.approvers).map((a) => ({ label: `Approver of ${lower(str(a.label)) || 'an item'}`, value: str(a.approver) || 'Not named' })),
      ]
    case 'settlement': {
      const own = (v.setByCompany || {}) as Values
      const types = Array.isArray(v.encashableLeaveTypes) ? v.encashableLeaveTypes.map(String) : []
      return [
        { label: 'Leave types paid out', value: types.length ? types.join(', ') : 'None listed, so no leave encashment is computed' },
        { label: 'Daily rate', value: `Monthly salary divided by ${num(v.dailyRateDays) ?? '—'}${own.dailyRateDays ? '' : ' (the standard)'}` },
        { label: 'Cap on encashed days', value: v.encashCapDays === null || v.encashCapDays === undefined ? 'No cap' : days(num(v.encashCapDays)) },
        { label: 'Short notice recovered', value: `${yesNo(v.recoverShortNotice)}${own.recoverShortNotice ? '' : ' (the standard)'}` },
      ]
    }
    case 'letters':
      return [
        { label: 'Letters are signed by', value: str(v.signatoryName) ? `${str(v.signatoryName)}${str(v.signatoryTitle) ? `, ${str(v.signatoryTitle)}` : ''}` : 'Nobody named' },
        { label: 'The signature picture is placed on letters', value: yesNo(v.placeSignature) },
        { label: 'A document is flagged before it expires', value: days(num(v.expiryWarnDays)) },
      ]
    case 'reference_series':
      return [
        ...list(v.formats).map((f) => ({ label: str(f.label), value: str(f.format) || 'The standard format' })),
        ...list(v.fixedSeries).map((f) => ({ label: str(f.label), value: `${str(f.format)}${f.changeable === false ? ' (fixed)' : ''}` })),
      ]
    case 'required_documents': {
      const t = list(v.requiredTypes)
      return [{ label: 'Every employee must have', value: t.length ? t.map((x) => str(x.label)).join(', ') : 'No document is required' }]
    }
    case 'assets': {
      const alerts = Array.isArray(v.warrantyAlertDays) ? v.warrantyAlertDays.filter((x): x is number => typeof x === 'number') : []
      return [
        ...list(v.usefulLifeYears).map((c) => ({ label: `Useful life: ${lower(str(c.label))}`, value: `${num(c.years) ?? '—'} years` })),
        { label: 'Salvage value', value: `${num(v.salvagePercent) ?? '—'}% of the purchase value` },
        { label: 'Warranty alerts', value: alerts.length ? alerts.map((d) => days(d)).join(', ') + ' before the warranty ends' : 'None' },
        { label: 'A costly repair flags an asset from', value: `${num(v.repairCostPercent) ?? '—'}% of the purchase value` },
        { label: 'A repeated repair flags an asset from', value: `${num(v.repeatRepairCount) ?? '—'} repairs` },
        { label: 'Handover terms', value: v.hasOwnHandoverTerms ? "The company's own" : 'The standard terms' },
      ]
    }
    case 'grievance_escalation':
      return [{ label: 'Complaints that wait too long go to', value: v.named ? str(v.escalationContact) || 'A named person' : 'Nobody is named yet' }]
    default:
      return generic(v)
  }
}

function Section({ s }: { s: SettingsSection }) {
  const to = appPath(s.where)
  const rows = rowsOf(s)
  return (
    <Panel
      title={<span className="wrap-anywhere">{s.title}</span>}
      actions={
        to ? (
          <Link to={to} className={`${buttonClass({ variant: 'secondary', size: 'sm' })} min-h-9`} aria-label={`Change these settings in ${whereLabel(s.where)}`}>
            Change in {whereLabel(s.where)} <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        ) : undefined
      }
    >
      <dl className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
        {rows.map((r, i) => (
          <div key={`${r.label}-${i}`} className="min-w-0 [overflow-wrap:anywhere]">
            <dt className="text-xs text-faint">{r.label}</dt>
            <dd className="text-[13.5px] font-semibold">{r.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-dim">
        {s.lastChanged ? <>Last changed <b>{fmtDateTime(s.lastChanged.at)}</b>{s.lastChanged.by ? <> by <b className="[overflow-wrap:anywhere]">{s.lastChanged.by}</b></> : null}.</> : <Badge tone="neutral">No change recorded</Badge>}
        {!s.lastChanged && ' The company has not changed it, or the audit history holds no entry of it.'}
      </p>
    </Panel>
  )
}

/**
 * The company's HR settings in one place, read only (HR and the Super Admin): gathered by the server from the pages that own them; each
 * section names the page where it is changed and links to it. Opening this page is recorded in the audit history first, so it is read
 * once on opening and never refreshed in the background (a refresh would be another recorded look).
 */
export default function SettingsPage() {
  const q = useAuditedRead({ queryKey: ['hr-policy-settings'], queryFn: () => get<SettingsOverview>('/hrms/policies/settings') })
  const d = q.data
  // Every read of this page is a recorded look: one press is one request (a second refetch would cancel the first, which the server has already recorded).
  const again = useRef(false)
  const reread = () => {
    if (again.current) return
    again.current = true
    void q.refetch().finally(() => { again.current = false })
  }
  const button = useRef<HTMLButtonElement>(null)
  useRefocus(q.isFetching, button)
  return (
    <div className="page-in">
      <PageHeader kicker="Human Resources" title="HR settings overview" subtitle="Every HR setting of the company in one place. It is for reading: to change a setting, use the page that holds it." />
      <div className="space-y-4">
        <PolicyTabs />
        {q.error && !d ? (
          <ErrorState error={q.error} onRetry={reread} />
        ) : !d ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the settings"><Skeleton className="h-32" /><Skeleton className="h-32" /><Skeleton className="h-32" /></div>
        ) : (
          <>
            <Callout tone="info" title="Read only">
              <p>{d.note}</p>
              <p className="mt-1">Opening this page is recorded in the audit history.</p>
            </Callout>
            {d.sections.map((s) => <Section key={s.key} s={s} />)}
            <div><Button ref={button} variant="ghost" size="sm" className="min-h-9" onClick={reread} loading={q.isFetching}>Read the settings again</Button></div>
          </>
        )}
      </div>
    </div>
  )
}
