import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { SkeletonRows, Empty } from '@/components/ui/misc'
import { Carousel, Tabs, aboutTabs, type About } from '@/features/portal/trade/product-bits'

type Shared = About & { name: string; brand: string; sku: string; category: string }

/** What a product's shared link opens, signed in or not: the product only, never a price or stock. */
export default function SharedProduct() {
  const { token = '' } = useParams()
  const q = useQuery({ queryKey: ['public', 'product', token], queryFn: () => get<Shared>(`/public/products/${token}`), retry: false })
  const p = q.data
  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-6">
      {q.error ? (
        <Empty title="This product is not available">{(q.error as Error).message}</Empty>
      ) : !p ? (
        <SkeletonRows />
      ) : (
        <div className="space-y-4">
          <Carousel photos={p.photos} name={p.name} />
          <div>
            <h1 className="text-[24px] font-extrabold leading-tight [overflow-wrap:anywhere]">{p.name}</h1>
            <p className="mt-1 text-[13px] text-dim">{[p.brand, p.category, p.sku && `Model ${p.sku}`].filter(Boolean).join(' · ')}</p>
          </div>
          <Tabs tabs={aboutTabs(p)} />
        </div>
      )}
    </main>
  )
}
