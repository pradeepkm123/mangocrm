/** What the HR reports page reads from /hrms/reports (docs/modules/hrms.md, "Phase H7"). Nothing here lists a report: the catalogue does. */

export type Option = { key: string; label: string }

/** A filter as the catalogue describes it: its kind decides the field the page draws and how it is checked. */
export type FilterDef =
  | { key: string; label: string; type: 'date' | 'id' | 'bool' }
  | { key: string; label: string; type: 'enum'; options: Option[] }
  | { key: string; label: string; type: 'int'; min: number; max: number }

export type ColumnDef = { key: string; label: string; type: 'text' | 'number' | 'bool' }

export type ReportDef = {
  key: string
  title: string
  counts: string
  filters: FilterDef[]
  columns: ColumnDef[]
  exportable: boolean
  /** The book value report: every figure is a planning estimate. */
  estimate: boolean
  notice: string | null
  /** Every run of this report is written to the audit history (it shows amounts). */
  recordsEachLook: boolean
}

export type Catalogue = {
  reports: ReportDef[]
  limits: { pageSize: number; exportRows: number; readRows: number }
  note: string
}

export type Cell = string | number | boolean | null | undefined
export type Row = Record<string, Cell>

export type RunData = {
  report: { key: string; title: string; estimate: boolean; notice: string | null }
  /** The filters as the server applied them (a person held to one branch is held to it). */
  filters: Record<string, unknown>
  columns: ColumnDef[]
  rows: Row[]
  /** Worked out on the server, in a shape that differs by report: the page prints what is there and adds nothing. */
  totals: Record<string, unknown> | null
  notes: string[]
  truncated: boolean
  /** The number of records the answer was counted from when `truncated` (a report may have a smaller cap of its own than the catalogue's `readRows`). */
  cap?: number
  today: string
}
export type Meta = { total: number; page: number; limit: number; pages: number }
export type Run = { data: RunData; meta: Meta }
