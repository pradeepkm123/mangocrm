import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { PackagePlus } from 'lucide-react'
import { get, post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'

type Counts = { total: number; new: number; already: number; skipped: number; noPrice: number }
type Done = Counts & { added: number; failed: { name: string; reason: string }[] }
const many = (n: number) => `${n} product${n === 1 ? '' : 's'}`

/**
 * Adds the inventory software's new products to MangoFlo's product list, which distributors and dealers
 * order from. It says how many before doing it, and never overwrites a product already there.
 */
export function ImportProducts() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const run = useMutation({
    mutationFn: async () => {
      const c = await get<Counts>('/warehouse/import')
      if (!c.new) {
        toast.success('Nothing new: every inventory product is already in your product list')
        return null
      }
      const body = `${many(c.new)} will be added at the dealer price in your inventory software, before GST at 18%. Distributors and dealers can see and order them.${c.noPrice ? ` ${c.noPrice} without a price stay hidden until you price them.` : ''} Products already in your list are not changed.`
      if (!(await confirm({ title: `Add ${many(c.new)}?`, body, confirm: 'Add products' })).ok) return null
      return post<Done>('/warehouse/import')
    },
    onSuccess: (r) => {
      if (!r) return
      if (r.failed.length) toast.error(`${many(r.added)} added. ${r.failed.length} could not be: ${r.failed[0].name}, ${r.failed[0].reason}`)
      else toast.success(`${many(r.added)} added to your product list`)
      qc.invalidateQueries({ queryKey: ['products'] })
    },
    onError: errMsg,
  })
  return (
    <Button variant="secondary" loading={run.isPending} onClick={() => run.mutate()}>
      <PackagePlus className="h-4 w-4" /> Add to product list
    </Button>
  )
}
