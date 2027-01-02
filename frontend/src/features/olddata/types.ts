/**
 * Old Data: what the API sends (docs/modules/olddata.md). Money is integer paise in every answer; a request carries rupees.
 * The server works every figure out (counts, totals); nothing in the screens adds anything up.
 */

export type KindKey = 'receipt' | 'invoice' | 'customer' | 'vendor' | 'ledger' | 'other'
export type StatusKey = 'received' | 'in_review' | 'filed' | 'imported' | 'returned'
export type FileState = 'pending' | 'filed' | 'imported'
/** Where a spreadsheet of a kind goes: the read-only register, the live Customers or Vendors, or nowhere (it is only filed). */
export type Reads = 'register' | 'live' | null

export type Meta = {
  kinds: { key: KindKey; label: string; reads: Reads }[]
  statuses: { key: StatusKey; label: string }[]
  formats: {
    extensions: string[]
    groups: { label: string; extensions: string[] }[]
    readable: string[]
    /** The accepted kinds in words, for the refusal message. */
    text: string
    /** The kinds that are never accepted, in words. */
    refused: string
  }
  limits: { files: number; fileBytes: number; partyName: number; period: number; note: number; reason: number; reference: number }
  upload: { purpose: string; fileField: string; nameField: string }
  canHandle: boolean
  dedupe: string
  liveBooks: string
}

/** A file the server has stored and that waits to be put in an upload (no link, no bytes). */
export type StoredFile = { id: string; name: string; mime: string; size: number }

export type OwnFile = { name: string; ext: string | null; mime: string | null; size: number }
/** What the sender sees of an upload. */
export type OwnUpload = {
  id: string
  kind: KindKey
  kindLabel: string
  partyName: string | null
  period: string | null
  note: string | null
  status: StatusKey
  statusLabel: string
  returnReason: string | null
  canWithdraw: boolean
  createdAt: string
  updatedAt: string
  files: OwnFile[]
}

export type Paging = { total: number; page: number; limit: number; pages: number }
export type Listed<T, M = object> = { data: T[]; meta: Paging & M }

export type ImportMark = {
  batchId: string
  target: 'register' | 'customers' | 'vendors'
  counts: { total?: number; created?: number; updated?: number; skipped?: number; invalid?: number }
  at: string
  undone: boolean
}
export type Filed = {
  docDate: string | null
  partyName: string | null
  customerId: string | null
  vendorId: string | null
  amount: number | null
  reference: string | null
  note: string | null
  by: string | null
  at: string
}
export type HandledFile = {
  id: string
  name: string
  ext: string | null
  mime: string | null
  size: number
  state: FileState
  readable: boolean
  readError: string | null
  filed: Filed | null
  imports: ImportMark[]
}
/** What Finance and the Super Admin see of an upload. */
export type HandledUpload = {
  id: string
  kind: KindKey
  kindLabel: string
  partyName: string | null
  period: string | null
  note: string | null
  status: StatusKey
  statusLabel: string
  returnReason: string | null
  uploader: { id: string; name: string }
  handledBy: { id: string; name: string } | null
  handledAt: string | null
  createdAt: string
  updatedAt: string
  summary: { files: number; pending: number; filed: number; imported: number }
  files: HandledFile[]
}

export type ArchiveRow = {
  uploadId: string
  fileId: string
  kind: KindKey
  kindLabel: string
  name: string
  ext: string | null
  size: number
  docDate: string | null
  partyName: string | null
  customerId: string | null
  vendorId: string | null
  linkedName: string | null
  amount: number | null
  reference: string | null
  note: string | null
  filedBy: string | null
  filedAt: string
}

export type Sums = { count: number; amount: number; debit: number; credit: number; exact: boolean }
export type RecordRow = {
  id: string
  kind: 'receipt' | 'invoice' | 'ledger'
  kindLabel: string
  date: string
  number: string | null
  partyName: string | null
  description: string | null
  amount: number | null
  debit: number | null
  credit: number | null
  status: string | null
  uploadId: string
  batchId: string
  row: number | null
  createdAt: string
}

export type Target = 'register' | 'customers' | 'vendors'
export type SheetInfo = {
  index: number
  name: string
  hidden: boolean
  rowCount: number
  columnCount: number
  more: boolean
  suggestedHeaderRow: number | null
  rows: { row: number; cells: string[] }[]
}
export type SheetsAnswer = {
  uploadId: string
  fileId: string
  name: string
  kind: KindKey
  kindLabel: string
  target: Target | null
  canImport: boolean
  fields: { key: string; label: string; required: boolean }[] | null
  sheets: SheetInfo[]
  defaultSheet: number
}

export type ImportBody = {
  sheet?: number
  headerRow?: number
  mapping?: Record<string, string>
  update?: boolean
  negatives?: boolean
}
export type PreviewRow = { row: number; data: Record<string, unknown>; errors: string[]; notes?: string[]; duplicate: boolean; action: 'create' | 'update' | 'skip' | 'repeat' | 'error' }
export type PreviewAnswer = {
  uploadId: string
  fileId: string
  kind: KindKey
  target: Target
  sheet: { index: number; name: string }
  headerRow: number
  total: number
  valid: number
  creates: number
  updates: number
  invalid: number
  duplicates: number
  columns: string[]
  headers: { key: string; label: string }[]
  matched: Record<string, string | null>
  fields: { key: string; label: string; required: boolean }[]
  matchedBy: string
  unmatched: string[]
  rows: PreviewRow[]
  /** Register kinds only: what would be added, added up by the server. */
  totals?: Sums
}
export type CommitAnswer = {
  batchId: string
  uploadId: string
  fileId: string
  kind: KindKey
  target: Target
  repeated: boolean
  counts: { total: number; created: number; updated: number; skipped: number; invalid: number }
  errors: { row: number; message: string }[]
  notes: { row: number; message: string }[]
  totals: Sums | null
  upload: HandledUpload
}

export type OpenedFile = { url: string; name: string; ext: string | null; expiresAt: string; expiresInSeconds: number }

/** A customer or a vendor the filing form can link a paper to. */
export type LinkPick = { id: string; name: string; detail: string }
