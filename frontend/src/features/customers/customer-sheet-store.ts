import { create } from 'zustand'

type CustomerSheetState = {
  /** The customer shown in the quick view, or null when it is closed. */
  id: string | null
  open: (id: string) => void
  close: () => void
}

/**
 * The customer quick view (one for the whole app, mounted by CustomerSheetHost in App.tsx).
 * Any page can open it: `useCustomerSheet.getState().open(customer.id)`.
 */
export const useCustomerSheet = create<CustomerSheetState>((set) => ({
  id: null,
  open: (id) => set({ id }),
  close: () => set({ id: null }),
}))
