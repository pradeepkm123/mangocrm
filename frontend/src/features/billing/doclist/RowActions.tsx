import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Ban, Copy, Eye, FileDown, FileMinus, FileOutput, IndianRupee, MoreHorizontal, Pencil, Printer, Send } from 'lucide-react'
import { get, post } from '@/lib/api'
import { DOC_LABEL } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSep, MenuTrigger } from '@/components/ui/menu'
import { errMsg } from '../../shared'
import { Compose, useMailAccess, useMailStatus, type Draft } from '../../mail/Compose'
import { openPdf, refreshBilling } from '../kit'
import { useDocSheet } from '../doc-sheet-store'
import type { BDoc } from '../types'
import { CONVERT, type ListDoc, type ListPurchase } from './config'

const iconBtn = 'h-8 w-8 rounded-[10px] px-0'

/** A small icon button of a row (its click never opens the row). */
export function RowButton({ label, onClick, children, loading, tone }: { label: string; onClick: () => void; children: ReactNode; loading?: boolean; tone?: 'accent' }) {
  return (
    <Button
      size="sm"
      variant={tone === 'accent' ? 'soft' : 'ghost'}
      className={iconBtn}
      aria-label={label}
      title={label}
      loading={loading}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    >
      {!loading && children}
    </Button>
  )
}

/** The cell that holds a row's actions: clicks inside it stay inside it. */
export function ActionsCell({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
      {children}
    </div>
  )
}

type DocDraft = { to: string[]; subject: string; text: string; attachment: { filename: string } | null; related: { kind: 'billing'; id: string } }

/**
 * Send a document by email from its row: the same flow as the document's own "Send by email"
 * (your mailbox or the organisation relay, the PDF attached). With no mail set up, the compose
 * window says so and nothing is sent.
 */
export function RowSend({ docId, number }: { docId: string; number: string }) {
  const access = useMailAccess()
  const status = useMailStatus(access)
  const [draft, setDraft] = useState<Draft | null>(null)
  const load = useMutation({
    mutationFn: () => get<DocDraft>(`/mail/drafts/billing/${docId}`),
    onSuccess: (d) => setDraft({ to: d.to.join(', '), subject: d.subject, text: d.text, related: d.related, pdf: d.attachment?.filename }),
    onError: errMsg,
  })
  if (!access) return null
  return (
    <>
      <RowButton label={`Send ${number} by email`} loading={load.isPending || (status.isLoading && !status.data)} onClick={() => (status.data?.canSend ? load.mutate() : setDraft({}))}>
        <Send className="h-4 w-4" />
      </RowButton>
      {draft && status.data && <Compose draft={draft} status={status.data} onClose={() => setDraft(null)} />}
    </>
  )
}

/**
 * A document row's actions: payment received (invoices with a balance), quick view, send, and a
 * menu with edit, duplicate, PDF, print, convert, credit note and cancel: the same rules and
 * permissions as the document page.
 */
