import { create } from 'zustand'
import { flushSync } from 'react-dom'

type Theme = 'light' | 'dark' | 'system'
type Ui = {
  collapsed: boolean
  theme: Theme
  /** Display settings on top of the system ones (which always apply): no movement, opaque glass. */
  reduceMotion: boolean
  reduceTransparency: boolean
  paletteOpen: boolean
  /** The Help panel, where Mango answers. Opened by the orb, the search box and the dashboard. */
  helpOpen: boolean
  /** The Helper (bottom left): how the whole process works for this account. Never open together with the Help panel. */
  helperOpen: boolean
  quick: null | 'lead' | 'customer' | 'service' | 'task' | 'quotation'
  toggleCollapsed: () => void
  setTheme: (t: Theme) => void
  setReduceMotion: (on: boolean) => void
  setReduceTransparency: (on: boolean) => void
  setPalette: (o: boolean) => void
  setHelp: (o: boolean) => void
  setHelper: (o: boolean) => void
  openQuick: (q: Ui['quick']) => void
}

const read = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(k)
    return v ? (JSON.parse(v) as T) : d
  } catch {
    return d
  }
}

export const isDark = (t: Theme) => t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)

export function applyTheme(t: Theme) {
  const dark = isDark(t)
  document.documentElement.classList.toggle('dark', dark)
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0f0f15' : '#f3f3fa')
}

/** html.rm / html.rt switch the reduced-motion and reduced-transparency styles in index.css. */
export function applyDisplay({ reduceMotion, reduceTransparency }: { reduceMotion: boolean; reduceTransparency: boolean }) {
  document.documentElement.classList.toggle('rm', reduceMotion)
  document.documentElement.classList.toggle('rt', reduceTransparency)
}

/** Whether movement should be avoided: the system setting or the person's own. */
export const prefersLessMotion = () => useUi.getState().reduceMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Changes the theme with a short cross-fade (a view transition where the browser has one). */
function switchTheme(t: Theme) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown }
  if (prefersLessMotion() || isDark(t) === document.documentElement.classList.contains('dark')) return applyTheme(t)
  if (doc.startViewTransition) {
    doc.startViewTransition(() => flushSync(() => applyTheme(t)))
    return
  }
  const root = document.documentElement
  root.classList.add('theme-anim')
  applyTheme(t)
  window.setTimeout(() => root.classList.remove('theme-anim'), 400)
}

export const useUi = create<Ui>((set, get) => ({
  // The sidebar is an icon rail by default; people can widen it to show labels.
  collapsed: !read('ui:rail-expanded', false),
  theme: read<Theme>('ui:theme', 'system'),
  reduceMotion: read('ui:reduce-motion', false),
  reduceTransparency: read('ui:reduce-transparency', false),
  paletteOpen: false,
  helpOpen: false,
  helperOpen: false,
  quick: null,
  toggleCollapsed: () =>
    set((s) => {
      localStorage.setItem('ui:rail-expanded', JSON.stringify(s.collapsed))
      return { collapsed: !s.collapsed }
    }),
  setTheme: (theme) => {
    localStorage.setItem('ui:theme', JSON.stringify(theme))
    switchTheme(theme)
    set({ theme })
  },
  setReduceMotion: (reduceMotion) => {
    localStorage.setItem('ui:reduce-motion', JSON.stringify(reduceMotion))
    applyDisplay({ ...get(), reduceMotion })
    set({ reduceMotion })
  },
  setReduceTransparency: (reduceTransparency) => {
    localStorage.setItem('ui:reduce-transparency', JSON.stringify(reduceTransparency))
    applyDisplay({ ...get(), reduceTransparency })
    set({ reduceTransparency })
  },
  setPalette: (paletteOpen) => set({ paletteOpen }),
  setHelp: (helpOpen) => set(helpOpen ? { helpOpen, helperOpen: false } : { helpOpen }),
  setHelper: (helperOpen) => set(helperOpen ? { helperOpen, helpOpen: false } : { helperOpen }),
  openQuick: (quick) => set({ quick }),
}))
