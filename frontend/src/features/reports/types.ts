/** Shapes of /staff-report. Money is paise; a figure the viewer may not see is absent. */
export type Columns = {
  leads: boolean; billing: boolean; calls: boolean; services: boolean; warranty: boolean
  money: boolean; field: boolean; attendance: boolean; whatsapp: boolean
}
export type Range = { from: string; to: string; today: string; days: number }
type NV = { n: number; value: number }
export type AttSum = { present: number; late: number; leave: number; absent: number; halfDays: number; workingDays?: number; weekOffs?: number; holidays?: number }

export type Figures = {
  leads?: number; converted?: number; followups?: number
  quotations?: NV; invoices?: NV
  calls?: { n: number; minutes: number }
  ticketsMade?: number; servicesDone?: number; servicesOpen?: number; servicesBilled?: number
  warranty?: number
  collected?: { n: number; total: number; cash: number; other: number }
  visits?: number; fieldDays?: number; km?: number
  travel?: { allowance: number; petrol: number; total: number }
  attendance?: AttSum | null
}
export type StaffRow = Figures & { id: string; name: string; role: string; branchId: string | null }
export type Leader = { id: string; name: string; role: string; value: number; sub: string } | null

export type StaffReport = {
  range: Range
  columns: Columns
  rows: StaffRow[]
  totals: Figures
  highlights: { converted?: Leader; calls?: Leader; collected?: Leader; services?: Leader }
}

export type Person = { id: string; name: string; role: string; branchId?: string | null }

export type PersonReport = {
  range: Range
  columns: Columns
  person: Person
  row: StaffRow
  services?: { id: string; ticketNo: number; kind: string; issueType: string; status: string; date: string; customer: string; company: string; role: 'Technician' | 'Helper'; amount?: number; open?: boolean }[]
  money?: { id: string; date: string; mode: string; amount: number; reference: string; customer: string; ticketNo: number | null; serviceId: string | null; doc: { id: string; number: string; type: string } | null; open?: boolean }[]
  docs?: { id: string; type: 'quotation' | 'invoice'; number: string; date: string; status: string; total: number; customer: string; open?: boolean }[]
  attendance?: { date: string; code: string; label: string; in: string | null; out: string | null; late: boolean; minutes: number; missingOut: boolean }[]
  fieldDays?: { id: string; date: string; km: number; allowance: number; petrol: number; visits: number; startedAt: string; endedAt: string | null }[]
  leads?: { id: string; leadNo: number; name: string; company: string; phone: string; stage: string; value: number; createdAt: string; open?: boolean }[]
}

export type HistoryEvent = { at: string; day: string; kind: string; text: string }
export type History = { range: Range; columns: Columns; person: Person; events: HistoryEvent[]; more: boolean }
