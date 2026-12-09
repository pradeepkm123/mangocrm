import { create } from 'zustand'

type LeadSheetState = {
  /** The lead shown in the quick-view panel, or null when it is closed. */
  id: string | null
  open: (id: string) => void
  close: () => void
}

/**
 * The lead quick-view panel (one for the whole app, mounted by LeadSheetHost in App.tsx).
 * Any page can open it: `useLeadSheet.getState().open(lead.id)`.
 */
export const useLeadSheet = create<LeadSheetState>((set) => ({
  id: null,
  open: (id) => set({ id }),
  close: () => set({ id: null }),
}))
