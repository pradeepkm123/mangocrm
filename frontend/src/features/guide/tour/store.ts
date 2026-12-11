import { create } from 'zustand'
import { toast } from 'sonner'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { saveWalkthrough } from '../data'
import { flowById } from './flows'

export type Run = { id: string; step: number; to?: string; startedAt: number }
type Tour = {
  run: Run | null
  /** Starts a walkthrough; false when this person may not do that work (the page's own permission). */
  start: (id: string, opts?: { to?: string; step?: number }) => boolean
  go: (step: number) => void
  stop: (status: 'done' | 'skipped' | 'paused') => void
}

const remember = (id: string, step: number, status: 'active' | 'paused' | 'done' | 'skipped') =>
  saveWalkthrough(id, { step, status, path: window.location.pathname + window.location.search }).catch((e) => console.warn('MangoFlo Guide: walkthrough progress not saved', e))

export const useTour = create<Tour>((set, get) => ({
  run: null,
  start: (id, opts = {}) => {
    const flow = flowById(id)
    if (!flow) return false
    if (!allowed(useAuth.getState().profile, { perm: flow.perm, feature: flow.feature })) {
      toast.error('This walkthrough is for work your role does not include.')
      return false
    }
    toast.dismiss('guide-resume')
    const cur = get().run
    if (cur && cur.id !== id) remember(cur.id, cur.step, 'paused')
    const step = Math.max(0, Math.min(opts.step ?? 0, flow.steps.length - 1))
    set({ run: { id, step, to: opts.to, startedAt: Date.now() } })
    remember(id, step, 'active')
    return true
  },
  go: (step) => {
    const r = get().run
    if (!r) return
    set({ run: { ...r, step } })
    remember(r.id, step, 'active')
  },
  stop: (status) => {
    const r = get().run
    if (!r) return
    set({ run: null })
    remember(r.id, r.step, status)
  },
}))

/** Is there a walkthrough for this recommendation that this person may run? */
export function canGuide(id: string | null | undefined) {
  const f = flowById(id)
  return !!f && allowed(useAuth.getState().profile, { perm: f.perm, feature: f.feature })
}
