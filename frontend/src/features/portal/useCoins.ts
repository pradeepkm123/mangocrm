import { useCallback, useEffect, useRef, useState } from 'react'
import { coinSoundOn, onceAllowed, playCoins, setCoinSound } from '@/lib/sound'

/** When the coin opening of the Rewards page starts, and the state of its two buttons. What it shows is in coins.tsx. */

/** How many coins fall: a few for a small balance, more for a big one (5 to 16), three when there is nothing yet. */
export const coinCount = (points: number) => (points > 0 ? Math.max(5, Math.min(16, 4 + Math.round(Math.log10(points + 1) * 3))) : 3)

/** The page's coin opening: starts when there is something to show, and gives the buttons (`CoinControls`) their state. */
export function useCoinOpening(ready: boolean, coins: number) {
  const [run, setRun] = useState(0)
  const [soundOn, setSoundOn] = useState(coinSoundOn)
  const count = useRef(coins)
  const waiting = useRef<(() => void) | null>(null)
  useEffect(() => {
    count.current = coins
  }, [coins])

  // The first time there is something to show, the coins fall.
  if (ready && run === 0) setRun(1)

  // And their sound. A browser that has not allowed sound yet (the page was opened by its address, with no tap or key press
  // since) plays it on the first tap, when that comes soon enough to still belong to the opening.
  useEffect(() => {
    if (run !== 1) return
    const opened = Date.now()
    void playCoins(count.current).then((played) => {
      if (played || !coinSoundOn() || document.hidden) return
      waiting.current = onceAllowed(() => {
        if (Date.now() - opened < 6000) void playCoins(count.current, 0.05)
      })
    })
  }, [run])
  useEffect(() => () => waiting.current?.(), [])

  const replay = useCallback(() => {
    setRun((r) => r + 1)
    void playCoins(count.current)
  }, [])
  const toggle = useCallback(() => {
    const next = !coinSoundOn()
    setCoinSound(next)
    setSoundOn(next)
    if (next) void playCoins(3, 0.05) // a few coins, so the person hears that it is on
  }, [])
  return { run, soundOn, replay, toggle }
}
