import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { FilePlus2, FileText, Search, Upload } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { asId, plural, useDebounced, usePage } from '../util'
import { DocumentSheet } from './DocumentSheet'
import { EmployeePicker, type Picked } from './EmployeePicker'
import { GenerateDialog } from './GenerateDialog'
import { MissingReport } from './MissingReport'
import { UploadDialog } from './UploadDialog'
import { ExpiryBadge, StatusBadge, TableOrCards } from './ui'
import type { DocList, DocStatus, EmpDoc, Listed } from './types'
import { fmtDay, personText, useDocMeta } from './util'

type View = 'all' | 'missing'
type Make = { kind: 'generate' | 'upload'; employee?: Picked; type?: string }

/**
 * Employee Documents (HR and the Super Admin): every document of the company, the report of what each employee still lacks, and the two
 * ways to add one: generate a letter from an approved template, or upload a scanned paper. A link from elsewhere (?doc=<id>) opens that document.
 */
export default function DocumentsPage() {
  const [params, setParams] = useSearchParams()
  // The tab is the address's (?tab=missing), so a link to this page followed while already on it (a notice, a Help article) is followed.
  const view: View = params.get('tab') === 'missing' ? 'missing' : 'all'
  const linkedDoc = asId(params.get('doc'))
  const [open, setOpen] = useState<string | null>(linkedDoc)
  const [seenDoc, setSeenDoc] = useState(linkedDoc)
  if (seenDoc !== linkedDoc) {
    setSeenDoc(linkedDoc)
    if (linkedDoc) setOpen(linkedDoc)
  }
  const changeView = (v: View) => setParams((p) => { const n = new URLSearchParams(p); if (v === 'missing') n.set('tab', 'missing'); else n.delete('tab'); return n }, { replace: true })
  const [make, setMake] = useState<Make | null>(null)
  const meta = useDocMeta().data
  const total = meta ? Object.values(meta.counts).reduce((a, b) => a + b, 0) : undefined

  const setOpenDoc = (id: string | null) => {
    setOpen(id)
    if (params.has('doc')) setParams((p) => { const n = new URLSearchParams(p); n.delete('doc'); return n }, { replace: true })
  }
  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Employee Documents"
        subtitle="The letters and papers HR keeps for each employee. Only HR and the Super Admin can see them. Every look at a document is recorded, and nothing is shown to the employee until HR hands it over."
        actions={
          <>
            <Button variant="secondary" onClick={() => setMake({ kind: 'upload' })}><Upload className="h-4 w-4" aria-hidden /> Upload a scanned paper</Button>
            <Button onClick={() => setMake({ kind: 'generate' })}><FilePlus2 className="h-4 w-4" aria-hidden /> Generate a letter</Button>
          </>
        }
      />
      <div className="space-y-4">
        <Segmented
          tabs
          label="View"
          value={view}
          onChange={changeView}
          options={[
            { value: 'all', label: `All documents${total === undefined ? '' : ` (${total})`}` },
            { value: 'missing', label: 'Missing documents' },
          ]}
        />
        {view === 'all' ? <AllDocuments onOpen={setOpenDoc} onMake={setMake} /> : <MissingReport onMake={setMake} />}
      </div>
      {open && <DocumentSheet id={open} onClose={() => setOpenDoc(null)} />}
      {make?.kind === 'generate' && <GenerateDialog employee={make.employee} type={make.type} onClose={() => setMake(null)} onDone={(d) => { setMake(null); setOpen(d.id) }} />}
      {make?.kind === 'upload' && <UploadDialog employee={make.employee} type={make.type} onClose={() => setMake(null)} onDone={(d) => { setMake(null); setOpen(d.id) }} />}
    </div>
  )
}

const columns: Column<EmpDoc>[] = [
  {
    key: 'title', header: 'Document', fixed: true,
    cell: (d) => (
      <span className="block min-w-0">
        <b className="block break-words">{d.title}</b>
        <small className="text-xs text-faint">{d.referenceNo || d.typeLabel}{d.currentVersion > 1 ? ` · version ${d.currentVersion}` : ''}</small>
      </span>
    ),
  },
  { key: 'employee', header: 'Employee', cell: (d) => <span className="block"><b className="block font-semibold">{d.employee?.name || 'A former employee'}</b><small className="text-xs text-faint">{d.employee?.employeeCode || ''}</small></span> },
  { key: 'type', header: 'Type', cell: (d) => d.typeLabel },
  { key: 'status', header: 'Status', cell: (d) => <span className="flex flex-wrap gap-1"><StatusBadge status={d.status} /><ExpiryBadge expiry={d.expiry} /></span> },
  { key: 'valid', header: 'Valid until', cell: (d) => (d.validUntil ? fmtDay(d.validUntil) : '—') },
  { key: 'updated', header: 'Updated', cell: (d) => fmtDate(d.updatedAt) },
]

