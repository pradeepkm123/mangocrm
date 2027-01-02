import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, ArrowLeft, ChevronRight, Factory, IndianRupee, MapPin, Pencil, Phone, Plus, Trash2, Truck, Wrench } from 'lucide-react'
import { del, get, patch, post } from '@/lib/api'
import { useCan } from '@/store/auth'
import type { FileRef, Payment } from '@/lib/types'
import { fmtDate, fmtDateTime, fmtYmd, inr, toRupees, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Avatar, Badge, ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import { FileList, PhotoPicker, VoiceRecorder } from '@/components/media'
import { errMsg } from '../shared'
import { CASE_COLOR, PayPartnerDialog, type CaseRow } from './WarrantyPage'
import { KIND_OPTIONS, VendorPicker } from './WarrantyForm'
import { EngineerSelect } from './EngineerPick'
import { MATERIAL_LABEL, materialOf, WORK_LABEL, type WorkStatus } from './warranty'
import { caseLabel, kindLabel, PAY_MODES } from './ops'
import { ReceivedInto } from './AccountPick'
import { BranchChip } from '../settings/Branches'
import type { VendorCover } from '../partners/trade'

/** Whether the vendor we bought the unit from still covers it: if so, it can go back to that vendor. */
function VendorCoverText({ w }: { w: VendorCover }) {
  const who = w.vendor ? ` (${w.vendor})` : ''
  if (w.state === 'none') return <span className="text-dim">None set{who}</span>
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge tone={w.state === 'covered' || w.coveredWhenRaised ? 'ok' : 'neutral'}>{w.state === 'covered' ? `Until ${fmtDate(w.endsAt!)}` : `Ended ${fmtDate(w.endsAt!)}`}</Badge>
      <span className="text-dim">{w.state === 'ended' && w.coveredWhenRaised ? `covered when the case was opened${who}` : who.trim()}</span>
    </span>
  )
}

type Leg = 'from_customer' | 'to_partner' | 'from_partner' | 'to_customer'
const LEG: Record<Leg, string> = { from_customer: 'Received from customer', to_partner: 'Sent to vendor', from_partner: 'Back from vendor', to_customer: 'Sent to customer' }
type Transport = { id: string; leg: Leg; date: string; mode: 'courier' | 'hand'; courier?: string; docket?: string; vehicle?: string; person?: string; note?: string; photo?: FileRef | null; byName?: string; editedByName?: string; editedAt?: string }
/** With "also move the case": the status each movement leads to. */
const LEG_MOVE: Partial<Record<Leg, string>> = { to_partner: 'With partner', from_partner: 'Back from partner', to_customer: 'Delivered' }
const VENDOR_LEGS: Leg[] = ['to_partner', 'from_partner']
type MaterialAt = 'with_us' | 'with_customer' | 'with_partner'
const MATERIAL_AT: Record<MaterialAt, string> = { with_us: 'material with us', with_customer: 'material returned to customer', with_partner: 'material with the W&S vendor' }
type CaseDetail = CaseRow & {
  problem?: string
  accessories?: string
  purchaseDate?: string
  backOn?: string
  deliveredOn?: string
  partnerCharge: number
  closeNote?: string
  cancelReason?: string
  materialAt?: MaterialAt
  closedOn?: string
  transport: Transport[]
  history: { text?: string; from?: string; to?: string; byName?: string; at: string }[]
  photos: FileRef[]
  voices: FileRef[]
  payments: Payment[]
  partnerPayments: { id: string; amount: number; mode: string; reference?: string; paidOn: string; byName?: string; note?: string; accountId?: { name: string } | null }[]
  money: { customerCharge: number; received: number; customerDue: number; partnerCharge: number; partnerPaid: number; partnerDue: number }
  /** The vendor's warranty on the unit, when it was bought on a purchase order (null otherwise). */
  vendorWarranty?: VendorCover | null
  next: string[]
  can: { edit: boolean; engineer: boolean; creator: boolean; delete: boolean; pay: boolean; convert: boolean; note: boolean; media: boolean; removeMedia: boolean }
}
const DATED = ['With partner', 'Back from partner', 'Delivered']
const ENDS = ['Closed', 'Cancelled']

