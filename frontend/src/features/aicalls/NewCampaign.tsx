import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FileSpreadsheet, Upload } from 'lucide-react'
import { post } from '@/lib/api'
import { cn, fmtYmd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select, Switch, Textarea } from '@/components/ui/form'
import { Badge, KV, Panel } from '@/components/ui/misc'
import { Sheet } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { xlsxToCsv } from '../billing/xlsx'
import {
  FIELDS,
  LANG_LABEL,
  PURPOSES,
  type Campaign,
  type Details,
  type FieldKey,
  type Lang,
  type Mapping,
  type Preview,
  type Purpose,
  type SheetRow,
} from './types'

const MAX_CSV = 900_000
const FIELD_LABEL: Record<FieldKey, string> = {
  name: 'Name',
  phone: 'Phone number',
  company: 'Company',
  email: 'Email',
  language: 'Language',
  note: 'Note for the call',
  amount: 'Amount due (₹)',
}
const LANG_SHORT = { en: 'English', ta: 'Tamil', hi: 'Hindi' } as const
const rupee = (n: number) => `₹${n.toLocaleString('en-IN')}`

/** File → CSV text: .xlsx is read in the browser; .csv as it is. */
async function fileToCsv(f: File) {
  const n = f.name.toLowerCase()
  if (n.endsWith('.xls')) throw new Error('Old .xls files cannot be read. In Excel use File › Save as › Excel workbook (.xlsx) or CSV, then choose that file.')
  const csv = n.endsWith('.xlsx') ? await xlsxToCsv(f) : await f.text()
  if (csv.length > MAX_CSV) throw new Error('The file is too large. Keep it to 1000 people or fewer; split bigger lists into several campaigns.')
  return csv
}

/** One line of what the CRM knows about the person: what the assistant is told on the call. */
export function DetailFacts({ d, className }: { d: Details; className?: string }) {
  const facts: string[] = []
  if (d.kind === 'lead') {
    facts.push(d.stage)
    if (d.interest) facts.push(d.interest)
    if (d.value) facts.push(rupee(d.value))
    if (d.followUp) facts.push(`follow-up ${fmtYmd(d.followUp)}`)
    if (d.assignee) facts.push(`with ${d.assignee.name}`)
    if (d.location) facts.push(d.location)
  } else {
    if (d.company) facts.push(d.company)
    if (d.outstanding?.total) facts.push(`${rupee(d.outstanding.total)} pending`)
    if (d.lastService)
      facts.push(
        `ticket #${d.lastService.ticketNo}${d.lastService.issueType ? ` ${d.lastService.issueType}` : ''}${d.lastService.completedAt ? ` · done ${d.lastService.completedAt}` : ''}`,
      )
    if (d.owner) facts.push(`with ${d.owner.name}`)
    if (d.address) facts.push(d.address)
  }
  return <span className={cn('block text-xs text-dim', className)}>{facts.join(' · ')}</span>
}

function RowStatus({ r }: { r: SheetRow }) {
  if (r.problem) return <Badge tone="bad">{r.problem}</Badge>
  if (r.optedOut) return <Badge tone="warn">On the do-not-call list</Badge>
  return <Badge tone="ok">Will be called</Badge>
}

/**
 * New campaign: what the calls are for, the list (Excel or CSV), how its columns were read (and fix
 * them), what the CRM knows about each person, and the consent confirmation. Save as a draft or start.
 */
