/** Warehouses (docs/CHANNEL_NETWORK_PLAN.md H3): the API's shapes (backend/src/modules/stores). */
export type Ref = { id: string; name: string }
export type Bin = { code: string; rack: string; shelf: string; bin: string; note: string }
export type WarehouseBase = {
  id: string; name: string; code: string; main: boolean; status: 'active' | 'inactive'
  address: string; city: string; pincode: string; branch: Ref | null; manager: Ref | null; capacity: number; bins: Bin[]; note: string
}
export type WarehouseRow = WarehouseBase & {
  qty: number; value: number; products: number; serials: number; utilisation: number | null; openTransfers: number
  lastAudit: { number: string; state: AuditState; at: string } | null
}
export type WarehouseList = { items: WarehouseRow[]; transit: number; missing: number }
export type WarehouseDetail = WarehouseBase & {
  stock: { productId: string; name: string; sku: string; brand: string; category: string; unit: string; qty: number; value: number; bin: string; serials: number }[]
  totals: { qty: number; value: number }
  negative: string[]
  moves: { at: string; name: string; qty: number; kind: MoveKind; ref: string; byName: string }[]
}
export type MoveKind = 'transfer_out' | 'transfer_in' | 'found' | 'written_off' | 'audit' | 'drawn'
export const MOVE_LABEL: Record<MoveKind, string> = {
  transfer_out: 'Sent on a transfer', transfer_in: 'Received on a transfer', found: 'Found after a transfer', written_off: 'Written off', audit: 'Stock audit', drawn: 'Taken by a sale',
}

export type Overview = {
  warehouses: { id: string; name: string; code: string; main: boolean; qty: number }[]
  statuses: { key: string; label: string; qty: number; note: string }[]
  brands: { brand: string; qty: number; value: number; products: number }[]
  items: { productId: string; name: string; sku: string; brand: string; category: string; unit: string; warehouses: number[]; total: number; transit: number; missing: number; value: number }[]
  total: number; page: number; limit: number
  totals: { qty: number; value: number }
}

export type TransferState = 'requested' | 'dispatched' | 'short' | 'received' | 'closed' | 'cancelled'
export type TransferRef = { id: string; name: string; code: string; main: boolean }
export type Transfer = {
  id: string; number: string; state: TransferState; from: TransferRef | null; to: TransferRef | null; note: string; vehicle: string
  lines: { productId: string; name: string; unit: string; qty: number; serials: string[]; received: number; receivedSerials: string[]; found: number; writtenOff: number; short: number; missingSerials: string[] }[]
  units: number
  requestedByName: string; requestedAt: string
  dispatchedAt: string | null; dispatchedByName: string
  receivedAt: string | null; receivedByName: string; receiptNote: string
  closedAt: string | null; cancelledAt: string | null
  history: { at: string; byName: string; text: string }[]
  can: { dispatch: boolean; cancel: boolean; receive: boolean; found: boolean; writeOff: boolean }
}

export type AuditState = 'counting' | 'submitted' | 'approved' | 'rejected'
export type AuditLine = {
  productId: string; name: string; brand: string; category: string; unitCost: number
  expected: number; counted: number | null; diff: number | null; value: number
  expectedSerials: string[]; scanned: string[]; missingSerials: string[]; extraSerials: { serial: string; where: string; otherProduct: boolean }[]; note: string
}
export type Audit = {
  id: string; number: string; state: AuditState; warehouse: TransferRef | null
  scope: { kind: 'all' | 'brand' | 'category'; value: string }; note: string
  lines?: AuditLine[]
  totals: { products: number; counted: number; expected: number; found: number; excess: number; shortage: number; value: number; missingSerials: number; extraSerials: number }
  startedByName: string; startedAt: string; submittedByName: string; submittedAt: string | null
  decidedByName: string; decidedAt: string | null; decisionNote: string
  result: { excess: number; shortage: number; stockChange: number; value: number; missingSerials: string[]; movedSerials: string[] } | null
  can: { count: boolean; submit: boolean; decide: boolean }
}

export const TRANSFER_STATE: Record<TransferState, [string, 'neutral' | 'ok' | 'bad' | 'warn' | 'info' | 'accent']> = {
  requested: ['Waiting for approval', 'warn'], dispatched: ['On the way', 'info'], short: ['Arrived short', 'bad'],
  received: ['Received', 'ok'], closed: ['Closed', 'ok'], cancelled: ['Cancelled', 'neutral'],
}
export const AUDIT_STATE: Record<AuditState, [string, 'neutral' | 'ok' | 'bad' | 'warn' | 'info' | 'accent']> = {
  counting: ['Counting', 'info'], submitted: ['Waiting for approval', 'warn'], approved: ['Approved', 'ok'], rejected: ['Rejected', 'bad'],
}
export const serialsIn = (text: string) => [...new Set(text.split(/[\s,;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))]