/** The list of every document, with its filters. */
function AllDocuments({ onOpen, onMake }: { onOpen: (id: string) => void; onMake: (m: Make) => void }) {
  const [status, setStatus] = useState<'all' | DocStatus>('all')
  const [type, setType] = useState('')
  const [expiry, setExpiry] = useState('')
  const [employee, setEmployee] = useState<Picked | null>(null)
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([status, type, expiry, employee?.id, q]))
  const meta = useDocMeta().data
  const list = useQuery({
    queryKey: ['hrms', 'docs', 'list', { status, type, expiry, userId: employee?.id, q, page }],
    queryFn: () => api<Listed<DocList>>(`/hrms/documents${qs({ status: status === 'all' ? '' : status, type, expiry, userId: employee?.id, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const c = d?.counts || meta?.counts
  const count = (s: DocStatus) => (c ? ` (${c[s]})` : '')
  const filtered = Boolean(type || expiry || employee || q || status !== 'all')
  const empty = (c ? Object.values(c).reduce((a, b) => a + b, 0) : 1) === 0
  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <Segmented
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'all', label: 'All' },
            { value: 'draft', label: `Draft${count('draft')}` },
            { value: 'approved', label: `Approved${count('approved')}` },
            { value: 'released', label: `Released${count('released')}` },
            { value: 'revoked', label: `Revoked${count('revoked')}` },
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Type">
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">All types</option>
              {(meta?.types || []).map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </Select>
          </Field>
          <Field label="Valid until">
            <Select value={expiry} onChange={(e) => setExpiry(e.target.value)}>
              <option value="">Any</option>
              <option value="expired">Expired</option>
              <option value="expiring">Expiring soon</option>
            </Select>
          </Field>
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Title, reference number or employee" aria-label="Search the documents" className="pl-9" />
            </div>
          </Field>
          <Field label="Employee">
            <EmployeePicker label="Search for an employee to filter by" value={employee} onChange={setEmployee} onlyActive={false} />
          </Field>
        </div>
      </div>
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={5} /> : !d.items.length ? (
        <Panel>
          {empty ? (
            <Empty
              title="No documents yet"
              icon={<FileText className="h-6 w-6" />}
              action={<div className="flex flex-wrap justify-center gap-2"><Button onClick={() => onMake({ kind: 'generate' })}><FilePlus2 className="h-4 w-4" aria-hidden /> Generate a letter</Button><Button variant="secondary" onClick={() => onMake({ kind: 'upload' })}><Upload className="h-4 w-4" aria-hidden /> Upload a scanned paper</Button></div>}
            >
              Make a letter from an approved template, or file a scanned paper such as an identity document. Payslip files are made from the Payslip Files page.
            </Empty>
          ) : (
            <Empty title="No documents match" icon={<Search className="h-6 w-6" />}>{filtered ? 'Try fewer filters or other words.' : 'Nothing is filed yet.'}</Empty>
          )}
        </Panel>
      ) : (
        <>
          <TableOrCards
            id="hrms-documents"
            label="Documents"
            rows={d.items}
            columns={columns}
            onOpen={(r) => onOpen(r.id)}
            openLabel={(r) => `${r.title} for ${r.employee?.name || 'a former employee'}: open, ${r.status}`}
            card={(r) => (
              <>
                <span className="flex flex-wrap items-center gap-1.5"><StatusBadge status={r.status} /><ExpiryBadge expiry={r.expiry} />{r.currentVersion > 1 && <Badge>Version {r.currentVersion}</Badge>}</span>
                <b className="break-words text-[14px]">{r.title}</b>
                <span className="text-xs text-dim">{personText(r.employee)} · {r.typeLabel}</span>
                <span className="text-xs text-faint">{r.referenceNo ? `${r.referenceNo} · ` : ''}{r.validUntil ? `Valid until ${fmtDay(r.validUntil)} · ` : ''}Updated {fmtDate(r.updatedAt)}</span>
              </>
            )}
          />
          {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
          <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'document')} shown</p>
        </>
      )}
    </div>
  )
}
