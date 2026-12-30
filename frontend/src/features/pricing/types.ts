export type Audience = 'distributors' | 'dealers' | 'partner'
export type ListKind = 'standard' | 'campaign'
export type Target = 'product' | 'brand' | 'category'
export type ListState = 'on' | 'scheduled' | 'ended' | 'off'
export type Slab = { minQty: number; price: number | null; discountPct: number | null }
export type PriceLine = { target: Target; productId: string | null; name: string | null; brand: string | null; category: string | null; price: number | null; discountPct: number | null; slabs: Slab[] }
export type PriceList = {
  id: string
  name: string
  owner: { id: string; name: string } | null
  audience: Audience
  partner: { id: string; name: string } | null
  kind: ListKind
  from: string | null
  to: string | null
  active: boolean
  state: ListState
  note: string
  lineCount: number
  lines?: PriceLine[]
  createdByName: string | null
  updatedByName: string | null
  updatedAt: string
}
export type PartnerChoice = { id: string; name: string; kind: 'distributor' | 'dealer'; code: string; status: string }
