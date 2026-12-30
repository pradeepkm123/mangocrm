import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, FileSpreadsheet, FileText, Paperclip, ShieldCheck, Trash2, Upload, XCircle } from 'lucide-react'
import { api, del, get, post, put, qs } from '@/lib/api'
import { uploadFile } from '@/lib/files'
import { cn, fmtDate, fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, PasswordInput, Segmented, Select, Switch, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, KV, Pagination, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { MODES, SearchBox, money } from '../billing/kit'
import { StatusTabs } from '../billing/doclist/StatusTabs'
import type { CheckSettings } from './ProofFields'

/**
 * Billing › Payment checks (docs/CHANNEL_NETWORK_PLAN.md, phase B). MangoFlo cannot ask a bank whether
 * a reference is real: what it shows is what it found (the reference's format, a reference or proof
 * used before, Razorpay's answer, the bank statement) and a person in Finance verifies or rejects.
 */

export type Flag = { code: string; level: 'bad' | 'info'; message: string }
export type CheckRow = {
  id: string
  kind: 'receipt' | 'vendor' | 'trade'
  applied: boolean
  state: 'waiting' | 'flagged' | 'verified' | 'rejected'
  source: 'staff' | 'portal'
  direction: 'in' | 'out' | 'none'
  partyName: string
  amount: number
  mode: string
  reference: string
  paidAt: string
  note: string
  flags: Flag[]
  files: number
  razorpay: { id: string; status: string | null; amount: number | null; method: string | null; ok: boolean; error: string | null } | null
  statement: { id: string; line: number; at: string } | null
  recordedBy: { id: string; name: string } | null
  decidedBy: { id: string; name: string } | null
  decidedAt: string | null
  decidedHow: 'person' | 'razorpay' | null
  decisionNote: string
  createdAt: string
}
export type CheckDetail = Omit<CheckRow, 'files'> & {
  files: { id: string; name: string; mime: string; size: number; url: string }[]
  money: { id: string; amount: number; against: string | null; docId: string | null; deleted: boolean }[]
  docs: { id: string; number: string }[]
}
type Counts = Record<'waiting' | 'flagged' | 'verified' | 'rejected', { n: number; amount: number }> & { reports: { n: number } }
type ListOut = { data: CheckRow[]; meta: { page: number; pages: number; total: number; counts: Counts } }

export const STATE_TONE: Record<CheckRow['state'], Tone> = { waiting: 'info', flagged: 'bad', verified: 'ok', rejected: 'neutral' }
export const STATE_LABEL: Record<CheckRow['state'], string> = { waiting: 'To verify', flagged: 'Flagged', verified: 'Verified', rejected: 'Rejected' }
const KIND_LABEL: Record<CheckRow['kind'], string> = { receipt: 'Received', vendor: 'Paid out', trade: 'Between partners' }

const refresh = (qc: ReturnType<typeof useQueryClient>) => {
  qc.invalidateQueries({ queryKey: ['payment-checks'] })
  qc.invalidateQueries({ queryKey: ['billing'] })
  qc.invalidateQueries({ queryKey: ['payments'] })
}

export default function ChecksTab() {
  const [view, setView] = useState<'queue' | 'statements' | 'settings'>('queue')
  return (
    <div className="space-y-3">
      <Segmented
        label="Payment checks"
        value={view}
        onChange={setView}
        options={[
          { value: 'queue', label: 'Payments' },
          { value: 'statements', label: 'Bank statements' },
          { value: 'settings', label: 'Rules & Razorpay' },
        ]}
      />
      {view === 'queue' ? <Queue /> : view === 'statements' ? <Statements /> : <Settings />}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------
// The queue

const TABS = [
  { key: 'waiting', label: 'To verify' },
  { key: 'flagged', label: 'Flagged' },
  { key: 'reports', label: 'Reported by partners' },
  { key: 'verified', label: 'Verified' },
  { key: 'rejected', label: 'Rejected' },
]

export function FlagList({ flags, compact }: { flags: Flag[]; compact?: boolean }) {
  const bad = flags.filter((f) => f.level === 'bad')
  const info = flags.filter((f) => f.level === 'info')
  if (compact) {
    if (!bad.length) return <span className="text-xs text-faint">{info.length ? info[0].message.split(':')[0] : '—'}</span>
    return (
      <span className="flex flex-wrap gap-1">
        {bad.slice(0, 2).map((f) => <Badge key={f.code} tone="bad">{FLAG_SHORT[f.code] || f.code}</Badge>)}
        {bad.length > 2 && <Badge tone="bad">+{bad.length - 2}</Badge>}
      </span>
    )
  }
  if (!flags.length) return <p className="text-[13px] text-dim">Nothing found against this payment.</p>
  return (
    <ul className="grid gap-1.5">
      {[...bad, ...info].map((f) => (
        <li key={f.code + f.message} className={cn('flex items-start gap-2 rounded-xl px-3 py-2 text-[13px]', f.level === 'bad' ? 'bg-bad-d text-bad' : 'bg-tint text-dim')}>
          {f.level === 'bad' ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : f.code === 'razorpay_ok' || f.code === 'in_statement' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-ok" aria-hidden /> : <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
          <span>{f.message}</span>
        </li>
      ))}
    </ul>
  )
}
export const FLAG_SHORT: Record<string, string> = {
  no_reference: 'No reference', bad_format: 'Odd reference', no_proof: 'Proof missing', proof_reused: 'Proof used before', razorpay_failed: 'Razorpay says no',
}

function Queue() {
  const [sp, setSp] = useSearchParams()
  const [tab, setTab] = useState('waiting')
  const [kind, setKind] = useState('')
  const [mode, setMode] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  useEffect(() => setPage(1), [tab, kind, mode, q])
  const params = { tab, kind: kind || undefined, mode: mode || undefined, q: q || undefined, page, limit: 25 }
  const list = useQuery({ queryKey: ['payment-checks', 'list', params], queryFn: () => get<ListOut>(`/payment-checks${qs(params)}`), placeholderData: keepPreviousData })
  const open = sp.get('check')
  const setOpen = (id: string | null) => {
    const n = new URLSearchParams(sp)
    if (id) n.set('check', id)
    else n.delete('check')
    setSp(n, { replace: true })
  }
  const c = list.data?.meta.counts
  const counts = c ? { waiting: c.waiting.n, flagged: c.flagged.n, reports: c.reports.n, verified: c.verified.n, rejected: c.rejected.n } : undefined
  const columns = useMemo<Column<CheckRow>[]>(
    () => [
      { key: 'paid', header: 'Paid on', fixed: true, cell: (r) => <span className="whitespace-nowrap">{fmtDate(r.paidAt)}</span> },
      {
        key: 'party', header: 'Party', fixed: true,
        cell: (r) => (
          <span className="block min-w-0">
            <b className="block truncate">{r.partyName || '—'}</b>
            <span className="text-xs text-faint">{KIND_LABEL[r.kind]}{r.source === 'portal' ? ' · from the portal' : ''}{!r.applied ? ' · reported' : ''}</span>
          </span>
        ),
      },
      { key: 'amount', header: 'Amount', className: 'text-right', fixed: true, cell: (r) => <b className={cn('tabular-nums', r.direction === 'out' && 'text-dim')}>{r.direction === 'out' ? '−' : ''}{money(r.amount)}</b> },
      { key: 'ref', header: 'Mode · reference', cell: (r) => <span className="block"><span className="block">{r.mode}</span><span className="font-mono text-xs text-dim">{r.reference || '—'}</span></span> },
      { key: 'found', header: 'Found', cell: (r) => <FlagList flags={r.flags} compact /> },
      { key: 'proof', header: 'Proof', cell: (r) => (r.files ? <span className="inline-flex items-center gap-1 text-xs"><Paperclip className="h-3.5 w-3.5" aria-hidden />{r.files}</span> : <span className="text-xs text-faint">none</span>) },
      { key: 'state', header: 'State', cell: (r) => <Badge tone={STATE_TONE[r.state]}>{STATE_LABEL[r.state]}</Badge> },
      { key: 'by', header: 'Recorded by', hidden: true, cell: (r) => <span className="text-dim">{r.recordedBy?.name || '—'}</span> },
    ],
    [],
  )
  return (
    <Panel>
      {c && (
        <p className="mb-3 text-[13px] text-dim">
          {c.waiting.n + c.flagged.n
            ? <>{c.waiting.n + c.flagged.n} payment{c.waiting.n + c.flagged.n === 1 ? '' : 's'} to look at ({money(c.waiting.amount + c.flagged.amount)}){c.flagged.n ? <>, <b className="text-bad">{c.flagged.n} flagged</b></> : null}{c.reports.n ? <>, {c.reports.n} reported by partners and not yet counted</> : null}.</>
            : 'Every payment is decided.'}
        </p>
      )}
      <StatusTabs label="Payments by check state" tabs={TABS} value={tab} counts={counts} onChange={setTab} />
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : (
        <>
          <DataTable
            id="payment-checks"
            rows={list.data?.data}
            columns={columns}
            loading={list.isLoading}
            onRowClick={(r) => setOpen(r.id)}
            toolbar={
              <div className="flex w-full flex-wrap items-center gap-2">
                <SearchBox value={q} onChange={setQ} placeholder="Search party or reference…" />
                <Select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)} className="w-auto">
                  <option value="">Received and paid out</option>
                  <option value="receipt">Received</option>
                  <option value="vendor">Paid to vendors</option>
                  <option value="trade">Between partners</option>
                </Select>
                <Select aria-label="Mode" value={mode} onChange={(e) => setMode(e.target.value)} className="w-auto">
                  <option value="">Any mode</option>
                  {MODES.map((m) => <option key={m}>{m}</option>)}
                </Select>
              </div>
            }
            empty={<Empty title="Nothing here.">{tab === 'waiting' ? 'Payments recorded or reported show here until someone in Finance verifies them.' : tab === 'reports' ? 'Payments distributors and dealers report from their portal show here.' : 'Nothing matches.'}</Empty>}
          />
          {list.data && list.data.meta.pages > 1 && <Pagination page={page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={setPage} />}
        </>
      )}
      <CheckDialog id={open} onClose={() => setOpen(null)} />
    </Panel>
  )
}

// ------------------------------------------------------------------------------------------------
// One payment

export function ProofGallery({ files }: { files: CheckDetail['files'] }) {
  if (!files.length) return <p className="text-[13px] text-dim">No proof attached.</p>
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {files.map((f) => (
        <li key={f.id}>
          <a href={f.url} target="_blank" rel="noreferrer" className="group block overflow-hidden rounded-xl border border-line bg-tint">
            {f.mime.startsWith('image/') ? (
              <img src={f.url} alt={`Proof: ${f.name}`} className="h-32 w-full object-cover transition-transform group-hover:scale-[1.02]" loading="lazy" />
            ) : (
              <span className="flex h-32 flex-col items-center justify-center gap-1 text-dim"><FileText className="h-8 w-8" aria-hidden /><span className="text-xs">PDF</span></span>
            )}
            <span className="block truncate px-2 py-1 text-xs">{f.name}</span>
          </a>
        </li>
      ))}
    </ul>
  )
}

function CheckDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['payment-checks', 'one', id], queryFn: () => get<CheckDetail>(`/payment-checks/${id}`), enabled: !!id })
  const [note, setNote] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const [release, setRelease] = useState(false)
  const [uploading, setUploading] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => { setNote(''); setRejecting(false); setReason(''); setRelease(false) }, [id])
  const done = (msg: string) => () => { toast.success(msg); refresh(qc) }
  const verify = useMutation({ mutationFn: () => post(`/payment-checks/${id}/verify`, { note: note || undefined }), onSuccess: done('Verified'), onError: errMsg })
  const reject = useMutation({ mutationFn: () => post(`/payment-checks/${id}/reject`, { reason, release }), onSuccess: () => { done(q.data?.applied ? 'Rejected and reversed' : 'Rejected')(); setRejecting(false) }, onError: errMsg })
  const addProof = async (list: FileList | null) => {
    if (!list?.length) return
    setUploading(true)
    try {
      const ids: string[] = []
      for (const f of Array.from(list).slice(0, 5)) ids.push((await uploadFile(f, 'payment.proof')).id)
      await post(`/payment-checks/${id}/proof`, { fileIds: ids })
      toast.success('Proof added')
      refresh(qc)
    } catch (e) {
      errMsg(e)
    } finally {
      setUploading(false)
      if (file.current) file.current.value = ''
    }
  }
  const d = q.data
  const open = d && (d.state === 'waiting' || d.state === 'flagged')
  const theirs = d?.kind === 'trade'
  return (
    <Dialog
      open={!!id}
      onOpenChange={(o) => !o && onClose()}
      className="max-w-2xl"
      title={d ? `${d.direction === 'out' ? 'Paid' : 'Received'} ${money(d.amount)} · ${d.partyName}` : 'Payment'}
      description={d ? `${KIND_LABEL[d.kind]} by ${d.mode}${d.reference ? ` · ${d.reference}` : ''} on ${fmtDate(d.paidAt)}` : undefined}
      footer={
        d && !theirs && d.state !== 'rejected' ? (
          rejecting ? (
            <>
              <Button variant="secondary" onClick={() => setRejecting(false)}>Back</Button>
              <Button variant="danger" disabled={reason.trim().length < 3} loading={reject.isPending} onClick={() => reject.mutate()}>{d.applied ? 'Reject and reverse' : 'Reject'}</Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setRejecting(true)}><XCircle className="h-4 w-4" /> Reject</Button>
              {open && <Button loading={verify.isPending} onClick={() => verify.mutate()}><CheckCircle2 className="h-4 w-4" /> {d.applied ? 'Verify' : 'Verify and record'}</Button>}
            </>
          )
        ) : undefined
      }
    >
      {q.isLoading || !d ? (
        <SkeletonRows rows={5} />
      ) : (
        <div className="grid gap-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATE_TONE[d.state]}>{STATE_LABEL[d.state]}</Badge>
            {!d.applied && d.state !== 'rejected' && <Badge tone="warn">Reported, not counted yet</Badge>}
            {d.decidedHow === 'razorpay' && <Badge tone="ok">Verified by Razorpay</Badge>}
            {d.statement && <Badge tone="ok">In the bank statement (line {d.statement.line})</Badge>}
          </div>
          <section aria-label="What was found">
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">What was found</h3>
            <FlagList flags={d.flags} />
          </section>
          <section aria-label="Proof">
            <div className="mb-2 flex items-center gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-faint">Proof</h3>
              <span className="flex-1" />
              {d.state !== 'rejected' && !theirs && (
                <>
                  <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple className="hidden" onChange={(e) => addProof(e.target.files)} />
                  <Button size="sm" variant="secondary" loading={uploading} onClick={() => file.current?.click()}><Paperclip className="h-3.5 w-3.5" /> Add proof</Button>
                </>
              )}
            </div>
            <ProofGallery files={d.files} />
          </section>
          <section aria-label="Details" className="grid gap-1">
            <KV k="Recorded" v={`${fmtDateTime(d.createdAt)}${d.recordedBy ? ` by ${d.recordedBy.name}` : ''}${d.source === 'portal' ? ' (partner portal)' : ''}`} />
            {d.money.length > 0 && <KV k={d.applied ? 'Money records' : 'For'} v={d.money.map((m) => `${money(m.amount)} ${m.against ? `on ${m.against}` : 'on account'}${m.deleted ? ' (reversed)' : ''}`).join(' · ')} />}
            {!d.applied && <KV k="Asked to pay" v={d.docs.length ? d.docs.map((x) => x.number).join(', ') : 'The oldest due first'} />}
            {d.razorpay && <KV k="Razorpay" v={d.razorpay.error ? `${d.razorpay.id}: ${d.razorpay.error}` : `${d.razorpay.id}: ${d.razorpay.status}, ${money(d.razorpay.amount)}${d.razorpay.method ? ` by ${d.razorpay.method}` : ''}`} />}
            {d.note && <KV k="Note" v={d.note} />}
            {d.decidedAt && <KV k={d.state === 'rejected' ? 'Rejected' : 'Verified'} v={`${fmtDateTime(d.decidedAt)}${d.decidedBy ? ` by ${d.decidedBy.name}` : d.decidedHow === 'razorpay' ? ' by Razorpay' : ''}${d.decisionNote ? `: ${d.decisionNote}` : ''}`} />}
          </section>
          {theirs && <p className="rounded-xl bg-tint px-3 py-2 text-[13px] text-dim">A payment between a dealer and its distributor: the distributor verifies or rejects it from its portal.</p>}
          {open && !rejecting && !theirs && (
            <Field label="Note (optional)" hint={d.applied ? undefined : 'Verifying records the money now, onto the invoices the partner named that are still open.'}>
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="e.g. Seen in the bank app" />
            </Field>
          )}
          {rejecting && (
            <div className="grid gap-3 rounded-xl border border-bad/30 p-3">
              <Field label="Why is it not accepted?">
                <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} autoFocus placeholder="e.g. Not in the bank statement; the screenshot was edited" />
              </Field>
              {d.applied && <p className="text-[13px] text-bad">The money is reversed: {d.kind === 'vendor' ? 'the bills it paid are owed again' : 'the invoices it paid are owed again'}. The payment stays here, rejected, with your reason.</p>}
              {d.reference && <Checkbox checked={release} onChange={setRelease} label="The reference was mistyped: let the right payment use it" />}
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}

// ------------------------------------------------------------------------------------------------
// Bank statements

type Match = { checkId: string; how: 'reference' | 'reference_amount_differs' | 'amount_date' | 'linked'; check?: { id: string; partyName: string; amount: number; mode: string; reference: string; paidAt: string; state: CheckRow['state']; what: string } | null }
type Line = { n: number; date: string; narration: string; reference: string; credit: number; debit: number; match: Match | null }
type StatementRow = { id: string; name: string; from: string | null; to: string | null; lines: number; linked: number; credit: number; debit: number; skipped: number; createdAt: string }
type StatementDetail = Omit<StatementRow, 'lines'> & {
  headerRow: number
  headers: string[]
  columns: Partial<Record<ColKey, number>>
  preview: string[][]
  lines: Line[]
  missing: NonNullable<Match['check']>[]
  counts: Record<string, number>
}
type ColKey = 'date' | 'narration' | 'reference' | 'credit' | 'debit' | 'amount' | 'type'
const COLS: { key: ColKey; label: string }[] = [
  { key: 'date', label: 'Date' }, { key: 'narration', label: 'Narration' }, { key: 'reference', label: 'Reference' },
  { key: 'credit', label: 'Money in (credit)' }, { key: 'debit', label: 'Money out (debit)' }, { key: 'amount', label: 'Amount (one column)' }, { key: 'type', label: 'Dr / Cr' },
]
const HOW: Record<Match['how'], { label: string; tone: Tone }> = {
  reference: { label: 'Reference and amount', tone: 'ok' },
  reference_amount_differs: { label: 'Reference, other amount', tone: 'bad' },
  amount_date: { label: 'Amount and date', tone: 'warn' },
  linked: { label: 'Verified', tone: 'ok' },
}

function Statements() {
  const qc = useQueryClient()
  const [open, setOpen] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useQuery({ queryKey: ['payment-checks', 'statements'], queryFn: () => get<{ data: StatementRow[] }>('/payment-checks/statements?limit=50') })
  const upload = async (f: File | undefined) => {
    if (!f) return
    setUploading(true)
    try {
      const form = new FormData()
      form.append('file', f, f.name)
      const r = await api<{ data: StatementDetail }>('/payment-checks/statements', { method: 'POST', form })
      qc.invalidateQueries({ queryKey: ['payment-checks', 'statements'] })
      setOpen(r.data.id)
    } catch (e) {
      errMsg(e)
    } finally {
      setUploading(false)
      if (input.current) input.current.value = ''
    }
  }
  if (open) return <StatementView id={open} onBack={() => setOpen(null)} />
  return (
    <Panel
      title="Bank statements"
      actions={
        <>
          <input ref={input} type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
          <Button loading={uploading} onClick={() => input.current?.click()}><Upload className="h-4 w-4" /> Upload statement</Button>
        </>
      }
    >
      <p className="mb-3 text-[13px] text-dim">Download the statement from your bank’s net banking as Excel (.xlsx) or CSV and upload it here. Each line is matched to the payments recorded: by the reference, else by the amount and date. Payments recorded for those days that the statement does not have are listed: the money may never have come in.</p>
      {list.isLoading ? (
        <SkeletonRows rows={3} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : !list.data?.data.length ? (
        <Empty title="No statement yet." icon={<FileSpreadsheet className="h-6 w-6" />}>Upload one to match it to the payments recorded.</Empty>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {list.data.data.map((s) => (
            <li key={s.id}>
              <button type="button" className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-[13px] hover:bg-hover" onClick={() => setOpen(s.id)}>
                <FileSpreadsheet className="h-5 w-5 shrink-0 text-dim" aria-hidden />
                <span className="min-w-0 flex-1">
                  <b className="block truncate">{s.name}</b>
                  <span className="text-xs text-dim">{s.from ? `${fmtDate(s.from)} – ${fmtDate(s.to)}` : 'Columns to choose'} · {s.lines} lines · uploaded {fmtDate(s.createdAt)}</span>
                </span>
                <span className="text-right text-xs tabular-nums text-dim"><span className="block">In {money(s.credit)}</span><span className="block">Out {money(s.debit)}</span></span>
                <Badge tone={s.linked ? 'ok' : 'neutral'}>{s.linked} verified</Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function StatementView({ id, onBack }: { id: string; onBack: () => void }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const q = useQuery({ queryKey: ['payment-checks', 'statement', id], queryFn: () => get<StatementDetail>(`/payment-checks/statements/${id}`) })
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [mapping, setMapping] = useState(false)
  const d = q.data
  // Lines matched by reference and amount are ticked; the others are the reader's choice.
  useEffect(() => {
    if (d) setPicked(new Set(d.lines.filter((l) => l.match?.how === 'reference' && l.match.check?.state !== 'verified').map((l) => l.n)))
  }, [d])
  const verify = useMutation({
    mutationFn: () => post<{ results: { n: number; ok: boolean; error?: string }[] }>(`/payment-checks/statements/${id}/verify`, { lines: [...picked].map((n) => ({ n })) }),
    onSuccess: (r) => {
      const good = r.results.filter((x) => x.ok).length
      const bad = r.results.filter((x) => !x.ok)
      toast.success(`${good} payment${good === 1 ? '' : 's'} verified`)
      if (bad.length) toast.error(`Line ${bad[0].n}: ${bad[0].error}${bad.length > 1 ? ` (and ${bad.length - 1} more)` : ''}`)
      refresh(qc)
    },
    onError: errMsg,
  })
  const remove = useMutation({ mutationFn: () => del(`/payment-checks/statements/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['payment-checks'] }); onBack() }, onError: errMsg })
  if (q.isLoading || !d) return <Panel><SkeletonRows rows={6} /></Panel>
  const needsColumns = !d.lines.length || d.columns.date === undefined
  const choosable = d.lines.filter((l) => l.match && l.match.how !== 'linked' && l.match.check?.state !== 'verified' && l.match.check?.state !== 'rejected')
  return (
    <div className="space-y-3">
      <Panel
        title={d.name}
        actions={
          <>
            <Button variant="ghost" onClick={onBack}>All statements</Button>
            <Button variant="secondary" onClick={() => setMapping(!mapping)}>Columns</Button>
            <Button variant="ghost" aria-label="Delete statement" onClick={async () => { if ((await confirm({ title: 'Delete this statement?', body: 'The payments it verified stay verified.', confirm: 'Delete', danger: true })).ok) remove.mutate() }}><Trash2 className="h-4 w-4" /></Button>
          </>
        }
      >
        <p className="text-[13px] text-dim">
          {d.from ? `${fmtDate(d.from)} – ${fmtDate(d.to)}` : 'No lines read yet'} · {d.lines.length} lines (in {money(d.credit)}, out {money(d.debit)}){d.skipped ? ` · ${d.skipped} rows without a date or amount skipped` : ''}
        </p>
        <p className="mt-1 text-[13px]">
          <Badge tone="ok">{d.counts.reference || 0} by reference</Badge> <Badge tone="warn">{d.counts.amount_date || 0} by amount and date</Badge>{' '}
          {d.counts.reference_amount_differs ? <Badge tone="bad">{d.counts.reference_amount_differs} reference with another amount</Badge> : null} <Badge tone="neutral">{d.counts.none || 0} not matched</Badge>
        </p>
        {(mapping || needsColumns) && <ColumnPicker d={d} onDone={() => { setMapping(false); qc.invalidateQueries({ queryKey: ['payment-checks', 'statement', id] }) }} />}
      </Panel>
      {d.missing.length > 0 && (
        <Panel title={`Recorded but not in this statement (${d.missing.length})`}>
          <p className="mb-2 text-[13px] text-dim">Payments recorded for these days, not cash, that no line of the statement matches. Check each one: the money may not have come in (or gone out).</p>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {d.missing.slice(0, 50).map((m) => (
              <li key={m.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                <AlertTriangle className="h-4 w-4 shrink-0 text-warn" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{m.what}{m.reference ? ` · ${m.reference}` : ''}</span>
                <Badge tone={STATE_TONE[m.state]}>{STATE_LABEL[m.state]}</Badge>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <Panel
        title="Lines"
        actions={choosable.length ? <Button disabled={!picked.size} loading={verify.isPending} onClick={() => verify.mutate()}><CheckCircle2 className="h-4 w-4" /> Verify {picked.size} matched payment{picked.size === 1 ? '' : 's'}</Button> : undefined}
      >
        <div className="scrollbar-thin overflow-x-auto">
          <table className="w-full min-w-[720px] text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-xs text-faint">
                <th className="w-8 py-2" aria-label="Pick" />
                <th className="py-2">Date</th>
                <th className="py-2">Narration · reference</th>
                <th className="py-2 text-right">In</th>
                <th className="py-2 text-right">Out</th>
                <th className="py-2 pl-3">Payment recorded</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l) => {
                const can = l.match && l.match.how !== 'linked' && l.match.check?.state !== 'verified' && l.match.check?.state !== 'rejected'
                return (
                  <tr key={l.n} className="border-b border-line/60 align-top">
                    <td className="py-2">{can && <Checkbox checked={picked.has(l.n)} onChange={(on) => { const s = new Set(picked); if (on) s.add(l.n); else s.delete(l.n); setPicked(s) }} label={<span className="sr-only">Line {l.n}</span>} />}</td>
                    <td className="whitespace-nowrap py-2">{fmtDate(l.date)}</td>
                    <td className="max-w-[280px] py-2"><span className="block truncate" title={l.narration}>{l.narration || '—'}</span><span className="font-mono text-xs text-faint">{l.reference}</span></td>
                    <td className="py-2 text-right tabular-nums">{l.credit ? money(l.credit) : ''}</td>
                    <td className="py-2 text-right tabular-nums text-dim">{l.debit ? money(l.debit) : ''}</td>
                    <td className="py-2 pl-3">
                      {l.match ? (
                        <span className="block">
                          <Badge tone={HOW[l.match.how].tone}>{HOW[l.match.how].label}</Badge>
                          <span className="mt-0.5 block text-xs text-dim">{l.match.check?.what || 'A payment'}</span>
                        </span>
                      ) : <span className="text-xs text-faint">No payment recorded</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  )
}

function ColumnPicker({ d, onDone }: { d: StatementDetail; onDone: () => void }) {
  const [headerRow, setHeaderRow] = useState(d.headerRow)
  const [cols, setCols] = useState<Partial<Record<ColKey, number>>>(d.columns)
  const heads = d.preview[headerRow] || []
  const width = Math.max(...d.preview.map((r) => r.length), 1)
  const save = useMutation({
    mutationFn: () => put(`/payment-checks/statements/${d.id}/columns`, { headerRow, columns: Object.fromEntries(COLS.map((c) => [c.key, cols[c.key] ?? null])) }),
    onSuccess: () => { toast.success('Lines read again'); onDone() },
    onError: errMsg,
  })
  return (
    <div className="mt-4 grid gap-3 rounded-xl border border-line p-3">
      <p className="text-[13px] text-dim">Choose the row with the column names and which column is which. Use either money in and money out, or one amount column with its Dr / Cr column.</p>
      <Field label="Header row">
        <Select value={headerRow} onChange={(e) => setHeaderRow(Number(e.target.value))}>
          {d.preview.map((r, i) => <option key={i} value={i}>Row {i + 1}: {r.filter(Boolean).slice(0, 4).join(' · ').slice(0, 70) || '(empty)'}</option>)}
        </Select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        {COLS.map((c) => (
          <Field key={c.key} label={c.label}>
            <Select value={cols[c.key] ?? ''} onChange={(e) => setCols({ ...cols, [c.key]: e.target.value === '' ? undefined : Number(e.target.value) })}>
              <option value="">—</option>
              {Array.from({ length: width }, (_, i) => <option key={i} value={i}>{heads[i] || `Column ${i + 1}`}</option>)}
            </Select>
          </Field>
        ))}
      </div>
      <div><Button loading={save.isPending} disabled={cols.date === undefined || (cols.credit === undefined && cols.debit === undefined && cols.amount === undefined)} onClick={() => save.mutate()}>Read the lines again</Button></div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------
// The rules

function Settings() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['payment-checks', 'settings'], queryFn: () => get<CheckSettings>('/payment-checks/settings') })
  const [keyId, setKeyId] = useState('')
  const [secret, setSecret] = useState('')
  useEffect(() => { if (q.data) setKeyId(q.data.razorpay.keyId) }, [q.data])
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => put<CheckSettings & { razorpayTest?: 'ok' | 'unreachable' }>('/payment-checks/settings', body),
    onSuccess: (r) => {
      toast.success(r.razorpayTest === 'unreachable' ? 'Saved. Razorpay could not be reached to try the keys; they are tried on the next payment id.' : 'Saved')
      setSecret('')
      qc.invalidateQueries({ queryKey: ['payment-checks', 'settings'] })
    },
    onError: errMsg,
  })
  if (q.isLoading || !q.data) return <Panel><SkeletonRows rows={4} /></Panel>
  const s = q.data
  const edit = s.canEdit
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Panel title="Proof of payment">
        {!edit && <p className="mb-3 text-[13px] text-dim">Only the Super Admin changes these rules.</p>}
        <div className="grid gap-4">
          <Field label="Which payments need a proof file" hint="A screenshot of the UPI or bank app, a photo of the cheque or receipt, or a statement PDF. Payments partners report from their portal always need it, cash aside.">
            <Select value={s.proofFor} disabled={!edit} onChange={(e) => save.mutate({ proofFor: e.target.value })}>
              <option value="non_cash">Every payment except cash</option>
              <option value="all">Every payment, cash too</option>
              <option value="none">None (proof is optional)</option>
            </Select>
          </Field>
          <Switch
            checked={s.refuseWithoutProof}
            disabled={!edit || s.proofFor === 'none'}
            onChange={(v) => save.mutate({ refuseWithoutProof: v })}
            label="Refuse a payment without its proof"
            hint="Off: it is saved and flagged “Proof missing” for Finance. On: it cannot be saved until a file is attached."
          />
        </div>
      </Panel>
      <Panel title="Razorpay">
        <p className="mb-3 text-[13px] text-dim">With your company’s own Razorpay API keys, a payment id (pay_…) typed as a reference is looked up: captured for the same amount, it is verified at once; anything else is flagged. Use a key with read access. The secret is stored encrypted and never shown again.</p>
        <div className="grid gap-3">
          <Field label="Key id"><Input value={keyId} disabled={!edit} onChange={(e) => setKeyId(e.target.value.trim())} placeholder="rzp_live_…" /></Field>
          <Field label="Key secret" hint={s.razorpay.secretSet ? 'A secret is saved. Type a new one to replace it.' : undefined}><PasswordInput value={secret} disabled={!edit} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" /></Field>
          {edit && (
            <div className="flex flex-wrap gap-2">
              <Button disabled={!keyId || (!secret && !s.razorpay.secretSet)} loading={save.isPending} onClick={() => save.mutate({ razorpayKeyId: keyId, ...(secret ? { razorpaySecret: secret } : {}) })}>Save keys</Button>
              {s.razorpay.secretSet && <Button variant="ghost" onClick={() => save.mutate({ razorpayKeyId: '' })}>Remove keys</Button>}
            </div>
          )}
          <p className="text-xs text-faint">{s.razorpay.secretSet ? `Looking up payments with ${s.razorpay.keyId}.` : 'Not set: Razorpay payment ids are kept, marked “not looked up”.'}</p>
        </div>
      </Panel>
    </div>
  )
}
