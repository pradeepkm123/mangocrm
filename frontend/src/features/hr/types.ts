import type { FileRef } from '@/lib/types'

export type DayCode = 'present' | 'half' | 'absent' | 'leave' | 'leave_half' | 'holiday' | 'weekoff' | 'company_leave' | 'today' | 'future' | 'na'

export type Punch = {
  at: string
  time: string
  lat?: number
  lng?: number
  accuracy?: number
  distanceM?: number
  officeName?: string
  outside?: boolean
  by?: 'self' | 'admin'
  selfieId?: string
  selfie?: FileRef | null
}

export type Day = {
  date: string
  code: DayCode
  present: number
  absent: number
  leave: number
  paidLeave: number
  unpaidLeave: number
  off: 'holiday' | 'weekoff' | 'company' | null
  extra: boolean
  late: boolean
  lateMinutes: number
  in: string | null
  out: string | null
  minutes: number
  outside: boolean
  missingOut: boolean
  leaveType: string | null
  holiday: string | null
  permissions: { from?: string; to?: string; company: boolean; reason?: string }[]
  pending: string[]
  override: { status: string; reason?: string; byName?: string } | null
  checkIn?: Punch | null
  checkOut?: Punch | null
  corrections?: { byName?: string; at: string; reason: string }[]
}

export type Summary = {
  days: number
  workingDays: number
  elapsedWorking: number
  notJoined: number
  present: number
  halfDays: number
  absent: number
  leave: number
  paidLeave: number
  unpaidLeave: number
  holidays: number
  weekOffs: number
  companyLeave: number
  extraDays: number
  late: number
  permissions: number
  hours: number
  avgIn: string | null
  avgHours: number
  pct: number | null
  lopDays: number
  missingOut: number
  outside: number
}

export type PersonRef = { id: string; name: string; title?: string }

export type LeaveReq = {
  id: string
  userId: PersonRef | string
  kind: 'leave' | 'permission'
  leaveType?: string
  paid: boolean
  from: string
  to: string
  half?: 'first' | 'second'
  fromTime?: string
  toTime?: string
  days: number
  reason: string
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  decidedByName?: string
  decidedAt?: string
  decisionNote?: string
  cancelRequest?: { reason: string; at: string }
  cancelNote?: string
  canDecide?: boolean
  mine?: boolean
  createdAt: string
}

export type Office = { id?: string; name: string; lat: number; lng: number; radius: number }
export type AttSettings = {
  offices: Office[]
  geofence: 'flag' | 'block'
  selfie: 'off' | 'optional' | 'required'
  shiftStart: string
  shiftEnd: string
  graceMinutes: number
  halfDayHours: number
  weeklyOff: number[]
  leaveTypes: { name: string; paid: boolean }[]
}

export type TodayRes = { date: string; now: string; day: Day; checkIn: Punch | null; checkOut: Punch | null; selfies: FileRef[]; settings: AttSettings; pendingRequests: number }

export type RegisterRes = {
  month: string
  today: string
  user: PersonRef
  days: Day[]
  summary: Summary
  requests: LeaveReq[]
  rules: Pick<AttSettings, 'shiftStart' | 'shiftEnd' | 'graceMinutes' | 'halfDayHours' | 'weeklyOff'>
  locked: boolean
}

export type Rank = { user: PersonRef; value: number; late: number }
export type Rankings = { mostAbsent: Rank[]; mostLate: Rank[]; mostHours: Rank[]; bestAttendance: Rank[] }

export type BoardRes = {
  date: string
  today: string
  counts: { total: number; in: number; late: number; notIn: number; leave: number; absent: number; off: number; permission: number }
  people: { user: PersonRef; group: 'in' | 'late' | 'notIn' | 'leave' | 'absent' | 'off'; day: Day }[]
}

