/** Partner Rewards (docs/CHANNEL_NETWORK_PLAN.md phase F): the shapes the /rewards endpoints send. */

export type Stage = 'distributor' | 'dealer'
export type Scope = 'all' | 'category' | 'brand' | 'product'
/** A tier as a partner's own stage sees it: `min` is in the settings' unit (points, or paise of purchases in the last 12 months). */
export type Tier = { key: string; name: string; min: number; multiplier: number; benefits: string[] }
export type TierUnit = 'points' | 'rupees'
export type TierBasis = 'lifetime' | '12m' | 'purchases12m'
export type TierState = { tier: Tier; next: (Tier & { needed: number }) | null; progress: number; unit: TierUnit }
/** What one stage sets for a tier on its own: null is the tier's own figure. `minValue` is paise of purchases (before GST). */
export type StageFigures = { min: number | null; minValue: number | null; multiplier: number | null }
/** A tier in the settings: its own figures, what each stage sets, and what each stage ends up with. */
export type SettingsTier = Tier & { minValue: number | null; distributor: StageFigures; dealer: StageFigures; effective: { distributor: { min: number; minValue: number | null; multiplier: number }; dealer: { min: number; minValue: number | null; multiplier: number } } }
/** The badge on a partner's Rewards page ("Gold member"). */
export type TierBadge = { key: string; name: string; label: string; multiplier: number; unit: TierUnit; qualifying: number; progress: number; next: { key: string; name: string; min: number; needed: number } | null }

export type Account = TierState & {
  available: number; waiting: number; reserved: number; earned: number; redeemed: number; takenBack: number; qualifying: number
  /** Points that lapsed unused. */
  expired: number
}

export type Settings = { enabled: boolean; earnWhen: 'paid' | 'dispatched'; /** What one point is worth, in paise: null until the company says (no rupee figure is guessed). */ pointValue: number | null; tierBasis: TierBasis; unit: TierUnit; tiers: SettingsTier[]; updatedAt: string | null; updatedByName: string; /** Points by hand above this need a second person; null: off. */ approvalLimit?: number | null; /** Points lapse after this many months (null: never), counted from `expirySince` for points held then. */ expiryMonths: number | null; expirySince: string | null }

/** Points about to lapse (`on` is false when points do not expire). `day` is the last day they can be used. */
export type Expiring = { on: boolean; months: number | null; since: string | null; soonDays: number; soon: number; next: { day: string; points: number } | null; upcoming: { day: string; points: number }[] }

export type ScopeView = { scope: Scope; values: string[]; products: { id: string; name: string }[]; serialOnly: boolean; minQty: number }

export type Rule = ScopeView & {
  id: string; name: string; active: boolean; stages: Stage[]; basis: 'unit' | 'value'; points: number
  /** 'early': bonus points for paying an invoice within `withinDays` days of its date (no products). */
  kind: 'purchase' | 'early'; withinDays: number | null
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

export type Member = Account & { id: string; name: string; kind: Stage; code: string; status: string; frozen?: boolean }

/** Rewards frozen by the company (the partner sees the reason, not the person). */
export type Frozen = { reason: string; since: string | null; byName?: string }
/** Points by hand above the company's limit, waiting for a second person (or decided). */
export type Adjustment = {
  id: string; partner: { id: string; name: string; kind: Stage | null }; points: number; qualifying: boolean; reason: string
  batchId: string | null; reversalOf: string | null; state: 'pending' | 'approved' | 'rejected' | 'withdrawn'; requestedByName: string; requestedAt: string
  /** Asked by the person looking: someone else decides it (the asker may only withdraw it). */
  mine: boolean
  decidedByName: string; decidedAt: string | null; decisionReason: string
}
/** One batch of points by hand: what happened for each partner. */
export type BulkResult = {
  batchId: string; points: number; done: number; waiting: number; failed: number
  results: { partnerId: string; name: string; kind: Stage | null; status: 'done' | 'waiting' | 'failed'; message: string }[]
}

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
  expiring: Expiring
  frozen?: Frozen | null
}

export type EntryKind = 'earned' | 'taken_back' | 'held' | 'adjusted' | 'redeemed' | 'released' | 'target' | 'expired'
export type Entry = {
  id: string; at: string; kind: EntryKind; points: number; balance: number; qualifying: number; text: string
  partner?: { id: string; name: string; kind: Stage | null }
  /** Who did it (staff only): the person for points by hand and gift decisions, empty for the programme's own entries. */
  byName?: string
  /** Where the entry came from. `seller` is set for a sale: the company's own or one of a distributor's. */
  ref: { transferId: string | null; number: string; returnNumber: string; orderId: string | null; targetId: string | null; couponId: string | null; seller?: 'company' | 'distributor' | null }
  rules: { id: string; name: string }[]; campaigns: { id: string; name: string }[]
  serials: string[]; items: { name: string; qty: number; points: number }[]; note: string
  approval: { how: string; at: string | null; byName: string }
  /** Points by hand: the batch they were given in, whether this line undoes another, and whether it was itself undone. */
  batchId?: string | null; reversal?: boolean; reversed?: boolean
  /** Staff only: this line may be reversed. */
  reversible?: boolean
}

