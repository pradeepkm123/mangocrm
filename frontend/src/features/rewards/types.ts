/** Partner Rewards (docs/CHANNEL_NETWORK_PLAN.md phase F): the shapes the /rewards endpoints send. */

export type Stage = 'distributor' | 'dealer'
export type Scope = 'all' | 'category' | 'brand' | 'product'
export type Tier = { key: string; name: string; min: number; multiplier: number; benefits: string[] }
export type TierState = { tier: Tier; next: (Tier & { needed: number }) | null; progress: number }

export type Account = TierState & {
  available: number; waiting: number; reserved: number; earned: number; redeemed: number; takenBack: number; qualifying: number
}

export type Settings = { enabled: boolean; earnWhen: 'paid' | 'dispatched'; tierBasis: 'lifetime' | '12m'; tiers: Tier[]; updatedAt: string | null; updatedByName: string }

export type ScopeView = { scope: Scope; values: string[]; products: { id: string; name: string }[]; serialOnly: boolean; minQty: number }

export type Rule = ScopeView & {
  id: string; name: string; active: boolean; stages: Stage[]; basis: 'unit' | 'value'; points: number
  /** Value basis: points for every this many paise before GST. */
  per: number | null
  from: string | null; to: string | null; createdAt: string; updatedAt: string
}

export type Who = 'all' | 'distributors' | 'dealers' | 'distributor' | 'dealers_of' | 'partners'
export type CampaignState = 'active' | 'upcoming' | 'ended' | 'stopped'
export type Campaign = ScopeView & {
  id: string; name: string; description: string; kind: 'multiplier' | 'bonus'; multiplier: number | null; points: number | null
  who: Who; partner: { id: string; name: string } | null; partners: { id: string; name: string }[]
  from: string; to: string; state: CampaignState; stoppedAt: string | null; stoppedByName: string; createdAt: string; createdByName: string
  earned: { points: number; units: number; partners: number }
}

export type Member = Account & { id: string; name: string; kind: Stage; code: string; status: string }

/** A campaign open to one partner, in words. */
export type OpenCampaign = {
  id: string; name: string; description: string; kind: 'multiplier' | 'bonus'; multiplier: number | null; points: number | null
  on: string; serialOnly: boolean; minQty: number; from: string; to: string
}

export type MemberDetail = Account & {
  partner: { id: string; name: string; kind: Stage; code: string; status: string }
  waitingSales: { transferId: string; number: string; points: number; since: string }[]
  campaigns: OpenCampaign[]
  /** Where a direct gift goes unless another address is given. */
  address: Address
}

export type EntryKind = 'earned' | 'taken_back' | 'held' | 'adjusted' | 'redeemed' | 'released' | 'target'
export type Entry = {
  id: string; at: string; kind: EntryKind; points: number; balance: number; qualifying: number; text: string
  partner?: { id: string; name: string }
  ref: { transferId: string | null; number: string; returnNumber: string }
  rules: { id: string; name: string }[]; campaigns: { id: string; name: string }[]
  serials: string[]; items: { name: string; qty: number; points: number }[]; note: string
  approval: { how: string; at: string | null; byName: string }
}

export type Overview = {
  enabled: boolean; earnWhen: 'paid' | 'dispatched'; from: string; to: string
  period: { issued: number; earned: number; targets: number; added: number; takenBack: number; held: number; taken: number; redeemed: number }
  now: { available: number; waiting: number; reserved: number; members: number }
  tiers: { key: string; name: string; min: number; members: number }[]
  gifts: GiftCounts
  targets: { open: number; reached: number; missed: number }
}

export type PortalRewards = Account & {
  enabled: boolean; earnWhen: 'paid' | 'dispatched'; tierBasis: 'lifetime' | '12m'; tiers: Tier[]
  waitingSales: { number: string; points: number; since: string }[]
  campaigns: OpenCampaign[]
}

