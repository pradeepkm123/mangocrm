import { create } from 'zustand'
import type { Profile } from '@/lib/types'

type AuthState = {
  /** Access token is kept in memory only; the refresh token lives in an HttpOnly cookie. */
  token: string | null
  profile: Profile | null
  ready: boolean
  setToken: (t: string | null) => void
  setProfile: (p: Profile | null) => void
  setReady: () => void
  clear: () => void
}

/** Non-secret hint that this browser holds a refresh cookie, so anonymous visits skip the refresh probe. */
export const SESSION_HINT = 'auth:hint'

export const useAuth = create<AuthState>((set) => ({
  token: null,
  profile: null,
  ready: false,
  setToken: (token) => set({ token }),
  setProfile: (profile) => set({ profile }),
  setReady: () => set({ ready: true }),
  clear: () => {
    localStorage.removeItem(SESSION_HINT)
    set({ token: null, profile: null })
  },
}))

export const useCan = () => {
  const perms = useAuth((s) => s.profile?.permissions)
  return (p: string) => !!perms?.includes(p)
}

export const can = (p: string) => !!useAuth.getState().profile?.permissions.includes(p)