export type PartnerCount = { total: number; active: number; withPoints: number }
/** Points issued and redeemed for each of the last 6 or 12 months (GET /rewards/overview/series). */
export type MonthPoints = { month: string; issued: number; redeemed: number; takenBack: number }
export type PointSeries = { months: number; from: string; to: string; items: MonthPoints[]; totals: { issued: number; redeemed: number; takenBack: number } }

export type Overview = {
  enabled: boolean; earnWhen: 'paid' | 'dispatched'; from: string; to: string
  period: { issued: number; earned: number; targets: number; added: number; takenBack: number; held: number; taken: number; redeemed: number; expired: number }
  now: { available: number; waiting: number; reserved: number; members: number; outstanding: number }
  partners: { distributors: PartnerCount; dealers: PartnerCount }
  allTime: { issued: number; redeemed: number }
  coupons: { active: number }
  tiers: { key: string; name: string; min: number; members: number }[]
  gifts: GiftCounts
  targets: { open: number; reached: number; missed: number }
}

export type PortalRewards = Account & {
  enabled: boolean; earnWhen: 'paid' | 'dispatched'; tierBasis: TierBasis; tiers: Tier[]; badge: TierBadge
  waitingSales: { number: string; points: number; since: string }[]
  campaigns: OpenCampaign[]
  expiring: Expiring
  frozen?: Frozen | null
}

export const ENTRY_LABEL: Record<EntryKind, string> = {
  earned: 'Earned', taken_back: 'Taken back', held: 'Held: unpaid', adjusted: 'By hand', redeemed: 'Redeemed', released: 'Released', target: 'Target bonus', expired: 'Expired',
}
/** The colour of an entry's badge (a badge tone of components/ui/misc). */
export const ENTRY_TONE: Record<EntryKind, 'ok' | 'bad' | 'warn' | 'info' | 'accent' | 'neutral'> = { earned: 'ok', target: 'ok', adjusted: 'accent', taken_back: 'bad', held: 'warn', redeemed: 'info', released: 'neutral', expired: 'warn' }
export const WHO_LABEL: Record<Who, string> = {
  all: 'All distributors and dealers', distributors: 'All distributors', dealers: 'All dealers', distributor: 'One distributor', dealers_of: 'One distributor’s dealers', partners: 'Chosen partners',
}
export const STATE_TONE: Record<CampaignState, 'ok' | 'info' | 'neutral' | 'bad'> = { active: 'ok', upcoming: 'info', ended: 'neutral', stopped: 'bad' }

