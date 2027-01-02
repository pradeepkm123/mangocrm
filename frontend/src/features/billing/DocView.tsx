import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Ban, Check, ChevronDown, Copy, FileDown, FileMinus, FileOutput, IndianRupee, Pencil, Printer, Send, Stamp, Trash2, Truck, X } from 'lucide-react'
import { del, get, post } from '@/lib/api'
import { DOC_LABEL, type DocType } from '@/lib/types'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { Badge, ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { FileList } from '@/components/media'
import { errMsg } from '../shared'
import { statusTone } from './BillingPage'
import { PaymentDialog } from './PaymentDialog'
import { DeliveryDialog } from './DeliveryDialog'
import { PrintDoc } from './PrintDoc'
import { money, openPdf, refName, refreshBilling } from './kit'
import { EmailedNote, SendDocEmail } from '../mail/Compose'
import type { BDoc, PrintData, Template } from './types'

const CONVERT: Partial<Record<DocType, DocType[]>> = { quotation: ['invoice', 'proforma', 'challan'], proforma: ['invoice', 'challan'], challan: ['invoice'] }

export default function DocView() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const confirm = useConfirm()
  const [pay, setPay] = useState(false)
  const [delivery, setDelivery] = useState(false)
  const { data: d, isLoading, error, refetch } = useQuery({ queryKey: ['doc', id], queryFn: () => get<BDoc>(`/billing/docs/${id}`) })
  const print = useQuery({ queryKey: ['billing', 'print-data', id, d?.balance], queryFn: () => get<PrintData>(`/billing/docs/${id}/print-data`), enabled: !!d })
  const [template, setTemplate] = useState<Template | null>(null)
  useEffect(() => setTemplate(null), [id])
  // The company's print format (Billing → Settings), or the one picked here; the tax invoice (GST format) when it is not known.
  const tpl: Template = template || print.data?.template || 'gst'
  // Until the company's format is known (or one is picked) the server's own choice is asked for: the company's format.
  const known = template || print.data?.template
  const pdfPath = `/billing/docs/${id}/pdf${known ? `?template=${known}` : ''}`
  // In the tax invoice formats (GST and supplier) the pages a printer gets are the PDF's (page breaks, the header on every page, "continued ..."),
  // so Print opens that PDF and it is printed from there; the other looks print the page as it is on the screen.
  const fromPdf = tpl === 'gst' || tpl === 'supplier'
  const printIt = (auto = false) => (fromPdf ? openPdf(pdfPath, { auto }) : window.print())
  // "Save and print" in the editor opens the document with ?print=1: print once it is ready, then drop the flag.
  const [sp, setSp] = useSearchParams()
  const printed = useRef(false)
  const printTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const wantPrint = sp.get('print') === '1'
  useEffect(
    () => () => {
      clearTimeout(printTimer.current)
      printed.current = false
    },
    [],
  )
  useEffect(() => {
    if (!wantPrint || printed.current || !d || !print.data) return
    printed.current = true
    // The PDF needs no wait; the page itself waits for the logo, seal and QR images to load.
    if (fromPdf) openPdf(pdfPath, { auto: true })
    else printTimer.current = setTimeout(() => window.print(), 400)
    setSp(
      (p) => {
        p.delete('print')
        return p
      },
      { replace: true },
    )
  }, [wantPrint, d, print.data, setSp, fromPdf, pdfPath])
  const refresh = () => refreshBilling(qc)
  const status = useMutation({
    mutationFn: (s: string) => post(`/billing/docs/${id}/status`, { status: s }),
    onSuccess: (_r, s) => {
      toast.success(s === 'Issued' ? 'Issued — stock and balances updated' : `Marked ${s.toLowerCase()}`)
      refresh()
    },
    onError: errMsg,
  })
  const convert = useMutation({
    mutationFn: (to: string) => post<BDoc>(`/billing/docs/${id}/convert`, { to }),
    onSuccess: (n) => {
      toast.success(`Created ${n.number}`)
      refresh()
      navigate(`/billing/${n.id}`)
    },
    onError: errMsg,
  })
  const removePayment = useMutation({
    mutationFn: (pid: string) => del(`/payments/${pid}`),
    onSuccess: () => {
      toast.success('Payment removed')
      refresh()
    },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: () => del(`/billing/docs/${id}`),
    onSuccess: () => {
      toast.success('Deleted')
      refresh()
      navigate(`/billing?tab=${d?.type || 'invoice'}`)
    },
    onError: errMsg,
  })

  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !d) return <SkeletonRows rows={10} />
  const closed = ['Cancelled', 'Converted'].includes(d.status)
  const credited = d.amountCredited || 0
  const editable = !closed && d.status !== 'Paid' && d.amountPaid === 0 && credited === 0
  const targets = (CONVERT[d.type] || []).filter((t) => !(d.type === 'quotation' && t === 'invoice' && d.status !== 'Approved'))
  const canConvert = can('billing.create') && !closed && targets.length > 0 && !(d.type === 'quotation' && d.status === 'Rejected')
  const hasDelivery = d.type === 'challan' || d.type === 'invoice'

  return (
    <div className="page-in">
      <div className="no-print">
        <Link to={`/billing?tab=${d.type}`} className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
          <ArrowLeft className="h-4 w-4" /> {DOC_LABEL[d.type]}s
        </Link>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h1 className="mr-2 text-[26px] font-extrabold tracking-tight">{d.number}</h1>
          <Badge tone={statusTone(d.status)}>{d.status}</Badge>
          {d.taxMode === 'bos' && <Badge tone="info">Bill of supply</Badge>}
          {d.stockMode === 'none' && <Badge>No stock movement</Badge>}
          <span className="flex-1" />
          {can('billing.edit') && editable && (
            <Button variant="secondary" onClick={() => navigate(`/billing/${id}/edit`)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>
          )}
          {can('billing.edit') && (d.type === 'challan' || d.type === 'credit_note' || d.type === 'invoice') && d.status === 'Draft' && (
            <Button onClick={() => status.mutate('Issued')} loading={status.isPending && status.variables === 'Issued'}>
              <Stamp className="h-4 w-4" /> Issue
            </Button>
          )}
          {can('billing.edit') && d.type !== 'invoice' && ['Draft', 'Issued'].includes(d.status) && (
            <Button variant="secondary" onClick={() => status.mutate('Sent')}>
              <Send className="h-4 w-4" /> Mark sent
            </Button>
          )}
          {can('billing.approve') && d.type === 'quotation' && ['Draft', 'Sent'].includes(d.status) && (
            <>
              <Button variant="secondary" onClick={() => status.mutate('Rejected')}>
                <X className="h-4 w-4" /> Reject
              </Button>
              <Button onClick={() => status.mutate('Approved')}>
                <Check className="h-4 w-4" /> Approve
              </Button>
            </>
          )}
          {canConvert && (
            <Menu>
              <MenuTrigger asChild>
                <Button variant={d.type === 'quotation' && d.status !== 'Approved' ? 'secondary' : 'primary'} loading={convert.isPending}>
                  <FileOutput className="h-4 w-4" /> Convert <ChevronDown className="h-4 w-4" />
                </Button>
              </MenuTrigger>
              <MenuContent>
                {targets.map((t) => (
                  <MenuItem key={t} onSelect={() => convert.mutate(t)}>
                    To {DOC_LABEL[t].toLowerCase()}
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          )}
          {can('payments.create') && d.type === 'invoice' && d.balance > 0 && !['Cancelled', 'Draft'].includes(d.status) && (
            <Button onClick={() => setPay(true)}>
              <IndianRupee className="h-4 w-4" /> Record payment
            </Button>
          )}
          {can('billing.create') && d.type === 'invoice' && !['Cancelled', 'Draft'].includes(d.status) && credited < d.totals.grandTotal && (
            <Button variant="secondary" onClick={() => navigate(`/billing/new?type=credit_note&against=${d.id}`)}>
              <FileMinus className="h-4 w-4" /> Credit note
            </Button>
          )}
          {can('billing.create') && d.type !== 'credit_note' && (
            <Button variant="secondary" onClick={() => navigate(`/billing/new?type=${d.type}&copy=${d.id}`)}>
              <Copy className="h-4 w-4" /> Duplicate
            </Button>
          )}
          {can('billing.edit') && hasDelivery && d.status !== 'Cancelled' && (
            <Button variant="secondary" onClick={() => setDelivery(true)}>
              <Truck className="h-4 w-4" /> Delivery
            </Button>
          )}
          {can('billing.edit') && !closed && d.amountPaid === 0 && (
            <Button
              variant="ghost"
              onClick={async () =>
                (await confirm({ title: `Cancel ${d.number}?`, body: `Cancelled documents stay in the numbering sequence.${d.type === 'invoice' || d.type === 'challan' ? ' Any stock it took out is returned.' : ''}`, confirm: 'Cancel document', danger: true })).ok &&
                status.mutate('Cancelled')
              }
            >
              <Ban className="h-4 w-4" /> Cancel
            </Button>
          )}
          {can('billing.delete') && d.amountPaid === 0 && (d.type !== 'invoice' || d.status === 'Cancelled') && (
            <Button variant="ghost" size="icon" aria-label="Delete document" onClick={async () => (await confirm({ title: `Delete ${d.number}?`, confirm: 'Delete', danger: true })).ok && remove.mutate()}>
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Segmented
            value={tpl}
            onChange={setTemplate}
            label="Print layout"
            options={[
              { value: 'gst', label: d.type === 'invoice' ? 'Tax invoice' : 'GST format' },
              { value: 'supplier', label: 'Supplier format' },
              { value: 'classic', label: 'Classic' },
              { value: 'modern', label: 'Modern' },
              { value: 'thermal', label: 'Thermal' },
            ]}
          />
          <Button variant="secondary" onClick={() => printIt()} title={fromPdf ? 'Opens the PDF to print, so the printed pages are the PDF’s pages' : undefined}>
            <Printer className="h-4 w-4" /> Print
          </Button>
          <Button variant="secondary" onClick={() => openPdf(pdfPath)}>
            <FileDown className="h-4 w-4" /> PDF
          </Button>
          <SendDocEmail docId={d.id} />
          <EmailedNote kind="billing" id={d.id} />
          {(d.againstDoc || d.sourceDoc) && (
            <span className="text-[13px] text-dim">
              {d.againstDoc && (
                <>
                  Against{' '}
                  <Link className="font-bold text-accent hover:underline" to={`/billing/${d.againstDoc.id}`}>
                    {d.againstDoc.number}
                  </Link>
                </>
              )}
              {d.sourceDoc && (
                <>
                  {' '}
                  From{' '}
                  <Link className="font-bold text-accent hover:underline" to={`/billing/${d.sourceDoc.id}`}>
                    {d.sourceDoc.number}
                  </Link>
                </>
              )}
            </span>
          )}
        </div>
      </div>

      {/* Not drawn before the company's own format is known: a company on Modern or Thermal never sees the tax invoice flash by. */}
      {print.data || print.isError ? <PrintDoc d={d} p={print.data} template={tpl} /> : <SkeletonRows rows={10} />}

      {d.type === 'invoice' && (!!d.payments?.length || !!d.creditNotes?.length) && (
        <div className="no-print mx-auto mt-4 grid max-w-4xl gap-4 md:grid-cols-2">
          {!!d.payments?.length && (
            <Panel title="Payments">
              <ul className="divide-y divide-line">
                {d.payments.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[13.5px]">
                    <b className="tabular-nums">{money(p.amount)}</b>
                    <span className="min-w-0 flex-1 text-dim">
                      {[p.mode, p.reference, refName(p.accountId), fmtDateTime(p.receivedAt)].filter(Boolean).join(' · ')}
                    </span>
                    {can('payments.delete') && (
                      <Button size="sm" variant="ghost" onClick={async () => (await confirm({ title: 'Remove this payment?', body: 'The invoice balance will be restored.', confirm: 'Remove', danger: true })).ok && removePayment.mutate(p.id)}>
                        Remove
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {!!d.creditNotes?.length && (
            <Panel title="Credit notes">
              <ul className="divide-y divide-line">
                {d.creditNotes.map((n) => (
                  <li key={n.id} className="flex items-center gap-3 py-2.5 text-[13.5px]">
                    <Link className="font-bold text-accent hover:underline" to={`/billing/${n.id}`}>
                      {n.number}
                    </Link>
                    <span className="flex-1 text-dim">{fmtDate(n.date)}</span>
                    <Badge tone={statusTone(n.status)}>{n.status}</Badge>
                    <b className="tabular-nums">{money(n.totals.grandTotal)}</b>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      )}

      {hasDelivery && d.delivery && (
        <Panel title="Delivery" className="no-print mx-auto mt-4 max-w-4xl">
          <dl className="grid gap-4 sm:grid-cols-3">
            <KV k="Vehicle" v={d.delivery.vehicle} />
            <KV k="Driver" v={[d.delivery.driver, d.delivery.driverPhone].filter(Boolean).join(' · ')} />
            <KV k="Received by" v={d.delivery.deliveredTo} />
            <KV k="Delivered on" v={d.delivery.deliveredAt ? fmtDate(d.delivery.deliveredAt) : ''} />
            <KV k="Note" v={d.delivery.note} />
          </dl>
          <FileList files={[...(d.delivery.photos || []), ...(d.delivery.signature ? [d.delivery.signature] : [])]} className="mt-4" />
        </Panel>
      )}
      <PaymentDialog open={pay} onOpenChange={setPay} docId={d.id} max={d.balance} onDone={refresh} partyId={typeof d.customerId === 'string' ? d.customerId : undefined} />
      {hasDelivery && <DeliveryDialog doc={d} open={delivery} onOpenChange={setDelivery} />}
    </div>
  )
}
