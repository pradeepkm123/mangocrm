import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * What a distributor or dealer has picked but not ordered yet. Kept in this browser, per login. The prices
 * are the ones on screen when it was added, for an estimate only: the supplier prices the order on the bill.
 */
export type Offer = { from: 'company' | 'distributor'; supplier: string; price: number | null; tiers: { minQty: number; price: number }[] }
export type CartLine = { id: string; name: string; unit: string; gstRate: number; qty: number; prices: Offer[] }

const MAX_LINES = 100
const clamp = (n: number) => Math.min(10_000, Math.max(1, Math.floor(n) || 1))
const NONE: CartLine[] = []

type Carts = {
  carts: Record<string, CartLine[]>
  add: (user: string, line: CartLine) => boolean
  setQty: (user: string, id: string, qty: number) => void
  remove: (user: string, id: string) => void
  clear: (user: string) => void
}

export const useCarts = create<Carts>()(
  persist(
    (set, get) => {
      const put = (user: string, lines: CartLine[]) => set({ carts: { ...get().carts, [user]: lines } })
      const of = (user: string) => get().carts[user] || NONE
      return {
        carts: {},
        add: (user, line) => {
          const now = of(user)
          const had = now.find((l) => l.id === line.id)
          if (!had && now.length >= MAX_LINES) return false
          put(user, had ? now.map((l) => (l.id === line.id ? { ...line, qty: clamp(l.qty + line.qty) } : l)) : [...now, { ...line, qty: clamp(line.qty) }])
          return true
        },
        setQty: (user, id, qty) => put(user, of(user).map((l) => (l.id === id ? { ...l, qty: clamp(qty) } : l))),
        remove: (user, id) => put(user, of(user).filter((l) => l.id !== id)),
        clear: (user) => put(user, NONE),
      }
    },
    { name: 'mf-portal-cart' },
  ),
)

export const useCartLines = (user: string) => useCarts((s) => s.carts[user] || NONE)

/** One unit's price at this quantity from an offer: the deepest quantity step it reaches, else its price. Null when not sold there. */
export function unitPrice(o: Offer | undefined, qty: number) {
  if (!o || o.price == null) return null
  const step = [...o.tiers].sort((a, b) => b.minQty - a.minQty).find((t) => qty >= t.minQty)
  return step ? step.price : o.price
}
