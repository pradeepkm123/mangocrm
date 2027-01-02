/** What the server sends at GET /hrms/access (docs/modules/hrms.md, "Phase H7"): read only, nothing here is typed by anyone. */
export type Holder = {
  id: string
  name: string
  status: string
  lastLoginAt: string | null
  role: { id: string; key: string; name: string; worksLike: string | null }
  branch: { id: string; name: string | null } | null
}

export type AccessRole = {
  id: string
  key: string
  name: string
  worksLike: string | null
  scope: string
  system: boolean
  inLock: boolean
  listsManage: boolean
  listsSelf: boolean
  members: number
}

export type Change = {
  id: string
  action: string
  at: string
  entity: string | null
  entityId: string | null
  actor: { id: string | null; name: string | null }
  touchesLock: boolean
  /** Ids, counts and words of the action only: the server sends no name of a role and no list of permissions. */
  detail: Record<string, unknown>
}

export type AccessOverview = {
  readOnly: boolean
  note: string
  lock: {
    permission: string
    label: string
    grantedTo: { key: string; name: string; why: string }[]
    assignedBy: string
    notHeldBy: string[]
    employees: { key: string; label: string }[]
    rules: string[]
  }
  manage: { total: number; active: number; holders: Holder[] }
  self: { total: number; byRole: { roleKey: string; roleName: string; count: number }[] }
  roles: AccessRole[]
  recentChanges: { items: Change[]; note: string }
  truncated: boolean
}
