import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { UNSAFE_NavigationContext } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { del, get, put } from '@/lib/api'
import type { Profile } from '@/lib/types'
import { useUi } from '@/store/ui'
import { cleanEntries, type Entry } from './merge'

/** GET /dashboard/layout: the person's saved arrangement (null: nothing saved) and whether they may change it. */
export type SavedLayout = { version: number; widgets: Entry[]; updatedAt: string }
type LayoutRes = { layout: SavedLayout | null; canCustomize: boolean }

/** Only the Super Admin (role key tenant_admin) has a layout; anyone else never asks the server for one. */
export const mayCustomize = (p: Profile | null) => !!p && p.role.key === 'tenant_admin' && !p.partner

/** Not under 'dashboard': the dashboard's own figures are refreshed by prefix, and a layout is not a figure. Per person, so it never leaks between sign-ins. */
const layoutKey = (userId: string | undefined) => ['dashlayout', userId ?? 'nobody']

/**
 * The saved arrangement, its state while it is being edited, and saving it. The working copy (`draft`) is local until the server has
 * said yes to a save: nothing here shows the arrangement as saved before that.
 */
export function useDashboardLayout(profile: Profile | null) {
  const qc = useQueryClient()
  const userId = profile?.user.id
  const customizer = mayCustomize(profile)
  const key = layoutKey(userId)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Entry[] | null>(null)
  const q = useQuery({
    queryKey: key,
    queryFn: () => get<LayoutRes>('/dashboard/layout'),
    enabled: customizer && !!userId,
    staleTime: 5 * 60_000,
    // Another tab or device may have saved a newer arrangement: a tab that is not being edited catches up when it is looked at again, so
    // Customize does not start from an old copy. While editing, the working copy is the person's own and nothing is fetched under it.
    refetchOnWindowFocus: editing ? false : 'always',
  })

  const saveM = useMutation({
    mutationFn: (widgets: Entry[]) => put<{ layout: SavedLayout }>('/dashboard/layout', { widgets }),
    onSuccess: (r) => qc.setQueryData<LayoutRes>(key, { layout: r.layout, canCustomize: true }),
  })
  const resetM = useMutation({
    mutationFn: () => del('/dashboard/layout'),
    onSuccess: () => qc.setQueryData<LayoutRes>(key, { layout: null, canCustomize: true }),
  })

  // What the server kept, checked before anything draws from it: a malformed answer is the standard dashboard, never a broken page.
  const saved = useMemo(() => cleanEntries(q.data?.layout?.widgets), [q.data])
  return {
    /** The person could be the Super Admin: the layout is asked for (nobody else's browser asks). */
    customizer,
    /** The saved arrangement is still being asked for: nothing is drawn yet, so nothing hidden is fetched. */
    waiting: customizer && q.isPending,
    /** The saved arrangement could not be read: the standard layout is shown and it cannot be edited. */
    failed: customizer && q.isError && !q.data ? (q.error as Error) : null,
    retry: () => void q.refetch(),
    canCustomize: customizer && q.data?.canCustomize === true,
    saved,
    editing,
    draft,
    /** What to draw: the working copy while editing, the saved arrangement otherwise (null: the standard one). */
    entries: editing && draft ? draft : saved,
    begin: () => { setDraft(saved); setEditing(true) },
    end: () => { setEditing(false); setDraft(null) },
    setDraft,
    save: saveM.mutateAsync,
    saving: saveM.isPending,
    reset: resetM.mutateAsync,
    resetting: resetM.isPending,
    /** The server no longer lets this person customize (their role changed): forget what was saved for them here. */
    refresh: () => qc.invalidateQueries({ queryKey: key }),
  }
}

/** Runs an action once however fast it is pressed: a press that comes before the first is answered is dropped (the busy state shows a repaint too late). */
export function useOnce() {
  const busy = useRef(false)
  return useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (busy.current) return undefined
    busy.current = true
    try {
      return await fn()
    } finally {
      busy.current = false
    }
  }, [])
}

type Nav = { push: (...a: unknown[]) => void; replace: (...a: unknown[]) => void }

