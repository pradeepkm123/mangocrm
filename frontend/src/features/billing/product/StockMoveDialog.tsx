import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../../shared'
import { refreshBilling, rupeeInput } from '../kit'
import type { BProduct } from '../types'
import { qtyText } from './lib'

/**
 * Stock in / Stock out for one product: a manual adjustment through the stock ledger
 * (POST /billing/inventory/adjust, needs inventory.adjust). The note is kept as the reason.
 * Give it a key per product and mode so each opening starts empty.
 */
export function StockMoveDialog({ product, mode, onClose }: { product: BProduct | null; mode: 'in' | 'out'; onClose: () => void }) {
  const qc = useQueryClient()
  const [qty, setQty] = useState('')
  const [note, setNote] = useState('')
  const n = Number(qty || 0)
  const unit = product?.unit || ''
  const after = product ? (mode === 'in' ? product.stock + n : product.stock - n) : 0
  const m = useMutation({
    mutationFn: () =>
      post('/billing/inventory/adjust', {
        productId: product!.id,
        mode: mode === 'in' ? 'add' : 'remove',
        qty: n,
        reason: note.trim() || (mode === 'in' ? 'Stock in' : 'Stock out'),
      }),
    onSuccess: () => {
      toast.success(`${product!.name}: ${qtyText(after)} ${unit} in stock now`)
      refreshBilling(qc)
      onClose()
    },
    onError: errMsg,
  })
  const tooMuch = mode === 'out' && after < 0
  return (
    <Dialog
      open={!!product}
      onOpenChange={(o) => !o && onClose()}
      title={mode === 'in' ? 'Stock in' : 'Stock out'}
      description={product ? `${product.name} · now ${qtyText(product.stock)} ${unit}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!(n > 0) || tooMuch} loading={m.isPending} onClick={() => m.mutate()}>
            Save{n > 0 && !tooMuch ? ` · ${qtyText(after)} ${unit} after` : ''}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label={`Quantity${unit ? ` (${unit})` : ''}`} error={tooMuch ? `Only ${qtyText(product?.stock || 0)} ${unit} in stock` : undefined}>
          <Input inputMode="decimal" value={qty} onChange={(e) => setQty(rupeeInput(e.target.value))} autoFocus aria-label="Quantity" />
        </Field>
        <Field label="Note" hint="Kept in the stock history and the audit trail">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={mode === 'in' ? 'e.g. Received from supplier' : 'e.g. Damaged, used for demo'} aria-label="Note" />
        </Field>
      </div>
    </Dialog>
  )
}
