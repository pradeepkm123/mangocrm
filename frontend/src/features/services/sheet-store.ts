import { create } from 'zustand'

type TicketSheetState = {
  /** The service ticket shown in the quick-view panel, or null when it is closed. */
  id: string | null
  /** Section to scroll to when the panel opens, e.g. 'assign' for "Unassigned · tap to assign". */
  focus: 'assign' | null
  open: (id: string, focus?: 'assign') => void
  close: () => void
}

/**
 * The service ticket quick-view panel (one for the whole app, mounted by TicketSheetHost in App.tsx).
 * Any page can open it: `useTicketSheet.getState().open(ticket.id)`.
 */
export const useTicketSheet = create<TicketSheetState>((set) => ({
  id: null,
  focus: null,
  open: (id, focus) => set({ id, focus: focus ?? null }),
  close: () => set({ id: null, focus: null }),
}))