export function NewCampaignSheet({ configured, onClose, onCreated }: { configured: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const qc = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [purpose, setPurpose] = useState<Purpose>('qualify')
  const [language, setLanguage] = useState<Lang>('auto')
  const [instructions, setInstructions] = useState('')
  const [createLeads, setCreateLeads] = useState(true)
  const [csv, setCsv] = useState('')
  const [fileName, setFileName] = useState('')
  const [reading, setReading] = useState(false)
  const [mapping, setMapping] = useState<Partial<Mapping>>({})
  const [preview, setPreview] = useState<Preview | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [consent, setConsent] = useState(false)

  const check = useMutation({
    mutationFn: (v: { csv: string; mapping: Partial<Mapping>; purpose: Purpose }) => post<Preview>('/ai-calls/preview', v),
    onSuccess: (p) => setPreview(p),
    onError: (e) => {
      setPreview(null)
      errMsg(e)
    },
  })
  const recheck = (next: { csv?: string; mapping?: Partial<Mapping>; purpose?: Purpose }) => {
    const v = { csv: next.csv ?? csv, mapping: next.mapping ?? mapping, purpose: next.purpose ?? purpose }
    if (v.csv) check.mutate(v)
  }
  const create = useMutation({
    mutationFn: (start: boolean) =>
      post<Campaign>('/ai-calls/campaigns', {
        name: name.trim(),
        purpose,
        language,
        instructions: instructions.trim(),
        createLeads: purpose === 'qualify' && createLeads,
        csv,
        mapping,
        fileName,
        consent,
        start,
      }),
    onSuccess: (c, start) => {
      toast.success(start ? 'Campaign started: calls go out one at a time in calling hours' : 'Campaign saved as a draft')
      qc.invalidateQueries({ queryKey: ['aicalls'] })
      onClose()
      onCreated(c.id)
    },
    onError: errMsg,
  })

  const choose = async (f: File | undefined) => {
    if (!f) return
    setReading(true)
    try {
      const text = await fileToCsv(f)
      setCsv(text)
      setFileName(f.name)
      setMapping({})
      setShowAll(false)
      if (!name.trim()) setName(f.name.replace(/\.(xlsx|csv)$/i, '').slice(0, 120))
      recheck({ csv: text, mapping: {} })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The file could not be read')
    } finally {
      setReading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const p = preview
  const rows = p ? (showAll ? p.rows : p.rows.slice(0, 50)) : []
  const ready = p?.counts.ready ?? 0
  const canSave = !!p && ready > 0 && consent && name.trim().length >= 2 && !check.isPending
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title="New AI call campaign"
      description="The assistant says it is an AI in its first sentence, calls only in calling hours, and never calls anyone on the do-not-call list."
      className="max-w-3xl"
      footer={
        <>
          <Button variant="secondary" disabled={!canSave} loading={create.isPending && create.variables === false} onClick={() => create.mutate(false)}>
            Save as draft
          </Button>
          <Button
            disabled={!canSave || !configured}
            loading={create.isPending && create.variables === true}
            onClick={() => create.mutate(true)}
            title={configured ? undefined : 'Connect Bolna in Settings first'}
          >
            Save and start calling
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Campaign name" htmlFor="ai-name">
            <Input id="ai-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Expo visitors – May" />
          </Field>
          <Field
            label="Starting language"
            htmlFor="ai-lang"
            hint="The assistant opens in this language and switches to English, Tamil or Hindi as soon as the person does. Nobody has to pick a language."
          >
            <Select id="ai-lang" value={language} onChange={(e) => setLanguage(e.target.value as Lang)}>
              {(Object.keys(LANG_LABEL) as Lang[]).map((l) => (
                <option key={l} value={l}>
                  {LANG_LABEL[l]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <fieldset>
          <legend className="mb-2 text-[13px] font-bold">What are the calls for?</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {PURPOSES.map((o) => (
              <label
                key={o.value}
                className={cn(
                  'flex cursor-pointer gap-3 rounded-xl border border-line bg-surface p-3 hover:bg-hover',
                  purpose === o.value && 'border-accent bg-tint',
                )}
              >
                <input
                  type="radio"
                  name="ai-purpose"
                  className="mt-0.5 accent-[var(--accent)]"
                  checked={purpose === o.value}
                  onChange={() => {
                    setPurpose(o.value)
                    recheck({ purpose: o.value })
                  }}
                />
                <span className="min-w-0">
                  <b className="block text-[13px]">{o.label}</b>
                  <span className="block text-xs text-dim">{o.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {purpose === 'qualify' && (
          <Switch
            checked={createLeads}
            onChange={setCreateLeads}
            label="Add interested people as new leads"
            hint="Only people who are not in the CRM yet and who show real interest on the call."
          />
        )}
        <Field
          label="Instructions for the assistant (optional)"
          htmlFor="ai-instr"
          hint="An offer to mention, what to ask, what not to promise. Prices and dates the assistant may say must be written here."
        >
          <Textarea
            id="ai-instr"
            rows={3}
            maxLength={2000}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="e.g. Mention the free site survey this month. Do not quote prices; say the sales team will send them."
          />
        </Field>

        <Panel
          title="People to call"
          actions={
            <Button size="sm" variant="secondary" loading={reading} onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" /> {csv ? 'Choose another file' : 'Upload Excel or CSV'}
            </Button>
          }
        >
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.csv,text/csv"
            className="hidden"
            aria-label="Excel or CSV file"
            onChange={(e) => choose(e.target.files?.[0])}
          />
          {!csv ? (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-edge px-4 py-8 text-center text-[13px] text-dim hover:bg-hover"
            >
              <FileSpreadsheet className="h-7 w-7 text-faint" />
              <b className="text-fg">Choose an Excel (.xlsx) or CSV file</b>
              <span>
                One person per row with a phone number column; name, company, language, a note and an amount due are used when present. Up to 1000 people.
              </span>
            </button>
          ) : (
            <div className="space-y-4">
              <p className="text-[13px] text-dim">
                <b className="text-fg">{fileName}</b>
                {check.isPending && ' · checking…'}
              </p>
              {p && (
                <>
                  <div>
                    <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Columns</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {FIELDS.map((f) => (
                        <Field key={f} label={FIELD_LABEL[f]} htmlFor={`map-${f}`}>
                          <Select
                            id={`map-${f}`}
                            value={p.mapping[f] || ''}
                            onChange={(e) => {
                              const next = { ...mapping, [f]: e.target.value }
                              setMapping(next)
                              recheck({ mapping: next })
                            }}
                          >
                            <option value="">{f === 'phone' ? 'Pick the column' : 'Not in the file'}</option>
                            {p.headings.filter(Boolean).map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </Select>
                        </Field>
                      ))}
                    </div>
                  </div>
                  <dl className="grid grid-cols-2 gap-4 rounded-xl bg-s2 p-3 sm:grid-cols-4">
                    <KV k="Will be called" v={<b className="text-ok">{ready}</b>} />
                    <KV k="Leads in the CRM" v={String(p.counts.leads)} />
                    <KV k="Customers in the CRM" v={String(p.counts.customers)} />
                    <KV k="Not in the CRM" v={String(p.counts.notInCrm)} />
                    {p.counts.problems > 0 && <KV k="Rows with a problem" v={<span className="text-bad">{p.counts.problems}</span>} />}
                    {p.counts.optedOut > 0 && <KV k="Do-not-call" v={<span className="text-warn">{p.counts.optedOut}</span>} />}
                  </dl>
                  <div className="overflow-x-auto rounded-xl border border-line bg-surface">
                    <table className="w-full min-w-[640px] text-[13px]">
                      <thead className="bg-s2 text-left text-[11px] uppercase tracking-wider text-faint">
                        <tr>
                          <th className="px-3 py-2">Row</th>
                          <th className="px-3 py-2">Person</th>
                          <th className="px-3 py-2">In the CRM</th>
                          <th className="px-3 py-2">Call</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => (
                          <tr key={r.line} className="border-t border-line align-top">
                            <td className="px-3 py-2 text-faint">{r.line}</td>
                            <td className="px-3 py-2">
                              <b className="block">{r.name || r.company || '—'}</b>
                              <span className="block text-xs text-dim">
                                {r.phone || 'no number'}
                                {r.language ? ` · ${LANG_SHORT[r.language]}` : ''}
                                {r.amount != null ? ` · ${rupee(r.amount)}` : ''}
                              </span>
                              {r.note && <span className="block text-xs text-faint">{r.note}</span>}
                            </td>
                            <td className="px-3 py-2">
                              {r.match ? (
                                <>
                                  <span className="flex flex-wrap items-center gap-1.5">
                                    <Badge tone={r.match.kind === 'lead' ? 'accent' : 'info'}>{r.match.kind === 'lead' ? 'Lead' : 'Customer'}</Badge>
                                    <span className="font-bold">{r.match.label}</span>
                                  </span>
                                  {r.details && <DetailFacts d={r.details} className="mt-1" />}
                                </>
                              ) : r.problem ? (
                                <span className="text-faint">—</span>
                              ) : (
                                <span className="text-xs text-dim">New to the CRM</span>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <RowStatus r={r} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {p.rows.length > rows.length && (
                    <Button size="sm" variant="ghost" onClick={() => setShowAll(true)}>
                      Show all {p.rows.length} rows
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
        </Panel>

        <Checkbox
          checked={consent}
          onChange={setConsent}
          label="The people on this list are our customers or enquiries who agreed to be contacted by phone, and I am allowed to have them called by an AI assistant for this purpose."
        />
        {!configured && (
          <p className="text-xs text-warn">
            Bolna is not connected yet, so the campaign can be saved as a draft and started after an administrator connects it in Settings.
          </p>
        )}
      </div>
    </Sheet>
  )
}
