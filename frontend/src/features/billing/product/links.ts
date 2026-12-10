import { useNavigate } from 'react-router-dom'
import { useCan } from '@/store/auth'
import { useTicketSheet } from '@/features/services/sheet-store'
import { useDocSheet } from '../doc-sheet-store'
import type { MoveRow } from './lib'

type Link = NonNullable<MoveRow['link']>

/**
 * Open what a stock movement came from: a billing document in its quick view, a purchase bill, or a
 * service ticket in the ticket panel. `canOpen` says whether the user may see it.
 */
export function useOpenSource() {
  const navigate = useNavigate()
  const can = useCan()
  const canOpen = (l: MoveRow['link']) => !!l && (l.kind === 'doc' ? can('billing.view') : l.kind === 'purchase' ? can('purchases.view') : can('services.view'))
  const open = (l: Link) => {
    if (l.kind === 'doc') useDocSheet.getState().open(l.id)
    else if (l.kind === 'purchase') navigate(`/billing/purchases/${l.id}`)
    else useTicketSheet.getState().open(l.id)
  }
  return { canOpen, open }
}
