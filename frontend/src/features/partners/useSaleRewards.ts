import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { post } from '@/lib/api'
import { pts } from '@/features/rewards/types'
import { rupeeInput } from '@/features/billing/kit'
import { linesOut, linesProblem, type Draft } from './trade'

/** The state of the sale form's "Rewards with this sale" (SaleRewards.tsx): what the sale would earn, and what the person gives with it. */

export type SaleOptions = {
  enabled: boolean
  earnWhen: 'paid' | 'dispatched'
  /** The person may add bonus points (as they may add points by hand), and give a gift and a coupon (as they manage rewards). */
  canBonus: boolean
  canGift: boolean
  canManage: boolean
  buyer: { id: string; name: string; kind: string }
  points: { total: number; lines: { name: string; points: number }[]; campaigns: string[]; tierMultiplier: number }
  coupons: { code: string; name: string; offer: string; on: string; minValue: number; minQty: number; to: string | null }[]
  gifts: { id: string; name: string; description: string; stock: number; photo: string | null }[]
}

/** What the sale carries to the server (backend partners/validators.js `withSale`). */
export type SaleGiven = {
  bonusPoints?: number
  bonusNote?: string
  gift?: { giftId: string; qty: number }
  /** A coupon for the buyer's next order: a percentage, or rupees; valid for so many days from the dispatch. */
  coupon?: { kind: 'percent' | 'amount'; value: number; days: number; minValue: number }
}

const MAX_BONUS = 1_000_000

/** The form's state: what the sale would earn (asked of the server, after a pause when the lines change), and what the person gives with it. */
export function useSaleRewards(open: boolean, buyer: string, rows: Draft[], couponCode: string) {
  const [bonus, setBonus] = useState('')
  const [why, setWhy] = useState('')
  const [giftId, setGiftId] = useState('')
  const [qty, setQty] = useState('1')
  const [give, setGive] = useState(false) // a coupon for their next order
  const [kind, setKind] = useState<'percent' | 'amount'>('percent')
  const [value, setValue] = useState('')
  const [days, setDays] = useState('30')
  const [least, setLeast] = useState('')
  const body = JSON.stringify({ buyerId: buyer, lines: rows.length && !linesProblem(rows) ? linesOut(rows) : [], couponCode: couponCode || undefined })
  const [asked, setAsked] = useState(body)
  useEffect(() => {
    const t = setTimeout(() => setAsked(body), 400)
    return () => clearTimeout(t)
  }, [body])
  const q = useQuery({
    queryKey: ['rewards', 'sale-options', asked],
    queryFn: () => post<SaleOptions>('/rewards/sale-options', JSON.parse(asked)),
    enabled: open && !!buyer && asked === body, // not while the lines or the buyer are still changing
    retry: false,
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  })
  // An answer about the buyer chosen before this one is not shown.
  const options = buyer && q.data?.buyer.id === buyer ? q.data : undefined

  const points = options?.canBonus ? Math.min(MAX_BONUS, Math.floor(Number(bonus) || 0)) : 0
  const gift = options?.canGift ? options.gifts.find((g) => g.id === giftId) : undefined
  const count = Math.max(1, Math.floor(Number(qty) || 1))
  const problem = gift && count > gift.stock ? `Only ${gift.stock} of ${gift.name} ${gift.stock === 1 ? 'is' : 'are'} in stock` : options?.canGift && giftId && !gift ? 'That gift is not in stock now. Choose another' : ''
  const coupon = options?.canManage && give ? { kind, value: Number(value) || 0, days: Math.max(1, Math.min(365, Math.floor(Number(days) || 30))), minValue: Number(least) || 0 } : undefined
  const couponProblem = !coupon ? '' : !coupon.value ? 'Enter what the coupon gives' : kind === 'percent' && (coupon.value < 0.5 || coupon.value > 100) ? 'A coupon percentage is from 0.5 to 100' : ''
  const given: SaleGiven | undefined =
    points > 0 || gift || coupon
      ? { ...(points > 0 ? { bonusPoints: points, ...(why.trim() ? { bonusNote: why.trim() } : {}) } : {}), ...(gift ? { gift: { giftId: gift.id, qty: count } } : {}), ...(coupon ? { coupon } : {}) }
      : undefined
  return {
    // `settled`: the answer is for the lines on the form now (not the last one, shown while the new one is asked for after the pause).
    options, settled: asked === body && !q.isPlaceholderData, loading: q.isFetching && !options, given, problem: problem || couponProblem,
    bonus, setBonus, why, setWhy, giftId, setGiftId, qty, setQty, gift,
    give, setGive, kind, setKind, value, setValue: (v: string) => setValue(rupeeInput(v)), days, setDays, least, setLeast: (v: string) => setLeast(rupeeInput(v)),
    reset: () => { setBonus(''); setWhy(''); setGiftId(''); setQty('1'); setGive(false); setKind('percent'); setValue(''); setDays('30'); setLeast('') },
  }
}

/** A line for the success message: what was given with the sale. */
export const givenText = (g: SaleGiven | undefined, gift?: { name: string }) =>
  g ? [g.bonusPoints ? `${pts(g.bonusPoints)} bonus points` : '', g.gift && gift ? `a gift (${g.gift.qty > 1 ? `${g.gift.qty} × ` : ''}${gift.name})` : '', g.coupon ? 'a coupon for the next order' : ''].filter(Boolean).join(' and ') : ''