export default function WarrantyDetail() {
  const { id = '' } = useParams()
  const can = useCan()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [dialog, setDialog] = useState<null | 'edit' | 'pay' | 'partner' | { status: string } | { leg: Transport } | { newLeg: Leg }>(null)
  const [note, setNote] = useState('')
  const { data: c, error, refetch } = useQuery({ queryKey: ['warranty', 'case', id], queryFn: () => get<CaseDetail>(`/warranty/cases/${id}`) })
  const refresh = () => qc.invalidateQueries({ queryKey: ['warranty'] })
  const act = <B,>(fn: (b: B) => Promise<unknown>, msg: string) => ({ mutationFn: fn, onSuccess: () => { toast.success(msg); refresh() }, onError: errMsg })
  const addNote = useMutation(act(() => post(`/warranty/cases/${id}/notes`, { text: note.trim() }), 'Note added'))
  const photos = useMutation(act((ids: string[]) => post(`/warranty/cases/${id}/photos`, { fileIds: ids }), 'Photo added'))
  const voice = useMutation(act((ids: string[]) => post(`/warranty/cases/${id}/voice`, { fileIds: ids }), 'Voice note added'))
  const removePhoto = useMutation(act((fid: string) => del(`/warranty/cases/${id}/photos/${fid}`), 'Photo removed'))
  const removeVoice = useMutation(act((fid: string) => del(`/warranty/cases/${id}/voice/${fid}`), 'Voice note removed'))
  const removeLeg = useMutation(act((tid: string) => del(`/warranty/cases/${id}/transport/${tid}`), 'Entry removed'))
  const work = useMutation({
    mutationFn: (w: WorkStatus) => patch<CaseDetail>(`/warranty/cases/${id}`, { workStatus: w }),
    onSuccess: (r) => { toast.success(`Work: ${WORK_LABEL[r.workStatus || 'not_started']}${r.status !== c?.status ? ` · case is now ${caseLabel(r.status)}` : ''}`); refresh() },
    onError: errMsg,
  })
  const convert = useMutation({ mutationFn: () => post<{ service: { id: string; ticketNo: number } }>(`/warranty/cases/${id}/convert`), onSuccess: (r) => { toast.success(`Converted to service visit #${r.service.ticketNo}`); refresh() }, onError: errMsg })
  const remove = useMutation({ mutationFn: () => del(`/warranty/cases/${id}`), onSuccess: () => { toast.success('Case deleted'); refresh(); navigate('/warranty') }, onError: errMsg })

  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (!c) return <SkeletonRows rows={8} />
  const closed = ['Closed', 'Cancelled', 'Converted'].includes(c.status)
  const moves = c.next.filter((s) => !ENDS.includes(s))
  const address = [c.customerId?.address, c.customerId?.city].filter(Boolean).join(', ')
  const tickets = [c.serviceId, c.convertedServiceId].filter((t, i, all): t is NonNullable<typeof t> => !!t && all.findIndex((x) => x?.id === t.id) === i)
  const vendorLegs = c.handling === 'offsite' && !!c.partnerId
  const askRemove = async (what: string, run: () => void) => (await confirm({ title: `Remove this ${what}?`, body: 'It is taken off the case and the removal is recorded in the history.', confirm: 'Remove', danger: true })).ok && run()
  return (
    <div className="page-in">
      <Link to="/warranty" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent"><ArrowLeft className="h-4 w-4" /> Warranty &amp; Service</Link>
      <div className="mb-5 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="kick">Warranty &amp; Service</div>
          <h1 className="text-[26px] font-extrabold leading-tight tracking-tight">{c.item}{c.qty > 1 ? ` × ${c.qty}` : ''} · {c.customerId?.name}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Badge tone="accent">W&amp;S #{c.caseNo}</Badge>
            <Badge color={CASE_COLOR[c.status]}>{caseLabel(c.status)}</Badge>
            <BranchChip id={c.branchId} />
            <Badge>{kindLabel(c.kind)}</Badge>
            {c.overdue && <Badge tone="bad"><AlertTriangle className="h-3 w-3" /> Overdue with vendor since {fmtYmd(c.expectedBackOn)}</Badge>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {c.can.edit && !closed && <Button variant="secondary" onClick={() => setDialog('edit')}><Pencil className="h-4 w-4" /> Edit</Button>}
          {c.can.convert && <Button variant="secondary" loading={convert.isPending} onClick={async () => (await confirm({ title: 'Convert to a service visit?', body: 'A service ticket is created for the engineer to visit the customer, and this case ends as “Converted”. It cannot be converted again.', confirm: 'Convert' })).ok && convert.mutate()}><Wrench className="h-4 w-4" /> Convert to service visit</Button>}
          {c.can.delete && <Button variant="ghost" aria-label="Delete case" loading={remove.isPending} onClick={async () => (await confirm({ title: `Delete case #${c.caseNo}?`, body: 'Cases with payments cannot be deleted — cancel them instead.', confirm: 'Delete', danger: true })).ok && remove.mutate()}><Trash2 className="h-4 w-4" /></Button>}
        </div>
      </div>

      {c.status === 'Converted' && c.convertedServiceId && (
        <div className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-panel bg-info-d px-5 py-3 text-[13.5px] font-semibold text-info">
          <Wrench className="h-4 w-4" /> Converted to a service visit ·
          {c.convertedServiceId.open === false
            ? <span title="Your login cannot open this ticket" className="font-extrabold">ticket #{c.convertedServiceId.ticketNo}</span>
            : <Link to={`/services/${c.convertedServiceId.id}`} className="font-extrabold underline-offset-2 hover:underline">open ticket #{c.convertedServiceId.ticketNo} ›</Link>}
          {c.job && <span className="font-normal">({c.job.state})</span>}
        </div>
      )}
      {c.finalNote && <div className="mb-4 rounded-panel bg-s2 px-5 py-3 text-[13.5px] font-semibold text-dim">{c.finalNote}{c.closedOn ? ` · ${fmtYmd(c.closedOn)}` : ''}</div>}

      {c.next.length > 0 && (
        <Panel className="mb-4">
          <p className="mb-2 text-xs font-bold text-dim">Next step</p>
          <div className="flex flex-wrap gap-2">
            {moves.map((to) => <Button key={to} onClick={() => setDialog({ status: to })}>{caseLabel(to)}</Button>)}
            {c.next.includes('Closed') && <Button variant="secondary" onClick={() => setDialog({ status: 'Closed' })}>Close case</Button>}
            {c.next.includes('Cancelled') && <Button variant="secondary" onClick={() => setDialog({ status: 'Cancelled' })}>Cancel case</Button>}
          </div>
        </Panel>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="Product">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <KV k="Type" v={kindLabel(c.kind)} />
              <KV k="Received on" v={fmtYmd(c.receivedOn)} />
              <KV k="Brand / model" v={[c.brand, c.model].filter(Boolean).join(' ')} />
              <KV k="Serial no." v={c.serial} />
              <KV k="Purchased" v={c.purchaseDate ? fmtYmd(c.purchaseDate) : null} />
              {c.vendorWarranty && <KV k="Vendor's warranty" v={<VendorCoverText w={c.vendorWarranty} />} />}
              <KV k="Accessories" v={c.accessories} />
              <div className="col-span-2 sm:col-span-3"><KV k="Note for the customer" v={c.customerNote && <span className="whitespace-pre-wrap">{c.customerNote}</span>} /></div>
            </dl>
          </Panel>
          <Panel title={`From the engineer · ${c.createdBy?.name || '—'} · ${fmtDateTime(c.createdAt)}`}>
            {c.problem ? <p className="whitespace-pre-wrap text-[13.5px]">{c.problem}</p> : <p className="text-[13px] text-faint">No problem note.</p>}
            <div className="mt-3 flex flex-wrap items-start gap-2">
              <FileList files={c.photos} onRemove={c.can.removeMedia ? (f) => askRemove('photo', () => removePhoto.mutate(f.id)) : undefined} />
              {c.can.media && c.photos.length < 16 && <PhotoPicker value={[]} onChange={(f) => f.length && photos.mutate(f.map((x) => x.id))} purpose="warranty.photo" max={Math.min(8, 16 - c.photos.length)} label="Add photo" />}
            </div>
            {!c.photos.length && !c.can.media && <p className="mt-2 text-[13px] text-faint">No photos.</p>}
            {c.voices.length > 0 && (
              <ul className="mt-3 space-y-2">
                {c.voices.map((f, i) => (
                  <li key={f.id} className="flex items-center gap-2">
                    <audio controls preload="none" src={f.url} className="h-10 min-w-0 flex-1" aria-label={`Voice note ${i + 1}`} />
                    {c.can.removeMedia && <Button size="icon" variant="ghost" aria-label={`Remove voice note ${i + 1}`} onClick={() => askRemove('voice note', () => removeVoice.mutate(f.id))}><Trash2 className="h-4 w-4" /></Button>}
                  </li>
                ))}
              </ul>
            )}
            {c.can.media && c.voices.length < 10 && <div className="mt-3"><VoiceRecorder purpose="warranty.voice" label="Add voice" onRecorded={(f) => voice.mutate([f.id])} /></div>}
          </Panel>
          <Panel title="How is it handled?" actions={c.can.edit && !closed && <Button size="sm" variant="secondary" onClick={() => setDialog('edit')}><Pencil className="h-4 w-4" /> Change</Button>}>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <KV k="Handled" v={c.handling === 'offsite' ? 'Off site · W&S vendor' : c.handling === 'onsite' ? 'On site · our engineer' : 'Not decided'} />
              {c.handling === 'onsite' && <KV k="Service engineer" v={c.engineerId?.name} />}
              {c.job && <KV k="Service visit" v={c.job.open === false ? `#${c.job.ticketNo} · ${c.job.state}` : <Link className="text-accent" to={`/services/${c.job.id}`}>#{c.job.ticketNo} · {c.job.state}</Link>} />}
              {c.handling === 'offsite' && <><KV k="W&S vendor" v={c.partnerId?.name} /><KV k="Docket / RMA" v={c.docketNo} /><KV k="Sent on" v={c.sentOn ? fmtYmd(c.sentOn) : null} /><KV k="Expected back" v={c.expectedBackOn ? fmtYmd(c.expectedBackOn) : null} /><KV k="Back on" v={c.backOn ? fmtYmd(c.backOn) : null} /></>}
              <KV k="Delivered on" v={c.deliveredOn ? fmtYmd(c.deliveredOn) : null} />
            </dl>
            {c.handling === 'onsite' && (
              <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line pt-3">
                <span className="text-xs font-bold text-dim">Work</span>
                {c.can.edit && !closed ? (
                  <Segmented<WorkStatus>
                    label="Work"
                    value={c.workStatus || 'not_started'}
                    onChange={(w) => work.mutate(w)}
                    options={(Object.keys(WORK_LABEL) as WorkStatus[]).map((w) => ({ value: w, label: WORK_LABEL[w], disabled: work.isPending || (w !== 'not_started' && !c.engineerId) }))}
                  />
                ) : (
                  <Badge>{WORK_LABEL[c.workStatus || 'not_started']}</Badge>
                )}
                <span className="text-xs text-faint">{!c.engineerId ? 'Choose the engineer first.' : 'Started moves the case to In progress; Done makes it ready for the customer.'}</span>
              </div>
            )}
            {c.handling === 'offsite' && c.partnerId && (
              <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line pt-3">
                <span className="text-xs font-bold text-dim">Material</span>
                {c.can.edit && !closed ? (
                  <Segmented
                    label="Material"
                    value={materialOf(c)}
                    onChange={(m) => setDialog({ status: m === 'with_vendor' ? 'With partner' : 'Back from partner' })}
                    options={[
                      { value: 'not_sent', label: MATERIAL_LABEL.not_sent, disabled: true },
                      { value: 'with_vendor', label: MATERIAL_LABEL.with_vendor, disabled: !c.next.includes('With partner') },
                      { value: 'returned', label: MATERIAL_LABEL.returned, disabled: !c.next.includes('Back from partner') },
                    ]}
                  />
                ) : (
                  <Badge>{MATERIAL_LABEL[materialOf(c)]}</Badge>
                )}
              </div>
            )}
          </Panel>
          <Panel title="Transport">
            {c.can.edit && c.status !== 'Cancelled' && (
              <div className="mb-3 flex flex-wrap gap-2">
                {(Object.keys(LEG) as Leg[]).filter((l) => vendorLegs || !VENDOR_LEGS.includes(l)).map((l) => (
                  <Button key={l} size="sm" variant="secondary" onClick={() => setDialog({ newLeg: l })}><Plus className="h-4 w-4" /> {LEG[l]}</Button>
                ))}
              </div>
            )}
            {!c.transport.length ? <p className="text-[13px] text-faint">No movements recorded yet.{!vendorLegs ? ' Vendor movements appear when the case is handled off site by a W&S vendor.' : ''}</p> : (
              <ul className="space-y-2 text-[13px]">
                {c.transport.map((t) => (
                  <li key={t.id} className="flex items-start gap-3 rounded-2xl border border-line p-3">
                    <div className="min-w-0 flex-1">
                      <p><b>{LEG[t.leg]}</b> <span className="text-dim">· {t.mode === 'hand' ? 'by hand' : 'by transport'}</span></p>
                      <p className="text-xs text-dim">{t.mode === 'hand' ? `Given / taken by: ${t.person || '—'}` : [t.courier && `Transport: ${t.courier}`, t.docket && `Tracking / LR no.: ${t.docket}`, t.vehicle && `Vehicle: ${t.vehicle}`].filter(Boolean).join(' · ') || 'Transport'}</p>
                      {t.note && <p className="mt-0.5 text-xs">{t.note}</p>}
                      <p className="mt-0.5 text-[11px] text-faint">{fmtYmd(t.date)}{t.byName ? ` · by ${t.byName}` : ''}{t.editedAt ? ` · edited by ${t.editedByName} ${fmtDateTime(t.editedAt)}` : ''}</p>
                    </div>
                    {t.photo && <a href={t.photo.url} target="_blank" rel="noreferrer" className="shrink-0"><img src={t.photo.url} alt={`Photo: ${LEG[t.leg]}`} loading="lazy" className="h-14 w-14 rounded-xl border border-line object-cover" /></a>}
                    {c.can.edit && c.status !== 'Cancelled' && <Button size="sm" variant="ghost" aria-label={`Edit ${LEG[t.leg]} entry`} onClick={() => setDialog({ leg: t })}><Pencil className="h-4 w-4" /> Edit</Button>}
                    {c.can.edit && <Button size="icon" variant="ghost" aria-label={`Remove ${LEG[t.leg]} entry`} onClick={async () => (await confirm({ title: 'Remove this entry?', confirm: 'Remove', danger: true })).ok && removeLeg.mutate(t.id)}><Trash2 className="h-4 w-4" /></Button>}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
        <div className="space-y-4">
          {c.customerId && (
            <Panel>
              <div className="flex items-start gap-3">
                <Avatar name={c.customerId.name} />
                <div className="min-w-0 flex-1">
                  {can('customers.view')
                    ? <Link to={`/customers/${c.customerId.id}`} className="block truncate text-[14.5px] font-extrabold hover:text-accent">{c.customerId.name}</Link>
                    : <b className="block truncate text-[14.5px] font-extrabold">{c.customerId.name}</b>}
                  {c.customerId.phone && <a href={`tel:${c.customerId.phone}`} className="mt-0.5 flex items-center gap-1.5 text-[13px] text-dim hover:text-accent"><Phone className="h-3.5 w-3.5" />{c.customerId.phone}</a>}
                  {address && <p className="mt-0.5 flex items-start gap-1.5 text-[13px] text-dim"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span className="line-clamp-2">{address}</span></p>}
                </div>
              </div>
              {tickets.map((t) => {
                const label = <span>Ticket #{t.ticketNo}{t.id === c.convertedServiceId?.id ? ' · service visit' : ''}</span>
                const box = 'mt-3 flex items-center justify-between gap-2 rounded-xl bg-s2 px-3 py-2 text-[13px] font-bold'
                return t.open === false
                  ? <div key={t.id} className={box} title="Your login cannot open this ticket">{label}</div>
                  : <Link key={t.id} to={`/services/${t.id}`} className={`${box} hover:bg-hover`}>{label}<ChevronRight className="h-4 w-4 text-faint" /></Link>
              })}
            </Panel>
          )}
          <Panel title="Money">
            <dl className="grid grid-cols-2 gap-2">
              {([
                ['Charge to customer', c.chargeType === 'paid' ? inr(c.money.customerCharge) : 'Free', null],
                ['Received', inr(c.money.received), c.money.customerDue > 0 ? `${inr(c.money.customerDue)} due` : null],
                ['Vendor charges', inr(c.money.partnerCharge), null],
                ['Paid to vendor', inr(c.money.partnerPaid), c.money.partnerDue > 0 ? `${inr(c.money.partnerDue)} to pay` : null],
              ] as const).map(([k, v, sub]) => (
                <div key={k} className="rounded-xl border border-line px-3 py-2">
                  <dt className="text-[10.5px] font-bold uppercase tracking-wider text-faint">{k}</dt>
                  <dd className="text-[15px] font-extrabold tabular-nums">{v}</dd>
                  {sub && <dd className="text-[11px] font-bold text-bad">{sub}</dd>}
                </div>
              ))}
            </dl>
            {(!!c.payments.length || !!c.partnerPayments.length) && (
              <ul className="mt-3 space-y-1.5 border-t border-line pt-3 text-xs">
                {c.payments.map((p) => <li key={p.id} className="flex justify-between"><span className="text-dim">From customer · {p.mode} · {fmtDateTime(p.receivedAt)}</span><b className="tabular-nums text-ok">+{inr(p.amount)}</b></li>)}
                {c.partnerPayments.map((p) => <li key={p.id} className="flex justify-between gap-2"><span className="min-w-0 truncate text-dim">To vendor · {p.mode === 'Cash' ? 'Cash' : 'Bank'}{p.accountId ? ` · ${p.accountId.name}` : ''} · {fmtYmd(p.paidOn)}{p.note ? ` · ${p.note}` : ''}</span><b className="shrink-0 tabular-nums">−{inr(p.amount)}</b></li>)}
              </ul>
            )}
            {c.can.pay && (
              <div className="mt-3 flex flex-wrap gap-2">
                {c.chargeType === 'paid' && c.money.customerDue > 0 && c.status !== 'Cancelled' && <Button size="sm" onClick={() => setDialog('pay')}><IndianRupee className="h-4 w-4" /> Received from customer</Button>}
                {c.partnerId && c.status !== 'Cancelled' && <Button size="sm" variant="secondary" onClick={() => setDialog('partner')}><Factory className="h-4 w-4" /> Pay vendor</Button>}
              </div>
            )}
          </Panel>
          <Panel title="History">
            {c.can.note && (
              <div className="mb-4 flex gap-2">
                <Field className="flex-1"><Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note…" className="min-h-12" aria-label="Note" maxLength={1000} /></Field>
                <Button className="self-end" disabled={!note.trim()} loading={addNote.isPending} onClick={() => addNote.mutate(undefined, { onSuccess: () => setNote('') })}>Add</Button>
              </div>
            )}
            <ol className="relative space-y-3 border-l-2 border-line pl-4">
              {[...c.history].reverse().map((h, i) => (
                <li key={i} className="text-[13px]">
                  <span className="absolute -left-[7px] mt-1 h-3 w-3 rounded-full border-2 border-surface" style={{ background: (h.to && CASE_COLOR[h.to]) || 'var(--border)' }} />
                  {h.to && <b>{h.from ? `${caseLabel(h.from)} → ${caseLabel(h.to)}` : caseLabel(h.to)}</b>}
                  {h.text && <p className={h.to ? 'text-dim' : ''}>{h.text}</p>}
                  <p className="text-xs text-faint">{h.byName} · {fmtDateTime(h.at)}</p>
                </li>
              ))}
            </ol>
          </Panel>
        </div>
      </div>

      {dialog === 'edit' && <EditDialog c={c} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && 'newLeg' in dialog && <TransportDialog c={c} leg={dialog.newLeg} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && 'leg' in dialog && <TransportDialog c={c} entry={dialog.leg} onClose={() => setDialog(null)} />}
      {dialog === 'pay' && <CustomerPayDialog c={c} onClose={() => setDialog(null)} />}
      {dialog === 'partner' && c.partnerId && <PayPartnerDialog partnerId={c.partnerId.id} partnerName={c.partnerId.name} caseId={c.id} caseTitle={`W&S #${c.caseNo} · ${c.item}`} due={c.money.partnerDue} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && 'status' in dialog && <StatusDialog c={c} to={dialog.status} onClose={() => setDialog(null)} />}
    </div>
  )
}

function useCaseMutation<B>(fn: (b: B) => Promise<unknown>, msg: string, onDone: () => void) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => { toast.success(msg); qc.invalidateQueries({ queryKey: ['warranty'] }); onDone() }, onError: errMsg })
}

/** Status change. Close and Cancel need a reason and where the material is; Close confirms money still due. */
function StatusDialog({ c, to, onClose }: { c: CaseDetail; to: string; onClose: () => void }) {
  const end = ENDS.includes(to)
  const [date, setDate] = useState(ymd())
  const [note, setNote] = useState('')
  const [at, setAt] = useState<MaterialAt | ''>(c.status === 'Delivered' ? 'with_customer' : c.status === 'With partner' && c.partnerId ? 'with_partner' : '')
  const due = to === 'Closed' ? c.money.customerDue : 0
  const [dueOk, setDueOk] = useState(false)
  const m = useCaseMutation(
    () => post(`/warranty/cases/${c.id}/status`, { status: to, note: note.trim() || undefined, date: DATED.includes(to) ? date : undefined, materialAt: end && at ? at : undefined, confirmDue: due > 0 ? dueOk : undefined }),
    to === 'Closed' ? 'Case closed' : to === 'Cancelled' ? 'Case cancelled' : `Case is now ${caseLabel(to)}`,
    onClose,
  )
  const blocked = end && (!note.trim() || !at || (due > 0 && !dueOk))
  const hint = to === 'With partner' ? (c.partnerId ? `Sending to ${c.partnerId.name}. The expected return date follows the vendor’s turnaround.` : 'Choose the W&S vendor first (Edit).') : to === 'In repair' && !c.engineerId ? 'Choose the engineer who will repair it first (Edit).' : undefined
  const places: { value: MaterialAt | ''; label: string }[] = [{ value: 'with_us', label: 'With us' }, { value: 'with_customer', label: 'Returned to customer' }, ...(c.partnerId ? [{ value: 'with_partner' as const, label: 'With vendor' }] : [])]
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={to === 'Closed' ? `Close case #${c.caseNo}` : to === 'Cancelled' ? `Cancel case #${c.caseNo}?` : `Move to “${caseLabel(to)}”`}
      description={hint}
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button variant={to === 'Cancelled' ? 'danger' : 'primary'} disabled={blocked} loading={m.isPending} onClick={() => m.mutate(undefined)}>{to === 'Closed' ? 'Close case' : to === 'Cancelled' ? 'Cancel case' : 'Save'}</Button></>}
    >
      <div className="space-y-4">
        {DATED.includes(to) && <Field label="Date"><Input type="date" value={date} max={ymd()} onChange={(e) => setDate(e.target.value)} /></Field>}
        {end && <Field label="Where is the material?"><Segmented value={at} onChange={setAt} options={places} /></Field>}
        <Field label={to === 'Closed' ? 'Reason for closing' : to === 'Cancelled' ? 'Reason for cancelling' : 'Note (optional)'}><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="min-h-14" /></Field>
        {due > 0 && (
          <div className="rounded-xl bg-bad-d px-3 py-2.5 text-[13px] font-semibold text-bad">
            {inr(due)} is still due from the customer.
            <Checkbox checked={dueOk} onChange={setDueOk} label={`Close with ${inr(due)} still due`} className="mt-2 flex text-fg" />
          </div>
        )}
        {end && note.trim() && at && <p className="text-xs text-faint">Final note: {to}: {note.trim()} · {MATERIAL_AT[at]}</p>}
      </div>
    </Dialog>
  )
}

function EditDialog({ c, onClose }: { c: CaseDetail; onClose: () => void }) {
  const [f, setF] = useState({
    kind: c.kind, item: c.item, brand: c.brand || '', model: c.model || '', serial: c.serial || '', problem: c.problem || '', customerNote: c.customerNote || '', accessories: c.accessories || '',
    handling: c.handling, engineerId: c.engineerId?.id || '', workStatus: (c.workStatus || 'not_started') as WorkStatus, partnerId: c.partnerId?.id || '', docketNo: c.docketNo || '', expectedBackOn: c.expectedBackOn || '',
    chargeType: c.chargeType, customerCharge: toRupees(c.customerCharge), partnerCharge: toRupees(c.partnerCharge),
  })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }))
  const money = (v: string) => /^(\d+(\.\d{1,2})?)?$/.test(v)
  const m = useCaseMutation(() => patch(`/warranty/cases/${c.id}`, {
    kind: f.kind, item: f.item.trim(), brand: f.brand, model: f.model, serial: f.serial, problem: f.problem, customerNote: f.customerNote.trim(), accessories: f.accessories, handling: f.handling,
    engineerId: f.handling === 'onsite' ? f.engineerId || null : undefined,
    workStatus: f.handling === 'onsite' && (f.engineerId || f.workStatus === 'not_started') ? f.workStatus : undefined,
    partnerId: f.handling === 'offsite' ? f.partnerId || null : undefined,
    docketNo: f.docketNo, expectedBackOn: f.expectedBackOn || undefined,
    chargeType: f.chargeType, customerCharge: f.chargeType === 'paid' ? Number(f.customerCharge || 0) : undefined, partnerCharge: Number(f.partnerCharge || 0),
  }), 'Case updated', onClose)
  const ok = f.item.trim() && money(f.customerCharge) && money(f.partnerCharge)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Edit case #${c.caseNo}`} className="max-w-2xl" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!ok} loading={m.isPending} onClick={() => m.mutate(undefined)}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Type" className="sm:col-span-2"><Segmented value={f.kind} onChange={(k) => setF((x) => ({ ...x, kind: k }))} options={KIND_OPTIONS} /></Field>
        <Field label="Product"><Input value={f.item} onChange={set('item')} maxLength={160} /></Field>
        <Field label="Brand"><Input value={f.brand} onChange={set('brand')} maxLength={80} /></Field>
        <Field label="Model"><Input value={f.model} onChange={set('model')} maxLength={80} /></Field>
        <Field label="Serial number"><Input value={f.serial} onChange={set('serial')} maxLength={80} /></Field>
        <Field label="Problem" className="sm:col-span-2"><Textarea value={f.problem} onChange={set('problem')} maxLength={2000} className="min-h-14" /></Field>
        <Field label="Note" hint="For the customer, e.g. “Brand will replace the board in 7 days”" className="sm:col-span-2"><Input value={f.customerNote} onChange={set('customerNote')} maxLength={500} /></Field>
        <Field label="Accessories" className="sm:col-span-2"><Input value={f.accessories} onChange={set('accessories')} maxLength={300} /></Field>
        <Field label="How is it handled?" className="sm:col-span-2">
          <Segmented label="How is it handled?" value={f.handling} onChange={(h) => setF((x) => ({ ...x, handling: h }))} options={[{ value: 'undecided', label: 'Decide later' }, { value: 'onsite', label: 'On site' }, { value: 'offsite', label: 'Off site' }]} />
        </Field>
        {f.handling === 'onsite' && (
          <>
            <EngineerSelect value={f.engineerId} onChange={(id) => setF((x) => ({ ...x, engineerId: id }))} current={c.engineerId} />
            <Field label="Work"><Segmented<WorkStatus> label="Work" value={f.workStatus} onChange={(w) => setF((x) => ({ ...x, workStatus: w }))} options={(Object.keys(WORK_LABEL) as WorkStatus[]).map((w) => ({ value: w, label: WORK_LABEL[w], disabled: w !== 'not_started' && !f.engineerId }))} /></Field>
          </>
        )}
        {f.handling === 'offsite' && (
          <>
            <Field label="W&S vendor" className="sm:col-span-2"><VendorPicker value={f.partnerId} onChange={(id) => setF((x) => ({ ...x, partnerId: id }))} /></Field>
            <Field label="Docket / RMA no."><Input value={f.docketNo} onChange={set('docketNo')} maxLength={80} /></Field>
            <Field label="Expected back on"><Input type="date" value={f.expectedBackOn} onChange={set('expectedBackOn')} /></Field>
          </>
        )}
        <Field label="Warranty / service is"><Segmented label="Warranty / service is" value={f.chargeType} onChange={(v) => setF((x) => ({ ...x, chargeType: v }))} options={[{ value: 'free', label: 'Free' }, { value: 'paid', label: 'Paid' }]} /></Field>
        {f.chargeType === 'paid' && <Field label="Charge to customer ₹" error={money(f.customerCharge) ? undefined : 'Amount in rupees'}><Input inputMode="decimal" value={f.customerCharge} onChange={set('customerCharge')} /></Field>}
        <Field label="Vendor charges ₹" hint="What the W&S vendor bills us" error={money(f.partnerCharge) ? undefined : 'Amount in rupees'}><Input inputMode="decimal" value={f.partnerCharge} onChange={set('partnerCharge')} /></Field>
      </div>
    </Dialog>
  )
}

/**
 * Record a movement of the product (or edit one): by hand or by transport, with details and an optional
 * photo (LR copy, parcel, signed challan). Vendor movements only for cases handled off site by a W&S vendor.
 * A new movement can also move the case (Sent to vendor → With vendor, and so on) when the flow allows it.
 */
function TransportDialog({ c, entry, leg: preset, onClose }: { c: CaseDetail; entry?: Transport; leg?: Leg; onClose: () => void }) {
  const vendorLegs = c.handling === 'offsite' && !!c.partnerId
  const legs = (Object.keys(LEG) as Leg[]).filter((l) => vendorLegs || l === entry?.leg || !VENDOR_LEGS.includes(l))
  const [leg, setLeg] = useState<Leg>(entry?.leg ?? preset ?? legs[0])
  const [date, setDate] = useState(entry?.date ?? ymd())
  const [hand, setHand] = useState(entry ? entry.mode === 'hand' : !VENDOR_LEGS.includes(preset ?? legs[0]))
  const [courier, setCourier] = useState(entry?.courier ?? '')
  const [docket, setDocket] = useState(entry?.docket ?? '')
  const [vehicle, setVehicle] = useState(entry?.vehicle ?? '')
  const [person, setPerson] = useState(entry?.person ?? '')
  const [note, setNote] = useState(entry?.note ?? '')
  const [photos, setPhotos] = useState<FileRef[]>(entry?.photo ? [entry.photo] : [])
  const target = LEG_MOVE[leg]
  const canMove = !entry && !!target && c.status !== target && c.next.includes(target)
  const [move, setMove] = useState(true)
  const body = () => ({
    leg, date, mode: hand ? 'hand' : 'courier',
    courier: hand ? undefined : courier.trim() || undefined, docket: hand ? undefined : docket.trim() || undefined, vehicle: hand ? undefined : vehicle.trim() || undefined,
    person: hand ? person.trim() || undefined : undefined, note: note.trim() || undefined, photoId: photos[0]?.id, moveStatus: canMove && move ? true : undefined,
  })
  const m = useCaseMutation(() => (entry ? patch(`/warranty/cases/${c.id}/transport/${entry.id}`, body()) : post(`/warranty/cases/${c.id}/transport`, body())), entry ? 'Transport entry updated' : `${LEG[leg]} recorded`, onClose)
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={<span className="flex items-center gap-2"><Truck className="h-5 w-5 text-accent" /> {entry ? `Edit · ${LEG[leg]}` : LEG[leg]}</span>}
      description={`W&S #${c.caseNo} · ${c.item}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!date} loading={m.isPending} onClick={() => m.mutate(undefined)}>Save</Button></>}
    >
      <div className="grid grid-cols-2 gap-4">
        {entry && <Field label="Movement" className="col-span-2"><Select value={leg} onChange={(e) => setLeg(e.target.value as Leg)}>{legs.map((l) => <option key={l} value={l}>{LEG[l]}</option>)}</Select></Field>}
        <Field label="How" className="col-span-2"><Segmented label="How" value={hand ? 'hand' : 'transport'} onChange={(v) => setHand(v === 'hand')} options={[{ value: 'hand', label: 'By hand' }, { value: 'transport', label: 'By transport' }]} /></Field>
        {hand ? (
          <>
            <Field label="Given / taken by"><Input value={person} onChange={(e) => setPerson(e.target.value)} maxLength={80} placeholder="Person name" /></Field>
            <Field label="Date"><Input type="date" value={date} max={ymd()} onChange={(e) => setDate(e.target.value)} /></Field>
          </>
        ) : (
          <>
            <Field label="Transport / courier name" className="col-span-2"><Input value={courier} onChange={(e) => setCourier(e.target.value)} maxLength={80} placeholder="e.g. VRL Logistics" /></Field>
            <Field label="Tracking / LR number"><Input value={docket} onChange={(e) => setDocket(e.target.value)} maxLength={80} /></Field>
            <Field label="Vehicle number (optional)"><Input value={vehicle} onChange={(e) => setVehicle(e.target.value.toUpperCase())} maxLength={30} placeholder="e.g. TN 37 BX 4471" /></Field>
            <Field label="Date"><Input type="date" value={date} max={ymd()} onChange={(e) => setDate(e.target.value)} /></Field>
          </>
        )}
        <Field label="Details (optional)" className="col-span-2"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Boxes, parcel details, remarks…" className="min-h-14" /></Field>
        <Field label="Photo (optional — LR copy, parcel, signed challan)" className="col-span-2"><PhotoPicker value={photos} onChange={setPhotos} purpose="warranty.photo" max={1} label="Add photo" /></Field>
        {canMove && <Checkbox checked={move} onChange={setMove} label={`Also mark the case “${caseLabel(target)}”`} className="col-span-2" />}
      </div>
    </Dialog>
  )
}

function CustomerPayDialog({ c, onClose }: { c: CaseDetail; onClose: () => void }) {
  const [amount, setAmount] = useState(toRupees(c.money.customerDue))
  const [mode, setMode] = useState('UPI')
  const [reference, setReference] = useState('')
  const [accountId, setAccountId] = useState('')
  const m = useCaseMutation(() => post(`/warranty/cases/${c.id}/payments`, { amount: Number(amount), mode, reference: reference || undefined, accountId: accountId || undefined }), 'Payment recorded', onClose)
  const over = Math.round(Number(amount || 0) * 100) > c.money.customerDue
  const ok = /^\d+(\.\d{1,2})?$/.test(amount) && Number(amount) > 0 && !over
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Payment from customer" description={`Due ${inr(c.money.customerDue)}. Recorded in Payments against ${c.customerId?.name}.`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!ok} loading={m.isPending} onClick={() => m.mutate(undefined)}><Plus className="h-4 w-4" /> Record</Button></>}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Amount (₹)" className="col-span-2" error={over ? 'More than the amount due' : undefined}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} autoFocus /></Field>
        <Field label="Mode"><Select value={mode} onChange={(e) => setMode(e.target.value)}>{PAY_MODES.map((x) => <option key={x}>{x}</option>)}</Select></Field>
        <Field label="Reference"><Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} /></Field>
        <ReceivedInto value={accountId} onChange={setAccountId} mode={mode} className="col-span-2" />
      </div>
    </Dialog>
  )
}