export const ENTRY_LABEL: Record<EntryKind, string> = {
  earned: 'Earned', taken_back: 'Taken back', held: 'Held: unpaid', adjusted: 'By hand', redeemed: 'Redeemed', released: 'Released', target: 'Target bonus',
}
export const WHO_LABEL: Record<Who, string> = {
  all: 'All distributors and dealers', distributors: 'All distributors', dealers: 'All dealers', distributor: 'One distributor', dealers_of: 'One distributor’s dealers', partners: 'Chosen partners',
}
export const STATE_TONE: Record<CampaignState, 'ok' | 'info' | 'neutral' | 'bad'> = { active: 'ok', upcoming: 'info', ended: 'neutral', stopped: 'bad' }

export const pts = (n?: number | null) => `${Number(n || 0).toLocaleString('en-IN')}`
export const signed = (n: number) => (n > 0 ? `+${pts(n)}` : n < 0 ? `−${pts(-n)}` : '0')

// ------------------------------------------------------------------ gifts (phase F2)

export type Photo = { id: string; url: string; name: string } | null
export type Gift = {
  id: string; name: string; description: string; photo: Photo; points: number; stock: number; reserved: number; given: number
  stages: Stage[]; minTier: string | null; partners: { id: string; name: string }[]; from: string | null; to: string | null; active: boolean
  createdAt: string; createdByName: string
}
export type GiftMove = { id: string; at: string; kind: 'added' | 'removed' | 'reserved' | 'released' | 'dispatched'; qty: number; stock: number; reserved: number; orderId: string | null; number: string; note: string; byName: string }
export type Address = { name?: string; phone?: string; address?: string; city?: string; state?: string; pincode?: string }
/** 'purchase': a gift the company sends with a sale of its own (made on the sale form, not in the direct-gift dialog). */
export type GiftReason = 'festival' | 'welcome' | 'achievement' | 'appreciation' | 'anniversary' | 'purchase' | 'other'
export type OrderState = 'requested' | 'approved' | 'dispatched' | 'delivered' | 'rejected' | 'cancelled'
export type GiftOrder = {
  id: string; number: string; kind: 'redemption' | 'direct'; gift: { id: string } | null; name: string; photo: Photo; qty: number; pointsEach: number; points: number
  reason: GiftReason | null; note: string; address: Address; state: OrderState
  carrier: string; tracking: string; dispatchedAt: string | null; deliveredAt: string | null; deliveredBy: 'partner' | 'staff' | null
  decidedAt: string | null; decisionNote: string; createdAt: string
  history: { at: string; state: OrderState; text: string; by: 'partner' | 'staff'; byName: string }[]
  // Staff
  partner?: { id: string; name: string; kind: string }; decidedByName?: string; requestedByName?: string
  // Portal
  canCancel?: boolean; canConfirm?: boolean
}
export type GiftCounts = { requests: number; direct: number; toDispatch: number; onTheWay: number }
export type PortalGift = { id: string; name: string; description: string; photo: Photo; points: number; needed: number; stock: number; to: string | null; lockedTo: string | null }
export type PortalCatalogue = { enabled: boolean; available: number; tier: { key: string; name: string }; address: Address; items: PortalGift[] }

export const REASON_LABEL: Record<GiftReason, string> = { festival: 'Festival', welcome: 'Welcome kit', achievement: 'Achievement', appreciation: 'Appreciation', anniversary: 'Anniversary', purchase: 'With a purchase', other: 'Other' }
export const ORDER_LABEL: Record<OrderState, string> = { requested: 'Waiting for approval', approved: 'Approved', dispatched: 'Dispatched', delivered: 'Delivered', rejected: 'Rejected', cancelled: 'Cancelled' }
export const ORDER_TONE: Record<OrderState, 'warn' | 'info' | 'accent' | 'ok' | 'bad' | 'neutral'> = { requested: 'warn', approved: 'info', dispatched: 'accent', delivered: 'ok', rejected: 'bad', cancelled: 'neutral' }

// ------------------------------------------------------------------ coupons (phase F3)

export type CouponKind = 'percent' | 'amount' | 'free'
export type CouponWho = 'all' | 'distributors' | 'dealers' | 'dealers_of' | 'partners'
export type CouponWhere = 'company' | 'distributors' | 'both'
export type CouponState = 'active' | 'upcoming' | 'ended' | 'used_up' | 'stopped'
type Named = { id: string; name: string }

