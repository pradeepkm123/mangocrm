import { create } from 'zustand'

/**
 * Branch picked in the topbar switcher (multi-branch companies). Sent as the X-Branch header on
 * every API call; the server narrows lists to that branch and ignores ids that are not its own.
 * null = all branches.
 */
const KEY = 'crm:branch'
const initial = (() => {
  try { return localStorage.getItem(KEY) || null } catch { return null }
})()

type BranchState = { branchId: string | null; setBranch: (id: string | null) => void }

export const useBranch = create<BranchState>((set) => ({
  branchId: initial,
  setBranch: (branchId) => {
    try {
      if (branchId) localStorage.setItem(KEY, branchId)
      else localStorage.removeItem(KEY)
    } catch { /* private mode */ }
    set({ branchId })
  },
}))