// ---------- Payroll ----------
export type SalaryMode = 'monthly' | 'structured'
export type TdsMode = 'none' | 'new' | 'old' | 'fixed'
export type Structure = {
  mode: SalaryMode
  monthly: number
  basic: number
  hra: number
  allowances: number
  gross: number
  pfEnabled: boolean
  pfCapped: boolean
  esiEnabled: boolean
  ptEnabled: boolean
  tds: number
  tdsMode: TdsMode
}
export type PayRulesPerson = { freeLeaveDays: number; freePermissions: number; overtimePerHour: number }
export type HrProfile = {
  employeeCode: string | null
  dob: string | null
  joinDate: string | null
  salary: Structure
  rules: PayRulesPerson
  bank: { accountName: string | null; bankName: string | null; accountMasked: string | null; ifsc: string | null; branch: string | null; upi: string | null }
}
/** The figures behind a slip (both salary models). */
export type SlipCalc = {
  salary: number
  perDay?: number
  halfDay?: number
  monthSalary: number
  leave: number
  absent: number
  halfDays: number
  permissions: number
  present: number
  workingDays: number
  elapsedWorking: number
  freeLeaveDays?: number
  freePermissions?: number
  extraDays?: number
  extraPermissions?: number
  cuts: number
  overtimeMinutes: number
  overtimeRate?: number
  overtime: number
  advance: number
  petrol: number
  pf: number
  esi: number
  pt: number
  tds: number
  statutory: number
  employerPf: number
  employerEsi: number
  otherPlus: number
  otherMinus: number
  weeklyOff: number[]
}
/** One person's slip: live ("so far"), draft or finalised. */
export type SlipView = {
  id: string | null
  userId: string
  month: string
  label: string
  status: 'live' | 'draft' | 'finalised'
  inProgress: boolean
  mode: SalaryMode
  employee: { name: string; title?: string; email?: string; employeeCode?: string; joinDate?: string; roleName?: string; branchId?: string | null; branchName?: string; photoUrl?: string | null }
  structure: { basic: number; hra: number; allowances: number; gross: number }
  attendance: SlipAttendance
  calc: SlipCalc
  earnings: Line[]
  deductions: Line[]
  earned: number
  additions: number
  totalDeductions: number
  net: number
  bank: { accountName: string | null; bankName: string | null; accountMasked: string | null; ifsc: string | null; branch: string | null; upi: string | null }
  company?: { name?: string; address?: string }
}
export type MonthRow = {
  userId: string
  slipId: string | null
  mode: SalaryMode
  status: SlipView['status']
  name: string
  title: string | null
  roleName: string | null
  branchId: string | null
  branchName: string | null
  photoUrl: string | null
  joinDate: string | null
  salary: number
  monthSalary: number
  leave: number
  permissions: number
  absent: number
  halfDays: number
  cuts: number
  advance: number
  petrol: number
  statutory: number
  plus: number
  minus: number
  net: number
}
export type MonthAdvance = {
  id: string
  user: { id: string; name: string; title?: string; photoUrl: string | null }
  kind: 'advance' | 'petrol'
  amount: number
  thisMonth: number
  perMonth: number
  startMonth: string
  givenOn: string
  status: 'active' | 'paused' | 'cancelled'
  note: string | null
  ref: { kind?: string; id?: string | null; label: string } | null
  createdByName: string | null
  locked: boolean
}
export type MonthRes = {
  month: string
  label: string
  inProgress: boolean
  today: string
  final: boolean
  run: { id: string; status: 'draft' | 'finalised'; computedAt?: string; finalisedAt?: string; finalisedByName?: string; notifiedAt?: string } | null
  rows: MonthRow[]
  totals: { people: number; salary: number; cuts: number; advance: number; petrol: number; statutory: number; plus: number; minus: number; net: number }
  advances: MonthAdvance[]
  missing: PersonRef[]
}
export type PrintRes = { month: string; label: string; inProgress: boolean; final: boolean; company: { name?: string; address?: string }; slips: SlipView[] }
export type Line = { key: string; label: string; amount: number }
export type SlipAttendance = { daysInMonth: number; notJoined: number; present: number; halfDays: number; absent: number; paidLeave: number; unpaidLeave: number; holidays: number; weekOffs: number; late: number; lopDays: number; paidDays: number }
export type SlipRow = {
  id: string
  userId: string
  month: string
  label?: string
  status: 'draft' | 'finalised'
  employee: { name: string; title?: string; email?: string; employeeCode?: string; joinDate?: string }
  attendance: SlipAttendance
  earned: number
  additions: number
  totalDeductions: number
  net: number
  statutory: number
  structureGross: number
}
export type Slip = SlipRow & {
  structure: { basic: number; hra: number; allowances: number; gross: number }
  earnings: Line[]
  deductions: Line[]
  bank: { accountName?: string; bankName?: string; accountMasked?: string | null; ifsc?: string; branch?: string; upi?: string }
  company: { name?: string; address?: string }
}
export type Run = {
  id: string
  month: string
  status: 'draft' | 'finalised'
  computedAt?: string
  finalisedAt?: string
  finalisedByName?: string
  notifiedAt?: string
  totals: { employees: number; gross: number; earned: number; statutory: number; adjustmentsPlus: number; adjustmentsMinus: number; net: number }
}
export type RunRes = { month: string; label: string; inProgress: boolean; run: Run | null; slips: SlipRow[]; missing: PersonRef[] }
/** Organization deduction rates. PT slabs: half-year income up to → tax for the half year (paise). */
export type PayRules = {
  pfRate: number
  pfCompanyRate: number
  pfBasicPct: number
  pfWageCap: number
  esiRate: number
  esiCompanyRate: number
  esiLimit: number
  ptState: string
  ptMode: 'monthly' | 'halfyear'
  ptSlabs: { upTo: number | null; amount: number }[]
}
export type Adjustment = { id: string; userId: PersonRef | string; month: string; kind: 'deduction' | 'bonus' | 'advance_recovery' | 'reimbursement'; amount: number; reason: string; ref?: { kind?: string; label?: string }; createdAt: string }
export type Advance = {
  id: string
  userId: PersonRef | string
  kind: 'advance' | 'petrol'
  ref?: { kind?: string; id?: string; label?: string } | null
  amount: number
  givenOn: string
  perMonth: number
  startMonth: string
  status: 'active' | 'paused' | 'cancelled'
  note?: string
  createdByName?: string
  recoveries: { month: string; label: string; amount: number; final: boolean }[]
  recovered: number
  scheduled: number
  outstanding: number
  writtenOff: number
}

export type Holiday = { id: string; date: string; name: string; kind: 'government' | 'festival' | 'special'; isHoliday: boolean; greeting?: string }
