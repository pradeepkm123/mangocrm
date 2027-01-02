import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { CheckCircle2, FilePlus2, Search, Upload } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { useBranches } from '../../settings/Branches'
import { useDebounced, usePage } from '../util'
import type { Picked } from './EmployeePicker'
import { Figure } from '../ui'
import type { Listed, MissingList } from './types'
import { useDocMeta } from './util'

type Make = { kind: 'generate' | 'upload'; employee?: Picked; type?: string }

/**
 * The missing-documents report: each employee and the required papers they still lack, counted from what is approved or released
 * in their vault (a draft or a revoked paper does not count). Which papers are required is the company's choice, set in the letter settings.
 */
export function MissingReport({ onMake }: { onMake: (m: Make) => void }) {
  const [type, setType] = useState('')
  const [branchId, setBranchId] = useState('')
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([type, branchId, q]))
  const branches = useBranches().data
  const how = new Map((useDocMeta().data?.types || []).map((t) => [t.key, t.how]))
  const list = useQuery({
    queryKey: ['hrms', 'docs', 'missing', { type, branchId, q, page }],
    queryFn: () => api<Listed<MissingList>>(`/hrms/documents/missing${qs({ type, branchId, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const filtered = Boolean(type || branchId || q)
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Field label="Missing paper">
          <Select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Any required paper</option>
            {(d?.required || []).map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
          </Select>
        </Field>
        <Field label="Branch">
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All branches</option>
            {(branches || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Words">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name" aria-label="Search the missing-documents report" className="pl-9" />
          </div>
        </Field>
      </div>
      {d && (
        <div className="grid grid-cols-3 gap-2 sm:max-w-md" aria-label="The numbers">
          <Figure label="Active employees" value={d.summary.employees} />
          <Figure label="Missing something" value={d.summary.incomplete} tone={d.summary.incomplete ? 'warn' : 'ok'} />
          <Figure label="Complete" value={d.summary.complete} tone="ok" />
        </div>
      )}
      {d?.summary.truncated && d.summary.cap ? (
        <p role="status" className="text-xs font-semibold text-warn">Counted from the first {d.summary.cap.toLocaleString('en-IN')} records: the company has more active employees than this report reads, so the numbers and the list do not cover everyone. Choose a branch to narrow it.</p>
      ) : null}
      {d && d.required.length > 0 && (
        <p className="text-xs text-dim">
          Required of every employee: {d.required.map((t) => t.label).join(', ')}. Change this under <Link to="/hrms/templates?tab=settings" className="font-bold text-accent underline">Letter settings</Link>. Only a document that is approved or released counts.
        </p>
      )}
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
        <Panel>
          <Empty title={filtered ? 'Nobody matches' : 'Every employee has all the required documents'} icon={filtered ? <Search className="h-6 w-6" /> : <CheckCircle2 className="h-6 w-6" />}>
            {filtered ? 'Try another paper, branch or name.' : 'Nothing is missing from any active employee’s vault.'}
          </Empty>
        </Panel>
      ) : (
        <>
          <Panel pad={false}>
            <ul className="divide-y divide-line" aria-label="Employees with missing documents">
              {d.items.map((r) => (
                <li key={r.employee.id} className="px-4 py-3.5 [overflow-wrap:anywhere] md:px-5">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <Link to={`/hrms/employees/${r.employee.id}`} className="inline-flex min-h-9 items-center text-[14.5px] font-bold text-accent hover:underline">{r.employee.name}</Link>
                    <span className="text-xs text-dim">{[r.employee.employeeCode, r.employee.title, r.employee.department, r.employee.branch].filter(Boolean).join(' · ')}</span>
                    <span className="ml-auto text-xs text-faint">{r.have} {r.have === 1 ? 'document' : 'documents'} filed</span>
                  </div>
                  <ul className="mt-2 space-y-1.5" aria-label={`What ${r.employee.name} is missing`}>
                    {r.missing.map((m) => {
                      const who = { id: r.employee.id, name: r.employee.name, employeeCode: r.employee.employeeCode, title: r.employee.title }
                      return (
                        <li key={m.type} className="flex flex-wrap items-center gap-2 rounded-xl bg-s2 px-3 py-1.5">
                          <span className="min-w-0 flex-1 basis-full text-[13px] font-semibold sm:basis-48">{m.label}</span>
                          {how.get(m.type) === 'template' && (
                            <Button size="sm" variant="secondary" className="min-h-9" onClick={() => onMake({ kind: 'generate', employee: who, type: m.type })} aria-label={`Generate the ${m.label.toLowerCase()} for ${r.employee.name}`}><FilePlus2 className="h-3.5 w-3.5" aria-hidden /> Generate</Button>
                          )}
                          <Button size="sm" variant="secondary" className="min-h-9" onClick={() => onMake({ kind: 'upload', employee: who, type: m.type })} aria-label={`Upload the ${m.label.toLowerCase()} for ${r.employee.name}`}><Upload className="h-3.5 w-3.5" aria-hidden /> Upload</Button>
                        </li>
                      )
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          </Panel>
          {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
        </>
      )}
    </div>
  )
}