export function DocRowActions({ d, onPay }: { d: ListDoc; onPay: (d: ListDoc) => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const cancel = useMutation({
    mutationFn: () => post(`/billing/docs/${d.id}/status`, { status: 'Cancelled' }),
    onSuccess: () => {
      toast.success(`${d.number} cancelled`)
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  const convert = useMutation({
    mutationFn: (to: string) => post<BDoc>(`/billing/docs/${d.id}/convert`, { to }),
    onSuccess: (n) => {
      toast.success(`Created ${n.number}`)
      refreshBilling(qc)
      navigate(`/billing/${n.id}`)
    },
    onError: errMsg,
  })

  const closed = ['Cancelled', 'Converted'].includes(d.status)
  const credited = d.amountCredited || 0
  const editable = !closed && d.status !== 'Paid' && d.amountPaid === 0 && credited === 0
  const canPay = can('payments.create') && d.type === 'invoice' && d.balance > 0 && !['Cancelled', 'Draft'].includes(d.status)
  const canEdit = can('billing.edit') && editable
  const canCopy = can('billing.create') && d.type !== 'credit_note'
  const canCredit = can('billing.create') && d.type === 'invoice' && !['Cancelled', 'Draft'].includes(d.status) && credited < d.totals.grandTotal
  const canCancel = can('billing.edit') && !closed && d.amountPaid === 0
  const targets = (CONVERT[d.type] || []).filter((t) => !(d.type === 'quotation' && t === 'invoice' && d.status !== 'Approved'))
  const canConvert = can('billing.create') && !closed && targets.length > 0 && !(d.type === 'quotation' && d.status === 'Rejected')

  return (
    <ActionsCell>
      {canPay && (
        <RowButton label={`Record payment for ${d.number}`} tone="accent" onClick={() => onPay(d)}>
          <IndianRupee className="h-4 w-4" />
        </RowButton>
      )}
      <RowButton label={`View ${d.number}`} onClick={() => useDocSheet.getState().open(d.id)}>
        <Eye className="h-4 w-4" />
      </RowButton>
      <RowSend docId={d.id} number={d.number} />
      <Menu>
        <MenuTrigger asChild>
          <Button size="sm" variant="ghost" className={cn(iconBtn)} aria-label={`More actions for ${d.number}`} title="More" loading={cancel.isPending || convert.isPending} onClick={(e) => e.stopPropagation()}>
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </MenuTrigger>
        <MenuContent>
          {canEdit && (
            <MenuItem onSelect={() => navigate(`/billing/${d.id}/edit`)}>
              <Pencil className="h-4 w-4" /> Edit
            </MenuItem>
          )}
          {canCopy && (
            <MenuItem onSelect={() => navigate(`/billing/new?type=${d.type}&copy=${d.id}`)}>
              <Copy className="h-4 w-4" /> Duplicate
            </MenuItem>
          )}
          <MenuItem onSelect={() => openPdf(`/billing/docs/${d.id}/pdf`)}>
            <FileDown className="h-4 w-4" /> Download PDF
          </MenuItem>
          <MenuItem onSelect={() => navigate(`/billing/${d.id}?print=1`)}>
            <Printer className="h-4 w-4" /> Print
          </MenuItem>
          {canConvert && (
            <>
              <MenuSep />
              <MenuLabel>Convert</MenuLabel>
              {targets.map((t) => (
                <MenuItem key={t} onSelect={() => convert.mutate(t)}>
                  <FileOutput className="h-4 w-4" /> To {DOC_LABEL[t].toLowerCase()}
                </MenuItem>
              ))}
            </>
          )}
          {canCredit && (
            <MenuItem onSelect={() => navigate(`/billing/new?type=credit_note&against=${d.id}`)}>
              <FileMinus className="h-4 w-4" /> Credit note
            </MenuItem>
          )}
          {canCancel && (
            <>
              <MenuSep />
              <MenuItem
                danger
                onSelect={async () =>
                  (await confirm({ title: `Cancel ${d.number}?`, body: `Cancelled documents stay in the numbering sequence.${d.type === 'invoice' || d.type === 'challan' ? ' Any stock it took out is returned.' : ''}`, confirm: 'Cancel document', danger: true })).ok && cancel.mutate()
                }
              >
                <Ban className="h-4 w-4" /> Cancel {DOC_LABEL[d.type].toLowerCase()}
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
    </ActionsCell>
  )
}

/** A purchase row's actions: pay the vendor (with a balance), open it, and a menu with edit, PDF and cancel. */
export function PurchaseRowActions({ p, onPay }: { p: ListPurchase; onPay: (p: ListPurchase) => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const cancel = useMutation({
    mutationFn: () => post(`/billing/purchases/${p.id}/cancel`),
    onSuccess: () => {
      toast.success('Purchase cancelled; stock taken back')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  const cancelled = p.status === 'Cancelled'
  const canEdit = can('purchases.edit') && !cancelled
  return (
    <ActionsCell>
      {canEdit && p.balance > 0 && (
        <RowButton label={`Pay ${p.vendorSnapshot?.name || 'the vendor'} for ${p.number}`} tone="accent" onClick={() => onPay(p)}>
          <IndianRupee className="h-4 w-4" />
        </RowButton>
      )}
      <RowButton label={`View ${p.number}`} onClick={() => navigate(`/billing/purchases/${p.id}`)}>
        <Eye className="h-4 w-4" />
      </RowButton>
      <Menu>
        <MenuTrigger asChild>
          <Button size="sm" variant="ghost" className={iconBtn} aria-label={`More actions for ${p.number}`} title="More" loading={cancel.isPending} onClick={(e) => e.stopPropagation()}>
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </MenuTrigger>
        <MenuContent>
          {canEdit && (
            <MenuItem onSelect={() => navigate(`/billing/purchases/${p.id}/edit`)}>
              <Pencil className="h-4 w-4" /> Edit
            </MenuItem>
          )}
          <MenuItem onSelect={() => openPdf(`/billing/purchases/${p.id}/pdf`)}>
            <FileDown className="h-4 w-4" /> Download PDF
          </MenuItem>
          {canEdit && p.amountPaid === 0 && (
            <>
              <MenuSep />
              <MenuItem danger onSelect={async () => (await confirm({ title: `Cancel ${p.number}?`, body: 'Stock that came in with this bill is taken back out.', confirm: 'Cancel purchase', danger: true })).ok && cancel.mutate()}>
                <Ban className="h-4 w-4" /> Cancel purchase
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
    </ActionsCell>
  )
}