/** A coupon as staff see it. Money in paise. */
export type Coupon = {
  id: string; code: string; name: string; description: string; kind: CouponKind
  percent: number | null; amount: number | null; freeProduct: Named | null; freeQty: number | null
  maxDiscount: number | null; minValue: number; minQty: number; firstOnly: boolean
  scope: Scope; values: string[]; products: Named[]
  who: CouponWho; partner: Named | null; partners: Named[]; minTier: string | null
  where: CouponWhere; agreed: (Named & { at: string })[]
  from: string; to: string; limitTotal: number | null; limitPerPartner: number | null; used: number
  state: CouponState; stoppedAt: string | null; stoppedByName: string; createdAt: string; createdByName: string
  offer: string; given: { discount: number; partners: number }
}
export type CouponUse = { id: string; at: string; number: string; transferId: string; discount: number; state: 'used' | 'given_back'; givenBackAt: string | null; buyer: Named; seller: { id: string | null; name: string } }

/** A coupon as a distributor or dealer sees it: where it works for it, and how often it used it. */
export type PortalCoupon = {
  id: string; code: string; name: string; description: string; offer: string; on: string
  minValue: number; minQty: number; firstOnly: boolean; from: string; to: string
  state: CouponState | 'used'; usedByMe: number; limitPerPartner: number | null; lockedTo: string | null
  withCompany: boolean; withDistributor: string | null; distributorPending: boolean
}
export type PortalCoupons = {
  kind: Stage
  coupons: PortalCoupon[]
  uses: { id: string; code: string; number: string; transferId: string; discount: number; state: 'used' | 'given_back'; at: string; seller: string }[]
  /** A distributor's: coupons its dealers can use on its bills once it agrees. */
  toAgree?: { id: string; code: string; name: string; description: string; offer: string; on: string; who: CouponWho; from: string; to: string; agreed: boolean; agreedAt: string | null }[]
}

export const COUPON_STATE: Record<CouponState | 'used', [string, 'ok' | 'info' | 'neutral' | 'bad' | 'warn']> = {
  active: ['Running', 'ok'], upcoming: ['Upcoming', 'info'], ended: ['Ended', 'neutral'], used_up: ['Used up', 'neutral'], stopped: ['Stopped', 'bad'], used: ['Used', 'neutral'],
}
export const COUPON_WHO: Record<CouponWho, string> = { all: 'Distributors and dealers', distributors: 'Distributors', dealers: 'Dealers', dealers_of: "One distributor's dealers", partners: 'Chosen partners' }
export const COUPON_WHERE: Record<CouponWhere, string> = { company: 'Buying from the company', distributors: 'Buying from distributors', both: 'Buying from the company or distributors' }

// ------------------------------------------------------------------ sales targets (phase F4)

export type TargetBasis = 'purchases' | 'downstream' | 'end_customer'
export type TargetState = 'upcoming' | 'active' | 'closing' | 'reached' | 'missed' | 'cancelled'
/** A sales target with its progress: `goal`, `achieved`, `left` and `pending` in paise (value) or units (qty). */
export type Target = {
  id: string; name: string; description: string
  partner: { id: string; name: string; kind: Stage | null }
  basis: TargetBasis; measure: 'value' | 'qty'; scope: Scope; values: string[]; products: { id: string; name: string }[]
  from: string; to: string; goal: number; points: number; state: TargetState
  achieved: number; pending: number; pct: number; left: number; daysLeft: number | null
  closedAt: string | null; cancelledAt: string | null; cancelledByName: string; cancelReason: string; createdAt: string; createdByName: string
}
export type PortalTarget = Omit<Target, 'partner' | 'createdByName' | 'cancelledByName'>

export const TARGET_BASIS: Record<TargetBasis, string> = { purchases: 'Purchases', downstream: 'Sales to dealers', end_customer: 'Sales to end customers' }
export const TARGET_STATE: Record<TargetState, [string, 'ok' | 'info' | 'neutral' | 'bad' | 'warn' | 'accent']> = {
  upcoming: ['Upcoming', 'info'], active: ['Running', 'accent'], closing: ['Being closed', 'warn'], reached: ['Reached', 'ok'], missed: ['Missed', 'bad'], cancelled: ['Cancelled', 'neutral'],
}
