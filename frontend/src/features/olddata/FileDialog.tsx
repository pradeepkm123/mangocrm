import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Loader2, Search, X } from 'lucide-react'
import { ApiError, api, get, post, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Callout, WRAP } from './ui'
import { useReturnFocus } from './hooks'
import { extOf, groupOf, isStale, parseRupees, refreshOld, useKey, useOldMeta } from './util'
import type { HandledFile, HandledUpload, LinkPick } from './types'

/**
 * File a paper in the archive: the date, the party, the amount and the reference are typed by a person from the paper itself. Nothing is read
 * from the file (no OCR, no guessing), and what is typed is what the archive is searched by. Filing again replaces the details.
 */

type LinkType = 'none' | 'customer' | 'vendor'
type Hit = { id: string; name: string; company?: string; phone?: string }
const pickOf = (h: Hit): LinkPick => ({ id: h.id, name: h.company || h.name, detail: [h.company ? h.name : '', h.phone].filter(Boolean).join(' · ') })

/** Search the company's customers or vendors to link a paper to one. Only what the person's own permissions let them search is offered. */
function LinkPicker({ type, value, onChange, invalid }: { type: 'customer' | 'vendor'; value: LinkPick | null; onChange: (v: LinkPick | null) => void; invalid?: boolean }) {
  const key = useKey()
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  const hits = useQuery({
    queryKey: key('link', type, dq),
    queryFn: async () => (type === 'customer' ? await get<Hit[]>(`/customers/pick${qs({ q: dq })}`) : (await api<{ data: Hit[] }>(`/billing/vendors${qs({ q: dq, limit: 8 })}`)).data),
    enabled: dq.length > 0,
    retry: false,
  })
  const noun = type === 'customer' ? 'customer' : 'vendor'
  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <b className={cn('block text-[13.5px]', WRAP)}>{value.name}</b>
          {value.detail && <span className={cn('block text-xs text-dim', WRAP)}>{value.detail}</span>}
        </div>
        <button type="button" onClick={() => onChange(null)} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-dim hover:bg-hover hover:text-fg" aria-label={`Unlink the ${noun}`}>
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
    )
  }
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-dim" aria-hidden />
        <Input aria-label={`Search for the ${noun}`} value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search the ${noun} by name or phone…`} className="pl-9" aria-invalid={invalid} />
      </div>
      {dq && (
        <div className="mt-1 max-h-48 overflow-y-auto rounded-xl border border-line bg-surface p-1">
          {hits.isFetching && !hits.data && <p className="px-3 py-2 text-xs text-dim">Searching…</p>}
          {hits.isError && <p role="alert" className="px-3 py-2 text-xs font-semibold text-bad">{(hits.error as Error).message}</p>}
          {hits.data?.length === 0 && <p className="px-3 py-2 text-xs text-dim">No {noun} found. You can still type the name as the party.</p>}
          {hits.data?.map((h) => (
            <button key={h.id} type="button" onClick={() => onChange(pickOf(h))} className="block min-h-10 w-full rounded-lg px-3 py-2 text-left hover:bg-hover">
              <b className={cn('block text-[13px]', WRAP)}>{h.company || h.name}</b>
              <span className={cn('block text-xs text-dim', WRAP)}>{[h.company ? h.name : '', h.phone].filter(Boolean).join(' · ')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** The name of the customer or vendor a paper was already linked to, when the person's permissions let them read it. */
function useLinkedName(file: HandledFile) {
  const key = useKey()
  const f = file.filed
  const type: 'customer' | 'vendor' | null = f?.customerId ? 'customer' : f?.vendorId ? 'vendor' : null
  const id = f?.customerId || f?.vendorId || ''
  const q = useQuery({
    queryKey: key('linked', type, id),
    queryFn: () => get<Hit>(type === 'customer' ? `/customers/${id}` : `/billing/vendors/${id}`),
    enabled: Boolean(type),
    retry: false,
  })
  return { type, id, hit: q.data, loading: Boolean(type) && q.isLoading, failed: q.isError }
}

export function FileDialog({ upload, file, onClose, onSaved }: { upload: HandledUpload; file: HandledFile; onClose: () => void; onSaved: (u: HandledUpload) => void }) {
  useReturnFocus()
  const can = useCan()
  const qc = useQueryClient()
  const meta = useOldMeta().data
  const was = file.filed
  const linked = useLinkedName(file)
  const [docDate, setDocDate] = useState(was?.docDate || '')
  const [party, setParty] = useState(was ? was.partyName || '' : upload.partyName || '')
  const [linkType, setLinkType] = useState<LinkType>(linked.type || 'none')
  const [link, setLink] = useState<LinkPick | null>(null)
  // A link made before is kept until the person changes it: its id is sent with the filing, its name is shown when it could be read.
  const [keepOld, setKeepOld] = useState(Boolean(linked.type))
  const [amount, setAmount] = useState(was?.amount === null || was?.amount === undefined ? '' : paiseToInput(was.amount))
  const [reference, setReference] = useState(was?.reference || '')
  const [note, setNote] = useState(was?.note || '')
  const [local, setLocal] = useState<Record<string, string>>({})
  const [server, setServer] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState('')
  const sent = useRef(false)
  const err = (k: string) => local[k] || server[k]

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => post<HandledUpload>(`/old-data/${upload.id}/files/${file.id}/file`, body),
    onSuccess: (u) => {
      toast.success(was ? 'The details were changed' : 'The paper was filed')
      onSaved(u)
    },
    onError: (e) => {
      if (isStale(e)) refreshOld(qc)
      setServer(e instanceof ApiError ? e.fieldErrors() : {})
      setProblem((e as Error).message || 'The paper was not filed.')
    },
  })

  const submit = () => {
    if (sent.current) return
    const bad: Record<string, string> = {}
    const money = parseRupees(amount)
    if (!money.ok) bad.amount = money.error
    const linkId = linkType === 'none' ? '' : link?.id || (keepOld && linkType === linked.type ? linked.id : '')
    const has = docDate || party.trim() || linkId || (money.ok && money.text) || reference.trim()
    setServer({})
    setProblem('')
    if (!has && money.ok) bad.docDate = 'Fill in at least the date, the party, the amount or the reference, so the paper can be found again'
    setLocal(bad)
    if (Object.keys(bad).length || !money.ok) return
    const body: Record<string, unknown> = {
      ...(docDate ? { docDate } : {}),
      ...(party.trim() ? { partyName: party.trim() } : {}),
      ...(linkId ? { [linkType === 'customer' ? 'customerId' : 'vendorId']: linkId } : {}),
      ...(money.text ? { amount: money.text } : {}),
      ...(reference.trim() ? { reference: reference.trim() } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    }
    sent.current = true
    save.mutateAsync(body).catch(() => undefined).finally(() => { sent.current = false })
  }

  const canLink = { customer: can('customers.view'), vendor: can('vendors.view') }
  const group = groupOf(meta, file.ext || extOf(file.name)) || 'File'

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-xl"
      title={was ? 'Change the filing details' : 'File this paper'}
      description={`The archive is searched by what you type here. Type it from the paper: nothing is read from the ${group === 'Picture' ? 'picture' : 'file'}.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="od-file-form" type="submit" className={cn(save.isPending && 'opacity-80')} aria-busy={save.isPending}>
            {save.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {was ? 'Save the details' : 'File it'}
          </Button>
        </>
      }
    >
      <form id="od-file-form" noValidate className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <p className={cn('rounded-xl bg-s2 px-3 py-2 text-xs text-dim', WRAP)}>
          File: <b className="text-fg">{file.name}</b>
          {upload.partyName ? <> · The sender wrote the party as <b className="text-fg">{upload.partyName}</b></> : null}
          {upload.period ? <> · period <b className="text-fg">{upload.period}</b></> : null}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date on the paper" error={err('docDate')}>
            <Input type="date" value={docDate} onChange={(e) => { setDocDate(e.target.value); setLocal((l) => ({ ...l, docDate: '' })) }} autoFocus />
          </Field>
          <Field label="Amount (₹)" error={err('amount')} hint="In rupees, with a point: 1500 or 12.50. A comma is not a decimal point.">
            <Input inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); setLocal((l) => ({ ...l, amount: '' })) }} placeholder="e.g. 15000.50" />
          </Field>
        </div>
        <Field label="Party" error={err('partyName')} hint="Whose paper it is, as written on it.">
          <Input value={party} maxLength={meta?.limits.partyName} onChange={(e) => setParty(e.target.value)} />
        </Field>
        <div>
          <span className="mb-1.5 block text-xs font-bold text-dim" id="od-link-l">Link it to a customer or vendor (optional)</span>
          <Segmented<LinkType>
            label="Link it to"
            value={linkType}
            onChange={(t) => { setLinkType(t); setLink(null); setKeepOld(t === linked.type) }}
            options={[
              { value: 'none', label: 'Nobody' },
              { value: 'customer', label: 'A customer', disabled: !canLink.customer },
              { value: 'vendor', label: 'A vendor', disabled: !canLink.vendor },
            ]}
          />
          {linkType !== 'none' && (
            <div className="mt-2">
              {linkType === linked.type && keepOld && !link ? (
                <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
                  <b className={cn('min-w-0 flex-1 text-[13.5px]', WRAP)}>{linked.hit ? linked.hit.company || linked.hit.name : linked.loading ? 'Loading…' : `The ${linkType} it is linked to`}</b>
                  <button type="button" onClick={() => setKeepOld(false)} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-dim hover:bg-hover hover:text-fg" aria-label={`Unlink the ${linkType}`}>
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              ) : (
                <LinkPicker type={linkType} value={link} onChange={setLink} invalid={Boolean(err('customerId') || err('vendorId'))} />
              )}
              {(err('customerId') || err('vendorId')) && <p role="alert" className="mt-1 text-xs font-semibold text-bad">{err('customerId') || err('vendorId')}</p>}
            </div>
          )}
        </div>
        <Field label="Reference" error={err('reference')} hint="Invoice, receipt, voucher or cheque number.">
          <Input value={reference} maxLength={meta?.limits.reference} onChange={(e) => setReference(e.target.value)} />
        </Field>
        <Field label="Note (optional)" error={err('note')}>
          <Textarea rows={2} value={note} maxLength={meta?.limits.note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {problem && <Callout tone="bad" role="alert" title="Not filed">{problem}</Callout>}
      </form>
    </Dialog>
  )
}

/** Integer paise as the text a person typed it in: "15000.50". Exact, from the integer. */
function paiseToInput(paise: number) {
  const n = Math.abs(Math.trunc(paise))
  const rest = n % 100
  return `${(n - rest) / 100}.${String(rest).padStart(2, '0')}`
}
