import { create } from 'zustand'

type DocSheetState = {
  /** The billing document (invoice, quotation, …) shown in the quick view, or null when it is closed. */
  id: string | null
  open: (id: string) => void
  close: () => void
}

/**
 * The billing document quick view (one for the whole app, mounted by DocSheetHost in App.tsx).
 * Any page can open it: `useDocSheet.getState().open(doc.id)`.
 */
export const useDocSheet = create<DocSheetState>((set) => ({
  id: null,
  open: (id) => set({ id }),
  close: () => set({ id: null }),
}))
