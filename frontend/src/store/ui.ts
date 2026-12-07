import { create } from 'zustand'

type Theme = 'light' | 'dark' | 'system'
type Ui = {
  collapsed: boolean
  theme: Theme
  paletteOpen: boolean
  quick: null | 'lead' | 'customer' | 'service' | 'task' | 'quotation'
  toggleCollapsed: () => void
  setTheme: (t: Theme) => void
  setPalette: (o: boolean) => void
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

export function applyTheme(t: Theme) {
  const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#08081a' : '#e6e8f5')
}

export const useUi = create<Ui>((set) => ({
  // The sidebar is an icon rail by default; people can widen it to show labels.
  collapsed: !read('ui:rail-expanded', false),
  theme: read<Theme>('ui:theme', 'system'),
  paletteOpen: false,
  quick: null,
  toggleCollapsed: () =>
    set((s) => {
      localStorage.setItem('ui:rail-expanded', JSON.stringify(s.collapsed))
      return { collapsed: !s.collapsed }
    }),
  setTheme: (theme) => {
    localStorage.setItem('ui:theme', JSON.stringify(theme))
    applyTheme(theme)
    set({ theme })
  },
  setPalette: (paletteOpen) => set({ paletteOpen }),
  openQuick: (quick) => set({ quick }),
}))
