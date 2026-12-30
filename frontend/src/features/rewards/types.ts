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
