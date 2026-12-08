import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { Dialog } from '@/components/ui/dialog'
import { ErrorState, SkeletonRows } from '@/components/ui/misc'
import { PlanDialog } from './dialogs'
import type { FieldMeta, Target } from './types'

/**
 * "Plan a visit" from a lead page: the field plan dialog with the record fixed as the
 * place to visit. It posts to the same plan API, so the planner needs field.view_team and the
 * person must be in their team. Loaded lazily so record pages do not carry the field module.
 */
export default function PlanFromLead({ open, onOpenChange, target }: { open: boolean; onOpenChange: (o: boolean) => void; target: Target }) {
  const meta = useQuery({ queryKey: ['field', 'meta'], queryFn: () => get<FieldMeta>('/field/meta'), staleTime: 60_000, enabled: open })
  if (meta.data) return <PlanDialog open={open} onOpenChange={onOpenChange} meta={meta.data} target={target} />
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Plan a visit">
      {meta.error ? <ErrorState error={meta.error} onRetry={meta.refetch} /> : <SkeletonRows rows={3} />}
    </Dialog>
  )
}