export const pts = (n?: number | null) => `${Number(n || 0).toLocaleString('en-IN')}`
/** A tier figure in the unit it is in: points, or rupees (the API sends paise). */
export const tierAmount = (unit: TierUnit | undefined, n?: number | null) => (unit === 'rupees' ? `₹${(Number(n || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : pts(n))
export const signed = (n: number) => (n > 0 ? `+${pts(n)}` : n < 0 ? `−${pts(-n)}` : '0')

// ------------------------------------------------------------------ gifts (phase F2)

export type Photo = { id: string; url: string; name: string } | null
export type Gift = {
  id: string; name: string; description: string; photo: Photo; points: number; stock: number; reserved: number; given: number
  /** Staff only: what one unit cost (paise; null when nobody entered it), what the units on hand cost, and the level the company is told at. */
  purchaseCost: number | null; stockValue: number | null; lowStockAt: number | null
  stages: Stage[]; minTier: string | null; partners: { id: string; name: string }[]; from: string | null; to: string | null; active: boolean
  createdAt: string; createdByName: string
}
export type GiftMove = { id: string; at: string; kind: 'added' | 'removed' | 'reserved' | 'released' | 'dispatched'; qty: number; stock: number; reserved: number; orderId: string | null; number: string; note: string; byName: string }
export type Address = { name?: string; phone?: string; address?: string; city?: string; state?: string; pincode?: string }
/** 'purchase': a gift the company sends with a sale of its own (made on the sale form, not in the direct-gift dialog). */
export type GiftReason = 'festival' | 'welcome' | 'achievement' | 'appreciation' | 'anniversary' | 'purchase' | 'other'
export type OrderState = 'requested' | 'approved' | 'packed' | 'dispatched' | 'delivered' | 'rejected' | 'cancelled'
/** The courier's own tracking page, when the courier is one it knows (otherwise null and the number is plain text). */
export type TrackLink = { courier: string; label: string; url: string; withNumber: boolean }
export type GiftOrder = {
  id: string; number: string; kind: 'redemption' | 'direct'; gift: { id: string } | null; name: string; photo: Photo; qty: number; pointsEach: number; points: number
  reason: GiftReason | null; note: string; address: Address; state: OrderState
  carrier: string; tracking: string; track: TrackLink | null; packedAt: string | null; dispatchedAt: string | null; deliveredAt: string | null; deliveredBy: 'partner' | 'staff' | null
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
export const ORDER_LABEL: Record<OrderState, string> = { requested: 'Waiting for approval', approved: 'Approved', packed: 'Packed', dispatched: 'Dispatched', delivered: 'Delivered', rejected: 'Rejected', cancelled: 'Cancelled' }
/** The same states in the partner's words (the partner sees "Being packed"). */
export const PORTAL_ORDER_LABEL: Record<OrderState, string> = { ...ORDER_LABEL, packed: 'Being packed' }
export const ORDER_TONE: Record<OrderState, 'warn' | 'info' | 'accent' | 'ok' | 'bad' | 'neutral'> = { requested: 'warn', approved: 'info', packed: 'info', dispatched: 'accent', delivered: 'ok', rejected: 'bad', cancelled: 'neutral' }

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
  offer: string; given: { discount: number; partners: number; owed: number }
  /** Who pays the discount on a distributor's bill, and the company's percent when shared. */
  fundedBy: CouponFunder; companyShare: number | null
  /** Which purchases it is for: any, only on credit, or only paid in full. */
  purchases: CouponPurchases
  /** An offer partners buy with points (`claimDays`: how long the bought coupon lasts), or a personal coupon bought from one. */
  pointsCost: number | null; claimDays: number | null
  bought: { offerId: string; points: number; partner: Named } | null
}
export type CouponFunder = 'seller' | 'company' | 'shared'
export type CouponPurchases = 'both' | 'credit' | 'full'
/** What a purchase limit means, in one line (the sale's due date decides; a distributor's bill uses its dealer's credit days). */
export const PURCHASES_RULE: Record<CouponPurchases, string> = {
  both: '',
  credit: 'Only for purchases on credit (due after the day of the sale)',
  full: 'Only for purchases paid in full (not due on a later day)',
}

/** A coupon use the company owes a distributor something for (paise). `over`: settled for more than is owed now (goods came back). */
export type ReimbursementState = 'due' | 'waiting' | 'settled' | 'cancelled'
export type SettleMethod = 'credit_note' | 'payment'
export type Reimbursement = {
  id: string; at: string; number: string; transferId: string; code: string; distributor: Named; dealer: Named
  discount: number; share: number; owed: number; returned: number; amount: number; state: ReimbursementState
  settled: { at: string; method: SettleMethod; reference: string; note: string; amount: number; byName?: string } | null
  over: number
}
export type ReimbursementTotals = { toPay: number; waiting: number; settled: number; recover: number }
export const SETTLE_METHOD: Record<SettleMethod, string> = { credit_note: 'Credit note', payment: 'Payment' }
export const REIMBURSEMENT_STATE: Record<ReimbursementState, [string, 'ok' | 'info' | 'neutral' | 'warn']> = {
  due: ['To reimburse', 'warn'], waiting: ['Waiting for dispatch', 'info'], settled: ['Settled', 'ok'], cancelled: ['Cancelled', 'neutral'],
}
export type CouponUse = { id: string; at: string; number: string; transferId: string; discount: number; state: 'used' | 'given_back'; givenBackAt: string | null; buyer: Named; seller: { id: string | null; name: string } }

/** A coupon as a distributor or dealer sees it: where it works for it, and how often it used it. */
export type PortalCoupon = {
  id: string; code: string; name: string; description: string; offer: string; on: string
  minValue: number; minQty: number; firstOnly: boolean; from: string; to: string
  state: CouponState | 'used'; usedByMe: number; limitPerPartner: number | null; lockedTo: string | null
  withCompany: boolean; withDistributor: string | null; distributorPending: boolean
  purchases: CouponPurchases
  /** A coupon this partner bought with points: how many, and whether they came back (stopped before it was used). */
  points: number | null; refunded: boolean
}
/** A coupon offer a partner can buy with its points. */
export type PortalOffer = {
  id: string; code: string; name: string; description: string; offer: string; on: string
  minValue: number; minQty: number; firstOnly: boolean; purchases: CouponPurchases; to: string
  pointsCost: number; claimDays: number; bought: number; limitPerPartner: number | null; left: number | null
  withCompany: boolean; withDistributor: string | null
  /** Why it cannot be bought now, or null. */
  blocked: string | null
}
export type PortalCoupons = {
  kind: Stage
  coupons: PortalCoupon[]
  offers: PortalOffer[]
  points: { available: number; frozen: boolean; enabled: boolean }
  uses: { id: string; code: string; number: string; transferId: string; discount: number; state: 'used' | 'given_back'; at: string; seller: string }[]
  /** A distributor's: coupons its dealers can use on its bills once it agrees. */
  toAgree?: { id: string; code: string; name: string; description: string; offer: string; on: string; who: CouponWho; from: string; to: string; agreed: boolean; agreedAt: string | null; fundedBy: CouponFunder; companyShare: number | null; pointsCost: number | null }[]
  /** A distributor's: what the company owes it for the coupons it funds (no staff names; the latest 50). */
  reimbursements?: { items: Reimbursement[]; totals: ReimbursementTotals }
}

export const COUPON_STATE: Record<CouponState | 'used', [string, 'ok' | 'info' | 'neutral' | 'bad' | 'warn']> = {
  active: ['Running', 'ok'], upcoming: ['Upcoming', 'info'], ended: ['Ended', 'neutral'], used_up: ['Used up', 'neutral'], stopped: ['Stopped', 'bad'], used: ['Used', 'neutral'],
}
export const COUPON_WHO: Record<CouponWho, string> = { all: 'Distributors and dealers', distributors: 'Distributors', dealers: 'Dealers', dealers_of: "One distributor's dealers", partners: 'Chosen partners' }
export const COUPON_WHERE: Record<CouponWhere, string> = { company: 'Buying from the company', distributors: 'Buying from distributors', both: 'Buying from the company or distributors' }

// ------------------------------------------------------------------ sales targets (phase F4)

export type TargetBasis = 'purchases' | 'downstream' | 'end_customer' | 'group' | 'collection'
export type TargetState = 'upcoming' | 'active' | 'closing' | 'reached' | 'missed' | 'cancelled'
export type TargetRewardType = 'points' | 'coupon' | 'gift' | 'benefit'
/** The terms of a coupon, gift or benefit reward, money in paise. */
export type TargetReward = {
  couponKind?: 'percent' | 'amount'; percent?: number; amount?: number; maxDiscount?: number | null; minValue?: number; days?: number; where?: CouponWhere
  giftId?: string; giftName?: string; qty?: number; benefit?: string
}
/** A sales target with its progress: `goal`, `achieved`, `left` and `pending` in paise (value) or units (qty). */
export type Target = {
  id: string; name: string; description: string
  partner: { id: string; name: string; kind: Stage | null }
  basis: TargetBasis; measure: 'value' | 'qty'; scope: Scope; values: string[]; products: { id: string; name: string }[]
  from: string; to: string; goal: number; points: number; state: TargetState
  /** What reaching it gives, and whether it has been given ('owed': still to be done by the company). */
  rewardType: TargetRewardType; rewardText: string; reward: TargetReward | null; rewardState: 'owed' | 'given' | null
  rewardRef: { code: string; couponTo: string | null; orderNumber: string; orderState: string | null } | null
  fulfilledAt: string | null; fulfilledByName: string; fulfilNote: string
  achieved: number; pending: number; pct: number; left: number; daysLeft: number | null
  closedAt: string | null; cancelledAt: string | null; cancelledByName: string; cancelReason: string; createdAt: string; createdByName: string
}
export type PortalTarget = Omit<Target, 'partner' | 'createdByName' | 'cancelledByName' | 'fulfilledByName' | 'fulfilNote'>

export const TARGET_BASIS: Record<TargetBasis, string> = { purchases: 'Purchases', downstream: 'Sales to dealers', end_customer: 'Sales to end customers', group: 'Group purchases', collection: 'Payment collection' }
export const TARGET_STATE: Record<TargetState, [string, 'ok' | 'info' | 'neutral' | 'bad' | 'warn' | 'accent']> = {
  upcoming: ['Upcoming', 'info'], active: ['Running', 'accent'], closing: ['Being closed', 'warn'], reached: ['Reached', 'ok'], missed: ['Missed', 'bad'], cancelled: ['Cancelled', 'neutral'],
}

// ------------------------------------------------------------------ the Membership tiers tab

/** One tier for the tab: what each stage needs and earns at it, and how many members of each stage are in it. */
export type TierCard = { key: string; name: string; benefits: string[] } & Record<Stage, { min: number | null; multiplier: number; members: number }>
/** GET /rewards/tiers: each tier for distributors and dealers with the members in it, and who is close to the next tier. */
export type TiersView = {
  basis: TierBasis; unit: TierUnit; asOf: string | null; canGoDown: boolean
  total: Record<Stage, number>
  tiers: TierCard[]
  close: Record<Stage, { id: string; name: string; tier: string; next: string; needed: number; progress: number }[]>
}
