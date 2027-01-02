import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { get, refreshSession } from '@/lib/api'
import { syncWebPush } from '@/lib/pwa'
import { connectSocket } from '@/lib/socket'
import type { Profile } from '@/lib/types'
import { SESSION_HINT, useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'

export function useSession() {
  const qc = useQueryClient()
  const start = useCallback(
    async (token: string) => {
      // Nothing a previous login on this browser loaded (its bell, its counts, its lists) is shown to this one.
      qc.clear()
      useAuth.getState().setToken(token)
      const profile = await get<Profile>('/auth/me')
      useAuth.getState().setProfile(profile)
      localStorage.setItem(SESSION_HINT, '1')
      const pref = profile.user.prefs?.theme
      if (pref && !localStorage.getItem('ui:theme')) useUi.getState().setTheme(pref)
      connectSocket(token, qc)
      // A browser that already allows notifications is handed to the login that signed in now (its alerts, not the last one's).
      void syncWebPush()
    },
    [qc],
  )
  /** On app load: exchange the HttpOnly refresh cookie for an access token. */
  const restore = useCallback(async () => {
    try {
      if (!localStorage.getItem(SESSION_HINT)) return
      const t = await refreshSession()
      if (t) await start(t)
      else localStorage.removeItem(SESSION_HINT)
    } finally {
      useAuth.getState().setReady()
    }
  }, [start])
  const reloadProfile = useCallback(async () => {
    useAuth.getState().setProfile(await get<Profile>('/auth/me'))
  }, [])
  return { start, restore, reloadProfile }
}
