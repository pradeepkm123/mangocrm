import { useEffect, useRef, type KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'

/**
 * The tab bar of a page with many tabs: a strip that scrolls sideways on a phone (with the chosen tab kept
 * in view), tabs at least 44px tall on a touch screen, one tab stop, and the arrow keys, Home and End
 * moving between tabs. Each tab names the panel it opens (`${id}-panel`).
 */
export function TabBar<T extends string>({ id, label, value, onChange, tabs }: { id: string; label: string; value: T; onChange: (v: T) => void; tabs: { key: T; label: string }[] }) {
  const box = useRef<HTMLDivElement>(null)
  const at = tabs.findIndex((t) => t.key === value)
  useEffect(() => {
    const strip = box.current
    const on = strip?.querySelectorAll<HTMLElement>('[role="tab"]')[at]
    if (!strip || !on || strip.scrollWidth <= strip.clientWidth) return
    // scrollLeft, not scrollIntoView, which can scroll the page too.
    if (on.offsetLeft < strip.scrollLeft) strip.scrollLeft = on.offsetLeft - 4
    else if (on.offsetLeft + on.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = on.offsetLeft + on.offsetWidth - strip.clientWidth + 4
  }, [at])
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const n = tabs.length
    const to = e.key === 'ArrowRight' ? (at + 1) % n : e.key === 'ArrowLeft' ? (at - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1
    if (to < 0) return
    e.preventDefault()
    onChange(tabs[to].key)
    box.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[to]?.focus()
  }
  return (
    <div ref={box} role="tablist" aria-label={label} onKeyDown={onKeyDown} className="scrollbar-thin mb-4 flex max-w-full gap-1 overflow-x-auto rounded-xl border border-line bg-s2 p-1">
      {tabs.map((t, i) => {
        const on = t.key === value
        return (
          <button
            key={t.key}
            id={`${id}-${t.key}`}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls={`${id}-panel`}
            tabIndex={on || (at < 0 && i === 0) ? 0 : -1}
            onClick={() => onChange(t.key)}
            className={cn('flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-lg px-3.5 text-[13px] font-bold text-dim transition hover:text-fg sm:min-h-9', on && 'bg-surface text-fg shadow-panel')}
          >
            {t.label}
          </button>
        )
      })}
    </div>
  )
}
