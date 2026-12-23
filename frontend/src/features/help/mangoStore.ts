import { create } from 'zustand'

/**
 * What the orb and the panel share while Mango works: the panel minimised (voice mode goes on behind
 * it), voice mode on, and a "Hey Mango" heard while the panel was closed (with what was said after it).
 */
type MangoUi = {
  minimized: boolean
  talking: boolean
  wake: { text: string; at: number } | null
  /** Bumped when "Hey Mango" is turned on or off on this device, so the orb follows at once. */
  handsFreeTick: number
  /** A question to answer as soon as the panel opens (the morning briefing's notification link). */
  ask: string | null
  setAsk: (q: string | null) => void
  setMinimized: (v: boolean) => void
  setTalking: (v: boolean) => void
  setWake: (w: MangoUi['wake']) => void
}
export const useMango = create<MangoUi>((set) => ({
  minimized: false,
  talking: false,
  wake: null,
  handsFreeTick: 0,
  ask: null,
  setAsk: (ask) => set({ ask }),
  setMinimized: (minimized) => set({ minimized }),
  setTalking: (talking) => set({ talking }),
  setWake: (wake) => set({ wake }),
}))

/** "Hey Mango" on this device, for this person (their own choice; the company may switch it off). */
const handsFreeKey = (userId: string) => `mango:handsfree:${userId}`
export const handsFreeOn = (userId: string) => {
  try {
    return localStorage.getItem(handsFreeKey(userId)) === '1'
  } catch {
    return false
  }
}
export const setHandsFree = (userId: string, on: boolean) => {
  try {
    if (on) localStorage.setItem(handsFreeKey(userId), '1')
    else localStorage.removeItem(handsFreeKey(userId))
  } catch {
    /* storage blocked: stays off */
  }
  useMango.setState((s) => ({ handsFreeTick: s.handsFreeTick + 1 }))
}
