import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Coins, Volume2, VolumeX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { prefersLessMotion } from '@/store/ui'
import { pts } from '@/features/rewards/types'
import './coins.css'

/**
 * What a partner sees and hears when it opens its Rewards page: coins fall over the points tiles with a sound of
 * coins landing and a small bell, the Available tile glows, and its figure counts up. The sound can be switched off
 * there (kept on this device) and the whole thing can be played again. Someone who has asked for less motion gets no
 * falling coins, glow or counting (the sound stays, as it is a choice of its own).
 */

/** Where and how each coin falls: fixed, so the page does not look different on every render. */
const LOOK = Array.from({ length: 16 }, (_, i) => ({
  x: 3 + ((i * 37) % 52), // % across (the first two tiles, where Available is)
  d: i * 0.075 + ((i * 53) % 7) * 0.012, // s before it starts
  t: 0.8 + ((i * 29) % 6) * 0.07, // s it takes to fall
  s: 20 + ((i * 17) % 4) * 3, // px across
  r: 0.5 + ((i * 13) % 5) * 0.08, // s for one turn
}))

/** The falling coins, over the box it sits in (which is `relative`). `run` counts the plays; a new one starts it again. */
export function CoinShower({ run, coins }: { run: number; coins: number }) {
  if (!run || prefersLessMotion()) return null
  return (
    <div key={run} className="coin-layer" aria-hidden="true" data-testid="coin-shower">
      {LOOK.slice(0, Math.max(1, Math.min(LOOK.length, coins))).map((c, i) => (
        <b key={i} className="coin" style={{ '--x': `${c.x}%`, '--d': `${c.d}s`, '--t': `${c.t}s`, '--s': `${c.s}px`, '--r': `${c.r}s` } as CSSProperties}>
          <i />
        </b>
      ))}
    </div>
  )
}

/**
 * A figure that counts up from 0 when it first shows, and moves to the new figure when it changes. The real figure is always
 * in the page (it holds the space, and is what a screen reader reads); the counting one is drawn over it while it runs.
 */
export function CountUp({ to, ms = 1100 }: { to: number; ms?: number }) {
  const less = prefersLessMotion()
  const [shown, setShown] = useState<number | null>(() => (less || to <= 0 ? null : 0)) // null: the real figure is showing
  const at = useRef(shown ?? to) // what was last drawn, where the next count starts from
  useEffect(() => {
    if (less) return
    const from = at.current
    if (from === to) return
    const t0 = performance.now()
    let id = 0
    const tick = (now: number) => {
      const k = Math.max(0, Math.min(1, (now - t0) / ms))
      const v = k >= 1 ? to : Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3)))
      at.current = v
      setShown(k >= 1 ? null : v)
      if (k < 1) id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [to, ms, less])
  return (
    <span className="relative inline-block">
      <span className={shown === null ? undefined : 'invisible'}>{pts(to)}</span>
      {shown !== null && (
        // On one line: a figure on the way can be a hair wider than the final one, and must not break over the words below it.
        <span className="absolute inset-0 whitespace-nowrap" aria-hidden="true">
          {pts(shown)}
        </span>
      )}
    </span>
  )
}

/** The two buttons of the page header: play the coins again, and the sound on or off. */
export function CoinControls({ soundOn, replay, toggle }: { soundOn: boolean; replay: () => void; toggle: () => void }) {
  return (
    <>
      <Button variant="secondary" size="sm" onClick={replay} title="Play the coin animation again">
        <Coins className="h-4 w-4" aria-hidden="true" /> Replay
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="w-9 px-0 sm:w-8"
        onClick={toggle}
        aria-pressed={soundOn}
        aria-label="Coin sound"
        title={soundOn ? 'Coin sound is on. Tap to turn it off' : 'Coin sound is off. Tap to turn it on'}
      >
        {soundOn ? <Volume2 className="h-4 w-4" aria-hidden="true" /> : <VolumeX className="h-4 w-4" aria-hidden="true" />}
      </Button>
    </>
  )
}