/**
 * Holds the router's navigator while changes are unsaved: a push or replace that leaves the page asks first (ask() says whether to go on).
 * Returns the function that lets go. Kept out of the hook because it deliberately replaces two methods of the object the router gave us.
 */
function holdNavigator(nav: Nav, ask: () => Promise<boolean>, beforeLeave: () => Promise<void>) {
  const { push, replace } = nav
  let asking = false
  const hold = (go: (...a: unknown[]) => void) => (...args: unknown[]) => {
    // Staying on this page (the same address, or only its query changing) is not leaving it.
    const to = args[0]
    const path = typeof to === 'string' ? to.split(/[?#]/)[0] : (to as { pathname?: string } | null)?.pathname
    if (path === undefined || path === '' || path === window.location.pathname) return go.apply(nav, args)
    if (asking) return
    asking = true
    void ask().then(async (leave) => {
      asking = false
      if (!leave) return
      nav.push = push
      nav.replace = replace
      await beforeLeave()
      go.apply(nav, args)
    })
  }
  nav.push = hold(push)
  nav.replace = hold(replace)
  return () => {
    nav.push = push
    nav.replace = replace
  }
}

const GUARD = 'dashboardLeaveGuard'
type HistoryState = Record<string, unknown> | null

/**
 * Makes the browser's Back button ask too. While changes are unsaved the history holds one extra entry of ours behind the page (same
 * address); Back lands on the page's own entry, which keeps the page on screen, and the question is asked: Stay puts the extra entry back,
 * Leave goes one step further back. The router's own numbering is copied into the extra entry so its bookkeeping stays right.
 */
function holdBack(ask: () => Promise<boolean>) {
  const h = window.history
  const arm = () => {
    const st = (h.state ?? {}) as Record<string, unknown>
    h.pushState({ ...st, [GUARD]: true, ...(typeof st.idx === 'number' ? { idx: st.idx + 1 } : {}) }, '')
  }
  const onGuard = () => !!(h.state as HistoryState)?.[GUARD]
  let live = true
  let asking = false
  const onPop = () => {
    // Moving onto our own entry (Forward, or the step this guard makes) is nothing to ask about.
    if (!live || asking || onGuard()) return
    asking = true
    void ask().then((leave) => {
      asking = false
      if (!live) return
      if (leave) {
        live = false
        h.back()
      } else {
        arm()
      }
    })
  }
  arm()
  window.addEventListener('popstate', onPop)
  return {
    /** Takes our entry out of the history (when Back is not what is leaving): the entry the page came with is current again. */
    release: () => {
      window.removeEventListener('popstate', onPop)
      if (live && onGuard()) h.back()
      live = false
    },
    /** For a link or navigate() that was allowed: the extra entry goes first, so the history has no stray step in it. */
    leave: () =>
      new Promise<void>((resolve) => {
        if (!live || !onGuard()) return resolve()
        live = false
        window.addEventListener('popstate', () => resolve(), { once: true })
        h.back()
      }),
  }
}

/**
 * Asks before the person leaves with an arrangement that is not saved. Closing or reloading the tab: the browser's own question. A link
 * or a navigate() inside the app: the question is ours (this app has no data router, so there is no blocker to use: the router's
 * navigator is held for as long as the changes are unsaved). The browser's Back button: see holdBack.
 */
export function useLeaveGuard(active: boolean, ask: () => Promise<boolean>) {
  const { navigator } = useContext(UNSAFE_NavigationContext)
  const askRef = useRef(ask)
  useEffect(() => {
    askRef.current = ask
  })
  useEffect(() => {
    if (!active) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    const back = holdBack(() => askRef.current())
    const release = holdNavigator(navigator as unknown as Nav, () => askRef.current(), back.leave)
    return () => {
      window.removeEventListener('beforeunload', warn)
      release()
      back.release()
    }
  }, [active, navigator])
}

/** Motion stays still when the person turned it off in the app or the system asks for less of it. */
export function useStill() {
  const off = useUi((s) => s.reduceMotion)
  return off || (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
}
